"""YNX Linux browser UI: Gtk3 / WebKit2 4.1, one route and context per window.

The route controller owns isolation and backend admission. This module never
launches a system URI handler, changes a route's proxy, or grants admission.
"""
from __future__ import annotations

from dataclasses import dataclass, field
import base64
import fcntl
from html import escape
import json
import os
import re
import stat
from pathlib import Path
import tempfile
import threading
import time
import unicodedata
import weakref
from urllib.parse import urlsplit

BLUE = '#002FA7'
ROUTES = {'standard': '普通', 'tor': 'Tor', 'nym': 'Nym'}
MAX_TABS = 40
MAX_CLOSED_TABS = 20
MAX_STANDARD_DOWNLOADS = 40
PRIVATE_WAIT_NOTICE_SECONDS = 12
PRIVATE_RESPONSE_SECONDS = {'tor': 75, 'nym': 105, 'chain': 105}
PRIVATE_COMMIT_SECONDS = 45
PAINT_WORLD = 'ynx-private-presentation-v1'
# Only these booleans leave an isolated WebKit script world on request. Do not
# instantiate a peer, inject overrides, fetch a resource or inspect page text.
RTC_SURFACE_SCRIPT = """JSON.stringify([typeof RTCPeerConnection!=='undefined',
 typeof webkitRTCPeerConnection!=='undefined',typeof RTCDataChannel!=='undefined'])"""
PAINT_BOOLEAN_SCRIPT = """(function(){try{return JSON.stringify({
 available:typeof PerformanceObserver!=='undefined' &&
   Array.prototype.indexOf.call(PerformanceObserver.supportedEntryTypes||[],'paint')>=0,
 painted:performance.getEntriesByType('paint').some(function(e){return e.name==='first-contentful-paint';})
});}catch(_){return JSON.stringify({available:false,painted:false});}})()"""
# Only for retiring a static screenshot after an in-place COMMITTED event.
# Some documents expose Paint Timing but delay or omit FCP. In our isolated
# world, also allow a parsed, visible layout across two animation frames to
# reveal the live WebView. This is not a paint, response, or readiness receipt.
# WebKit may drop the isolated global across evaluate_javascript calls. Keep
# both frames in a single Promise, with no state on the document or window.
PRIOR_DISPLAY_SCRIPT = """const report=""" + PAINT_BOOLEAN_SCRIPT + """;
 const info=JSON.parse(report);
 const doc=document;
 // An empty, script-driven forwarding page can finish and have nonzero
 // layout before a second navigation. Never read text, URLs or form data.
 const emptyHandoff=()=>{
   if(!doc.body || !(doc.scripts?.length ||
      doc.querySelector?.('meta[http-equiv="refresh" i]')))return false;
   if(doc.body.hasChildNodes?.()===false)return true;
   // Whitespace, comments and a script in the body are still a forwarding
   // document. Restrict the layout check to tiny, non-rendering structures.
   // Any other element (or text with a visible rectangle) wins over the cover.
   const nodes=doc.body.childNodes;
   if(!nodes || nodes.length>32)return false;
   for(const node of nodes){
     if(node.nodeType===8)continue;
     if(node.nodeType===3){
       const range=doc.createRange();
       range.selectNodeContents(node);
       const box=range.getBoundingClientRect();
       if(box.width>0 && box.height>0)return false;
     }else if(node.nodeType!==1 ||
              !['SCRIPT','META','LINK','STYLE','TEMPLATE'].includes(node.tagName) ||
              node.getClientRects().length)return false;
   }
   return true;
 };
 if(info.painted)return report;
 if(emptyHandoff())return 'empty-handoff';
 // Parsing and a full-sized body do not imply a visible page. In particular,
 // a matching stylesheet can still be blocking rendering at DOMContentLoaded.
 // No stylesheet contents, element text or resource addresses leave WebKit.
 const pendingLayout=()=>{
   if(!doc.body)return !info.available && doc.readyState==='loading';
   if(typeof getComputedStyle==='function'){
     for(const el of [doc.documentElement,doc.body]){
       const css=getComputedStyle(el);
       if(css.display==='none' || css.visibility==='hidden' ||
          css.opacity==='0' || css.contentVisibility==='hidden')return true;
     }
   }
   if(doc.readyState==='complete')return false;
   const links=doc.head?.querySelectorAll?.('link[rel~="stylesheet" i]:not([disabled])');
   if(!links || links.length>64)return false;
   for(const link of links){
     if(!link.sheet && !link.disabled && !link.relList.contains('alternate') &&
        (!link.media || matchMedia(link.media).matches))return true;
   }
   return false;
 };
 if(pendingLayout())return 'pending-layout';
 if(!info.available || typeof requestAnimationFrame!=='function')return report;
 const visible=()=>document===doc && !doc.hidden && doc.readyState!=='loading' &&
   doc.body && doc.body.offsetWidth>0 && doc.body.offsetHeight>0 && !pendingLayout();
 if(!visible())return report;
 return new Promise(resolve=>requestAnimationFrame(()=>{
   if(!visible()){resolve(report);return;}
   requestAnimationFrame(()=>resolve(visible()?'layout-ready':report));
 }));"""
SHORTCUTS = (
    ('Ctrl+L', '地址栏 / Address'), ('Ctrl+T', '新标签 / New tab'),
    ('Ctrl+W', '关闭标签 / Close tab'), ('Ctrl+Shift+T', '重开标签 / Reopen tab'),
    ('Ctrl+Q', '退出窗口 / Quit'), ('Alt+← / Alt+→', '后退 / 前进 · Back / Forward'),
    ('Ctrl+R', '刷新 / Reload'), ('Esc', '停止加载 / Stop'),
    ('Ctrl+Tab / Ctrl+Shift+Tab', '切换标签 / Switch tab'),
    ('Ctrl+Shift+A', '查找打开的标签 / Search tabs'),
    ('Ctrl+K', '选择搜索引擎 / Search engine'),
    ('Ctrl+D', '收藏当前普通页 / Bookmark'),
    ('Ctrl+J', '下载记录 / Downloads'),
    ('Ctrl+Shift+I', '连接详情 / Connection details'),
    ('Ctrl+1…8 / Ctrl+9', '选择标签 / Last tab'),
    ('Ctrl+Alt+0', '返回模式选择页 / Mode selector'),
    ('Ctrl+Alt+1 / 2 / 3', '切换模式 / Modes'),
)


def chain_available(controller):
    try:
        return getattr(controller, 'chain_available', False) is True
    except Exception:
        return False


def route_choices(controller):
    choices = dict(ROUTES)
    if chain_available(controller):
        choices['chain'] = 'Nym＋Tor'
    return choices


NO_RECONNECT_ACTION = object()


def route_name(route):
    return 'Nym＋Tor' if route == 'chain' else ROUTES.get(route, str(route))


def _route_ready_text(route):
    # Standard opens its local relay without probing a website. An available
    # relay is no guarantee that a requested domain has a routable answer.
    return '已就绪' if route == 'standard' else '已连接'


def connection_status(route, ready, connecting, retryable, detail=''):
    """Keep route admission separate from the current website's loading outcome."""
    if ready:
        state = _route_ready_text(route)
    elif connecting:
        state = '正在连接 · 可取消'
    elif retryable:
        state = '未连接 · 可重新连接'
    else:
        state = '未连接'
    summary = route_name(route) + ' · ' + state
    detail = str(detail or '').strip()
    if detail == summary or (route == 'standard' and ready and detail == '普通网络'):
        return summary
    # The controller prefixes phase and progress events with the route. Do
    # not strip warnings about *another* route or edit the diagnostic itself.
    prefix = route_name(route) + ' · '
    if detail.startswith(prefix):
        detail = detail[len(prefix):]
    if detail == state:
        return summary
    return summary + (' · ' + detail if detail else '')


def connection_detail(summary, route, ready, connecting, retryable):
    """Render only information not already present in the adjacent route controls.

    Match the exact generated prefix, never classify or shorten a backend cause.
    The full summary remains on the badge and in the connection details panel.
    """
    prefix = connection_status(route, ready, connecting, retryable)
    if summary == prefix:
        return ''
    return summary[len(prefix) + 3:] if summary.startswith(prefix + ' · ') else summary


def display_site_label(host):
    """Use only for transient loading labels, never for trust or navigation."""
    if host.endswith('.onion'):
        from search.engines import ONION
        if host == ONION:
            return 'DuckDuckGo · onion'
    return host


# Human-readable observations only. The broker sees a whole window, so an
# individual tab cannot claim a specific DNS result from another CONNECT.
_STANDARD_PROBLEMS = {
    'dns_benchmark': ('域名只解析到保留测试地址（198.18.0.0/15），已阻止连接。'
                      '请检查 DNS 或代理的地址映射。普通浏览需要可用的公网地址。'),
    'dns_nonpublic': '域名只解析到非公网地址，已阻止连接。请核对当前网络的 DNS 或代理设置。',
    'literal_nonpublic': '请求使用了非公网 IP 地址，已阻止连接。请核对网址。',
    'dns_empty': '系统没有返回可用地址。请检查网址和网络连接。',
    'dns_failed': '域名解析失败。请检查网址和当前网络的 DNS 设置。',
    'network_unreachable': '网络不可达。请检查网络连接。',
    'host_unreachable': '目标主机不可达。请检查网址或稍后再试。',
    'connection_refused': '目标拒绝连接。请检查网址和端口。',
    'deadline': '连接超时。请检查网络或稍后再试。',
    'connect_failed': '未能建立连接。请检查网络或稍后再试。',
}


def _standard_problem(route, controller):
    if route != 'standard':
        return ''
    try:
        cause = controller.recent_standard_issue()
    except (AttributeError, OSError, ValueError):
        return ''
    detail = _STANDARD_PROBLEMS.get(cause) if type(cause) is str else None
    if not detail:
        return ''
    return '本窗口最近 30 秒内有请求失败。' + detail + '此提示也可能来自其他标签或网页资源。'


def friendly_error(message, subject='网页', *, route=None):
    """A short explanation; the untouched underlying diagnostic stays in the tooltip."""
    text = str(message or '')
    lower = text.lower()
    # These two diagnostics come from our navigation timer. Keep the exact
    # phase and the never-replayed decision in the tooltip and event record.
    for prefix, detail in (
        ('私密导航等待网站首响应超时', '网站没有及时响应。'),
        ('私密导航等待页面显示超时', '已收到网站响应，页面未能及时显示。'),
    ):
        if text.startswith(prefix):
            if text.endswith('请点「返回上一页」，重新选择链接。'):
                return detail + '请返回上一页，再选择链接。'
            if text.endswith('请重新输入网址或搜索词。'):
                return detail + '请重新输入网址或搜索词。'
            return detail + '已停止加载，未自动重试。'
    if text.startswith('主文档传输中断'):
        return '网页内容尚未显示，连接就中断了。已停止加载，未自动重试。'
    if text.startswith('私密导航'):
        return text
    if any(word in lower for word in ('certificate', '证书')):
        return '网站证书验证失败，已停止连接。'
    if any(word in lower for word in ('could not resolve', 'cannot resolve', 'name not resolved', 'name_not_resolved', 'host not found')):
        return '找不到该网站，请检查网址。'
    if any(word in lower for word in ('timed out', 'timeout', '超时')):
        return '网站响应超时，可稍后重试。'
    if 'tls' in lower or 'ssl handshake' in lower:
        return '无法建立安全连接，已停止加载。可稍后重试。'
    if 'socks' in lower:
        if 'ruleset' in lower or 'rule set' in lower:
            # This is REP 02 from the Standard relay, not an HTTP 403. Do
            # not infer a DNS result from a private backend's refusal.
            if route == 'standard':
                return '普通浏览仅允许访问公网地址。请核对网址或查看连接详情（Ctrl+Shift+I）。'
            return '代理策略阻止了访问。请检查网址、端口和当前网络的地址解析。'
        if 'not allowed' in lower or 'denied' in lower:
            return '代理拒绝了这次连接，请检查目标地址和端口。'
        if 'unreachable' in lower or 'not reachable' in lower:
            return '代理暂时无法到达目标网站，可稍后重试。'
        if 'refused' in lower:
            return '通过代理连接时请求被拒绝，可稍后重试。'
        return '代理未能完成连接，可稍后重试。'
    if any(word in lower for word in ('connection refused', 'could not connect', 'connection reset')):
        return '无法连接该网站，可检查网址或稍后重试。'
    if 'connection terminated unexpectedly' in lower or 'connection closed unexpectedly' in lower:
        return '网页连接意外中断，请检查连接后手动重试。'
    if 'no space left' in lower:
        return '保存位置空间不足，请选择其他位置。'
    if 'permission denied' in lower or 'read-only file system' in lower:
        return '没有写入权限，请选择可写位置。'
    if 'file exists' in lower:
        return '目标文件已存在，请换一个名称；原文件未修改。'
    status = re.search(r'HTTP\s+([45][0-9]{2})', text, re.I)
    if status:
        return '网站返回 HTTP ' + status.group(1) + '，可稍后再试。'
    if any('\u4e00' <= char <= '\u9fff' for char in text) and not text.startswith(('网页加载失败：', '私密网页加载失败：')):
        return text
    return subject + ('未能完成，请稍后重试。' if subject == '下载' else '未能打开，请检查网址或稍后重试。')


def shortcut_action(key, control=False, shift=False, alt=False, super_key=False):
    # Ctrl+Alt+0/1/2/3 belong to the VM host selector. No Ctrl+Alt or
    # Super combinations are consumed by this process. Caps/NumLock are harmless.
    if super_key or control and alt:
        return None
    if control and not alt:
        if key in ('Tab', 'ISO_Left_Tab'):
            return 'previous-tab' if shift or key == 'ISO_Left_Tab' else 'next-tab'
        if shift:
            return {'t': 'reopen', 'i': 'connection', 'a': 'find-tab'}.get(key.lower())
        if key in '12345678' and len(key) == 1:
            return 'tab-' + key
        if key == '9':
            return 'last-tab'
        return {'l': 'address', 't': 'new', 'w': 'close', 'q': 'quit', 'r': 'reload',
                'd': 'bookmark', 'j': 'downloads', 'k': 'engines'}.get(key.lower())
    if alt and not shift:
        return {'Left': 'back', 'Right': 'forward'}.get(key)
    if not control and not alt and not shift and key == 'Escape':
        return 'stop'
    return None


def _caption(tab, title):
    tab.title = title
    if tab.label is not None:
        tab.label.set_text(title[:22])
        tab.label.set_tooltip_text(title)


def _empty_caption(tab, title):
    # A route notice belongs to the recovery screen. Once the user starts
    # another navigation, do not show it as the title of the new document.
    # Keep any retained page (including a saved Standard tab) untouched.
    if not (tab.url or tab.committed or tab.internal or tab.lost_route):
        _caption(tab, title)


def tab_summary(tab):
    """This window only. Never look up favicons, read drafts or reveal URL parameters."""
    if tab.home:
        return '新标签页', ''
    if tab.internal:
        return 'YNX Search', '本机文档'
    raw = tab.url or tab.restore_target or ''
    try:
        host = urlsplit(raw).hostname if web_address(raw) else ''
    except ValueError:
        host = ''
    host = host or ''
    # Titles are controlled by the page. Keep them on a single line. The
    # host appears separately and cannot be overwritten by bidi controls.
    title = ' '.join(''.join(c for c in (tab.title or '')[:256]
                             if c.isspace() or unicodedata.category(c) not in ('Cf', 'Cc')).split())
    if (title == raw or title.casefold().startswith(('https://', 'http://')) or
            tab.committed and tab.awaiting_title):
        title = ''
    return title or host or '网页', host


def tab_matches(summary, query):
    terms = unicodedata.normalize('NFKC', query).casefold().split()
    haystack = unicodedata.normalize('NFKC', ' '.join(summary)).casefold()
    return all(word in haystack for word in terms)


def rtc_surface_description(value):
    try:
        data = json.loads(value) if type(value) is str and len(value) < 64 else None
    except ValueError:
        data = None
    if type(data) is not list or len(data) != 3 or any(type(x) is not bool for x in data):
        return '此页的 WebRTC 接口状态未知'
    return ('检测到 WebRTC 接口，未尝试通信' if any(data)
            else '此页未暴露所检查的 WebRTC 接口')


def retained_record(tab):
    if not web_address(tab.url) or tab.internal:
        return None
    # The requested successor is never substituted for the committed URL.
    return {'url': tab.url, 'title': tab.title, 'safe': tab.safe_restore is True}


def web_address(value):
    """Persist/open only explicit HTTP(S); never resolve saved text as a search."""
    try:
        parts = urlsplit(value)
        return (isinstance(value, str) and len(value) < 32768
                and parts.scheme in ('http', 'https') and bool(parts.hostname)
                and parts.username is None and parts.password is None
                and not any(ord(c) < 33 for c in value) and '\\' not in value
                and (parts.port is None or 0 < parts.port < 65536))
    except (ValueError, TypeError, AttributeError):
        return False


def private_address_document(target):
    """Start exactly one address-bar GET in the WebContent process.

    On WebKitGTK 2.54.3 the first load_uri / load_request can lose its
    pending SOCKS connection to G_IO_ERROR_CANCELLED at 10s. A declarative
    navigation from a local document instead follows the page navigation
    path. The empty document has no script, external resources or referrer.
    Only the real remote response may retire the previous view.
    """
    if not web_address(target):
        raise ValueError('不支持此地址')
    return ('<!doctype html><meta charset="utf-8">'
            '<meta http-equiv="Content-Security-Policy" '
            'content="default-src \'none\'; base-uri \'none\'; form-action \'none\'">'
            '<meta name="referrer" content="no-referrer">'
            f'<meta http-equiv="refresh" content="0;url={escape(target, quote=True)}">')


def same_private_target(actual, expected):
    """Accept normal URL serialization only, never just the same hostname."""
    if not web_address(actual) or not web_address(expected):
        return False
    def key(value):
        u = urlsplit(value)
        port = u.port or (443 if u.scheme == 'https' else 80)
        return (u.scheme, u.hostname, port, u.path or '/', u.query.replace("'", "%27"), u.fragment)
    return key(actual) == key(expected)


@dataclass
class PrivateNavigation:
    target: str
    previous: object
    expires: float
    admitted: bool = False
    handoff_complete: bool = False
    presentation: object = None
    local_deadline: float | None = None
    # After the first commit, a document may start another navigation before
    # it ever paints. Unshown intermediates share one bounded response budget.
    followup_started: float | None = None

    def local_ready(self, now):
        # A cold WebContent process (especially on software emulation) can
        # take longer to start than the entire GET handoff. A fresh local
        # document can arm the one-shot handoff once, never after expiry.
        if self.local_deadline is None:
            return False
        if now >= self.local_deadline:
            return False
        self.local_deadline = None
        self.expires = now + 15
        return True

    def timed_out(self, now):
        deadline = self.local_deadline if self.local_deadline is not None else self.expires
        return not self.admitted and now >= deadline


@dataclass(eq=False)
class PrivateNavigationWait:
    opening: PrivateNavigation | None
    view: object
    started: float
    response_at: float | None = None
    warned: bool = False
    last_notice: tuple[int, bool] | None = None
    target: str = ''
    source_uri: str = ''


@dataclass(eq=False)
class PrivatePresentation:
    stage: object = None
    hint: object = None
    message: object = None
    reveal: object = None
    spinner: object = None
    old_sensitive: bool = True
    covered: object = None
    committed: bool = False
    finished: bool = False
    retired: bool = False
    generation: int = 0
    checking: bool = False
    next_check: float = 0
    available: bool | None = None
    uri: str = ''
    method: str = ''
    response_url: str = ''
    status: int = 0
    fast_poll_pending: bool = False
    fast_poll_until: float = 0
    first_site: object = None
    first_status: tuple[str, str, bool] | None = None
    main_resource: object = None
    committed_uri: str = ''


class NavigationTrace:
    """Bounded local event order. No view/resource, address or request data."""
    EVENTS = frozenset(('start', 'redirect', 'commit', 'load-finished', 'main-bind',
        'main-response', 'main-notify', 'main-failed', 'main-finished', 'main-duplicate',
        'view-failed', 'ui-stop', 'wait-expired', 'download-conversion'))
    LIMIT = 32
    MAX_AGE_MS = 86400000

    def __init__(self, began):
        self.began = began
        self.navigation = self.resource = self.dropped = 0
        self.events = []
        self.closed = self.exhausted = False
        self.current_resource = 0

    def next_navigation(self):
        if self.navigation >= 65535:
            self.exhausted = True
            return 0
        self.navigation += 1
        self.current_resource = 0
        return self.navigation

    def next_resource(self):
        if self.resource >= 65535:
            self.exhausted = True
            return 0
        self.resource += 1
        self.current_resource = self.resource
        return self.resource

    def note(self, event, navigation=0, resource=0, current=0, error='', flags=0):
        # Diagnostic failure cannot affect a WebKit callback or its owner.
        try:
            if self.closed or self.exhausted or event not in self.EVENTS:
                return
            if any(type(v) is not int or not 0 <= v <= 65535 for v in (navigation, resource, current)):
                return
            if type(flags) is not int or not 0 <= flags <= 7:
                return
            if type(error) is not str or (error and not re.fullmatch(
                    r'(?:WebKit|网页策略|GIO|TLS|HTTP|解析) (?:[0-9]{1,5})', error)):
                error = ''
            if error and int(error.rsplit(' ', 1)[1]) > 65535:
                error = ''
            elapsed = min(self.MAX_AGE_MS, max(0, round((time.monotonic() - self.began) * 1000)))
            self.events.append((elapsed, event, navigation, resource, self.navigation, current, error, flags))
            if len(self.events) > self.LIMIT:
                del self.events[0]
                self.dropped = min(65535, self.dropped + 1)
        except Exception:
            pass

    def detail(self):
        rows = ['主请求事件顺序（本标签内编号，0 表示未绑定，不证明响应完整）：']
        if self.dropped:
            rows.append(f'仅保留最近 {self.LIMIT} 项；至少 {self.dropped} 项较早记录已丢弃。')
        if self.exhausted:
            rows.append('编号容量已满，已停止记录。')
        for elapsed, event, nav, resource, active_nav, current, error, flags in self.events:
            state = [label for bit, label in ((1, '已退役'), (2, '非当前资源'), (4, '重复')) if flags & bit]
            suffix = ' · ' + ' / '.join(state) if state else ''
            rows.append(f'+{elapsed / 1000:.3f}s n{nav} r{resource} 当前n{active_nav}/r{current} {event}'
                        + (' · ' + error if error else '') + suffix)
        return '\n'.join(rows)


@dataclass(eq=False)
class PageTransfers:
    """Small per-navigation WebKit counters. No URIs, headers or request data.

    A completed resource need not have succeeded or traversed the network
    (cache hits count too). Neither these counters nor paint can admit a route.
    Callback closures retain this counter, never a tab or the previous page.
    """
    began: float
    total: int = 0
    ended: int = 0
    errors: int = 0
    main_known: bool = False
    main_headers: bool = False
    main_ended: bool = False
    main_failed: bool = False
    committed_at: float | None = None
    terminal: bool = False
    partial: bool = False
    main_error: str = ''
    first_asset_error: str = ''
    main_interrupted: bool = False
    main_cancelled: bool = False
    main_observation: object = field(default=None, repr=False, compare=False)
    main_replacements: int = 0
    trace: object = field(default=None, repr=False, compare=False)
    trace_navigation: int = 0
    trace_resource: int = 0

    def trace_event(self, event, resource=None, error='', flags=0):
        if self.trace is not None:
            try:
                self.trace.note(event, self.trace_navigation,
                    self.trace_resource if resource is None else resource,
                    self.trace.current_resource, error, flags)
            except Exception:
                pass

    @staticmethod
    def _interrupted(problem):
        # Only a transport error is terminal here. Superseded loads, policy
        # changes, Stop and conversion into a download have other owners.
        if getattr(problem, 'domain', None) != 'g-io-error-quark':
            return False
        try:
            from gi.repository import Gio
        except ImportError:
            return False
        return problem.code in (Gio.IOErrorEnum.CONNECTION_CLOSED,
                                Gio.IOErrorEnum.PARTIAL_INPUT, Gio.IOErrorEnum.TIMED_OUT)

    @staticmethod
    def _error_code(value):
        # Never retain a GError or its message. WebKit may include full private
        # URLs, account names, and certificate subjects in that message.
        domains = {'WebKitNetworkError': 'WebKit', 'WebKitPolicyError': '网页策略',
                   'g-io-error-quark': 'GIO', 'g-tls-error-quark': 'TLS',
                   'soup-session-error-quark': 'HTTP', 'g-resolver-error-quark': '解析'}
        domain, code = getattr(value, 'domain', None), getattr(value, 'code', None)
        if type(domain) is not str or domain not in domains or type(code) is not int or not 0 <= code <= 65535:
            return ''
        return f'{domains[domain]} {code}'

    def observe(self, resource, main):
        if self.terminal:
            return
        # A later observation may identify a different main WebResource in
        # this counter. Only that explicit identity change may replace its
        # diagnostic state; paint, assets and FINISHED cannot clear an error.
        if main and self.main_observation is not None and self.main_observation() == resource:
            self.trace_event('main-duplicate', flags=4)
            return
        if self.total >= 256:
            self.partial = True
            return
        self.total += 1
        observation = None
        if main:
            if self.main_observation is not None:
                self.committed_at = None
                self.main_replacements += 1
            # Never extend a resource/view lifetime or retain its URI/body.
            observation = self.main_observation = weakref.ref(resource)
            self.main_known = True
            self.main_headers = self.main_ended = self.main_failed = False
            self.main_interrupted = self.main_cancelled = False
            self.main_error = ''
            if self.trace is not None:
                try:
                    self.trace_resource = self.trace.next_resource()
                except Exception:
                    pass
            self.trace_event('main-bind')
        resource_number = self.trace_resource
        done = failed = False

        def response(sender, *_):
            if self.terminal or done or self.main_observation is not observation:
                self.trace_event('main-notify', resource_number,
                    flags=int(self.terminal) | (2 if self.main_observation is not observation else 0) | (4 if done else 0))
            if (not self.terminal and not done and self.main_observation is observation
                    and sender.get_response() is not None):
                if not self.main_headers:
                    self.trace_event('main-response', resource_number)
                self.main_headers = True

        def error(_sender, problem=None, *_):
            nonlocal failed
            if main:
                try:
                    self.trace_event('main-failed', resource_number, self._error_code(problem),
                        int(self.terminal) | (2 if self.main_observation is not observation else 0) | (4 if done or failed else 0))
                except Exception:
                    pass
            if self.terminal or done or failed:
                return
            failed = True
            self.errors += 1
            if main:
                if self.main_observation is observation:
                    self.main_failed = True
                    self.main_error = self._error_code(problem)
                    self.main_interrupted = self._interrupted(problem)
                    # WEBKIT_NETWORK_ERROR_CANCELLED is 302 in this domain.
                    # It is neither an HTTP redirect nor route-failure proof.
                    code = getattr(problem, 'code', None)
                    self.main_cancelled = (getattr(problem, 'domain', None) == 'WebKitNetworkError'
                                           and type(code) is int and code == 302)
            elif not self.first_asset_error:
                self.first_asset_error = self._error_code(problem)

        def finish(sender, *_):
            nonlocal done
            if main:
                self.trace_event('main-finished', resource_number,
                    flags=int(self.terminal) | (2 if self.main_observation is not observation else 0) | (4 if done else 0))
            if self.terminal or done:
                return
            if main and self.main_observation is observation:
                response(sender)
                self.main_ended = True
            done = True
            self.ended += 1

        if main:
            resource.connect('notify::response', response)
            response(resource)
        resource.connect('failed', error)
        # WebKit emits finished after failed as well. Never decrement twice.
        resource.connect('finished', finish)

    def summary(self):
        if self.main_failed:
            return '网页主请求已取消' if self.main_cancelled else '网页主请求未完成'
        if not self.main_known or self.partial:
            return ''
        if self.main_ended:
            pending = self.total - self.ended
            if pending:
                return f'主文档已接收，等待 {pending} 项资源'
            return '主文档已接收'
        if self.main_headers or self.committed_at is not None:
            return '已收到响应，等待主文档完成'
        return ''

    def detail(self):
        if self.main_failed:
            phase = '请求已取消' if self.main_cancelled else '传输未完成'
        elif self.main_ended:
            phase = '接收结束'
        elif self.main_headers or self.committed_at is not None:
            phase = '已收到响应，接收尚未结束'
        elif self.main_known:
            phase = '等待响应'
        else:
            phase = '无法确认'
        if self.committed_at is not None:
            phase += f'，提交用时 {max(0, self.committed_at - self.began):.1f} 秒'
        scope = '仅前 256 项' if self.partial else '含主文档与缓存'
        if self.main_error:
            phase += f'（{self.main_error}）'
        asset = f'\n子资源错误代码 {self.first_asset_error}' if self.first_asset_error else ''
        replaced = (f'\n主资源观察已切换 {self.main_replacements} 次；计数包含被替换的请求。'
                    if self.main_replacements else '')
        return f'主文档{phase}。\nWebKit 资源结束 {self.ended}/{self.total}，失败或取消 {self.errors}（{scope}）。{replaced}{asset}'


@dataclass(eq=False)
class PreviousPage:
    """One transient, non-interactive image of a single visible web view."""
    view: object
    origin: str
    cancel: object = None
    surface: object = None
    cover: object = None
    banner: object = None
    revision: int = 0
    committed: bool = False
    polling: bool = False
    since: float = 0
    finished_at: float = 0
    finished_hidden: bool = False
    was_sensitive: bool = True
    empty_handoff: bool = False


@dataclass(eq=False)
class LinkHint:
    """One in-place load. No page data, target URL or retry authority."""
    view: object
    since: float | None
    row: object = None
    label: object = None
    seconds: int = -1
    checking: bool = False
    supported: bool = True
    # Showing an unpainted private response is not a new navigation.
    manual: bool = False
    ended: float | None = None
    collapsed: bool = False
    spinner: object = None
    stop: object = None
    home: object = None


@dataclass(eq=False)
class FirstPage:
    """An inline Standard loading hint. It never gates display of the WebView."""
    view: object
    uri: str
    can_retry: bool
    since: float
    row: object
    label: object
    spinner: object
    stop: object = None
    retry: object = None
    home: object = None
    checking: bool = False
    supported: bool = True
    seconds: int = -1


def display_seconds(now, start):
    """Elapsed UI ticks, anchored to monotonic start rather than float subtraction."""
    seconds = max(0, int(now - start))
    # A subtraction can round either side of the boundary. Compare the tick
    # with its actual scheduled instant, never round up a nearly elapsed second.
    if now >= start + (seconds + 1):
        return seconds + 1
    if seconds and now < start + seconds:
        return seconds - 1
    return seconds


def paint_boolean_result(value):
    data = json.loads(value)
    if (not isinstance(data, dict) or set(data) != {'available', 'painted'}
            or any(type(item) is not bool for item in data.values())):
        raise ValueError('Unexpected presentation result')
    return data


def suggested_name(value):
    value = str(value or '下载文件').replace('\\', '/').rsplit('/', 1)[-1]
    value = ''.join(c for c in value if ord(c) >= 32 and c != '\x7f').strip('. ')
    value = value or '下载文件'
    stem, extension = os.path.splitext(value)
    extension = extension if len(extension.encode('utf-8')) < 40 else ''
    while len((stem + extension).encode('utf-8')) > 220:
        stem = stem[:-1]
    return (stem or '下载') + extension


def default_download_directory(home=None):
    directory = Path(home) / 'Downloads' if home is not None else Path.home() / 'Downloads'
    directory.mkdir(mode=0o700, parents=False, exist_ok=True)
    info = directory.lstat()
    if (not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid()
            or info.st_mode & 0o022):
        raise ValueError('下载目录必须是当前用户拥有的可写目录')
    # Test actual writes in the chosen filesystem, including a systemd read-only
    # root. Only this fresh probe is removed; existing permissions/files stay put.
    fd, probe = tempfile.mkstemp(prefix='.ynx-write-', dir=directory)
    os.close(fd)
    Path(probe).unlink()
    return directory


def completed_download_size(stage, received, declared=None, content_encoding=''):
    """Check an owned finished file; encoded HTTP lengths describe wire bytes."""
    info = stage.lstat()
    if not stat.S_ISREG(info.st_mode):
        raise ValueError('下载临时文件不是普通文件')
    if not content_encoding or content_encoding.lower().strip() == 'identity':
        if received is not None and received >= 0 and info.st_size != received:
            raise ValueError('下载文件长度与 WebKit 完成字节数不一致')
        if declared is not None and declared >= 0 and info.st_size != declared:
            raise ValueError('下载未完整收到服务器声明的文件内容')
    return info.st_size


class LocalStore:
    """Ordinary-only records, fresh atomic writes; unknown files stay untouched."""
    def __init__(self, directory):
        self.directory = Path(directory)
        self.directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        if self.directory.is_symlink() or not self.directory.is_dir():
            raise ValueError('浏览资料目录不可用')
        self.path = self.directory / 'browser.json'
        self.lock = os.open(self.directory / 'browser.lock', os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        try:
            fcntl.flock(self.lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            os.close(self.lock)
            raise ValueError('普通浏览器资料正在另一窗口进程中使用，请切回原窗口')
        self.data = {'version': 1, 'tabs': [], 'active': 0, 'bookmarks': [], 'history': []}
        self.writable = True
        self.error = ''
        self._writes = threading.Condition()
        self._pending = None
        self._writing = self._persisted = None
        self._writer = None
        self._save_error = None
        self._closed = False
        if self.path.exists() or self.path.is_symlink():
            try:
                if self.path.is_symlink() or self.path.stat().st_size > 4 * 1024 * 1024:
                    raise ValueError('资料文件不是受支持的普通文件')
                data = json.loads(self.path.read_text(encoding='utf-8'))
                if (not isinstance(data, dict) or data.get('version') != 1
                        or any(not isinstance(data.get(k), list) for k in ('tabs', 'bookmarks', 'history'))):
                    raise ValueError('资料格式未知')
                self.data = data
            except (OSError, ValueError, UnicodeError) as error:
                self.writable = False
                self.error = '本地资料无法读取，已保留原文件。本次不写入记录：' + str(error)

    def _write(self, raw):
        fd, name = tempfile.mkstemp(prefix='.browser-', dir=self.directory)
        temporary = Path(name)
        try:
            with os.fdopen(fd, 'wb') as output:
                output.write(raw)
                output.flush()
                os.fsync(output.fileno())
            os.replace(temporary, self.path)
        finally:
            temporary.unlink(missing_ok=True)

    def _writer_loop(self):
        # Never touch GTK, the tab list or mutable profile data off-thread.
        while True:
            with self._writes:
                self._writes.wait_for(lambda: self._pending is not None or self._closed)
                if self._pending is None:
                    return
                raw, self._pending = self._pending, None
                self._writing = raw
            failure = None
            try:
                self._write(raw)
            except OSError as exc:
                failure = exc
            except Exception:
                failure = OSError('浏览器资料写入失败')
            with self._writes:
                self._writing = None
                self._save_error = failure
                if failure is None:
                    self._persisted = raw
                self._writes.notify_all()

    def save(self, *, wait=True):
        if not self.writable:
            return
        raw = json.dumps(self.data, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
        if len(raw) > 4 * 1024 * 1024:
            raise OSError('本地记录已达大小限制，原记录已保留')
        with self._writes:
            if self._closed:
                raise OSError('浏览器资料已关闭')
            if self._writer is None:
                worker = threading.Thread(target=self._writer_loop, name='ynx-session', daemon=True)
                worker.start()
                self._writer = worker
            # One outstanding snapshot plus at most one newer replacement.
            # While A is being written, queueing old B is still necessary
            # even if the on-disk version happens to be B at this instant.
            if self._writing == raw or (self._writing is None and self._persisted == raw and not self._save_error):
                self._pending = None
            else:
                self._pending = raw
                self._writes.notify()
            if wait:
                self._writes.wait_for(lambda: self._writing is None and self._pending is None)
                if self._save_error:
                    raise self._save_error

    def take_error(self):
        with self._writes:
            error, self._save_error = self._save_error, None
            return error

    def visit(self, url, title, *, flush=True):
        if not web_address(url):
            return
        entries = self.data['history']
        entries[:] = [r for r in entries if isinstance(r, dict) and r.get('url') != url]
        entries.insert(0, {'url': url, 'title': title, 'time': time.time()})
        del entries[1000:]
        if flush:
            self.save()

    def saved_downloads(self):
        # Descriptions only. Never follow, open, probe or download a restored path.
        values = self.data.get('downloads', [])
        if not isinstance(values, list):
            return []
        entries = []
        for entry in values[:MAX_STANDARD_DOWNLOADS]:
            if (isinstance(entry, dict) and set(entry) == {'path', 'bytes'}
                    and type(entry['bytes']) is int and 0 <= entry['bytes'] < 2**63
                    and isinstance(entry['path'], str) and entry['path'].startswith('/')
                    and len(entry['path']) <= 4096 and '\x00' not in entry['path']):
                try:
                    entry['path'].encode('utf-8')
                except UnicodeError:
                    continue
                entries.append(entry)
        return entries

    def add_download(self, path, size):
        if not self.writable:
            return None
        path = str(path)
        if not path.startswith('/') or len(path) > 4096 or '\x00' in path:
            raise ValueError('下载路径无法记录')
        path.encode('utf-8')
        entry = {'path': path, 'bytes': size}
        records = self.data.get('downloads', [])
        if not isinstance(records, list) or len(records) != len(self.saved_downloads()):
            raise ValueError('下载记录格式未知，已保留原记录')
        self.data['downloads'] = [entry, *records[:MAX_STANDARD_DOWNLOADS - 1]]
        try:
            self.save(wait=False)
        except (OSError, ValueError):
            self.data['downloads'] = records
            raise
        return entry

    def forget_download(self, entry):
        if self.writable and any(item is entry for item in self.saved_downloads()):
            before = self.data['downloads']
            self.data['downloads'] = [item for item in before if item is not entry]
            try:
                self.save(wait=False)
            except (OSError, ValueError):
                self.data['downloads'] = before
                raise

    def close(self):
        with self._writes:
            self._closed = True
            self._writes.notify_all()
        if self._writer:
            self._writer.join()
        if self.lock is not None:
            os.close(self.lock)
            self.lock = None


@dataclass(eq=False)
class RouteFeedback:
    """Native status controls. They hold no URL, reply ticket or route authority."""
    phase: object
    spinner: object
    cancel: object
    heading: str = ''
    detail: str = ''
    busy: bool = False
    disclosure: object = None
    reason: object = None
    diagnosis: str = ''

    def update(self, heading='', detail='', busy=False, diagnosis=''):
        # Directory progress can change every second. Only replace its text,
        # never the action widgets, tab title or current keyboard focus.
        changed = self.heading != heading
        self.heading = heading
        if self.diagnosis != diagnosis:
            self.diagnosis = diagnosis
            if self.disclosure is not None:
                self.disclosure.set_expanded(False)
                self.reason.set_text(diagnosis)
                self.disclosure.set_visible(bool(diagnosis))
        if self.detail != detail:
            self.detail = detail
            self.phase.set_text(detail)
            self.phase.set_visible(bool(detail))
        if self.busy != busy:
            self.busy = busy
            if busy:
                self.spinner.start()
            else:
                self.spinner.stop()
            self.spinner.set_visible(busy)
            self.cancel.set_sensitive(busy)
            self.cancel.set_visible(busy)
        return changed


@dataclass(eq=False)
class Tab:
    page: object
    stack: object
    label: object
    view: object = None
    opening: PrivateNavigation | None = None
    private_wait: PrivateNavigationWait | None = None
    navigation_ticket: object = None
    started_ticket: object = None
    prior: PreviousPage | None = None
    transfers: PageTransfers | None = None
    load_trace: NavigationTrace | None = field(default=None, repr=False, compare=False)
    lost_route: bool = False
    url: str = ''
    title: str = '新标签页'
    draft: str = ''
    temporary_engine: str | None = None
    editing: bool = False
    unsent_submission: bool = False
    stopped_address_draft: bool = False
    route_message: str = ''
    home: bool = True
    committed: bool = False
    safe_restore: bool = False
    response_method: str = ''
    response_url: str = ''
    response_status: int = 0
    committed_status: int = 0
    committed_response_url: str = ''
    message: str = ''
    home_field: object = None
    home_engine: object = None
    toggle: object = None
    select_signal: int = 0
    header: object = None
    spinner: object = None
    loading_label: object = None
    pending_url: str = ''
    pending_method: str = ''
    failed: bool = False
    stopped: bool = False
    internal: bool = False
    local_result_parent: object = field(default=None, repr=False, compare=False)
    restore_target: str = ''
    request_methods: object = None
    error_label: object = None
    retry_button: object = None
    discard_button: object = None
    edit_draft_button: object = None
    discard_offer: object = None
    error_return: object = None
    error_connection: object = None
    error_headline: object = None
    awaiting_title: bool = False
    reconnect: object = None
    reconnect_offer: object = NO_RECONNECT_ACTION
    recovery: RouteFeedback | None = None
    first_host: object = None
    link_hint: LinkHint | None = None
    first: FirstPage | None = None
    first_retry: bool = False
    slow_action: object = None
    reduced: object = None
    reduced_route: str = ''
    home_light: object = None
    home_light_signal: object = None
    home_light_pending: object = None
    reduced_bar: object = None


class Browser:
    def __init__(self, route, controller, Gtk, Gdk, GLib, WebKit2, Search):
        self.route_options = route_choices(controller)
        self._changing_routes = False
        if route not in self.route_options:
            raise ValueError('当前未提供此浏览模式；Nym＋Tor 需要真实路由组件明确启用。')
        self.Gtk, self.Gdk, self.GLib, self.W = Gtk, Gdk, GLib, WebKit2
        self.route, self.controller = route, controller
        self.asset_rules = None
        self.private = route != 'standard'
        self.search = Search(route)
        self.context = None
        self.context_signal = None
        self.manager = None
        self.tabs = []
        self.closed_tabs = []
        self.downloads = {}
        self.download_views = {}
        self.dialogs = set()
        self.destroying = False
        self.syncing = False
        self.revoking = False
        self.user_disconnected = False
        self.disconnect_issue = ''
        self.response_timeouts = 0
        self.library = None
        self._picker = None
        self.notice_tab = None
        self.notice_message = ''
        self.notice_until = 0
        self.store = None
        if not self.private:
            data = Path(os.environ.get('XDG_DATA_HOME', str(Path.home() / '.local/share')))
            self.store = LocalStore(data / 'ynx-browser' / 'standard')
        self.window = Gtk.Window(title='YNX 浏览器 · ' + route_name(route))
        screen = Gdk.Screen.get_default()
        workarea = screen.get_monitor_workarea(screen.get_primary_monitor())
        self.window.set_default_size(min(1180, max(620, workarea.width - 40)),
                                     min(780, max(440, workarea.height - 60)))
        self.window.set_size_request(600, 420)
        self.window.connect('delete-event', self._close)
        self.window.connect('key-press-event', self._key)
        self._layout()
        # Build the previous-session rows only when Downloads is opened.
        self._prior_downloads = self.store.saved_downloads() if self.store and not self.private else []
        self.timer = GLib.timeout_add(500, self._poll)
        restored = self.store.data['tabs'][:MAX_TABS] if self.store else []
        self.restoring = True
        for row in restored:
            if not isinstance(row, dict) or not web_address(row.get('url')):
                continue
            tab = self.new_tab()
            tab.url = row['url']
            tab.title = str(row.get('title') or row['url'])[:160]
            tab.label.set_text(tab.title[:22])
            if row.get('safe') is True and self.search.allows(tab.url):
                # Keep the saved GET and its place in the strip. Only the
                # selected tab may start WebKit or send a request on restore.
                tab.restore_target = tab.url
                tab.home = False
                tab.safe_restore = True
                tab.loading_label.set_text('等待打开上次的网页…')
                tab.stack.set_visible_child_name('loading')
            else:
                self._error(tab, '已保留上次页面地址。原始请求无法安全重放；请返回来源页再次提交表单。\n如需仅打开此地址，请在地址栏按回车。', retry=False)
        if not self.tabs:
            self.new_tab()
        if self.store and self.tabs:
            active = self.store.data.get('active', 0)
            self.notebook.set_current_page(active if isinstance(active, int) and 0 <= active < len(self.tabs) else 0)
        self.restoring = False
        self.window.show_all()
        self.controller.state_changed = self._poll
        self.controller.attach(self.window)
        if self.current() is not None:
            GLib.idle_add(self._reveal_tab, self.current())
        # Show the shell and accept input before touching the WebKit library,
        # data store or the first web process. GTK frame work has priority
        # over this one-shot idle. No request is queued across a lost route.
        self._poll(shell_only=True)
        if self.current() and self.current().home:
            self._focus_address()
        if self.store and self.store.error:
            self._notice(self.store.error)
        # An idle callback can run while GTK is waiting for its very first
        # frame. On a cold disk, WebKit startup then hides even the address bar.
        # A user submit can still create the Standard context immediately.
        self._first_paint = None
        clock = self.window.get_frame_clock()
        if clock is None:
            GLib.idle_add(self._start_web)
        else:
            self._first_paint = (clock, clock.connect('after-paint', self._after_first_paint))
            self.window.queue_draw()

    def _cancel_paint_wait(self):
        pending, self._first_paint = getattr(self, '_first_paint', None), None
        if pending is not None:
            clock, signal = pending
            clock.disconnect(signal)

    def _after_first_paint(self, clock):
        self._cancel_paint_wait()
        if not self.destroying:
            self.GLib.idle_add(self._start_web)

    def _start_web(self):
        if not self.destroying:
            self._poll()
        return False

    def _warm_standard_view(self):
        # Construct only a local, blank view. No DNS, default homepage, or
        # navigation is permitted on the user's behalf.
        if self.private or self.destroying or not self.context:
            return False
        tab = self.current()
        if tab and tab.view is None and tab.home and not tab.pending_url and self._ready():
            self._view(tab)
        return False

    def _button(self, text, callback, tooltip=None):
        button = self.Gtk.Button(label=text)
        if tooltip:
            button.set_tooltip_text(tooltip)
        button.connect('clicked', callback)
        return button

    def _pixbuf(self, name, size=18, color='ink'):
        """Resolve only the small, local icon atlas. Never fetch a favicon on a new tab."""
        from gi.repository import GdkPixbuf
        key = f'{name}/{size}/{color}'
        if key not in self._icons:
            source = base64.b64decode(self._icon_data[key], validate=True)
            stream = GdkPixbuf.PixbufLoader.new_with_type('png')
            stream.write(source)
            stream.close()
            bitmap = stream.get_pixbuf()
            if not bitmap or bitmap.get_width() != size or bitmap.get_height() != size:
                raise ValueError('图标资源内容异常')
            self._icons[key] = bitmap
        return self._icons[key]

    def _chrome_image(self, name, size=18, color='ink'):
        return self.Gtk.Image.new_from_pixbuf(self._pixbuf(name, size, color))

    def _navigation_image(self, name):
        icons = {'window-close-symbolic': 'x', 'list-add-symbolic': 'plus',
                 'go-previous-symbolic': 'arrow-left', 'go-next-symbolic': 'arrow-right',
                 'go-home-symbolic': 'house', 'view-refresh-symbolic': 'rotate-cw',
                 'process-stop-symbolic': 'circle-stop', 'starred-symbolic': 'star',
                 'folder-download-symbolic': 'download', 'open-menu-symbolic': 'menu'}
        if name in icons and hasattr(self, '_icon_data'):
            return self._chrome_image(icons[name], 15 if name == 'window-close-symbolic' else 18)
        return self.Gtk.Image.new_from_icon_name(name, self.Gtk.IconSize.MENU)

    def _icon_button(self, name, callback, tooltip, small=False):
        button = self.Gtk.Button()
        button.set_relief(self.Gtk.ReliefStyle.NONE)
        button.set_image(self._navigation_image(name))
        button.set_always_show_image(True)
        button.get_style_context().add_class('tab-close' if small else 'icon-button')
        button.set_tooltip_text(tooltip)
        button.get_accessible().set_name(tooltip)
        button.connect('clicked', callback)
        return button

    @staticmethod
    def _focus_ring(entry, box):
        def update(field, _):
            style = box.get_style_context()
            (style.add_class if field.has_focus() else style.remove_class)('editing')
        entry.connect('notify::has-focus', update)

    def _layout(self):
        G = self.Gtk
        self.window.get_style_context().add_class('ynx-window')
        resources = Path(__file__).resolve().parent
        self._icons = {}
        self._icon_data = json.loads((resources / 'chrome-icons.json').read_bytes())
        css = G.CssProvider()
        css.load_from_data((resources / 'browser.css').read_bytes())
        G.StyleContext.add_provider_for_screen(self.Gdk.Screen.get_default(), css, G.STYLE_PROVIDER_PRIORITY_APPLICATION)
        root = G.Box(orientation=G.Orientation.VERTICAL, spacing=0)
        self.window.add(root)
        top = G.Box(spacing=0)
        top.get_style_context().add_class('tabs-row')
        self.tab_strip = G.Box(spacing=0, homogeneous=True)
        self._tab_columns = self._title_columns(self.window.get_default_size()[0])
        self.window.connect('configure-event', self._tab_window_configured)
        self.tab_scroll = G.ScrolledWindow()
        self.tab_scroll.set_policy(G.PolicyType.AUTOMATIC, G.PolicyType.NEVER)
        self.tab_scroll.set_overlay_scrolling(True)
        self.tab_scroll.set_propagate_natural_width(True)
        self.tab_scroll.set_max_content_width(1000)
        self.tab_scroll.set_min_content_height(36)
        self.tab_scroll.add(self.tab_strip)
        # A switch can run before GTK allocates the new header. Recheck only
        # when the viewport's range changes, never on user scroll or focus.
        self._reveal_queued = False
        self.tab_scroll.get_hadjustment().connect('changed', self._tab_range_changed)
        top.pack_start(self.tab_scroll, False, False, 0)
        top.pack_start(self._icon_button('list-add-symbolic', lambda *_: self.new_tab(), '新建标签 Ctrl+T'), False, False, 2)
        top.pack_start(G.Box(), True, True, 0)
        self.tab_selector = self._button('1', self._find_tab, '查找打开的标签 Ctrl+Shift+A')
        self.tab_selector.get_style_context().add_class('tab-selector')
        self.tab_selector.set_image(self._chrome_image('chevron-down', 13, 'muted'))
        self.tab_selector.set_image_position(G.PositionType.RIGHT)
        self.tab_selector.set_always_show_image(True)
        self.tab_selector.get_accessible().set_name('查找打开的标签')
        top.pack_start(self.tab_selector, False, False, 3)
        self.route_badge = self._button('连接详情', self._show_connection, '连接详情 Ctrl+Shift+I')
        self.route_badge.get_style_context().add_class('route-badge')
        self.route_badge.set_image(self._chrome_image('globe', 15, 'blue'))
        self.route_badge.set_always_show_image(True)
        # Route selection and the live action belong to the whole window.
        # Reserve their measured width even when the bottom row is crowded
        # by an engine name, or the VM starts with a 640 px scanout.
        connection = G.Box(spacing=3)
        connection.get_style_context().add_class('connection-group')
        top.pack_end(connection, False, False, 0)
        root.pack_start(top, False, False, 0)

        # GtkBox lets the scroller give up space first. Changing its size
        # request during size-allocate can stall a subsequent notebook layout.
        toolbar = G.Box(spacing=2)
        toolbar.get_style_context().add_class('toolbar')
        root.pack_start(toolbar, False, False, 0)
        self.back = self._icon_button('go-previous-symbolic', lambda *_: self.go_back(), '后退 Alt+Left')
        self.forward = self._icon_button('go-next-symbolic', lambda *_: self.go_forward(), '前进 Alt+Right')
        self.reload = self._icon_button('view-refresh-symbolic', lambda *_: self.reload_stop(), '刷新 Ctrl+R')
        for button in (self.back, self.forward, self.reload):
            toolbar.pack_start(button, False, False, 0)
        toolbar.pack_start(self._icon_button('go-home-symbolic', lambda *_: self.show_home(), '主页'), False, False, 0)
        self.address = G.Entry()
        self.address.get_style_context().add_class('address')
        self.address.set_placeholder_text('搜索或输入网址')
        self.address.set_tooltip_text('地址栏 Ctrl+L')
        self.address.connect('activate', self._submit)
        self.address.connect('changed', self._draft_changed)
        address_shell = G.Box(spacing=3)
        address_shell.get_style_context().add_class('address-shell')
        address_shell.pack_start(self._chrome_image('search', 16, 'muted'), False, False, 0)
        address_shell.pack_start(self.address, True, True, 0)
        self.address.set_width_chars(8)
        self.address.get_accessible().set_name('地址栏')
        self._focus_ring(self.address, address_shell)
        toolbar.pack_start(address_shell, True, True, 4)
        self.engine = self._button('搜索', self._engine_menu, '本次搜索引擎 / 默认搜索引擎')
        self.engine.set_relief(G.ReliefStyle.NONE)
        self.engine.get_style_context().add_class('engine-button')
        self.engine.set_image(self._chrome_image('chevron-down', 13, 'muted'))
        self.engine.set_image_position(G.PositionType.RIGHT)
        self.engine.set_always_show_image(True)
        self.engine.set_tooltip_text('选择搜索引擎 Ctrl+K')
        address_shell.pack_end(self.engine, False, False, 0)
        self._draft_box = address_shell
        self._draft_action = None
        self.mode = G.ComboBoxText()
        self.mode.get_style_context().add_class('mode-combo')
        self.mode.get_accessible().set_name('浏览模式')
        for key, name in self.route_options.items():
            self.mode.append(key, name)
        self.mode.set_active_id(self.route)
        self.mode.connect('changed', self._mode_change)
        self.mode.set_tooltip_text('浏览模式：新模式在独立环境打开')
        connection.pack_start(self.mode, False, False, 0)
        connection.pack_start(self.route_badge, False, False, 0)
        self.route_label = G.Label(xalign=0)
        self.route_label.set_ellipsize(0)
        self.route_label.set_line_wrap(True)
        self.route_label.set_line_wrap_mode(2)
        self.route_label.set_width_chars(1)
        self.route_label.set_max_width_chars(110)
        self.route_label.set_selectable(True)
        self.route_label.set_hexpand(True)
        self.route_label.get_style_context().add_class('connection-line')
        self.cancel_button = self._button('取消连接', self._cancel, '停止本次连接')
        self.reconnect_button = self._button('重新连接', self._reconnect, '重新建立所选线路，不会自动提交旧请求')
        self.disconnect_button = self._button(
            '断开连接', self._disconnect, '停止此窗口的所有标签和下载，清除当前私密网页会话。重连后需手动重试。')
        self.reconnect_button.get_style_context().add_class('recover-action')
        self.disconnect_button.get_style_context().add_class('disconnect-action')
        # Only a live private route exposes this action. A later show_all()
        # must not bring it back while disconnected or in Standard.
        self.disconnect_button.set_no_show_all(True)
        for action in (self.cancel_button, self.reconnect_button, self.disconnect_button):
            action.get_style_context().add_class('route-action')
            connection.pack_start(action, False, False, 0)
        self.star_button = None
        if not self.private:
            self.star_button = self._icon_button('starred-symbolic', self._bookmark, '添加 / 移除书签 Ctrl+D')
            toolbar.pack_start(self.star_button, False, False, 0)
        toolbar.pack_start(self._icon_button('folder-download-symbolic', self._toggle_downloads, '下载  Ctrl+J'), False, False, 0)
        toolbar.pack_start(self._icon_button('open-menu-symbolic', self._menu, '浏览器菜单'), False, False, 0)
        self.route_label.set_no_show_all(True)
        root.pack_start(self.route_label, False, False, 0)
        self.notebook = G.Notebook()
        self.notebook.set_show_tabs(False)
        self.notebook.set_show_border(False)
        # GtkNotebook updates its selected index in the default signal
        # handler. Persist the new page and update chrome after that handler.
        self.notebook.connect_after('switch-page', self._switch)
        root.pack_start(self.notebook, True, True, 0)
        self.download_box = G.Box(orientation=G.Orientation.VERTICAL, spacing=4)
        self.download_panel = G.ScrolledWindow()
        self.download_panel.get_style_context().add_class('download-panel')
        self.download_panel.set_policy(G.PolicyType.NEVER, G.PolicyType.AUTOMATIC)
        self.download_panel.set_min_content_height(75)
        self.download_panel.set_max_content_height(140)
        self.download_panel.add(self.download_box)
        self.download_panel.set_no_show_all(True)
        root.pack_start(self.download_panel, False, False, 0)
        self.status = G.Label(xalign=0)
        self.status.set_ellipsize(3)
        self.status.get_style_context().add_class('status-line')
        self.status.set_no_show_all(True)
        root.pack_start(self.status, False, False, 0)

    def _toggle_downloads(self, *_):
        if self.download_panel.get_visible():
            self.download_panel.hide()
        else:
            self._restore_download_rows()
            if not self.download_box.get_children():
                self._notice('尚无下载记录')
                return
            self._show_downloads()

    def _restore_download_rows(self):
        if not getattr(self, '_prior_downloads', None) or self.private or not self.store:
            return
        retained = self.store.saved_downloads()
        for item in self._prior_downloads:
            if not any(entry is item for entry in retained):
                continue
            row = self.Gtk.Box(spacing=8)
            title = '曾保存：{} · {} 字节'.format(item['path'], item['bytes'])
            label = self.Gtk.Label(label=title, xalign=0)
            label.set_ellipsize(2)
            label.set_tooltip_text(title)
            label.set_selectable(True)
            row.pack_start(label, True, True, 0)
            self._add_dismiss_download(row, item)
            self.download_box.pack_start(row, False, False, 0)
        self._prior_downloads.clear()

    def _add_dismiss_download(self, row, item):
        button = self._button('移除记录' if item else '关闭',
                              lambda *_: self._dismiss_download_row(row, item), '保留已保存的文件')
        row.pack_start(button, False, False, 0)
        button.show()

    def _dismiss_download_row(self, row, item=None):
        if item is not None and not self.private and self.store:
            try:
                self.store.forget_download(item)
            except (OSError, ValueError):
                self._notice('无法更新下载记录，已保留原记录和文件')
                return
        row.destroy()
        if not self.download_box.get_children():
            self.download_panel.hide()

    def _show_downloads(self):
        self._restore_download_rows()
        child = self.download_panel.get_child()
        if child is not None:
            child.show_all()
        self.download_panel.show()

    def _ready(self):
        if getattr(self, 'user_disconnected', False):
            return False
        if self.route == 'chain' and not chain_available(self.controller):
            return False
        try:
            return bool(self.controller.ready())
        except Exception:
            return False

    def _available(self):
        if self.destroying or self.revoking:
            return False
        if not self._ready():
            self._revoke()
            return False
        return self.context is not None

    def _make_context(self):
        if not self._ready():
            return
        if self.W is None:
            from gi.repository import WebKit2
            self.W = WebKit2
            if not self._ready():
                return
        W = self.W
        if self.private:
            context = W.WebContext.new_ephemeral()
            manager = context.get_website_data_manager()
            manager.set_persistent_credential_storage_enabled(False)
            if not manager.is_ephemeral():
                raise RuntimeError('临时浏览上下文不可用')
        else:
            manager = W.WebsiteDataManager(base_data_directory=str(self.store.directory / 'webkit-data'),
                                          base_cache_directory=str(self.store.directory / 'webkit-cache'))
            context = W.WebContext.new_with_website_data_manager(manager)
            if hasattr(context, 'set_cache_model'):
                context.set_cache_model(W.CacheModel.WEB_BROWSER)
        manager.set_network_proxy_settings(W.NetworkProxyMode.CUSTOM,
                                           W.NetworkProxySettings.new('socks5://127.0.0.1:19050', []))
        manager.set_tls_errors_policy(W.TLSErrorsPolicy.FAIL)
        context.set_sandbox_enabled(True)
        self.context_signal = context.connect('download-started', self._download_started)
        self.context, self.manager = context, manager

    @staticmethod
    def _forget_page_transfers(tab):
        if getattr(tab, 'slow_action', None) is not None:
            Browser._clear_slow_action(tab)
        if tab.transfers is not None:
            tab.transfers.terminal = True
            tab.transfers = None

    @staticmethod
    def _clear_load_trace(tab):
        trace, tab.load_trace = getattr(tab, 'load_trace', None), None
        if trace is not None:
            try:
                trace.closed = True
            except Exception:
                pass

    @staticmethod
    def _trace_page(tab, event, error='', *, unbound=False):
        trace = getattr(tab, 'load_trace', None)
        if trace is not None:
            try:
                trace.note(event, 0 if unbound else trace.navigation, 0,
                           trace.current_resource, error)
            except Exception:
                pass

    def _observe_page_load(self, view, event, tab):
        if tab.view is not view or tab not in self.tabs:
            return
        if event == self.W.LoadEvent.STARTED:
            self._forget_page_transfers(tab)
            if tab.opening is None or tab.opening.admitted:
                began = time.monotonic()
                trace, navigation = None, 0
                try:
                    if getattr(tab, 'load_trace', None) is None:
                        tab.load_trace = NavigationTrace(began)
                    trace = tab.load_trace
                    navigation = trace.next_navigation()
                except Exception:
                    trace = None
                tab.transfers = PageTransfers(began, trace=trace, trace_navigation=navigation)
                self._trace_page(tab, 'start')
        elif event == self.W.LoadEvent.COMMITTED and tab.transfers is not None:
            tab.transfers.committed_at = time.monotonic()
            self._trace_page(tab, 'commit')
        elif event == getattr(self.W.LoadEvent, 'REDIRECTED', None):
            self._trace_page(tab, 'redirect')
        elif event == self.W.LoadEvent.FINISHED:
            self._trace_page(tab, 'load-finished')

    def _observe_resource(self, view, resource, _request, tab):
        if (tab.view is not view or tab not in self.tabs or tab.transfers is None
                or tab.stopped or tab.failed or tab.internal):
            return
        tab.transfers.observe(resource, main=view.get_main_resource() == resource)

    def _end_interrupted_preview(self, tab):
        """A pending stylesheet can postpone WebView::load-failed indefinitely.

        Handle only the current, still covered main document. WebResource
        callbacks keep counters only. Retire the UI outside their signal stack.
        """
        t = tab.transfers
        if not (t and t.main_interrupted and t.main_known and t.main_failed and t.main_ended
                and t.committed_at is not None and not t.terminal):
            return False
        view, opening = tab.view, tab.opening
        if (not self.private or self.destroying or self.revoking or tab not in self.tabs
                or view is None or tab.stopped or tab.failed or tab.internal or tab.lost_route
                or tab.private_wait is not None or tab.navigation_ticket is not tab.started_ticket
                or view.get_context() != self.context or not self._ready()):
            return False
        uri = view.get_uri() or ''
        if not web_address(uri) or not self.search.allows(uri):
            return False
        if opening is not None:
            p = opening.presentation
            if (not p or not p.committed or not self._presentation_current(tab, view, opening, p)
                    or not opening.handoff_complete or opening.followup_started is not None
                    or uri != p.uri or uri != tab.pending_url):
                return False
            retry = p.method == tab.pending_method == 'GET' and uri == p.response_url
        else:
            prior = tab.prior
            if (not prior or not prior.committed or not self._prior_current(tab, prior)
                    or not tab.committed or tab.pending_url or uri != tab.url):
                return False
            retry = tab.safe_restore and uri == tab.committed_response_url
        tab.pending_url, tab.pending_method = uri, 'GET' if retry else ''
        self._forget_page_transfers(tab)
        self._error(tab, '主文档传输中断 · ' + t.main_error, retry=retry)
        # _discard_opening already cancels the provisional view. A normal
        # in-place load retains native history for an explicit Back instead.
        if opening is None and tab.view is view and tab.failed and view.is_loading():
            view.stop_loading()
        return True

    @staticmethod
    def _page_transfer_note(tab):
        p = tab.transfers
        if p is None or tab.stopped or tab.failed or p.committed_at is None:
            return ''
        return p.summary()

    def _slow_document(self, tab, now):
        """Offer a manual, same-route GET only for the current slow document."""
        if (not self.private or self.route not in ('tor', 'nym') or self.destroying or self.revoking
                or tab not in self.tabs or tab is not self.current() or tab.reduced
                or tab.lost_route or tab.stopped or tab.failed or tab.internal
                or self.context is None or tab.view is None or tab.private_wait is not None
                or tab.view.get_context() != self.context):
            return None
        t = tab.transfers
        if (t is None or t.terminal or t.committed_at is None or t.total < 2
                or t.ended >= t.total or now - t.committed_at < 12):
            return None
        if tab.opening:
            p = tab.opening.presentation
            if (not p or not tab.opening.handoff_complete or tab.opening.followup_started is not None
                    or not p.committed or p.retired or p.method != 'GET' or p.status != 200
                    or tab.pending_method != 'GET' or not same_private_target(p.uri, p.response_url)
                    or not same_private_target(tab.pending_url, p.uri)):
                return None
            uri = p.uri
        else:
            if (not tab.committed or not tab.safe_restore or tab.pending_url or tab.committed_status != 200
                    or not same_private_target(tab.url, tab.committed_response_url)
                    or not (tab.prior and tab.prior.committed or tab.link_hint)):
                return None
            uri = tab.url
        if (web_address(uri) and same_private_target(tab.view.get_uri(), uri)
                and self.search.allows(uri) and tab.view.is_loading()):
            return uri
        return None

    @staticmethod
    def _clear_slow_action(tab):
        row, tab.slow_action = tab.slow_action, None
        if row is not None:
            row.destroy()

    def _update_slow_action(self, tab, now):
        if self.route not in ('tor', 'nym') or not self.private or tab.reduced:
            return
        target = self._slow_document(tab, now)
        row = tab.slow_action
        if row is not None:
            if (target and target == row.target and row.view is tab.view
                    and row.transfers is tab.transfers and row.context is self.context and row.route == self.route):
                return
            self._clear_slow_action(tab)
        if not target:
            return
        # Compilation only ever sees constant JSON. Neither it nor the timer
        # opens a URL, reads a document, changes the current view or sets a proxy.
        self._asset_store().prepare(self.W, self.GLib)
        if self.asset_rules.rule is None:
            return
        G = self.Gtk
        row = G.Box(spacing=8)
        row.get_style_context().add_class('asset-choice')
        row.view, row.transfers, row.context, row.target = tab.view, tab.transfers, self.context, target
        row.route = self.route
        note = G.Label(label='资源较慢。可不加载图片、外部样式和字体。', xalign=0, ellipsize=3)
        note.set_tooltip_text('停止等待当前网页，用相同 ' + route_name(self.route) + ' 连接在新标签重新请求这个地址。部分内容可能无法显示。')
        row.pack_start(note, True, True, 0)
        row.open_lite = self._button('轻量重开', lambda *_: self._open_reduced(tab, row),
                                    '停止当前加载，在同一 ' + route_name(self.route) + ' 窗口新建轻量标签并重新请求')
        row.pack_end(row.open_lite, False, False, 0)
        tab.slow_action = row
        tab.first_host.pack_start(row, False, False, 0)
        row.show_all()

    def _asset_store(self):
        if self.asset_rules is None:
            from ui.reduced import AssetRules
            self.asset_rules = AssetRules()
        return self.asset_rules

    def _new_reduced_tab(self, *_):
        """Open a blank, same-route private tab. Never borrow the active page's address or method."""
        if self.route not in ('tor', 'nym') or not self.private or self.destroying or self.revoking:
            return
        origin, context, route = self.current(), self.context, self.route
        if origin is None or context is None or not self._available():
            self._notice('请先连接 ' + route_name(self.route) + '，再打开轻量标签。')
            return
        if len(self.tabs) >= MAX_TABS:
            self._notice('标签数量已达上限，请先关闭部分标签', origin)
            return
        origin.home_light_pending = None
        self._sync_home_light(origin)
        store = self._asset_store()
        requested_at = time.monotonic()
        pending = '正在准备轻量标签…'
        if store.rule is None:
            self._notice(pending, origin)

        def prepared(rule):
            if (self.destroying or self.revoking or self.route not in ('tor', 'nym') or not self.private
                    or self.route != route or self.asset_rules is not store or self.context is not context
                    or self.current() is not origin or origin not in self.tabs
                    or getattr(origin, 'home_light_pending', None) is not None):
                return
            if rule is None:
                self._notice('未能准备轻量标签。请稍后重试。', origin)
                return
            # A late compilation must not switch the user away from a page.
            if time.monotonic() - requested_at > 5:
                self._notice('轻量标签已就绪，请从菜单重新打开。', origin)
                return
            if getattr(self, 'notice_tab', None) is origin and self.notice_message == pending:
                self.notice_until = 0
            self._append_reduced(context, rule)

        store.request(self.W, self.GLib, prepared)

    def _open_reduced(self, tab, row):
        if (row is not tab.slow_action or tab not in self.tabs or row.view is not tab.view
                or row.transfers is not tab.transfers or row.context is not self.context or row.route != self.route
                or self._slow_document(tab, time.monotonic()) != row.target
                or self.asset_rules is None or self.asset_rules.rule is None or not self._available()):
            return
        if len(self.tabs) >= MAX_TABS:
            self._notice('标签数量已达上限，请先关闭部分标签', tab)
            return
        target, context, rule, route = row.target, row.context, self.asset_rules.rule, self.route
        self._clear_slow_action(tab)
        self.reload_stop(stop_only=True)
        # Stop may spin a nested main loop or revoke the route. Never carry
        # an action over to a replacement connection, tab or URL.
        if (tab not in self.tabs or self.current() is not tab or self.context is not context or self.route != route
                or not tab.stopped or not self._available() or not self.search.allows(target)):
            return
        fresh = self._append_reduced(context, rule)
        if fresh is not None:
            self._load(fresh, target)

    def _append_reduced(self, context, rule):
        if (not self.private or self.route not in ('tor', 'nym') or context is None or self.context is not context
                or not self.asset_rules or rule is None or self.asset_rules.rule is not rule
                or not self._available()):
            return None
        route = self.route
        fresh = self.new_tab()
        if (fresh is None or fresh is not self.current() or self.context is not context or self.route != route
                or not self._available() or fresh.view is not None or not fresh.home):
            return None
        fresh.reduced = rule
        fresh.reduced_route = route
        self._attach_reduced_bar(fresh)
        return fresh

    def _attach_reduced_bar(self, tab):
        G = self.Gtk
        bar = G.Box(spacing=8)
        bar.get_style_context().add_class('asset-choice')
        bar.pack_start(G.Label(label='轻量标签 · 已暂停外部样式、图像、字体和媒体', xalign=0, ellipsize=3),
                       True, True, 0)
        tab.reduced_bar = bar
        bar.restore = self._button('恢复加载', lambda *_: self._restore_assets(tab, bar),
                                   '恢复此标签后续资源加载。不会自动刷新当前网页。')
        bar.pack_end(bar.restore, False, False, 0)
        tab.first_host.pack_start(bar, False, False, 0)
        bar.show_all()
        self._sync_home_light(tab)

    @staticmethod
    def _blank_light_tab(tab):
        return bool(tab.home and tab.view is None and tab.opening is None and not tab.failed
                    and not tab.lost_route and not tab.internal and not tab.pending_url)

    def _sync_home_light(self, tab):
        choice = getattr(tab, 'home_light', None)
        if choice is None or tab not in self.tabs:
            return
        visible = (self.private and self.route in ('tor', 'nym') and self._blank_light_tab(tab)
                   and tab.reduced is None)
        choice.set_visible(visible)
        choice.set_sensitive(visible and self.context is not None and self._ready())
        with choice.handler_block(tab.home_light_signal):
            choice.set_active(bool(tab.reduced or tab.home_light_pending))
        choice.set_label('正在准备轻量加载…' if tab.home_light_pending else '轻量加载（暂缓图片与样式）')

    def _choose_home_light(self, choice, tab):
        if (self.destroying or self.revoking or tab not in self.tabs or tab is not self.current()
                or not self.private or self.route not in ('tor', 'nym') or not self._blank_light_tab(tab)
                or tab.reduced is not None):
            self._sync_home_light(tab)
            return
        if not choice.get_active():
            tab.home_light_pending = None
            self._sync_home_light(tab)
            return
        if not self._available():
            self._notice('连接就绪后可选择本标签的轻量加载。', tab)
            self._sync_home_light(tab)
            return
        store = self._asset_store()
        tab.home_light_pending = (self.context, self.route, store, time.monotonic())
        # Poll this existing compiler, without replacing its single callback
        # used by the separate New Light Tab menu action.
        store.prepare(self.W, self.GLib)
        self._finish_home_light(tab)
        self._sync_home_light(tab)

    def _finish_home_light(self, tab):
        offer = getattr(tab, 'home_light_pending', None)
        if offer is None:
            return
        context, route, store, began = offer
        valid = (not self.destroying and not self.revoking and tab in self.tabs
                 and self.current() is tab and self.private and route in ('tor', 'nym')
                 and self.route == route and self.context is context and self.asset_rules is store and self._ready()
                 and self._blank_light_tab(tab) and time.monotonic() - began <= 5)
        rule = self.asset_rules.rule if self.asset_rules is not None else None
        if not valid or rule is not None or self.asset_rules is None or not self.asset_rules.working:
            tab.home_light_pending = None
            if valid and rule is not None:
                focused = (tab.home_light is not None and getattr(self, 'window', None) is not None
                           and self.window.get_focus() is tab.home_light)
                tab.reduced, tab.reduced_route = rule, route
                self._attach_reduced_bar(tab)
                if focused and tab.home_field is not None and self.current() is tab:
                    tab.home_field.grab_focus()
            elif tab in self.tabs and tab is self.current():
                self._notice('未应用轻量加载，未提交内容。需要时请重新选择。', tab)
            self._sync_home_light(tab)

    def _restore_assets(self, tab, bar):
        if (self.destroying or tab not in self.tabs or tab is not self.current()
                or tab.reduced_bar is not bar or not tab.reduced):
            return
        # This is an appearance preference only. Do not reload a page or
        # resubmit an operation, even if its last main frame happened to be GET.
        for view in (tab.view, tab.opening.previous if tab.opening else None):
            if view is not None:
                view.get_user_content_manager().remove_filter(tab.reduced)
        tab.reduced = tab.reduced_bar = None
        tab.reduced_route = ''
        focused = (getattr(self, 'window', None) is not None and self.window.get_focus() is bar.restore)
        bar.destroy()
        self._sync_home_light(tab)
        if focused and tab.home and tab.home_field is not None:
            tab.home_field.grab_focus()
        self._notice('已恢复后续资源加载。需要重读此页时请手动刷新。', tab)

    def _view(self, tab, related=None):
        if getattr(tab, 'home_light_pending', None) is not None:
            raise RuntimeError('轻量加载尚未准备，未发出请求')
        if tab.view is not None:
            return tab.view
        self._clear_load_trace(tab)
        if not self._available():
            self._error(tab, '当前模式尚未就绪。请等待连接，或使用重新连接。', retry=False)
            return None
        W = self.W
        if tab.reduced is not None:
            if (not self.private or self.route not in ('tor', 'nym')
                    or tab.reduced_route != self.route or related is not None):
                raise RuntimeError('轻量标签的路线已改变，未发出请求')
            from ui.reduced import new_reduced_view
            view = new_reduced_view(W, self.context, tab.reduced)
        else:
            view = W.WebView.new_with_related_view(related) if related is not None else W.WebView.new_with_context(self.context)
        if view.get_context() != self.context:
            view.destroy()
            raise RuntimeError('页面上下文不匹配，已阻止加载')
        settings = view.get_settings()
        for name in ('enable-webrtc', 'enable-media-stream', 'javascript-can-access-clipboard',
                     'allow-file-access-from-file-urls', 'allow-universal-access-from-file-urls',
                     'enable-dns-prefetching'):
            prop = settings.find_property(name)
            if prop is not None:
                settings.set_property(name, False)
            elif name == 'enable-webrtc':
                view.destroy()
                raise RuntimeError('此 WebKit 缺少必需的 WebRTC 禁用能力')
        if settings.get_property('enable-webrtc'):
            view.destroy()
            raise RuntimeError('此 WebKit 未能关闭 WebRTC，已阻止加载')
        settings.set_property('javascript-can-open-windows-automatically', False)
        view.connect('decide-policy', self._policy, tab)
        view.connect('create', self._create_popup, tab)
        view.connect('close', lambda sender: self.close_tab(tab) if sender is tab.view and tab.opening is None else None)
        view.connect('script-dialog', self._script_dialog, tab)
        if self.private:
            self._forget_page_transfers(tab)
            view.connect('load-changed', self._observe_page_load, tab)
            view.connect('resource-load-started', self._observe_resource, tab)
        view.connect('load-changed', self._load_changed, tab)
        view.connect('load-failed', self._load_failed, tab)
        view.connect('load-failed-with-tls-errors', self._tls_failed, tab)
        view.connect('permission-request', self._permission)
        view.connect('notify::title', lambda sender, *_: self._title(tab) if sender is tab.view else None)
        view.connect('notify::uri', lambda sender, *_: self._uri(tab) if sender is tab.view else None)
        view.connect('notify::is-loading', lambda *_: self._sync() if self.current() is tab else None)
        view.connect('web-process-terminated', self._process_terminated, tab)
        tab.view = view
        tab.stack.add_named(view, 'opening' if tab.opening else 'web')
        view.show()
        return view

    def _home_page(self, tab):
        """A local new tab. No remote suggestions, favicons or cross-profile reads."""
        G = self.Gtk
        outer = G.Box(orientation=G.Orientation.VERTICAL)
        outer.get_style_context().add_class('new-tab')
        content = G.Box(orientation=G.Orientation.VERTICAL)
        content.set_valign(G.Align.CENTER)
        content.set_halign(G.Align.CENTER)
        width, height = self.window.get_default_size()
        compact = height < 580
        content.set_margin_bottom(12 if compact else 42)
        if compact:
            content.get_style_context().add_class('compact-home')
        outer.pack_start(content, True, True, 0)
        brand = G.Label(label='YNX')
        brand.get_style_context().add_class('brand')
        content.pack_start(brand, False, False, 0)

        row = G.Box(spacing=6)
        row.get_style_context().add_class('home-box')
        row.set_size_request(min(584, width - 72), -1)
        row.set_margin_top(12 if compact else 20)
        row.set_margin_bottom(12 if compact else 18)
        row.pack_start(self._chrome_image('search', 19, 'muted'), False, False, 0)
        field = G.Entry()
        field.set_width_chars(15)
        field.set_placeholder_text('搜索或输入网址')
        field.get_accessible().set_name('在新标签页搜索或输入网址')
        field.get_style_context().add_class('home-search')
        field.connect('activate', self._submit, tab)
        self._focus_ring(field, row)
        tab.home_field = field
        row.pack_start(field, True, True, 0)
        engine = self._button('搜索', self._engine_menu, '选择搜索引擎 Ctrl+K')
        engine.get_style_context().add_class('engine-button')
        engine.set_image(self._chrome_image('chevron-down', 13, 'muted'))
        engine.set_image_position(G.PositionType.RIGHT)
        engine.set_always_show_image(True)
        tab.home_engine = engine
        row.pack_start(engine, False, False, 0)
        submit = G.Button()
        submit.set_relief(G.ReliefStyle.NONE)
        submit.set_valign(G.Align.CENTER)
        submit.set_tooltip_text('打开网址或搜索')
        submit.get_accessible().set_name('打开网址或搜索')
        submit.add(self._chrome_image('arrow-right', 20, 'white'))
        submit.get_style_context().add_class('home-submit')
        submit.connect('clicked', lambda *_: self._submit(field, tab))
        row.pack_start(submit, False, False, 0)
        content.pack_start(row, False, False, 0)
        if self.private and self.route in ('tor', 'nym'):
            choice = G.CheckButton(label='轻量加载（暂缓图片与样式）')
            choice.set_halign(G.Align.CENTER)
            choice.set_margin_bottom(8)
            choice.set_no_show_all(True)
            choice.set_tooltip_text('仅此标签：暂缓外部样式、图像、字体和媒体，网页可能不完整。不会自动提交；可恢复完整加载。')
            tab.home_light = choice
            tab.home_light_signal = choice.connect('toggled', lambda widget: self._choose_home_light(widget, tab))
            content.pack_start(choice, False, False, 0)

        if self.private:
            actions = [('连接详情', 'network', 'blue', self._show_connection),
                       ('搜索引擎', 'search', 'violet', self._engine_menu),
                       ('下载', 'download', 'teal', self._toggle_downloads),
                       ('快捷键', 'keyboard', 'slate', self._show_shortcuts)]
        else:
            actions = [('书签', 'bookmark', 'blue', lambda *_: self._show_library('bookmarks')),
                       ('历史记录', 'history', 'violet', lambda *_: self._show_library('history')),
                       ('下载', 'download', 'teal', self._toggle_downloads),
                       ('浏览设置', 'sliders-horizontal', 'slate', self._menu)]
        shortcuts = G.Box(spacing=12)
        shortcuts.set_halign(G.Align.CENTER)
        shortcuts.set_homogeneous(True)
        keys = {'连接详情': 'Ctrl+Shift+I', '搜索引擎': 'Ctrl+K', '下载': 'Ctrl+J'}
        for name, icon, tone, callback in actions:
            button = G.Button()
            button.set_relief(G.ReliefStyle.NONE)
            button.get_style_context().add_class('jump-button')
            body = G.Box(orientation=G.Orientation.VERTICAL, spacing=6)
            tile = G.Box()
            tile.set_halign(G.Align.CENTER)
            tile.get_style_context().add_class('jump-icon')
            tile.get_style_context().add_class(tone)
            image = self._chrome_image(icon, 21, tone)
            image.set_halign(G.Align.CENTER)
            tile.pack_start(image, True, True, 0)
            text = G.Label(label=name)
            text.get_style_context().add_class('jump-caption')
            body.pack_start(tile, False, False, 0)
            body.pack_start(text, False, False, 0)
            button.add(body)
            button.get_accessible().set_name(name)
            if name in keys:
                button.set_tooltip_text(name + '  ' + keys[name])
                button.get_accessible().set_description(keys[name])
            button.connect('clicked', callback)
            shortcuts.pack_start(button, False, False, 0)
        content.pack_start(shortcuts, False, False, 0)
        if self.private:
            note = G.Label(label='此窗口不会写入普通浏览历史。已下载的文件会保留。')
            note.get_style_context().add_class('private-note')
            note.set_margin_top(10 if compact else 16)
            note.set_line_wrap(True)
            note.set_justify(G.Justification.CENTER)
            content.pack_start(note, False, False, 0)
        return outer


    def new_tab(self, related=None):
        if len(self.tabs) >= MAX_TABS:
            self._notice('标签数量已达上限，请先关闭部分标签')
            return None
        G = self.Gtk
        stack = G.Stack()
        label = G.Label(label='新标签页')
        label.set_ellipsize(3)
        label.set_single_line_mode(True)
        label.set_max_width_chars(self._tab_columns)
        label.set_width_chars(self._tab_columns)
        page = G.Overlay()
        tab = Tab(page, stack, label, request_methods={})
        # Allocate real space for inline loading controls, never over the page.
        tab.first_host = G.Box(orientation=G.Orientation.VERTICAL)
        tab.first_host.pack_end(stack, True, True, 0)
        page.add(tab.first_host)
        stack.add_named(self._home_page(tab), 'home')
        loading = G.Box(orientation=G.Orientation.VERTICAL, spacing=13)
        loading.set_halign(G.Align.CENTER)
        loading.set_valign(G.Align.CENTER)
        tab.spinner = G.Spinner()
        tab.spinner.set_size_request(24, 24)
        loading.pack_start(tab.spinner, False, False, 0)
        tab.loading_label = G.Label(label='正在打开网页…')
        tab.loading_label.get_style_context().add_class('muted')
        loading.pack_start(tab.loading_label, False, False, 0)
        stack.add_named(loading, 'loading')
        errorbox = G.Box(orientation=G.Orientation.VERTICAL, spacing=10)
        errorbox.set_border_width(20)
        errorbox.set_halign(G.Align.CENTER)
        errorbox.set_valign(G.Align.CENTER)
        headline = G.Label(label='暂时无法打开此页面')
        tab.error_headline = headline
        headline.get_style_context().add_class('error-title')
        if self.private:
            heading = G.Box(spacing=9)
            heading.set_halign(G.Align.CENTER)
            progress = G.Spinner()
            progress.set_no_show_all(True)
            progress.get_style_context().add_class('recovery-progress')
            heading.pack_start(progress, False, False, 0)
            heading.pack_start(headline, False, False, 0)
            errorbox.pack_start(heading, False, False, 0)
            phase = G.Label(wrap=True, max_width_chars=50, xalign=0.5)
            phase.set_no_show_all(True)
            phase.set_line_wrap_mode(2)
            phase.set_justify(G.Justification.CENTER)
            phase.get_style_context().add_class('recovery-phase')
            phase.get_accessible().set_description('当前连接阶段或中断原因')
            errorbox.pack_start(phase, False, False, 0)
        else:
            errorbox.pack_start(headline, False, False, 0)
        tab.error_label = G.Label(wrap=True, max_width_chars=54)
        tab.error_label.set_line_wrap_mode(2)
        tab.error_label.set_justify(G.Justification.CENTER)
        tab.error_label.get_style_context().add_class('error-detail')
        errorbox.pack_start(tab.error_label, False, False, 0)
        actions = G.Box(spacing=10)
        actions.set_halign(G.Align.CENTER)
        actions.set_margin_top(8)
        errorbox.pack_start(actions, False, False, 0)
        tab.edit_draft_button = self._button(
            '编辑地址', lambda *_: self.focus_route_draft(tab),
            '选中此标签的未发送地址 Ctrl+L；不会提交或重新连接')
        tab.edit_draft_button.set_no_show_all(True)
        tab.edit_draft_button.get_style_context().add_class('retry')
        actions.pack_start(tab.edit_draft_button, False, False, 0)
        tab.retry_button = self._button('重试', lambda *_: self.retry(tab))
        # GTK's recursive show_all must never resurrect a disabled action.
        tab.retry_button.set_no_show_all(True)
        tab.retry_button.get_style_context().add_class('retry')
        tab.retry_button.set_halign(G.Align.CENTER)
        actions.pack_start(tab.retry_button, False, False, 0)
        # Reconnecting the route and retrying the page are distinct gestures.
        # Do not repurpose the page's Retry button while the route is down.
        tab.reconnect = self._button('重新连接', lambda *_: self._reconnect_from_error(tab))
        tab.reconnect.set_no_show_all(True)
        tab.reconnect.set_sensitive(False)
        tab.reconnect.get_style_context().add_class('retry')
        tab.reconnect.set_halign(G.Align.CENTER)
        actions.pack_start(tab.reconnect, False, False, 0)
        if self.private:
            cancel = self._button('取消连接', lambda *_: self._cancel_from_error(tab),
                                  '停止此窗口正在进行的连接')
            cancel.set_no_show_all(True)
            cancel.set_sensitive(False)
            cancel.get_style_context().add_class('error-back')
            actions.pack_start(cancel, False, False, 0)
            disclosure = G.Expander(label='连接详情')
            disclosure.set_halign(G.Align.CENTER)
            disclosure.set_no_show_all(True)
            disclosure.get_style_context().add_class('recovery-detail')
            reason = G.Label(wrap=True, max_width_chars=46, xalign=0.5)
            reason.set_line_wrap_mode(2)
            reason.set_justify(G.Justification.CENTER)
            reason.get_style_context().add_class('muted')
            reason.set_margin_top(4)
            reason.set_no_show_all(True)
            disclosure.add(reason)
            disclosure.connect('notify::expanded',
                               lambda expander, *_: reason.set_visible(expander.get_expanded()))
            errorbox.pack_start(disclosure, False, False, 0)
            tab.recovery = RouteFeedback(phase, progress, cancel, disclosure=disclosure, reason=reason)
        tab.error_return = self._button('返回上一页', lambda *_: self._leave_error(tab))
        tab.error_return.set_halign(G.Align.CENTER)
        tab.error_return.get_style_context().add_class('error-back')
        actions.pack_start(tab.error_return, False, False, 0)
        if not self.private:
            # Show the window's current bounded observation on demand, not
            # raw errors, nor a copy pinned to an unrelated navigation.
            check = self._button('查看连接详情', self._show_connection,
                                 '查看本窗口近期的连接问题 Ctrl+Shift+I')
            check.set_halign(G.Align.CENTER)
            check.set_no_show_all(True)
            check.get_style_context().add_class('connection-help')
            tab.error_connection = check
            errorbox.pack_start(check, False, False, 0)
        stack.add_named(errorbox, 'error')
        header = G.Box(spacing=0)
        header.get_style_context().add_class('tab-pill')
        toggle = G.ToggleButton()
        toggle.set_relief(G.ReliefStyle.NONE)
        toggle.get_style_context().add_class('tab-title')
        caption = G.Box(spacing=5)
        caption.pack_start(self._chrome_image('globe', 15, 'blue'), False, False, 0)
        label.set_xalign(0)
        caption.pack_start(label, True, True, 0)
        toggle.add(caption)
        tab.select_signal = toggle.connect('clicked', lambda *_: self._select_tab(tab))
        header.pack_start(toggle, True, True, 0)
        close = self._icon_button('window-close-symbolic', lambda *_: self.close_tab(tab),
                                  '关闭标签 Ctrl+W', small=True)
        close.set_valign(G.Align.CENTER)
        header.pack_start(close, False, False, 0)
        tab.header, tab.toggle = header, toggle
        self.tabs.append(tab)
        self.notebook.append_page(page, None)
        self.tab_strip.pack_start(header, False, True, 0)
        header.show_all()
        page.show_all()
        if not self.restoring:
            self.notebook.set_current_page(len(self.tabs) - 1)
        if related is not None:
            self._view(tab, related)
            tab.home = False
            tab.message = '正在打开网页…'
            _empty_caption(tab, tab.message)
            stack.set_visible_child_name('loading')
            tab.spinner.start()
        else:
            stack.set_visible_child_name('home')
            if not self.private and not self.restoring:
                self.GLib.idle_add(self._warm_standard_view)
        if not self.restoring:
            self._sync()
            self._tabs_changed()
            if related is None and self.current() is tab and not self._tab_picker():
                self._focus_address()
        return tab

    def _select_tab(self, tab):
        if tab in self.tabs:
            self.notebook.set_current_page(self.tabs.index(tab))
            self._sync()

    @staticmethod
    def _title_columns(width):
        # Leave room for two complete tabs next to the route actions at 640.
        return 8 if width < 710 else 12 if width < 800 else 16

    def _tab_window_configured(self, window, event):
        # The default size is a startup hint, not the WM's actual size. Use
        # discrete widths on window changes, never a size-allocate feedback
        # loop. A title change alone must not move the close buttons.
        columns = self._title_columns(event.width)
        if not self.destroying and columns != self._tab_columns:
            self._tab_columns = columns
            for tab in self.tabs:
                tab.label.set_max_width_chars(columns)
                tab.label.set_width_chars(columns)
        return False

    def _tab_range_changed(self, adjustment):
        if self.destroying or self._reveal_queued:
            return
        self._reveal_queued = True

        def reveal_current():
            self._reveal_queued = False
            if not self.destroying:
                self._reveal_tab(self.current())
            return False

        self.GLib.idle_add(reveal_current)

    def _reveal_tab(self, tab):
        # A queued GTK idle can outlive a closed tab, a second switch or
        # the entire window. Never query an adjustment on a destroyed range.
        if (self.destroying or tab not in self.tabs or tab is not self.current()
                or tab.header is None or tab.header.get_parent() is not self.tab_strip):
            return False
        allocation = tab.header.get_allocation()
        adjustment = self.tab_scroll.get_hadjustment()
        if adjustment is None or allocation.width <= 1 or adjustment.get_page_size() <= 1:
            return False
        left, right = allocation.x, allocation.x + allocation.width
        current, width = adjustment.get_value(), adjustment.get_page_size()
        if left < current:
            adjustment.set_value(left)
        elif right > current + width:
            adjustment.set_value(max(0, right - width))
        return False

    def _notice(self, message, tab=None):
        self.notice_tab = tab or self.current()
        self.notice_message = message
        self.notice_until = time.monotonic() + 6
        if self.current() is self.notice_tab:
            self.status.set_text(message)
            self.status.set_tooltip_text(message)
            self.status.show()

    @staticmethod
    def _mapped_feedback(widget):
        # Visibility alone is insufficient: a hidden tab's child can be visible
        # but unmapped. Unknown widget state keeps the fallback status text.
        mapped = getattr(widget, 'get_mapped', None)
        try:
            return callable(mapped) and mapped() is True
        except (RuntimeError, TypeError):
            return False

    def _page_feedback_visible(self, tab):
        opening = tab.opening
        presentation = opening.presentation if opening is not None else None
        if (presentation is not None and not presentation.retired
                and presentation.message is not None and self._mapped_feedback(presentation.hint)):
            return True
        hint = tab.link_hint
        return bool(hint is not None and not hint.collapsed and self._mapped_feedback(hint.row))

    def _pending_first_input(self, tab):
        return (tab.home and tab.unsent_submission and tab.editing and bool(tab.draft.strip())
                and self.private and self.route in ('tor', 'nym') and not tab.lost_route
                and not tab.failed and not tab.pending_url and not tab.opening and not tab.view
                and not self.destroying and not self.revoking and tab is self.current())

    def _can_send_first_input(self, tab):
        return (self._pending_first_input(tab) and self.context is not None
                and tab.home_light_pending is None and self.address.get_text() == tab.draft
                and self._ready())

    def _clear_draft_action(self):
        action = getattr(self, '_draft_action', None)
        if action:
            self._draft_action = None
            action[0].destroy()

    def _sync_draft_action(self, tab):
        # Only the visible editor can submit. A readiness change must never
        # retain an executable navigation or resubmit a previous attempt.
        if getattr(self, '_draft_box', None) is None:
            return
        if not self._can_send_first_input(tab):
            self._clear_draft_action()
            return
        if (getattr(self, 'notice_tab', None) is tab
                and self.notice_message == '未发送请求。连接就绪后，请再按回车。'):
            self.notice_until = 0
        engine = tab.temporary_engine or self.search.default()
        current = getattr(self, '_draft_action', None)
        if current and current[1] is tab and current[2] is self.context and current[3] == engine:
            return
        self._clear_draft_action()

        def go(widget):
            action = self._draft_action
            if (not action or action[0] is not widget or action[1] is not tab
                    or action[2] is not self.context or not self._can_send_first_input(tab)
                    or getattr(self, '_picker', None) is not None
                    or (tab.temporary_engine or self.search.default()) != action[3]):
                return
            self._clear_draft_action()
            self._submit(self.address, tab)

        button = self._button('前往', go, '用当前线路提交地址栏中的内容')
        button.get_style_context().add_class('draft-go')
        button.get_accessible().set_name('前往，提交地址栏中的内容')
        self._draft_action = (button, tab, self.context, engine)
        self._draft_box.pack_end(button, False, False, 0)
        button.show()

    def _page_status(self, tab):
        if tab.home:
            if self._pending_first_input(tab):
                if self._can_send_first_input(tab):
                    return f'{route_name(self.route)} 已连接。地址栏内容未发送，按回车或点「前往」。'
                return '地址栏内容未发送。线路就绪后请再次提交。'
            return ''
        if tab.failed:
            return '此网页 · ' + friendly_error(tab.message, route=self.route)
        if self._page_feedback_visible(tab):
            return ''
        if tab.opening and tab.opening.presentation and tab.opening.presentation.committed:
            return ('正在等待新页面显示；上一页不可操作。' if tab.opening.previous is not None else '正在等待页面内容显示。') + '可停止或手动显示新页。'
        wait = tab.private_wait
        if wait and (wait.warned or wait.opening is None) and tab.opening is wait.opening and tab.view is wait.view:
            return self._private_wait_message(wait)
        if tab.link_hint is not None and tab.link_hint.manual:
            # A title, a status code or FINISHED alone cannot confirm paint.
            if self._mapped_feedback(tab.link_hint.row) and not tab.link_hint.collapsed:
                return ''
            return '已停止加载，未自动重试' if tab.stopped else '尚未确认网页内容显示'
        # WebKit can keep is-loading true as a cancelled subresource winds down.
        # Only a real new navigation can reset the tab's stopped state.
        if tab.stopped:
            return '已停止加载'
        view = tab.view
        transfers = tab.transfers
        # A partially rendered page may remain readable after a main-resource
        # failure. Do not show the committed response code as the final state.
        # Never initiate a load, discard the page or infer an outage here.
        if (view and transfers is not None and transfers.main_failed and not transfers.terminal
                and transfers.main_known and transfers.committed_at is not None
                and not tab.internal and not tab.opening and not tab.pending_url and tab.committed
                and tab.navigation_ticket is not None and tab.navigation_ticket is tab.started_ticket
                and self.current() is tab and tab.url and view.get_uri() == tab.url == tab.committed_response_url):
            text = transfers.summary() + '，内容可能不完整'
            if view.is_loading() and self._can_offer_stop():
                text += ' · Esc 停止'
            return text
        if view and (tab.opening or view.is_loading()):
            uri = tab.pending_url or view.get_uri() or ''
            host = urlsplit(uri).hostname if web_address(uri) else None
            if (self.current() is tab and not tab.internal and tab.committed and not tab.pending_url
                    and tab.navigation_ticket is not None and tab.navigation_ticket is tab.started_ticket
                    and uri == tab.url == tab.committed_response_url
                    and 100 <= tab.committed_status <= 599 and transfers is not None
                    and not transfers.terminal and not transfers.partial and transfers.main_known
                    and transfers.main_ended and not transfers.main_failed and transfers.committed_at is not None
                    and transfers.total > transfers.ended):
                # Receiving the main document is not proof of paint or of
                # route health. Show only this navigation's observed counters.
                text = 'HTTP ' + str(tab.committed_status) + ' · ' + transfers.summary()
                if transfers.errors:
                    text += f' · {transfers.errors} 项失败或取消'
                text += f' · {display_seconds(time.monotonic(), transfers.began)} 秒'
                if self._can_offer_stop():
                    text += ' · Esc 停止'
                return (host + ' · ' if host else '') + text
            return '网页正在加载' + (' · ' + host if host else '') + '…'
        if tab.internal:
            return '本地搜索'
        if not tab.committed or view is None or not web_address(tab.url):
            return ''
        actual = view.get_uri() or ''
        if actual != tab.url:
            return ''
        transport = 'HTTPS' if tab.url.startswith('https:') else 'HTTP · 未加密'
        host = urlsplit(tab.url).hostname or ''
        same_document = tab.committed_response_url.split('#', 1)[0] == tab.url.split('#', 1)[0]
        code = ' · HTTP ' + str(tab.committed_status) if same_document and tab.committed_status else ''
        return transport + ' · ' + host + code

    def _can_offer_stop(self):
        return (not self.destroying and not self.revoking and self.context is not None
                and self._ready() and getattr(self, '_picker', None) is None
                and not getattr(self, 'dialogs', None))

    def _sync_status(self):
        tab = self.current()
        if not tab:
            text = ''
        elif getattr(self, 'notice_tab', None) is tab and time.monotonic() < getattr(self, 'notice_until', 0):
            text = self.notice_message
            if (tab.failed and not tab.home and tab.error_label is not None
                    and text in (tab.message, friendly_error(tab.message, route=self.route))):
                text = ''
        elif tab.failed and not tab.home and tab.error_label is not None:
            # The inline page already owns this error. Keep the status line
            # available for distinct notices (e.g. a download failure).
            text = ''
        else:
            text = self._page_status(tab)
        self.status.set_text(text)
        self.status.set_tooltip_text(text or None)
        self.status.set_visible(bool(text))

    def current(self):
        index = self.notebook.get_current_page()
        return self.tabs[index] if 0 <= index < len(self.tabs) else None

    def _resume_selected(self, tab):
        # Switches can queue multiple idle callbacks. Re-check current selection,
        # the restored origin and the active context before consuming it once.
        if (self.destroying or self.revoking or self.restoring or self.private
                or self.route != 'standard' or self.context is None
                or tab is None or tab not in self.tabs or self.current() is not tab
                or not tab.restore_target or tab.lost_route):
            return False
        url = tab.restore_target
        if (tab.home or tab.internal or tab.pending_url or tab.committed
                or tab.failed or tab.stopped or tab.view is not None or tab.url != url):
            tab.restore_target = ''
            return False
        if tab.editing:
            # A new draft wins a race with a scheduled restore. Keep the
            # original saved GET on disk until the new navigation commits.
            tab.restore_target = ''
            tab.home = True
            tab.stack.set_visible_child_name('home')
            self._tabs_changed()
            self._sync()
            return False
        if tab.safe_restore is not True or not web_address(url) or not self.search.allows(url):
            tab.restore_target = ''
            tab.safe_restore = False
            self._error(tab, '无法自动恢复此地址，请检查后手动打开。', retry=False)
            return False
        if not self._available():
            return False
        tab.restore_target = ''
        self._load(tab, url)
        return False

    def _resume_private_paint(self, tab, view, opening, presentation, generation):
        # switch-page precedes the change of current child. Only the same
        # committed document, now selected on a live route, may resume.
        if (not self._presentation_current(tab, view, opening, presentation, generation)
                or not presentation.committed or self.current() is not tab or not self._available()):
            return False
        now = time.monotonic()
        presentation.next_check = 0
        presentation.fast_poll_until = max(presentation.fast_poll_until, now + .35)
        self._request_private_paint(tab, view, opening, now)
        return False

    def _switch(self, notebook, page, index):
        if getattr(self, 'restoring', False) or self.destroying:
            return
        if getattr(getattr(self, '_picker', None), 'onion_offer', False):
            self._close_picker()
        # A notebook switch unmaps this page; it does not end its navigation.
        # Discard an outstanding frame probe, not the tab's own static cover.
        for old in self.tabs:
            if old.page is not page and old.prior is not None:
                prior = old.prior
                if prior.polling:
                    prior.revision += 1
                    prior.polling = False
                if prior.finished_at:
                    prior.finished_hidden = True
        # Clear the previous tab's transport/status synchronously, before any paint.
        self.status.set_text('')
        if 0 <= index < len(self.tabs):
            self.GLib.idle_add(self._reveal_tab, self.tabs[index])
            selected = self.tabs[index]
            opening = selected.opening
            if opening is not None and opening.presentation is not None and opening.presentation.committed:
                self.GLib.idle_add(self._resume_private_paint, selected, selected.view, opening,
                                   opening.presentation, opening.presentation.generation)
            if self.tabs[index].restore_target:
                self.GLib.idle_add(self._resume_selected, self.tabs[index])
        self.GLib.idle_add(self._sync)
        self._tabs_changed()
        self._persist()

    def _draft_changed(self, entry):
        tab = self.current()
        if tab and not self.syncing:
            if tab.home and tab.unsent_submission:
                tab.unsent_submission = False
                self._clear_draft_action()
            tab.stopped_address_draft = False  # A real edit is now the user's draft.
            tab.draft = entry.get_text()
            tab.editing = True
            self._refresh_route_input(tab)

    @staticmethod
    def _set_engine_caption(button, engine):
        button.set_label(engine)
        # Limit only the painted label. Preserve the engine name in the menu,
        # accessible description and full button label, including custom names.
        if not hasattr(button, 'get_child'):
            return
        def constrain(child):
            if hasattr(child, 'set_max_width_chars') and hasattr(child, 'set_ellipsize'):
                child.set_max_width_chars(24)
                child.set_ellipsize(3)
            elif hasattr(child, 'get_children'):
                for item in child.get_children():
                    constrain(item)
        constrain(button.get_child())

    def _sync(self):
        tab = self.current()
        if not tab:
            return False
        self._sync_route_line(tab)
        self.syncing = True
        value = tab.draft if tab.editing else '' if tab.home else tab.pending_url or tab.url
        if self.address.get_text() != value:
            self.address.set_text(value)
        self.syncing = False
        view = tab.view
        self.back.set_sensitive(bool(view and (tab.home or tab.failed or tab.private_wait is not None or view.can_go_back())))
        self.forward.set_sensitive(bool(view and not tab.home and view.can_go_forward()))
        loading = bool(view and not tab.home and not tab.stopped
                       and (tab.opening or tab.private_wait is not None or view.is_loading()))
        icon = 'process-stop-symbolic' if loading else 'view-refresh-symbolic'
        if getattr(self, 'reload_icon', None) != icon:
            self.reload.set_image(self._navigation_image(icon))
            self.reload_icon = icon
            action_name = '停止加载 Esc' if loading else '刷新 Ctrl+R'
            self.reload.set_tooltip_text(action_name)
            if hasattr(self.reload, 'get_accessible'):
                self.reload.get_accessible().set_name(action_name)
        # Editing a draft is local. The submission path checks _available()
        # before even resolving the input and never queues text for reconnection.
        editable = not (self.destroying or self.revoking)
        self.address.set_sensitive(editable)
        selector = getattr(self, 'tab_selector', None)
        if selector is not None and selector.get_label() != str(len(self.tabs)):
            selector.set_label(str(len(self.tabs)))
        engine = self.search.engines().get(tab.temporary_engine or self.search.default(), '搜索')
        if getattr(self, 'engine_label', None) != engine:
            self._set_engine_caption(self.engine, engine)
            self.engine_label = engine
        hint = ('仅本次 · ' if tab.temporary_engine else '默认 · ') + engine + '  Ctrl+K'
        if hasattr(self.engine, 'get_accessible'):
            if getattr(self, '_engine_hint', None) != hint:
                self._engine_hint = hint
                self.engine.get_accessible().set_name('选择搜索引擎，' + hint)
                self.engine.set_tooltip_text(hint)
            style = self.engine.get_style_context()
            (style.add_class if tab.temporary_engine else style.remove_class)('temporary')
        if tab.home_field is not None:
            tab.home_field.set_sensitive(editable)
            if getattr(tab, 'home_engine', None) is not None:
                if tab.home_engine.get_label() != engine:
                    self._set_engine_caption(tab.home_engine, engine)
                if tab.home_engine.get_tooltip_text() != hint:
                    tab.home_engine.set_tooltip_text(hint)
                    tab.home_engine.get_accessible().set_name('选择搜索引擎，' + hint)
                    style = tab.home_engine.get_style_context()
                    (style.add_class if tab.temporary_engine else style.remove_class)('temporary')
        if getattr(self, 'star_button', None) is not None:
            self.star_button.set_sensitive(tab.committed and not tab.home and not tab.failed and web_address(tab.url))
            saved = tab.committed and not tab.home and any(
                isinstance(row, dict) and row.get('url') == tab.url for row in self.store.data['bookmarks'])
            if getattr(self, '_starred', None) != saved:
                self._starred = saved
                self.star_button.set_image(self._chrome_image('star', 16, 'blue') if saved else self._navigation_image('starred-symbolic'))
                hint = '移除书签 Ctrl+D' if saved else '添加书签 Ctrl+D'
                self.star_button.get_accessible().set_name(hint)
                self.star_button.set_tooltip_text(hint)
        for item in self.tabs:
            if item.toggle is not None:
                # GtkToggleButton.set_active() emits 'clicked' too. A
                # programmatic deselection must not switch back to the old tab.
                if item.toggle.get_active() != (item is tab):
                    with item.toggle.handler_block(item.select_signal):
                        item.toggle.set_active(item is tab)
                style = item.header.get_style_context()
                if item is tab:
                    style.add_class('selected')
                else:
                    style.remove_class('selected')
        self._sync_home_light(tab)
        self._sync_draft_action(tab)
        self._sync_status()
        return False

    def _submit(self, entry, tab=None):
        # Only an explicit action on one of the two native editors can show
        # the choice. Page links, redirects and restored records cannot.
        tab = tab or self.current()
        if self.destroying or tab is None or tab is not self.current():
            return
        if entry is not self.address and (entry is not tab.home_field or not tab.home):
            return
        text = entry.get_text()
        if self.route in ('standard', 'nym'):
            from search.engines import is_onion_address
            if is_onion_address(text):
                self._offer_tor_window(tab, entry)
                return
        self.submit(text, tab)

    def _offer_tor_window(self, tab, entry):
        # Do not capture the input in the prompt or give it to the launcher.
        # This operation asks only for the existing, independent Tor seat.
        picker, root = self._open_picker(self.mode, '此地址需要 Tor', 300)
        picker.onion_offer = True
        root.get_style_context().add_class('route-panel')
        title = self.Gtk.Label(label='此地址需要 Tor', xalign=0)
        title.get_style_context().add_class('route-heading')
        root.pack_start(title, False, False, 0)
        body = self.Gtk.Label(label='地址未发送。当前窗口的网络不会改变。请在 Tor 连接后重新输入地址。', xalign=0)
        body.set_line_wrap(True)
        body.set_width_chars(1)
        body.set_line_wrap_mode(2)
        body.get_style_context().add_class('route-note')
        root.pack_start(body, False, False, 0)
        buttons = self.Gtk.Box(spacing=8)
        root.pack_start(buttons, False, False, 0)
        ticket = tab.navigation_ticket
        def dismiss(*_):
            if self._picker is picker:
                self._close_picker()
        def choose(*_):
            if self._picker is not picker:
                return
            dismiss()
            if (self.destroying or self.revoking or self.current() is not tab or tab not in self.tabs
                    or self.route not in ('standard', 'nym') or tab.navigation_ticket is not ticket
                    or (entry is not self.address and (not tab.home or entry is not tab.home_field))):
                return
            try:
                self.controller.launch('tor')
            except Exception:
                self._notice('暂时无法打开 Tor 窗口。请在网络菜单中重试。')
        stay = self._button('取消', dismiss)
        launch = self._button('打开 Tor 窗口', choose)
        stay.get_style_context().add_class('route-done')
        launch.get_style_context().add_class('route-retry')
        buttons.pack_start(stay, False, False, 0)
        buttons.pack_end(launch, False, False, 0)
        changed = entry.connect('changed', dismiss)
        picker.connect('destroy', lambda *_: entry.disconnect(changed) if entry.handler_is_connected(changed) else None)
        picker.show_all()
        if self._picker is picker:
            stay.grab_focus()

    def submit(self, text, tab=None, engine_id=None):
        tab = tab or self.current()
        if tab is not None and getattr(tab, 'home_light_pending', None) is not None:
            self._finish_home_light(tab)
            if tab.home_light_pending is not None or tab.reduced is None:
                tab.draft, tab.editing = text, True
                self._notice('轻量加载正在准备，内容尚未提交。就绪后请再按回车。', tab)
                return
        # An explicit Enter can beat the first post-paint idle. A private
        # controller may already have completed its authenticated handshake
        # even though this window has no WebKit context yet. Only consume
        # that Enter, never an earlier draft or a suspended navigation.
        first_private = (tab and self.route in ('nym', 'tor') and self.private
                         and self.context is None and tab.home and tab.view is None
                         and not self.destroying and not self.revoking
                         and tab is self.current() and not any(t.lost_route for t in self.tabs))
        if first_private and self._ready() and self.context is None:
            try:
                self._make_context()
            except Exception:
                tab.draft, tab.editing, tab.unsent_submission = text, True, True
                self._refresh_route_input(tab)
                self._notice('未发送请求。未能准备私密浏览环境，请稍后再按回车。', tab)
                return
            if tab is not self.current() or tab.lost_route:
                return
        if (tab and self.route == 'standard' and not self.private
                and self.context is None and not self.destroying and not self.revoking
                and self._ready()):
            # Enter can beat the first idle. An explicit navigation wins over
            # a dormant restore, without auto-submitting any future draft.
            try:
                self._make_context()
            except Exception as error:
                self._notice('无法创建浏览上下文：' + str(error))
                return
        if not tab or not self._available():
            if tab is not None:
                tab.draft, tab.editing, tab.unsent_submission = text, True, True
                self._refresh_route_input(tab)
            self._notice('未发送请求。连接就绪后，请再按回车。')
            return
        try:
            kind, value = self.search.resolve(text, engine_id or tab.temporary_engine)
            if kind in ('error', 'onion'):
                self._notice(value)
                return
            tab.stopped_address_draft = False
            if engine_id is None:
                tab.temporary_engine = None
            if kind == 'local':
                tab.unsent_submission = False
                tab.restore_target = ''
                self._release_first(tab)
                tab.first_retry = False
                self._discard_opening(tab)
                view = self._view(tab)
                if view is None:
                    return
                tab.internal = True
                tab.home = tab.failed = tab.stopped = False
                tab.safe_restore = False
                tab.url = tab.pending_url = tab.pending_method = ''
                tab.request_methods.clear()
                tab.committed_status, tab.committed_response_url = 0, ''
                tab.title = '本地搜索'
                self._tabs_changed()
                tab.stack.set_visible_child_name('web')
                view.load_html(value, 'about:blank')
            elif kind == 'url':
                # The user has now explicitly attempted this request. Do not
                # retain an old offline 'not sent' claim if its outcome fails.
                tab.unsent_submission = False
                self._load(tab, value)
            else:
                raise ValueError('搜索结果类型不受支持')
            tab.editing = False
            tab.unsent_submission = False
            self._sync()
            if tab.view and self.current() is tab and not self._tab_picker():
                tab.view.grab_focus()
        except Exception as error:
            self._notice('无法打开：' + str(error))

    def _drop_private_wait(self, tab, *, opening=None, view=None):
        wait = tab.private_wait
        if wait is not None and (opening is None or wait.opening is opening) and (view is None or wait.view is view):
            tab.private_wait = None

    def _start_private_wait(self, tab, view, opening):
        if not self.private or tab not in self.tabs or tab.view is not view or tab.opening is not opening or not opening.admitted:
            return
        wait = tab.private_wait
        if wait is None or wait.opening is not opening or wait.view is not view:
            tab.private_wait = PrivateNavigationWait(opening, view, time.monotonic())

    def _start_inplace_wait(self, tab, view):
        # WebView load-changed describes the main document. An action alone
        # can be an iframe, so it must never arm this watchdog.
        if not self.private or tab not in self.tabs or tab.view is not view or tab.opening is not None:
            return
        uri = view.get_uri() or ''
        if (not web_address(tab.url) and not web_address(uri) and
                not any(web_address(target) and self.search.allows(target) for target in tab.request_methods)):
            return  # Local static documents do not become network waits.
        wait = PrivateNavigationWait(None, view, time.monotonic(), source_uri=tab.url)
        tab.private_wait = wait
        tab.pending_url = tab.pending_method = ''
        self._update_inplace_target(tab, view)

    def _update_inplace_target(self, tab, view):
        wait = tab.private_wait
        if (wait is None or wait.opening is not tab.opening or wait.view is not view or tab.view is not view
                or wait.opening is not None and wait.opening.followup_started is None):
            return
        uri = view.get_uri() or ''
        if not web_address(uri) or not self.search.allows(uri):
            return
        # STARTED can still expose the old document. Do not relabel it as
        # the new target or roll a known redirected target back to it.
        if uri == wait.source_uri and (not wait.target or uri != wait.target):
            return
        if wait.target != uri:
            tab.pending_method = ''
        wait.target = tab.pending_url = uri

    def _mark_private_response(self, tab, view, uri, method=None):
        wait = tab.private_wait
        if wait is None or wait.opening is not tab.opening or wait.view is not view or tab.view is not view:
            return
        if wait.opening is None or wait.opening.followup_started is not None:
            if not web_address(uri) or not self.search.allows(uri):
                return
            self._update_inplace_target(tab, view)
            if wait.target and not same_private_target(uri, wait.target):
                return
            if wait.opening is not None:
                # An unchanged provisional URI cannot distinguish a late GET
                # from the response to a new submit. Never infer a retry from
                # that ambiguity or override an observed main-frame POST.
                if not wait.target and (method == 'GET' or not same_private_target(uri, view.get_uri())):
                    return
                if method == 'GET' and tab.pending_method not in ('', 'GET'):
                    return
            # This is called only for the real main-resource response, not
            # the mixed frame action table. No-response POST/unknown requests
            # therefore never acquire authority to replay as GET.
            wait.target = tab.pending_url = uri
            tab.pending_method = method or ''
        if not web_address(tab.pending_url) or not web_address(uri):
            return
        expected = urlsplit(tab.pending_url)._replace(fragment='').geturl()
        actual = urlsplit(uri)._replace(fragment='').geturl()
        if wait.response_at is None and same_private_target(actual, expected):
            wait.response_at = time.monotonic()
            self.response_timeouts = 0

    def _private_wait_message(self, wait):
        seconds = wait.last_notice[0] if getattr(wait, 'last_notice', None) else 0
        elapsed = f' · {seconds} 秒' if seconds else ''
        phase = '仍在等待网站响应' if wait.response_at is None else '已收到响应，正在显示页面'
        if wait.opening is None or wait.opening.followup_started is not None:
            host = urlsplit(wait.target).hostname if web_address(wait.target) else None
            phase = '新页面' + (' · ' + host if host else '') + ' · ' + phase
        return phase + elapsed + ' · 按 Esc 停止'

    def _check_private_wait(self, tab, expected, now):
        if tab not in self.tabs or tab.private_wait is not expected:
            return
        if (not self.private or tab.opening is not expected.opening or tab.view is not expected.view
                or expected.opening is not None and not expected.opening.admitted):
            self._drop_private_wait(tab, opening=expected.opening, view=expected.view)
            return
        if not self._ready():
            self._revoke()
            return
        if expected.opening is None and not expected.view.is_loading():
            # FINISHED can precede this poll; an idle/committed page and its
            # scripts/resources are never killed by an obsolete document wait.
            self._drop_private_wait(tab, view=expected.view)
            return
        first_limit = PRIVATE_RESPONSE_SECONDS.get(self.route, 105)
        first_deadline = expected.started + first_limit
        deadline = first_deadline
        if expected.response_at is not None and expected.response_at <= first_deadline:
            deadline = min(expected.response_at + PRIVATE_COMMIT_SECONDS, first_deadline + PRIVATE_COMMIT_SECONDS)
        if now >= deadline:
            # Revoke this timer's authority before WebKit can deliver cancellation callbacks.
            self._trace_page(tab, 'wait-expired')
            tab.private_wait = None
            tab.stopped = True
            if expected.response_at is None:
                # Only count expired document requests for this live route.
                # No site identities, stored history, probes, or automatic retries.
                self.response_timeouts = min(2, getattr(self, 'response_timeouts', 0) + 1)
            phase = '等待网站首响应' if expected.response_at is None else '等待页面显示'
            message = '私密导航' + phase + '超时，已停止本次加载（Timeout）。未自动重试。'
            if expected.opening is None:
                # Withdraw timer and callback authority before asynchronous
                # cancellation. Keep this view/DOM; terminating its shared
                # web process could also destroy other tabs or downloads.
                ticket = tab.navigation_ticket
                expected.view.stop_loading()
                if (tab not in self.tabs or tab.view is not expected.view or tab.opening is not None
                        or tab.private_wait is not None or not tab.stopped or tab.navigation_ticket is not ticket):
                    return
                if tab.committed or tab.internal:
                    message += '原网页仍保留，可按后退返回后再次操作。'
            elif expected.opening.previous is not None and (tab.committed or tab.internal):
                message += '上一页已保留，可按后退返回。'
            if tab.pending_method == 'GET' and tab.pending_url:
                message += '你可以手动重试。'
            elif tab.committed or tab.internal:
                message += '请点「返回上一页」，重新选择链接。'
            else:
                message += '请重新输入网址或搜索词。'
            self._error(tab, message, retry=tab.pending_method == 'GET')
            return
        if expected.opening is None or now - expected.started >= PRIVATE_WAIT_NOTICE_SECONDS:
            notice = (display_seconds(now, expected.started), expected.response_at is not None)
            if getattr(expected, 'last_notice', None) == notice:
                return
            expected.last_notice = notice
            expected.warned = True
            if tab.loading_label is not None:
                tab.loading_label.set_text(self._private_wait_message(expected))
            # After mounting, 'loading' is hidden. Update the visible overlay
            # too, without touching the old page, the deadline or the route.
            presentation = expected.opening.presentation if expected.opening is not None else None
            if presentation is not None and not presentation.committed:
                self._presentation_hint(tab, expected.opening, presentation)

    @staticmethod
    def _unparent(widget):
        if widget is not None:
            parent = widget.get_parent()
            if parent is not None:
                parent.remove(widget)

    @staticmethod
    def _web_container(tab, view):
        # A promoted private document stays in its original GtkOverlay. A
        # popup or a WebView created without a presentation is a direct child.
        parent = view.get_parent() if hasattr(view, 'get_parent') else None
        if parent is not None and parent is not tab.stack and parent.get_parent() is tab.stack:
            return parent
        return view

    def _mount_private_presentation(self, tab, view, opening):
        G = self.Gtk
        previous = opening.previous
        presentation = PrivatePresentation(stage=G.Overlay())
        opening.presentation = presentation
        self._unparent(view)
        view.set_sensitive(False)
        presentation.stage.add(view)
        if previous is not None:
            presentation.old_sensitive = previous.get_sensitive()
            covered = presentation.covered = self._web_container(tab, previous)
            self._unparent(covered)
            previous.set_sensitive(False)
            covered.set_halign(G.Align.FILL)
            covered.set_valign(G.Align.FILL)
            presentation.stage.add_overlay(covered)
            presentation.stage.set_overlay_pass_through(covered, False)
        if previous is None:
            hint = G.Box(spacing=8)
            hint.get_style_context().add_class('first-page-hint')
            heading = G.Box(spacing=6)
            hint.pack_start(heading, False, False, 0)
        else:
            heading = hint = G.Box(spacing=8)
        presentation.hint = hint
        hint.get_style_context().add_class('render-hint')
        presentation.spinner = G.Spinner()
        heading.pack_start(presentation.spinner, False, False, 0)
        if previous is None:
            # Use only the provisional host. Even a long onion name must not
            # push Stop or Show outside the window (middle ellipsis).
            presentation.spinner.set_no_show_all(True)
            site = presentation.first_site = G.Label(xalign=0, ellipsize=2, single_line_mode=True)
            site.set_width_chars(1)
            site.set_max_width_chars(18)
            site.get_style_context().add_class('first-page-site')
            heading.pack_start(site, False, False, 0)
            presentation.message = G.Label(xalign=0, ellipsize=3, single_line_mode=True)
        else:
            presentation.spinner.start()
            presentation.message = G.Label(xalign=0.5)
        if previous is not None:
            presentation.message.set_line_wrap(True)
            presentation.message.set_max_width_chars(36)
        hint.pack_start(presentation.message, previous is None, previous is None, 0)
        buttons = G.Box(spacing=8)
        buttons.set_halign(G.Align.CENTER)
        stop = self._button('停止', lambda *_: self.reload_stop(stop_only=True)
                            if self.current() is tab and tab.opening is opening else None)
        buttons.pack_start(stop, False, False, 0)
        presentation.reveal = self._button('显示新页', lambda *_: self._present_private(tab, view, opening, presentation, confirmed=False))
        if previous is None:
            stop.set_tooltip_text('停止本次加载 (Esc)')
            presentation.reveal.set_tooltip_text('查看已收到的网页，内容可能尚不完整')
            presentation.reveal.get_style_context().add_class('first-page-show')
        presentation.reveal.set_no_show_all(True)
        buttons.pack_start(presentation.reveal, False, False, 0)
        hint.pack_start(buttons, False, False, 0)
        if previous is None:
            # Keep the mapped candidate intact for the real paint signal, but
            # never put waiting controls over content that may already draw.
            tab.first_host.pack_start(hint, False, False, 0)
            hint.show_all()
        else:
            presentation.stage.add_overlay(hint)
            presentation.stage.set_overlay_pass_through(hint, False)
        tab.stack.add_named(presentation.stage, 'presentation')
        presentation.stage.show_all()
        tab.stack.set_visible_child_name('presentation')
        self._presentation_hint(tab, opening, presentation)

    def _presentation_hint(self, tab, opening, presentation):
        if presentation.retired:
            return
        # COMMITTED only confirms a response. The inline first-page row
        # remains actionable until real paint or an explicit Show retires it.
        if presentation.hint is not None:
            align = self.Gtk.Align
            first = opening.previous is None
            presentation.hint.set_halign(align.FILL if first else align.START)
            presentation.hint.set_valign(align.START if first else align.END)
        provisional = tab.pending_url or (opening.target if opening.followup_started is None else '')
        host = display_site_label(urlsplit(provisional).hostname or '目标网站')
        wait = tab.private_wait
        standalone = presentation.first_site is not None
        reveal = presentation.committed
        busy = True
        # A redirected URI can arrive before the next STARTED. Don't put
        # another document's transfer or manual reveal under that address.
        if (standalone and presentation.committed and
                not same_private_target(provisional.partition('#')[0], presentation.uri.partition('#')[0])):
            text = '正在切换页面…'
            reveal = False
        elif (not presentation.committed and wait is not None and wait.warned
                and wait.opening is opening and wait.view is tab.view):
            text = self._private_wait_message(wait)
        elif opening.local_deadline is not None:
            text = '正在准备浏览器页面…'
        elif standalone and not presentation.committed:
            text = '正在等待网站响应…' if opening.admitted else '正在打开网页…'
        elif standalone and tab.transfers is not None and tab.transfers.main_failed:
            text = self._page_transfer_note(tab) or '网页主请求未完成'
            busy = False
        elif not presentation.committed:
            text = '正在打开 ' + host + '…'
        elif presentation.finished:
            text = '页面已结束加载，尚未报告内容显示。可手动显示新页。'
            busy = False
        elif presentation.available is False:
            text = '此页面未提供显示信号；可继续等待或手动显示新页。'
            busy = False
        elif standalone:
            text = self._page_transfer_note(tab) or '已收到响应，正在等待网页内容显示…'
            transfers = tab.transfers
            if transfers is not None and transfers.committed_at is not None and not transfers.terminal:
                seconds = display_seconds(time.monotonic(), transfers.began)
                if seconds > 0:
                    text += f' · {seconds} 秒'
        else:
            text = self._page_transfer_note(tab) or ('已收到 ' + host + ' 的页面，正在等待内容显示…')
        if opening.previous is not None:
            text += '\n上一页已暂停。地址栏显示新网址。'
        if standalone:
            # Reuse the paint/transfer notifications. Don't queue a resize
            # or restart the spinner for every identical paint observation.
            status = (host, text, busy)
            last = presentation.first_status
            if last != status:
                if last is None or host != last[0]:
                    presentation.first_site.set_text(host)
                    presentation.first_site.set_tooltip_text(host)
                if last is None or text != last[1]:
                    presentation.message.set_text(text)
                    presentation.message.set_tooltip_text(text)
                if last is None or busy != last[2]:
                    if busy:
                        presentation.spinner.start()
                    else:
                        presentation.spinner.stop()
                    presentation.spinner.set_visible(busy)
                presentation.first_status = status
        elif presentation.message is not None:
            presentation.message.set_text(text)
        if presentation.reveal is not None:
            presentation.reveal.set_visible(reveal)
            presentation.reveal.set_sensitive(reveal)

    def _presentation_current(self, tab, view, opening, presentation, generation=None):
        return (not self.destroying and not self.revoking and tab in self.tabs and tab.view is view
                and tab.opening is opening and opening.presentation is presentation and not presentation.retired
                and (generation is None or presentation.generation == generation))

    def _adopt_document_address(self, tab, view, opening, presentation, *, painted_load=None):
        """A site can replace its history entry while CSS holds back first paint.

        URI notifications can also introduce a *different* document before
        STARTED. Require the same WebKit main resource, original response,
        origin and live history entry. Normally wait for an idle document.
        With a pending asset, accept only a fresh contentful paint sampled
        after the rewrite on a completed main resource of this exact load.
        This updates display identity only. It never navigates or grants GET
        permission, and the old address's paint callback is no longer usable.
        """
        if (not presentation.committed or presentation.main_resource is None
                or tab.stopped or tab.failed or tab.private_wait is not None
                or not self._presentation_current(tab, view, opening, presentation)):
            return False
        if not presentation.finished:
            if (painted_load is None or painted_load is not tab.transfers
                    or painted_load.terminal or painted_load.partial
                    or painted_load.committed_at is None or not painted_load.main_known
                    or not painted_load.main_headers or not painted_load.main_ended
                    or painted_load.main_failed or painted_load.main_interrupted
                    or not 1 <= painted_load.ended < painted_load.total):
                return False
        current = tab.pending_url.partition('#')[0]
        if not current or same_private_target(current, presentation.uri.partition('#')[0]):
            return False
        original = presentation.committed_uri.partition('#')[0]
        if not web_address(current) or not web_address(original) or not self.search.allows(current):
            return False
        def origin(url):
            u = urlsplit(url)
            return u.scheme, u.hostname, u.port or (443 if u.scheme == 'https' else 80)
        if origin(current) != origin(original):
            return False
        try:
            if view.get_main_resource() is not presentation.main_resource:
                return False
            if bool(view.is_loading()) != (not presentation.finished):
                return False
            response = presentation.main_resource.get_response()
            history = view.get_back_forward_list().get_current_item()
            if (not response or not history
                    or not same_private_target((response.get_uri() or '').partition('#')[0], original)
                    or not same_private_target((history.get_uri() or '').partition('#')[0], current)
                    or not same_private_target((view.get_uri() or '').partition('#')[0], current)):
                return False
        except (AttributeError, RuntimeError, TypeError, ValueError):
            return False
        presentation.generation += 1
        presentation.uri = tab.pending_url
        presentation.method, presentation.response_url, presentation.status = '', '', 0
        tab.response_method, tab.response_url, tab.response_status = '', '', 0
        tab.pending_method = ''
        presentation.checking = presentation.fast_poll_pending = False
        presentation.next_check = 0
        return True

    def _request_private_paint(self, tab, view, opening, now):
        presentation = opening.presentation
        if (presentation is None or not presentation.committed
                or not self._presentation_current(tab, view, opening, presentation)):
            return
        # A hidden tab has no visible surface. Keep transport timeouts and
        # failures active but leave its isolated script world alone.
        if self.current() is not tab:
            return
        if self._adopt_document_address(tab, view, opening, presentation):
            self._presentation_hint(tab, opening, presentation)
        if presentation.checking or presentation.available is False or now < presentation.next_check:
            return
        if not hasattr(view, 'evaluate_javascript'):
            presentation.available = False
            self._presentation_hint(tab, opening, presentation)
            return
        if hasattr(view, 'get_settings'):
            settings = view.get_settings()
            if settings.find_property('enable-javascript') is not None and not settings.get_property('enable-javascript'):
                presentation.available = False
                self._presentation_hint(tab, opening, presentation)
                return
        generation = presentation.generation
        # A paint sample for the previous address must not promote a later
        # history entry. Keep this snapshot local to the single WebKit call.
        sampled_url, sampled_load = tab.pending_url, tab.transfers
        presentation.checking = True
        # One outstanding read, with a short high-frequency window on first
        # commit. No "success by timeout" and no background JavaScript loop.
        fast = now < presentation.fast_poll_until
        slow_paint = now < presentation.fast_poll_until + 12
        interval_ms = 50 if fast else 120 if slow_paint else 500
        presentation.next_check = now + interval_ms * .0009
        def completed(sender, result, *_):
            try:
                value = sender.evaluate_javascript_finish(result)
                if not self._presentation_current(tab, sender, opening, presentation, generation):
                    return
                presentation.checking = False
                if self.current() is not tab:
                    return
                if not value.is_string():
                    raise ValueError('Unexpected readiness value')
                data = paint_boolean_result(value.to_string())
                presentation.available = data['available']
                if data['painted']:
                    if (not presentation.finished and sampled_url == tab.pending_url
                            and sampled_url != presentation.uri):
                        self._adopt_document_address(tab, sender, opening, presentation,
                                                     painted_load=sampled_load)
                    self._present_private(tab, sender, opening, presentation, confirmed=True)
                else:
                    self._presentation_hint(tab, opening, presentation)
                    if (slow_paint and data['available'] and not presentation.fast_poll_pending
                            and hasattr(getattr(self, 'GLib', None), 'timeout_add')):
                        presentation.fast_poll_pending = True
                        def next_frame():
                            presentation.fast_poll_pending = False
                            if self._presentation_current(tab, sender, opening, presentation, generation):
                                self._request_private_paint(tab, sender, opening, time.monotonic())
                            return False
                        self.GLib.timeout_add(interval_ms, next_frame)
            except Exception:
                if self._presentation_current(tab, sender, opening, presentation, generation):
                    presentation.checking = False
                    presentation.available = False
                    self._presentation_hint(tab, opening, presentation)
        try:
            view.evaluate_javascript(PAINT_BOOLEAN_SCRIPT, -1, PAINT_WORLD, 'ynx-local-presentation', None, completed, None)
        except Exception:
            presentation.checking = False
            presentation.available = False
            self._presentation_hint(tab, opening, presentation)

    def _present_private(self, tab, view, opening, presentation, *, confirmed):
        if ((not confirmed and self.current() is not tab)
                or not self._presentation_current(tab, view, opening, presentation) or not presentation.committed
                or not self._available()):
            return
        actual = view.get_uri() or ''
        left = urlsplit(actual)._replace(fragment='').geturl()
        right = urlsplit(presentation.uri)._replace(fragment='').geturl()
        if not same_private_target(left, right):
            return
        presentation.retired = True
        presentation.generation += 1
        if presentation.spinner is not None:
            presentation.spinner.stop()
        if presentation.stage is not None:
            # Detaching the WebView here unrealizes the very surface whose
            # first paint we waited for. Promote the mapped stage in place.
            # Tear down the cover, not the new document's backing window.
            self._unparent(presentation.covered)
            presentation.hint.destroy()
            tab.stack.child_set_property(presentation.stage, 'name', 'web')
        else:
            tab.stack.child_set_property(view, 'name', 'web')
        previous = opening.previous
        tab.opening = None
        self._drop_private_wait(tab, opening=opening, view=view)
        if previous is not None:
            (presentation.covered or previous).destroy()
            presentation.covered = None
        if hasattr(view, 'set_sensitive'):
            view.set_sensitive(True)
        tab.response_method, tab.response_url, tab.response_status = presentation.method, presentation.response_url, presentation.status
        self._commit_document(view, tab)
        self._title(tab)
        if not confirmed and self.current() is tab:
            transfer = tab.transfers
            since = transfer.began if (transfer is not None and transfer.committed_at is not None
                                       and not transfer.terminal) else None
            self._arm_link_hint(tab, view, since, manual=True)
            self._notice('已按你的选择切换到新页面，内容可能尚未显示。', tab)
        if self.current() is tab:
            self._sync()

    def _retire_download_views(self, now, *, shutdown=False, revoke=False):
        # WebKit converts the provisional load into a download *after* the
        # response policy callback. Do not dispose the originating page in
        # that callback, or while download-started is still on the stack.
        views = self.download_views
        for view, deadline in list(views.items()):
            if not (shutdown or now >= deadline):
                continue
            views.pop(view, None)
            if revoke:
                view.stop_loading()
                view.terminate_web_process()
            view.destroy()

    def _discard_opening(self, tab, *, revoke=False, download=False):
        opening = tab.opening
        if opening is None:
            return
        self._forget_page_transfers(tab)
        candidate = tab.view
        self._drop_private_wait(tab, opening=opening, view=candidate)
        # Invalidate callbacks before stopping WebKit or dismantling the overlay.
        tab.opening = None
        tab.view = opening.previous
        presentation = opening.presentation
        if presentation is not None:
            presentation.retired = True
            presentation.generation += 1
            if presentation.spinner is not None:
                presentation.spinner.stop()
            if presentation.hint is not None:
                # A first-page hint lives above the stack, not inside the stage.
                presentation.hint.destroy()
            if presentation.stage is not None:
                self._unparent(candidate)
                self._unparent(presentation.covered)
                self._unparent(presentation.stage)
                presentation.stage.destroy()
                if opening.previous is not None:
                    tab.stack.add_named(presentation.covered, 'web')
                    presentation.covered = None
                    opening.previous.set_sensitive(presentation.old_sensitive)
        if candidate is not None:
            if download and not revoke:
                # Detached and no longer eligible for any policy decision.
                # The normal release is the poll after download-started.
                # Bound orphaned views even if WebKit cancels the conversion.
                self.download_views[candidate] = time.monotonic() + 10
                return
            candidate.stop_loading()
            if revoke:
                candidate.terminate_web_process()
            candidate.destroy()

    def _open_private(self, tab, url):
        if not web_address(url):
            raise ValueError('不支持此地址')
        previous = tab.view
        current = previous.get_back_forward_list().get_current_item() if previous else None
        # Preserve back/forward entries in memory only. GTK restore_session_state
        # calls restoreFromSessionState(..., false), without issuing a request.
        state = previous.get_session_state() if current is not None else None
        if current is not None and state is None:
            raise ValueError('无法保留现有页面历史，未发送请求')
        # No remote navigation is eligible before the local, scriptless
        # document commits. A new context after reconnection starts cold too.
        tab.opening = PrivateNavigation(url, previous, 0, local_deadline=time.monotonic() + 45)
        tab.view = None
        try:
            view = self._view(tab)
            if view is None:
                raise ValueError('当前连接不可用，未发送请求')
            if state is not None:
                view.restore_session_state(state)
                item = view.get_back_forward_list().get_current_item()
                if item is None or item.get_uri() != current.get_uri():
                    raise ValueError('无法保留现有页面历史，未发送请求')
            if not self._available() or tab.view is not view:
                raise ValueError('连接已停止，未发送请求')
            self._mount_private_presentation(tab, view, tab.opening)
            # A fresh view, with the prior session restored above, preserves
            # native history without a timer. _policy still admits only the
            # exact, explicitly requested GET and its permitted redirects.
            view.load_html(private_address_document(url), 'about:blank')
        except Exception:
            self._discard_opening(tab)
            raise

    def _load(self, tab, url):
        if not web_address(url) or not self.search.allows(url) or not self._available():
            self._notice('当前模式不允许打开此地址', tab)
            return
        tab.stopped_address_draft = False
        tab.restore_target = ''
        tab.route_message = ''
        self._clear_discard(tab)
        self._drop_private_wait(tab)
        self._release_prior(tab)
        tab.first_retry = bool((tab.first and tab.stopped and tab.first.uri == url)
                               or (tab.failed and tab.first_retry and tab.pending_url == url))
        self._release_first(tab)
        tab.lost_route = False
        self._discard_opening(tab)
        view = None if self.private else self._view(tab)
        if not self.private and view is None:
            return
        tab.request_methods = {url: 'GET'}
        tab.pending_url, tab.pending_method = url, 'GET'
        tab.home = tab.failed = tab.stopped = False
        if not self.private:
            tab.internal = False
        tab.response_method = ''
        tab.response_url = ''
        tab.response_status = 0
        tab.message = ''
        tab.editing = False
        # The old document stays visible until the new main frame commits.
        # A pending navigation is never itself a history item.
        keep_document = tab.committed and not tab.first_retry
        _empty_caption(tab, '正在打开网页…')
        tab.stack.set_visible_child_name('web' if keep_document else 'loading')
        if not keep_document and tab.spinner is not None:
            tab.loading_label.set_text('正在打开 ' + display_site_label(urlsplit(url).hostname or '网页') + '…')
            tab.spinner.start()
        self.notice_until = 0
        if self.private:
            try:
                self._open_private(tab, url)
            except Exception:
                if self._available() and tab in self.tabs:
                    self._error(tab, '私密页面未能启动。请检查连接后手动重试。')
        else:
            view.load_uri(url)
        self._tabs_changed()
        self._sync()

    def _policy(self, view, decision, kind, tab):
        W = self.W
        if tab not in self.tabs or view is not tab.view or not self._available():
            decision.ignore()
            return True
        opening = tab.opening
        if kind == W.PolicyDecisionType.RESPONSE:
            response = decision.get_response()
            uri = response.get_uri()
            if opening and not opening.handoff_complete:
                if not opening.admitted and uri == 'about:blank':
                    decision.use()
                    return True
                if (not opening.admitted or not self.search.allows(uri)
                        or decision.get_request().get_http_method() != 'GET'):
                    decision.ignore()
                    self._error(tab, '已阻止意外的私密页面响应。', retry=False)
                    return True
            if not (self.search.allows(uri) or tab.internal and uri == 'about:blank'):
                decision.ignore()
                return True
            if self.private and tab.stopped and decision.is_main_frame_main_resource():
                # Stop is asynchronous. A late response must not install a
                # document behind the retained source/error presentation.
                decision.ignore()
                return True
            status = response.get_status_code()
            if (self.private and view is tab.view and decision.is_main_frame_main_resource()
                    and web_address(uri) and not tab.stopped):
                # A main response (even an HTTP refusal) distinguishes a live
                # transport from a silent one. It says nothing about results.
                if opening is None and tab.private_wait is None:
                    self.response_timeouts = 0
                else:
                    self._mark_private_response(tab, view, uri, decision.get_request().get_http_method())
            headers = response.get_http_headers()
            disposition = headers.get_one('Content-Disposition') if headers else ''
            attachment = (disposition or '').split(';', 1)[0].strip().lower() == 'attachment'
            if attachment or not decision.is_mime_type_supported():
                main = decision.is_main_frame_main_resource()
                # Frame attachments never replace the top-level load, its
                # watchdog or the previous page behind the presentation.
                if not main:
                    if status >= 400:
                        decision.ignore()
                    else:
                        decision.download()
                    return True
                if status >= 400:
                    decision.ignore()
                    self._error(tab, '服务器返回 HTTP ' + str(status) + '，未保存错误响应为文件', retry=False)
                else:
                    self._drop_private_wait(tab, opening=opening, view=view)
                    target = tab.pending_url
                    self._trace_page(tab, 'download-conversion')
                    decision.download()
                    # download-started may re-enter GTK. Never hide a newly
                    # revoked route or navigate a replacement/closed tab.
                    if (tab not in self.tabs or tab.view is not view or tab.opening is not opening
                            or tab.lost_route or tab.pending_url != target or not self._available()):
                        return True
                    tab.pending_url = tab.pending_method = tab.message = ''
                    tab.failed = tab.stopped = False
                    tab.home = not tab.committed and not tab.internal
                    if tab.home:
                        _empty_caption(tab, '新标签页')
                    if opening:
                        self._discard_opening(tab, download=True)
                    if tab.spinner is not None:
                        tab.spinner.stop()
                    tab.stack.set_visible_child_name('home' if tab.home else 'web')
                    self._tabs_changed()
                    self._sync()
                return True
            if decision.is_main_frame_main_resource():
                tab.response_method = decision.get_request().get_http_method() or ''
                tab.response_url = uri
                tab.response_status = status
            decision.use()
            return True
        if opening and kind != W.PolicyDecisionType.NAVIGATION_ACTION:
            decision.ignore()
            return True
        action = decision.get_navigation_action()
        request = action.get_request()
        uri = request.get_uri() or ''
        if opening and not opening.handoff_complete:
            if kind != W.PolicyDecisionType.NAVIGATION_ACTION:
                decision.ignore()
                return True
            if uri == 'about:blank' and not opening.admitted:
                decision.use()
                return True
            headers = request.get_http_headers()
            expected = (action.is_redirect() if opening.admitted
                        else opening.local_deadline is None and same_private_target(uri, opening.target)
                        and time.monotonic() < opening.expires)
            if (not expected or request.get_http_method() != 'GET'
                    or not web_address(uri) or not self.search.allows(uri)
                    or headers and headers.get_one('Referer')):
                decision.ignore()
                self._error(tab, '已阻止意外的私密导航。请重新核对地址。', retry=False)
                return True
            opening.admitted = True
            tab.pending_url = uri
            self._start_private_wait(tab, view, opening)
        if uri == 'about:blank' or uri == 'about:srcdoc':
            decision.use()
            return True
        if not web_address(uri) or not self.search.allows(uri):
            decision.ignore()
            self._notice('此地址不允许在当前模式打开，未交给外部应用', tab)
            return True
        replay = action.get_navigation_type() in (W.NavigationType.FORM_RESUBMITTED,
                                                  W.NavigationType.RELOAD, W.NavigationType.BACK_FORWARD)
        if replay and request.get_http_method() not in ('GET', 'HEAD'):
            if opening is not None:
                decision.ignore()
                self._error(tab, '新页面在显示前要求重发操作，已停止；未自动发送表单。', retry=False)
                return True
            dialog = self.Gtk.MessageDialog(transient_for=self.window, modal=True,
                message_type=self.Gtk.MessageType.QUESTION, buttons=self.Gtk.ButtonsType.OK_CANCEL,
                text='再次发送表单？')
            dialog.format_secondary_text('这可能重复上次操作。只有确认后才会发送。')
            self.dialogs.add(dialog)
            answer = dialog.run()
            self.dialogs.discard(dialog)
            dialog.destroy()
            if answer != self.Gtk.ResponseType.OK or tab not in self.tabs or not self._available():
                decision.ignore()
                return True
        if self.private and kind == W.PolicyDecisionType.NAVIGATION_ACTION and not action.is_redirect():
            tab.navigation_ticket = object()
        tab.request_methods[uri] = request.get_http_method() or ''
        if len(tab.request_methods) > 80:
            tab.request_methods = {uri: tab.request_methods[uri]}
        decision.use()
        return True

    def _create_popup(self, view, action, opener):
        if opener not in self.tabs or opener.view is not view or opener.opening:
            return None
        uri = action.get_request().get_uri()
        if not self._available() or not web_address(uri) or not self.search.allows(uri):
            return None
        tab = self.new_tab(related=view)
        if tab:
            # UI return ownership only; never grants URL or network authority.
            if opener.internal and view.get_uri() == 'about:blank':
                tab.local_result_parent = opener
            tab.pending_url = uri
            tab.pending_method = action.get_request().get_http_method() or ''
            tab.request_methods[uri] = tab.pending_method
            if self.private:
                tab.opening = PrivateNavigation(uri, None, time.monotonic() + 15, admitted=True, handoff_complete=True)
                self._mount_private_presentation(tab, tab.view, tab.opening)
                self._start_private_wait(tab, tab.view, tab.opening)
            tab.loading_label.set_text('正在打开 ' + display_site_label(urlsplit(uri).hostname or '网页') + '…')
            self._sync()
        return tab.view if tab else None

    def _script_dialog(self, view, dialog, tab):
        if tab not in self.tabs or view is not tab.view or tab.opening is not None:
            try:
                dialog.close()
            except Exception:
                if tab in self.tabs and view is tab.view:
                    self._error(tab, '新页面对话框无法安全显示，请返回后重试。', retry=False)
            return True
        return False

    def _permission(self, view, request):
        request.deny()
        tab = next((item for item in self.tabs if item.view is view), None)
        if tab is not None:
            self._notice('已拒绝此网页的设备或持久权限请求', tab)
        return True

    def _process_terminated(self, view, reason, tab):
        if tab in self.tabs and view is tab.view:
            self._error(tab, '网页进程已退出。请重新打开网址。', retry=False)

    def _commit_document(self, view, tab):
        uri = view.get_uri() or ''
        if tab.internal and uri == 'about:blank':
            tab.committed = False
            tab.committed_status = 0
            tab.committed_response_url = ''
        else:
            tab.internal = False
            # Do not pair a previous page's title with a new committed host.
            # The WebView's next title event (or FINISHED) supplies its title.
            tab.awaiting_title = uri != tab.url or tab.awaiting_title
            tab.url = uri
            tab.committed = web_address(uri)
            if tab.committed and tab.awaiting_title:
                # Never persist the previous site's title under the new URL.
                # Until WebKit supplies a title, show only the committed host.
                _caption(tab, urlsplit(uri).hostname)
            tab.safe_restore = tab.response_method == 'GET' and tab.response_url == uri
            tab.committed_response_url = tab.response_url if tab.response_url == uri else ''
            tab.committed_status = tab.response_status if tab.response_url == uri else 0
        tab.pending_url = ''
        tab.failed = tab.home = False
        tab.message = ''
        if tab.spinner is not None:
            tab.spinner.stop()
        tab.stack.set_visible_child_name('web')
        self._tabs_changed()
        self._persist()

    def _private_load_changed(self, view, event, tab, opening):
        W = self.W
        presentation = opening.presentation
        if presentation is None:
            presentation = PrivatePresentation()
            opening.presentation = presentation
        if presentation.retired:
            return
        if not opening.handoff_complete:
            if event != W.LoadEvent.COMMITTED:
                return
            uri = view.get_uri() or ''
            if uri in ('', 'about:blank') and not opening.admitted:
                if opening.local_deadline is not None:
                    if not opening.local_ready(time.monotonic()):
                        self._error(tab, '浏览器页面启动超时。请手动重试。')
                        return
                    self._presentation_hint(tab, opening, presentation)
                return
            if (not opening.admitted or tab.response_method != 'GET'
                    or not web_address(uri) or not self.search.allows(uri)):
                self._error(tab, '私密页面未得到有效响应。', retry=False)
                return
            opening.handoff_complete = True
        if event == W.LoadEvent.STARTED:
            if presentation.committed and opening.followup_started is None:
                # Only main-frame STARTED arms a new wait. A popup's first
                # STARTED already has its own wait, as does a redirect.
                opening.followup_started = time.monotonic()
            presentation.generation += 1
            presentation.committed = presentation.finished = presentation.checking = False
            presentation.main_resource = None
            presentation.committed_uri = ''
            presentation.available = None
            tab.response_method, tab.response_url, tab.response_status = '', '', 0
            if opening.followup_started is not None:
                tab.pending_url = tab.pending_method = ''
                if tab.private_wait is None:
                    tab.private_wait = PrivateNavigationWait(
                        opening, view, opening.followup_started, source_uri=presentation.uri)
                else:
                    # A replacement before COMMITTED keeps the existing hard
                    # deadline, but its predecessor's URI is no longer proof.
                    wait = tab.private_wait
                    wait.source_uri, wait.target = wait.target or wait.source_uri, ''
                self._update_inplace_target(tab, view)
            else:
                uri = view.get_uri() or ''
                if web_address(uri):
                    tab.pending_url = uri
        elif event == getattr(W.LoadEvent, 'REDIRECTED', None):
            if opening.followup_started is not None:
                tab.pending_method = ''
            self._update_inplace_target(tab, view)
        elif event == W.LoadEvent.COMMITTED:
            uri = view.get_uri() or ''
            if not web_address(uri) or not self.search.allows(uri):
                self._error(tab, '新页面地址不可用，已停止显示。', retry=False)
                return
            if opening.followup_started is not None and not (
                    tab.pending_method == tab.response_method and same_private_target(uri, tab.pending_url)
                    and same_private_target(uri, tab.response_url)):
                tab.pending_method = tab.response_method = ''
            self._drop_private_wait(tab, opening=opening, view=view)
            presentation.generation += 1
            presentation.committed = True
            presentation.fast_poll_until = time.monotonic() + 1.4
            presentation.next_check = 0
            presentation.finished = presentation.checking = False
            presentation.uri = presentation.committed_uri = uri
            presentation.main_resource = view.get_main_resource() if hasattr(view, 'get_main_resource') else None
            presentation.method, presentation.response_url, presentation.status = tab.response_method, tab.response_url, tab.response_status
            tab.pending_url = uri
            self._request_private_paint(tab, view, opening, time.monotonic())
        elif event == W.LoadEvent.FINISHED and presentation.committed and not view.is_loading():
            # A stylesheet may have just unblocked rendering after a long
            # wait. Check now, without treating FINISHED as proof of paint.
            if not presentation.finished:
                presentation.next_check = 0
            presentation.finished = True
            self._request_private_paint(tab, view, opening, time.monotonic())
        self._presentation_hint(tab, opening, presentation)
        if self.current() is tab:
            self._sync()

    @staticmethod
    def _clear_link_hint(tab):
        hint, tab.link_hint = tab.link_hint, None
        if hint is not None and hint.row is not None:
            hint.row.destroy()

    def _link_current(self, tab, view, *, manual=False):
        return (tab in self.tabs and tab.view is view and tab.committed and not tab.internal
                and not tab.home and not tab.failed and not tab.lost_route
                and not tab.opening and not self.destroying and not self.revoking
                and tab.first is None and tab.first_host is not None and tab.prior is None
                and self._ready()
                and ((self.private and tab.private_wait is None and tab.url == view.get_uri())
                     if manual else (not tab.stopped and view.is_loading())))

    def _arm_link_hint(self, tab, view, since=None, *, manual=False):
        if tab.link_hint is not None or not self._link_current(tab, view, manual=manual):
            return
        now = time.monotonic()
        # Don't invent an elapsed time if the original STARTED was not seen.
        tab.link_hint = LinkHint(view, now if since is None and not manual else since, manual=manual)
        self._update_link_hint(tab, now)

    def _show_link_hint(self, tab, hint):
        # Take up a row above the live WebView, never over its controls. An
        # outstanding subresource is not proof that a page is unreadable.
        G = self.Gtk
        row = hint.row = G.Box(spacing=8)
        row.get_style_context().add_class('render-hint')
        spinner = hint.spinner = G.Spinner()
        label = hint.label = G.Label(xalign=0)
        label.set_ellipsize(3)

        def current():
            return (tab.link_hint is hint and self.current() is tab
                    and self._link_current(tab, hint.view, manual=hint.manual))

        def stop(*_):
            if current() and hint.ended is None:
                self.reload_stop(stop_only=True)

        def home(*_):
            if current() and hint.ended is not None:
                self.show_home()

        def dismiss(*_):
            if tab.link_hint is hint and self.current() is tab:
                if hint.manual:
                    # Only hide the bar. Esc must still lead to a local exit.
                    hint.collapsed = True
                    row.set_visible(False)
                else:
                    self._clear_link_hint(tab)

        row.pack_start(spinner, False, False, 0)
        row.pack_start(label, True, True, 0)
        hint.stop = self._button('停止', stop, '停止加载此页 (Esc)')
        row.pack_start(hint.stop, False, False, 0)
        if hint.manual:
            hint.home = self._button('返回新标签页', home, '返回本地新标签页，不重新请求网页')
            hint.home.get_style_context().add_class('reveal-home')
            hint.home.set_no_show_all(True)
            hint.home.set_visible(False)
            row.pack_start(hint.home, False, False, 0)
        row.pack_start(self._button('收起', dismiss, '收起提示' if hint.manual else '收起提示，继续加载'),
                       False, False, 0)
        tab.first_host.pack_start(row, False, False, 0)
        row.show_all()
        if hint.manual:
            row.set_no_show_all(True)
            hint.stop.set_no_show_all(True)
            spinner.set_no_show_all(True)
        spinner.start()

    def _update_link_hint(self, tab, now):
        hint = tab.link_hint
        if hint is None:
            return
        view = hint.view
        if not self._link_current(tab, view, manual=hint.manual):
            self._clear_link_hint(tab)
            return
        if hint.manual and hint.ended is None and (tab.stopped or not view.is_loading()):
            hint.ended = now
            hint.seconds = -1
        stamp = hint.ended if hint.ended is not None else now
        elapsed = display_seconds(stamp, hint.since) if hint.since is not None else int(stamp)
        if ((not hint.manual and elapsed < 1) or elapsed == hint.seconds
                or self.current() is not tab or not view.get_mapped()):
            return
        hint.seconds = elapsed
        if hint.row is None:
            self._show_link_hint(tab, hint)
        phase = self._page_transfer_note(tab) if hint.manual or elapsed >= 3 else ''
        if hint.manual:
            failed = tab.transfers is not None and tab.transfers.main_failed
            if hint.ended is not None:
                hint.stop.set_visible(False)
                hint.home.set_visible(True)
                hint.collapsed = False
                hint.row.set_visible(True)
                if tab.stopped:
                    phase = '已停止加载，未自动重试'
                elif not failed:
                    phase = '加载结束，未确认内容显示'
            if failed or hint.ended is not None:
                hint.spinner.stop()
                hint.spinner.set_visible(False)
        duration = f' · {elapsed} 秒' if hint.since is not None else ''
        hint.label.set_text((phase or '网页仍在加载') + duration)
        # Do not consume a paint from an intermediate document while its
        # successor is waiting for a response. Poll only on the existing tick.
        if (tab.stopped or hint.checking or not hint.supported or tab.private_wait is not None
                or tab.url != view.get_uri()):
            return

        def completed(sender, result, *_):
            try:
                value = sender.evaluate_javascript_finish(result)
                hint.checking = False
                if (tab.link_hint is not hint or sender is not view or tab.stopped
                        or not self._link_current(tab, view, manual=hint.manual)
                        or tab.private_wait is not None or tab.url != view.get_uri()):
                    return
                if not value.is_string():
                    raise ValueError('Unexpected presentation result')
                info = paint_boolean_result(value.to_string())
                hint.supported = info['available']
                if info['painted']:
                    self._clear_link_hint(tab)
            except Exception:
                hint.checking = hint.supported = False

        try:
            if not view.get_settings().get_property('enable-javascript'):
                hint.supported = False
                return
            hint.checking = True
            view.evaluate_javascript(PAINT_BOOLEAN_SCRIPT, -1, PAINT_WORLD,
                                     'ynx-local-presentation', None, completed, None)
        except Exception:
            hint.checking = hint.supported = False

    def _reveal_link(self, tab, prior, *, before_paint=False):
        if tab.prior is not prior:
            return
        # A deliberate reveal or the 40s pixel cap can expose a committed but
        # still unpainted response. Keep only the lightweight controls, never
        # the snapshot, and never replay an in-place GET, POST or redirect.
        guard = (before_paint and self.private and prior.committed
                 and self._prior_current(tab, prior) and tab.private_wait is None
                 and tab.url == prior.view.get_uri())
        self._release_prior(tab, prior)
        self._arm_link_hint(tab, prior.view, prior.since, manual=guard)

    def _release_prior(self, tab, expected=None):
        if expected is None:
            self._clear_link_hint(tab)
        prior = getattr(tab, 'prior', None)
        if prior is None or (expected is not None and prior is not expected):
            return
        tab.prior = None
        prior.revision += 1
        if prior.cancel:
            prior.cancel.cancel()
            prior.cancel = None
        for widget in (prior.banner, prior.cover):
            if widget is not None:
                widget.destroy()
        if prior.cover is not None and tab.view is prior.view:
            prior.view.set_sensitive(prior.was_sensitive)
        prior.banner = prior.cover = prior.surface = None

    def _prior_current(self, tab, prior):
        # Ownership is per WebView, independent of which tab is mapped.
        return (tab.prior is prior and prior.view is tab.view and tab in self.tabs
                and not self.destroying and not self.revoking and not tab.lost_route
                and not tab.opening and not tab.home and not tab.failed and not tab.stopped
                and self._ready())

    def _begin_prior(self, tab, view):
        # In-place link navigations keep native POST, frame, referrer and
        # history semantics. Never intercept or reissue the user's request.
        if tab.prior is not None:
            prior = tab.prior
            if prior.cover is not None and self._prior_current(tab, prior):
                # An intermediate redirect document can itself navigate. Invalidate
                # its paint callback without replacing the last visible content.
                prior.revision += 1
                prior.polling = prior.committed = prior.empty_handoff = False
                prior.finished_at = 0
                prior.finished_hidden = False
                return
            self._release_prior(tab)
        if (not tab.committed or not web_address(tab.url) or tab.internal or tab.home
                or not hasattr(view, 'get_snapshot') or self.current() is not tab
                or not view.get_mapped() or not view.get_sensitive()
                or view.get_allocated_width() * view.get_allocated_height()
                    * view.get_scale_factor() ** 2 > 4096 * 2160):
            return
        # As before, retain at most one in-memory snapshot per window. A new
        # foreground navigation can reclaim it; simply selecting a tab cannot.
        for old in self.tabs:
            if old is not tab and old.prior is not None:
                if old.prior.cover is not None:
                    self._reveal_link(old, old.prior)
                else:
                    self._release_prior(old)
        prior = PreviousPage(view, urlsplit(tab.url).hostname or '上一页')
        tab.prior = prior
        def received(sender, result, *_):
            try:
                surface = sender.get_snapshot_finish(result)
                if (not self._prior_current(tab, prior) or prior.committed or sender is not view
                        or surface is None or not 0 < surface.get_width() * surface.get_height() <= 4096 * 2160):
                    self._release_prior(tab, prior)
                    return
                prior.surface = surface
                prior.cancel = None
            except Exception:
                self._release_prior(tab, prior)
        try:
            from gi.repository import Gio
            prior.cancel = Gio.Cancellable.new()
            view.get_snapshot(self.W.SnapshotRegion.VISIBLE, self.W.SnapshotOptions.NONE,
                              prior.cancel, received, None)
        except Exception:
            self._release_prior(tab, prior)

    def _show_prior(self, tab, prior):
        # The UI owns only an in-memory surface, never a window capture or
        # second request. No previous-page controls can accept input.
        G = self.Gtk
        prior.was_sensitive = prior.view.get_sensitive()
        prior.cover = G.EventBox()
        prior.cover.set_above_child(True)
        prior.cover.set_halign(G.Align.FILL)
        prior.cover.set_valign(G.Align.FILL)
        canvas = G.DrawingArea()
        def draw(widget, cr):
            cr.set_source_rgb(1, 1, 1)
            cr.paint()
            if prior.surface is not None:
                cr.set_source_surface(prior.surface, 0, 0)
                cr.paint()
            return True
        canvas.connect('draw', draw)
        prior.cover.add(canvas)
        prior.cover.set_tooltip_text('上一页的静态预览，无法操作')
        prior.banner = G.Box(spacing=9)
        prior.banner.get_style_context().add_class('render-hint')
        prior.banner.set_halign(G.Align.CENTER)
        prior.banner.set_valign(G.Align.START)
        prior.banner.set_margin_top(8)
        label = G.Label(label='正在打开新页　·　上页预览　' + display_site_label(prior.origin))
        label.set_tooltip_text('上一页　' + prior.origin)
        label.set_max_width_chars(58)
        label.set_ellipsize(3)
        prior.banner.pack_start(label, False, False, 0)

        def reveal_preview(button):
            # This click belongs to the selected tab and this exact preview.
            # Automatic paint/expiry can still release background previews.
            if self.current() is not tab or not self._prior_current(tab, prior):
                return
            focused = (getattr(self, 'window', None) is not None
                       and self.window.get_focus() is button)
            self._reveal_link(tab, prior, before_paint=True)
            if (focused and not self.destroying and not self.revoking and self.current() is tab
                    and tab in self.tabs and tab.view is prior.view and tab.prior is None
                    and not tab.home and not tab.failed and not tab.lost_route and self._ready()
                    and prior.view.get_sensitive()):
                prior.view.grab_focus()

        prior.banner.pack_start(self._button('显示新页', reveal_preview), False, False, 0)
        if self.private:
            def stop_preview(*_):
                if self.current() is tab and tab.prior is prior and self._prior_current(tab, prior):
                    self.reload_stop(stop_only=True)
            prior.banner.pack_start(self._button('停止', stop_preview, '停止加载此页 (Esc)'), False, False, 0)
        prior.view.set_sensitive(False)
        for child in (prior.cover, prior.banner):
            tab.page.add_overlay(child)
            tab.page.set_overlay_pass_through(child, False)
            child.show_all()
        prior.since = time.monotonic()
        last_second = 0
        def observe():
            nonlocal last_second
            if not self._prior_current(tab, prior):
                self._release_prior(tab, prior)
                return False
            now = time.monotonic()
            if now - prior.since >= 40:
                self._reveal_link(tab, prior, before_paint=True)
                return False
            if tab is not self.current() or not prior.view.get_mapped():
                return True
            elapsed = display_seconds(now, prior.since)
            if self.private and elapsed >= 3 and elapsed != last_second:
                last_second = elapsed
                state = self._page_transfer_note(tab) if prior.committed else ''
                label.set_text(f'上页预览 · {state or "正在打开新页"} · {elapsed} 秒')
            if prior.finished_hidden:
                # A hidden document cannot prove visible layout. Give it its
                # normal foreground check, within the original 40 s lifetime.
                prior.finished_at = now
                prior.finished_hidden = False
            if prior.finished_at and not prior.empty_handoff and now - prior.finished_at >= 1.0:
                # Drop a visual cover on a genuinely empty/unresponsive document.
                # This never declares navigation, TLS, or painting successful.
                self._release_prior(tab, prior)
                return False
            if not prior.polling and prior.committed:
                self._read_prior_paint(tab, prior)
            return tab.prior is prior
        self.GLib.timeout_add(95, observe)

    def _read_prior_paint(self, tab, prior):
        if (prior.polling or not prior.committed or not self._prior_current(tab, prior)
                or tab is not self.current() or not prior.view.get_mapped()):
            return
        revision = prior.revision
        prior.polling = True
        def completed(sender, result, *_):
            try:
                value = sender.call_async_javascript_function_finish(result)
                if tab.prior is not prior or prior.revision != revision:
                    return
                prior.polling = False
                if sender is not prior.view or not self._prior_current(tab, prior):
                    self._release_prior(tab, prior)
                    return
                raw = value.to_string()
                prior.empty_handoff = raw == 'empty-handoff'
                if prior.empty_handoff or raw == 'pending-layout':
                    return
                if raw == 'layout-ready':
                    self._reveal_link(tab, prior)
                    return
                info = paint_boolean_result(raw)
                if info['painted']:
                    self._release_prior(tab, prior)
                elif not info['available']:
                    self._reveal_link(tab, prior)
            except Exception:
                if prior.revision == revision:
                    self._reveal_link(tab, prior)
        try:
            prior.view.call_async_javascript_function(
                PRIOR_DISPLAY_SCRIPT, -1, None, PAINT_WORLD, 'ynx-local-presentation', None, completed, None)
        except Exception:
            self._reveal_link(tab, prior)

    def _commit_prior(self, tab, view):
        prior = tab.prior
        if not prior:
            return
        if prior.surface is None or not self._prior_current(tab, prior) or not web_address(view.get_uri()):
            self._release_prior(tab, prior)
            return
        prior.revision += 1
        prior.committed = True
        prior.finished_at = 0
        prior.finished_hidden = False
        prior.polling = False
        try:
            if not view.get_settings().get_property('enable-javascript'):
                self._release_prior(tab, prior)
                return
            if prior.cover is None:
                self._show_prior(tab, prior)
            self._read_prior_paint(tab, prior)
        except Exception:
            self._release_prior(tab, prior)

    @staticmethod
    def _release_first(tab):
        first, tab.first = tab.first, None
        if first is not None:
            first.row.destroy()

    def _first_current(self, tab, first):
        return (not self.private and tab.first is first and tab in self.tabs and self.current() is tab
                and not self.revoking and not self.destroying and not tab.lost_route and self._ready()
                and tab.view is first.view and not tab.home and not tab.failed and tab.committed
                and tab.url == first.uri == first.view.get_uri())

    def _retry_first(self, tab, first):
        if not self._first_current(tab, first) or not tab.stopped:
            return
        if not first.can_retry or first.view.is_loading() or tab.editing:
            self._notice('请在地址栏确认要打开的网址', tab)
            return
        # A deliberate new GET, never WebKit reload of an unknown request.
        self._load(tab, first.uri)

    def _show_first(self, tab, view):
        G = self.Gtk
        row = G.Box(orientation=G.Orientation.HORIZONTAL, spacing=8)
        row.get_style_context().add_class('render-hint')
        label = G.Label(xalign=0)
        label.set_ellipsize(3)
        label.set_max_width_chars(48)
        label.set_text('已收到网页，正在加载…')
        first = tab.first = FirstPage(view, tab.url,
            tab.pending_method == 'GET' and tab.safe_restore and tab.committed_response_url == tab.url,
            time.monotonic(), row, label, G.Spinner())

        def stop(*_):
            if self._first_current(tab, first) and not tab.stopped and view.is_loading():
                self.reload_stop(stop_only=True)

        def home(*_):
            if self._first_current(tab, first) and tab.stopped:
                self.show_home()

        first.stop = self._button('停止', stop, '停止加载此页 (Esc)')
        first.retry = self._button('重试', lambda *_: self._retry_first(tab, first))
        first.home = self._button('返回新标签页', home)
        row.pack_start(first.spinner, False, False, 0)
        row.pack_start(label, True, True, 0)
        for button in (first.stop, first.retry, first.home):
            row.pack_start(button, False, False, 0)
        tab.first_host.pack_start(row, False, False, 0)
        row.show_all()
        for child in (first.spinner, first.stop, first.retry, first.home):
            child.set_no_show_all(True)
        first.retry.set_visible(False)
        first.home.set_visible(False)
        first.spinner.start()
        self._update_first(tab, first.since)

    def _update_first(self, tab, now):
        first = tab.first
        if first is None or tab.stopped or not self._first_current(tab, first):
            return
        elapsed = display_seconds(now, first.since)
        if elapsed == first.seconds:
            return
        first.seconds = elapsed
        first.label.set_text(f'已收到网页，正在加载 · {elapsed} 秒')
        view = first.view
        if first.checking or not first.supported or not view.get_mapped() or not view.is_loading():
            return
        # Reuse the existing UI tick and isolated boolean-only signal. No DOM
        # data or progress guess. An unsupported API leaves ordinary load UI.
        def completed(sender, result, *_):
            first.checking = False
            try:
                value = sender.evaluate_javascript_finish(result)
                if sender is not first.view or tab.stopped or not self._first_current(tab, first):
                    return
                if not value.is_string():
                    raise ValueError('Unexpected presentation value')
                info = paint_boolean_result(value.to_string())
                if info['painted']:
                    self._release_first(tab)
                else:
                    first.supported = info['available']
            except Exception:
                first.supported = False

        try:
            if not view.get_settings().get_property('enable-javascript'):
                first.supported = False
                return
            first.checking = True
            view.evaluate_javascript(PAINT_BOOLEAN_SCRIPT, -1, PAINT_WORLD,
                                     'ynx-local-presentation', None, completed, None)
        except Exception:
            first.checking = first.supported = False

    def _load_changed(self, view, event, tab):
        if tab not in self.tabs or view is not tab.view or not self._available():
            view.stop_loading()
            return
        W = self.W
        if tab.opening:
            # The provisional view handles its own STARTED before ownership
            # transfers at COMMITTED. Keep this document's ticket after the
            # handoff, but never consume one for the local blank priming page.
            if event == W.LoadEvent.STARTED and tab.opening.admitted and not tab.stopped:
                tab.started_ticket = tab.navigation_ticket
            self._private_load_changed(view, event, tab, tab.opening)
            return
        if tab.stopped:
            if (event != W.LoadEvent.STARTED or not view.is_loading() or
                    self.private and tab.navigation_ticket is tab.started_ticket):
                return
        if event == W.LoadEvent.STARTED:
            if (tab.failed or tab.home) and tab.first_retry:
                # A cancelled history prompt has no STARTED. Keep the local
                # page visible until WebKit actually accepts the navigation.
                tab.home = False
                tab.committed = False  # The failed document is not a preview source.
            tab.started_ticket = tab.navigation_ticket
            tab.stopped = False
            tab.failed = False
            self._clear_link_hint(tab)
            self._release_first(tab)
            if not tab.first_retry:
                self._begin_prior(tab, view)
            self._start_inplace_wait(tab, view)
            tab.response_method = ''
            tab.response_url = ''
            tab.response_status = 0
            if not tab.committed:
                tab.stack.set_visible_child_name('loading')
                tab.spinner.start()
        elif event == getattr(W.LoadEvent, 'REDIRECTED', None):
            self._update_inplace_target(tab, view)
        elif event == W.LoadEvent.COMMITTED:
            self._drop_private_wait(tab, view=view)
            self._clear_link_hint(tab)
            inplace = tab.committed and not tab.internal
            self._commit_prior(tab, view)
            initial = (not self.private and tab.first_host is not None and not tab.internal
                       and tab.prior is None and (not tab.committed or tab.first_retry))
            tab.first_retry = False
            self._commit_document(view, tab)
            if initial and tab.committed and tab.first is None:
                self._show_first(tab, view)
            elif inplace and tab.prior is None:
                self._arm_link_hint(tab, view)
        elif event == W.LoadEvent.FINISHED and not tab.failed and not tab.stopped:
            if not view.is_loading():
                self._drop_private_wait(tab, view=view)
                if tab.link_hint is not None and tab.link_hint.manual:
                    self._update_link_hint(tab, time.monotonic())
                else:
                    self._clear_link_hint(tab)
                self._release_first(tab)
                tab.first_retry = False
            if tab.prior:
                if tab.prior.committed:
                    tab.prior.finished_at = time.monotonic()
                    tab.prior.finished_hidden = self.current() is not tab or not view.get_mapped()
                    self._read_prior_paint(tab, tab.prior)
                elif tab.prior.cover is None or not view.is_loading():
                    self._release_prior(tab)
            tab.pending_url = ''
            self._title(tab)
            if self.store and tab.committed and not tab.internal:
                self.store.visit(tab.url, tab.title, flush=False)
            self._persist()
        if self.current() is tab:
            self._sync()

    def _uri(self, tab):
        if tab.private_wait is not None and tab.private_wait.opening is None:
            self._update_inplace_target(tab, tab.view)
            if self.current() is tab:
                self._sync()
            return
        if tab.opening:
            uri = tab.view.get_uri() if tab.view is not None else ''
            if web_address(uri) and self.search.allows(uri):
                if tab.private_wait is not None and tab.opening.followup_started is not None:
                    self._update_inplace_target(tab, tab.view)
                else:
                    if tab.opening.handoff_complete and not same_private_target(uri, tab.pending_url):
                        tab.pending_method = ''
                    tab.pending_url = uri
                if tab.opening.presentation is not None:
                    opening = tab.opening
                    if self._adopt_document_address(tab, tab.view, opening, opening.presentation):
                        self._request_private_paint(tab, tab.view, opening, time.monotonic())
                    self._presentation_hint(tab, opening, opening.presentation)
                if self.current() is tab:
                    self._sync()
            return
        if tab in self.tabs and tab.view and tab.committed and not tab.view.is_loading() and not tab.failed:
            uri = tab.view.get_uri() or ''
            if web_address(uri):
                if tab.first and uri != tab.first.uri:
                    self._release_first(tab)
                tab.url = uri
                self._tabs_changed()
                self._persist()
        if self.current() is tab:
            self._sync()

    def _title(self, tab):
        if tab not in self.tabs or tab.view is None or tab.opening:
            return
        title = tab.view.get_title()
        tab.awaiting_title = not title
        _caption(tab, title or tab.title)
        self._tabs_changed()

    @staticmethod
    def _failed_history_available(tab):
        # A failed/unconfirmed document is not itself a return destination.
        # Only native history supplies a prior page; never synthesize a GET.
        try:
            if tab.view is None or not tab.view.can_go_back():
                return False
            item = tab.view.get_back_forward_list().get_back_item()
            return item is not None and web_address(item.get_uri())
        except (AttributeError, RuntimeError, TypeError, ValueError):
            return False

    @staticmethod
    def _can_return(tab):
        if tab.failed and tab.first_retry:
            return Browser._failed_history_available(tab)
        return bool(tab.view and (tab.committed or tab.internal or tab.view.can_go_back()))

    @staticmethod
    def _unconfirmed_document(tab):
        return bool((tab.prior is not None and tab.prior.committed)
                    or (tab.link_hint is not None and tab.link_hint.manual))

    def _leave_error(self, tab):
        if self.current() is not tab or not tab.failed:
            return
        if self._can_return(tab):
            self.go_back()
        else:
            self.show_home()

    def _error_actions(self, tab, retry):
        self._show_reconnect(tab, False)
        usable = bool(not tab.lost_route and retry and tab.pending_method == 'GET' and tab.pending_url)
        tab.retry_button.set_sensitive(usable)
        tab.retry_button.set_visible(usable)
        if getattr(tab, 'error_return', None) is not None:
            tab.error_return.set_label('返回上一页' if self._can_return(tab) else '返回新标签页')

    def _error(self, tab, message, retry=True):
        if tab not in self.tabs:
            return
        tab.route_message = ''
        self._clear_discard(tab)
        if tab.recovery is not None:
            tab.recovery.update()
        self._drop_private_wait(tab)
        if self._unconfirmed_document(tab):
            # The committed response failed before its content was confirmed.
            # Neither it nor a snapshot of its predecessor is a usable page.
            tab.first_retry = True
            tab.safe_restore = False
            self._persist()
        self._release_prior(tab)
        if tab.first is not None:
            # A response alone does not give us a previous page to return to.
            tab.first_retry = True
            tab.safe_restore = False
            self._release_first(tab)
            self._persist()
        self._discard_opening(tab)
        tab.failed, tab.home = True, False
        _empty_caption(tab, '暂时无法打开')
        tab.message = message
        if tab.spinner is not None:
            tab.spinner.stop()
        if getattr(tab, 'error_headline', None) is not None:
            tab.error_headline.set_text('连接已中断' if tab.lost_route else '暂时无法打开此页面')
        readable = friendly_error(message, route=self.route)
        tab.error_label.set_text(readable)
        tab.error_label.set_tooltip_text(str(message))
        self._error_actions(tab, retry)
        help_button = getattr(tab, 'error_connection', None)
        if help_button is not None:
            # Also works after the observation's 30-second lifetime. Opening
            # it reads current state and never retries or changes a route.
            help_button.set_visible(self.route == 'standard')
        tab.stack.set_visible_child_name('error')
        self._tabs_changed()
        if self.current() is tab:
            self._notice(readable, tab)
            self._sync()

    def _load_failed(self, view, event, uri, error, tab):
        if tab in self.tabs and view is tab.view:
            try:
                self._trace_page(tab, 'view-failed', PageTransfers._error_code(error), unbound=True)
            except Exception:
                pass
        if tab not in self.tabs or view is not tab.view or self.revoking or tab.stopped:
            return True
        # WebKit policy conversion to a download is not a document failure.
        if error.matches(self.W.PolicyError.quark(), self.W.PolicyError.FRAME_LOAD_INTERRUPTED_BY_POLICY_CHANGE):
            return True
        if tab.opening:
            if tab.opening.followup_started is not None:
                if tab.private_wait is not None and view.is_loading() and error.matches(
                        self.W.NetworkError.quark(), self.W.NetworkError.CANCELLED):
                    # A superseded load can report cancellation after the next
                    # STARTED. The current wait still owns the hard deadline.
                    return True
                if not same_private_target(uri, tab.pending_url):
                    if (web_address(uri) and same_private_target(view.get_uri(), tab.pending_url)):
                        return True
                    tab.pending_method = ''
            # A failed shell, cancellation or handshake has no automatic retry.
            self._error(tab, '私密网页加载失败：' + error.message)
            return True
        if error.matches(self.W.NetworkError.quark(), self.W.NetworkError.CANCELLED):
            return True
        if tab.pending_url and uri != tab.pending_url and view.get_uri() != uri:
            return True
        tab.pending_url = uri or tab.pending_url
        # An in-place request's method comes only from its matched main
        # response. A later iframe action with the same URI is not authority.
        wait = tab.private_wait
        if tab.first is not None:
            first = tab.first
            tab.pending_method = 'GET' if first.can_retry and uri == first.uri == view.get_uri() else ''
        elif self._unconfirmed_document(tab):
            # Same-URI frames cannot change the matched main response method,
            # whether a snapshot or an explicitly revealed view was displayed.
            tab.pending_method = 'GET' if tab.safe_restore and uri == tab.url == view.get_uri() else ''
        elif wait is None or wait.opening is not None:
            tab.pending_method = tab.request_methods.get(uri, '')
        self._error(tab, '网页加载失败：' + error.message,
                    retry=tab.pending_method == 'GET')
        return True

    def _tls_failed(self, view, uri, certificate, errors, tab):
        if tab not in self.tabs or view is not tab.view:
            return True
        tab.pending_url = uri
        tab.pending_method = ''
        self._error(tab, 'TLS 证书验证失败，连接已阻止。请检查网址或系统时间。', retry=False)
        return True

    @staticmethod
    def _retry_has_draft(tab):
        return bool(tab.editing and tab.draft.strip() and tab.draft != tab.pending_url)

    def _refresh_route_input(self, tab):
        # Presentation only. Drafts remain in this tab's memory, never in the
        # route controller, diagnostic text or another tab.
        if not tab.failed or tab.home or not tab.route_message or tab.error_label is None:
            self._clear_discard(tab)
            return
        conflict = self._retry_has_draft(tab)
        message = tab.route_message
        if conflict and not tab.lost_route:
            # Retry is deliberately hidden until the draft is resolved. Give
            # the two available actions, not the instructions for a hidden one.
            message = '地址栏草稿尚未发送。按回车提交，或放弃草稿。'
            if web_address(tab.pending_url):
                message = '地址栏草稿尚未发送。按回车提交，或放弃草稿恢复原地址。'
        elif conflict:
            # Never replace a pending registration / cleanup hold.
            message += '\n地址栏草稿尚未发送。连接后按回车提交。'
        elif tab.unsent_submission:
            message += '\n地址栏内容尚未发送。'
        tab.message = message if tab.lost_route else '连接已恢复。' + message
        tab.error_label.set_text(message)
        tab.error_label.set_tooltip_text(message)
        if conflict:
            tab.retry_button.set_sensitive(False)
            tab.retry_button.set_visible(False)
            wanted = (tab.draft, tab.pending_url)
            if tab.discard_offer != wanted:
                self._clear_discard(tab)
                # This callback owns one rendered input snapshot. Queued old
                # clicks cannot discard an edited draft or another tab's input.
                offer = tab.discard_offer = wanted
                button = self._button(
                    '放弃草稿，恢复原地址' if web_address(tab.pending_url) else '放弃草稿',
                    lambda *_: self.discard_route_draft(tab, offer),
                    '只清除此标签的未发送输入，返回原地址；不会发送请求')
                button.set_no_show_all(True)
                button.get_style_context().add_class('error-back')
                tab.retry_button.get_parent().pack_start(button, False, False, 0)
                tab.discard_button = button
            tab.discard_button.set_sensitive(True)
            tab.discard_button.set_visible(True)
        elif not tab.lost_route:
            self._clear_discard(tab)
            allowed = (self._available() and tab.pending_method == 'GET'
                       and web_address(tab.pending_url) and self.search.allows(tab.pending_url))
            tab.retry_button.set_label('重试原页')
            host = display_site_label(urlsplit(tab.pending_url).hostname or '') if web_address(tab.pending_url) else ''
            tab.retry_button.set_tooltip_text('仅重新打开原页' + ('：' + host if host else ''))
            tab.retry_button.set_sensitive(bool(allowed))
            tab.retry_button.set_visible(bool(allowed))
        else:
            self._clear_discard(tab)
            tab.retry_button.set_sensitive(False)
            tab.retry_button.set_visible(False)

        if tab.edit_draft_button is not None:
            tab.edit_draft_button.set_visible(conflict and not tab.lost_route)

    def focus_route_draft(self, tab):
        # A local editor action, never a submit, reconnect or retry gesture.
        if (self.destroying or self.revoking or tab not in self.tabs or self.current() is not tab
                or tab.home or not tab.failed or tab.lost_route or not tab.route_message
                or getattr(self, '_picker', None) is not None or not self._retry_has_draft(tab)):
            return
        self.address.grab_focus()
        self.address.select_region(0, -1)

    def _clear_discard(self, tab):
        if tab.edit_draft_button is not None:
            tab.edit_draft_button.set_visible(False)
        tab.discard_offer = None
        if tab.discard_button is not None:
            tab.discard_button.destroy()
            tab.discard_button = None

    def discard_route_draft(self, tab, offer):
        if (self.destroying or self.revoking or tab not in self.tabs or tab is not self.current()
                or tab.home or not tab.failed or not tab.route_message
                or offer is None or tab.discard_offer is not offer
                or (tab.draft, tab.pending_url) != offer or not self._retry_has_draft(tab)):
            return
        tab.draft, tab.editing, tab.unsent_submission = '', False, False
        self._refresh_route_input(tab)
        self._sync()
        # The clicked discard widget was destroyed. Give keyboard focus an
        # owned, useful destination instead of leaving it on a retired widget.
        if (not self.destroying and not self.revoking and tab in self.tabs and self.current() is tab):
            self.address.grab_focus()
            self.address.select_region(0, -1)

    def retry(self, tab):
        has_draft = self._retry_has_draft(tab)
        if tab.route_message and has_draft:
            self._notice('未重试原页：请先处理地址栏中未发送的草稿。', tab)
            return
        if tab.pending_method != 'GET' or not tab.pending_url:
            self._notice('此请求无法安全重试，请回到原页面再次操作')
            return
        # An explicit retry after a website error may reissue only the
        # proved main GET. The in-progress edit is not its input.
        draft = tab.draft
        self._load(tab, tab.pending_url)
        if has_draft and tab in self.tabs and not tab.editing and tab.draft == draft:
            tab.editing = True
            if self.current() is tab:
                self._sync()

    def show_home(self):
        tab = self.current()
        if tab:
            if tab.recovery is not None:
                tab.recovery.update()
            returning = self.private and ((tab.link_hint is not None and tab.link_hint.manual)
                                          or (tab.failed and tab.first_retry))
            tab.restore_target = ''
            tab.lost_route = False
            self._release_prior(tab)
            self._release_first(tab)
            if tab.failed:
                # Returning home retires the error and its one request. A
                # detached load must not remain retryable on the new tab.
                self._clear_discard(tab)
                self._error_actions(tab, False)
                tab.pending_url = tab.pending_method = tab.message = tab.route_message = ''
                tab.failed = tab.stopped = False
                if getattr(self, 'notice_tab', None) is tab:
                    self.notice_until = 0
                if tab.first_retry:
                    # A failure after COMMITTED may still have a native view.
                    # Back can use an earlier item, never this failed frame.
                    tab.committed = tab.safe_restore = False
                    tab.url = ''
                    if not self._failed_history_available(tab):
                        view, tab.view = tab.view, None
                        tab.first_retry = False
                        if view is not None:
                            self._forget_page_transfers(tab)
                            self._web_container(tab, view).destroy()
                    self._persist()
            elif not tab.home:
                tab.first_retry = False
            if tab.opening or tab.private_wait is not None:
                self.reload_stop()
            tab.home = True
            _empty_caption(tab, '新标签页')
            tab.stack.set_visible_child_name('home')
            if returning:
                # The visible tab is now local, not the unpainted remote title.
                # Keep the draft and native history intact.
                tab.label.set_text('新标签页')
                tab.label.set_tooltip_text('新标签页')
                if getattr(self, 'notice_tab', None) is tab:
                    self.notice_until = 0
            self._tabs_changed()
            self._sync()

    def go_back(self):
        tab = self.current()
        if not tab or not tab.view or not self._available():
            return
        if tab.opening or tab.private_wait is not None:
            self.reload_stop()
            return
        if (tab.failed or tab.home) and tab.first_retry:
            if self._failed_history_available(tab):
                # Keep the error visible until navigation actually starts. A
                # cancelled POST-history prompt must not expose the failed page.
                tab.view.go_back()
                self._tabs_changed()
                self._sync()
            else:
                self.show_home()
            return
        if (tab.home or tab.failed) and (tab.committed or tab.internal):
            tab.home = tab.failed = False
            tab.pending_url = ''
            tab.stack.set_visible_child_name('web')
            if self.private:
                tab.label.set_text(tab.title[:22])
                tab.label.set_tooltip_text(tab.title)
        elif tab.view.can_go_back():
            tab.view.go_back()
        self._tabs_changed()
        self._sync()

    def go_forward(self):
        tab = self.current()
        if tab and (tab.opening or tab.private_wait is not None):
            self.reload_stop()
            return
        if tab and tab.view and self._available() and tab.view.can_go_forward():
            tab.home = tab.failed = False
            tab.stack.set_visible_child_name('web')
            tab.view.go_forward()
        self._tabs_changed()
        self._sync()

    def reload_stop(self, *, stop_only=False):
        tab = self.current()
        if not tab or not tab.view or tab.home or not self._available():
            return
        # A late Stop/Esc must not turn into a reload, even for a finished POST.
        loading = bool(tab.opening or tab.private_wait is not None or tab.view.is_loading())
        if stop_only and not loading:
            return
        if (loading and self.private and tab.prior is not None and tab.prior.committed
                and tab.prior.cover is not None and self._prior_current(tab, tab.prior)):
            # The response has replaced native history. Stopping here must
            # not strand the user on the new, still unpainted document.
            self._reveal_link(tab, tab.prior, before_paint=True)
        manual = tab.link_hint if tab.link_hint is not None and tab.link_hint.manual else None
        if manual is not None and (not loading or manual.ended is not None):
            # A click on the Stop/Refresh control can land between the
            # WebView going idle and FINISHED. Never resubmit that response.
            self._update_link_hint(tab, time.monotonic())
            if not stop_only:
                self._notice('未重发请求。若要重新打开，请先在地址栏核对网址。', tab)
            return
        if manual is None:
            self._release_prior(tab)
        if not stop_only and tab.first is not None and tab.stopped:
            self._retry_first(tab, tab.first)
            return
        if loading:
            self._trace_page(tab, 'ui-stop')
            # Only this Nym tab's first explicit GET can return an address to
            # its editor. This is text, never a retry ticket or a queued load.
            opening = tab.opening
            stopped_address = (tab.pending_url if self.route == 'nym' and self.private
                and opening is not None and opening.previous is None
                and not tab.committed and not tab.internal and not tab.editing
                and tab.pending_method == 'GET' and web_address(tab.pending_url)
                and self.search.allows(tab.pending_url) else '')
            self._forget_page_transfers(tab)
            self._drop_private_wait(tab)
            tab.stopped = True
            if tab.opening:
                self._discard_opening(tab)
            else:
                tab.view.stop_loading()
            tab.pending_url = ''
            tab.failed = False
            if tab.spinner is not None:
                tab.spinner.stop()
            tab.home = tab.first_retry or (not tab.committed and not tab.internal)
            if tab.home:
                _empty_caption(tab, '新标签页')
                if (stopped_address and tab.view is None and not tab.editing
                        and tab in self.tabs and self._available()):
                    tab.draft, tab.editing = stopped_address, True
                    tab.stopped_address_draft = True
            tab.stack.set_visible_child_name('home' if tab.home else 'web')
            tab.first_retry = False
            if tab.first is not None:
                first = tab.first
                first.spinner.stop()
                first.spinner.set_visible(False)
                first.stop.set_visible(False)
                first.retry.set_visible(first.can_retry)
                first.home.set_visible(True)
                first.label.set_text('已停止加载，未自动重试')
                tab.safe_restore = False
                self._persist()
            if manual is not None and tab.link_hint is manual:
                self._update_link_hint(tab, time.monotonic())
            self._notice('已停止加载；地址栏已保留网址，按回车可重新打开。已发出的请求无法撤回。'
                         if tab.stopped_address_draft else '已停止加载；已发出的请求无法撤回')
        elif tab.failed:
            self.retry(tab)
        else:
            tab.view.reload()
        self._tabs_changed()
        self._sync()

    def _persist(self):
        if not self.store or self.destroying or getattr(self, 'restoring', True):
            return
        rows = [{'url': tab.url, 'title': tab.title, 'safe': tab.safe_restore}
                for tab in self.tabs if web_address(tab.url)]
        current = self.current()
        active = sum(web_address(t.url) for t in self.tabs[:self.tabs.index(current)]) if current in self.tabs else 0
        self.store.data['tabs'], self.store.data['active'] = rows, active
        try:
            self.store.save(wait=False)
        except OSError as error:
            self._notice('本地记录未保存：' + str(error))

    def _bookmark(self, *_):
        tab = self.current()
        if self.private:
            self._notice('私密窗口不写入普通书签')
            return
        if not tab or not tab.committed or not web_address(tab.url):
            self._notice('请先打开网页')
            return
        if not getattr(self.store, 'writable', True):
            self._notice('书签未保存：本地资料当前只读，原文件保持不变。')
            return
        rows = self.store.data['bookmarks']
        previous = list(rows)
        exists = any(isinstance(r, dict) and r.get('url') == tab.url for r in rows)
        rows[:] = [r for r in rows if not isinstance(r, dict) or r.get('url') != tab.url]
        if not exists:
            rows.insert(0, {'url': tab.url, 'title': tab.title})
        try:
            self.store.save()
        except OSError:
            rows[:] = previous
            self._notice('书签未保存：本地记录无法写入，请稍后重试。')
            return
        self._notice('已移除书签' if exists else '已添加书签')
        if getattr(self, 'star_button', None) is not None:
            self._sync()

    def _show_library(self, key):
        if not self.store:
            self._notice('私密窗口不读取普通历史或书签')
            return
        dialog = self.Gtk.Dialog(title='书签' if key == 'bookmarks' else '历史记录', transient_for=self.window)
        width, height = self.window.get_size()
        dialog.set_default_size(min(650, max(320, width - 60)), min(500, max(240, height - 60)))
        dialog.add_button('关闭', self.Gtk.ResponseType.CLOSE)
        scroll = self.Gtk.ScrolledWindow()
        scroll.set_policy(self.Gtk.PolicyType.NEVER, self.Gtk.PolicyType.AUTOMATIC)
        box = self.Gtk.Box(orientation=self.Gtk.Orientation.VERTICAL, spacing=4)
        box.set_border_width(10)
        rows = self.store.data[key]
        visible_rows = 0
        for row in list(rows):
            if not isinstance(row, dict):
                continue
            line = self.Gtk.Box(spacing=5)
            url = str(row.get('url', ''))
            button = self._button(str(row.get('title') or url)[:110], lambda _, u=url: self._open_saved(u, dialog))
            label = button.get_child()
            label.set_ellipsize(3)
            label.set_width_chars(1)
            label.set_max_width_chars(60)
            label.set_xalign(0)
            button.set_tooltip_text(url)
            button.set_sensitive(web_address(url) and self.search.allows(url))
            line.pack_start(button, True, True, 0)
            if key == 'bookmarks':
                remove = self._button('删除', lambda _, r=row, w=line: self._remove_bookmark(r, w))
                line.pack_start(remove, False, False, 0)
            box.pack_start(line, False, False, 0)
            visible_rows += 1
        if not visible_rows:
            box.pack_start(self.Gtk.Label(label='暂无记录'), False, False, 0)
        scroll.add(box)
        dialog.get_content_area().pack_start(scroll, True, True, 0)
        dialog.connect('response', lambda window, *_: window.destroy())
        self.dialogs.add(dialog)
        dialog.connect('destroy', lambda window: self.dialogs.discard(window))
        dialog.show_all()

    def _open_saved(self, url, dialog):
        if web_address(url) and self.search.allows(url):
            dialog.destroy()
            self._load(self.current(), url)

    def _remove_bookmark(self, row, widget):
        if not getattr(self.store, 'writable', True):
            self._notice('书签未删除：本地资料当前只读，原文件保持不变。')
            return
        rows = self.store.data['bookmarks']
        if row not in rows:
            widget.destroy()
            return
        index = rows.index(row)
        rows.remove(row)
        try:
            self.store.save()
        except OSError:
            rows.insert(min(index, len(rows)), row)
            self._notice('书签未删除：本地记录无法保存，请稍后重试。')
            return
        widget.destroy()

    def _popup_menu(self, button, rows):
        menu = self.Gtk.Menu()
        for title, callback in rows:
            item = self.Gtk.MenuItem(label=title)
            if callback is None:
                item.set_sensitive(False)
            else:
                item.connect('activate', callback)
            menu.append(item)
        menu.show_all()
        menu.popup_at_widget(button, self.Gdk.Gravity.SOUTH_WEST, self.Gdk.Gravity.NORTH_WEST, None)

    def _menu(self, button):
        rows = [('新标签  Ctrl+T', lambda *_: self.new_tab()),
                ('查找打开的标签  Ctrl+Shift+A', self._find_tab),
                ('重开关闭标签  Ctrl+Shift+T', lambda *_: self.reopen_closed_tab()),
                ('地址栏  Ctrl+L', self._focus_address),
                ('后退  Alt+←', lambda *_: self.go_back()),
                ('前进  Alt+→', lambda *_: self.go_forward()),
                ('刷新 / 停止  Ctrl+R / Esc', lambda *_: self.reload_stop()),
                ('书签', lambda *_: self._show_library('bookmarks')),
                ('下载记录  Ctrl+J', self._toggle_downloads),
                ('历史记录', lambda *_: self._show_library('history')),
                ('搜索引擎  Ctrl+K', lambda *_: self._engine_menu(self.engine)),
                ('自定义搜索引擎', self._custom_search),
                ('连接详情  Ctrl+Shift+I', self._show_connection),
                ('快捷键 / Shortcuts', self._show_shortcuts),
                ('返回模式选择页  Ctrl+Alt+0（系统快捷键）', None),
                ('关闭当前标签  Ctrl+W', lambda *_: self.close_tab(self.current())),
                ('退出当前窗口  Ctrl+Q', lambda *_: self.window.close())]
        if self.route in ('tor', 'nym') and self.private:
            rows.insert(1, ('新建轻量标签（少加载图片和样式）', self._new_reduced_tab))
        self._popup_menu(button, rows)

    def _focus_address(self, *_):
        self.address.grab_focus()
        self.address.select_region(0, -1)

    def _show_connection(self, *_):
        """Use the same anchored controls as the tab and search pickers."""
        if self.destroying:
            return
        G = self.Gtk
        self._poll(shell_only=True)
        picker, root = self._open_picker(self.route_badge, '连接详情', 328)
        root.get_style_context().add_class('route-panel')
        tab = self.current()
        ready, offer = self._ready(), self.reply_offer
        header = G.Box(orientation=G.Orientation.HORIZONTAL, spacing=8)
        header.pack_start(self._chrome_image('globe', 15, 'blue'), False, False, 0)
        name = G.Label(label=route_name(self.route), xalign=0)
        name.get_style_context().add_class('route-heading')
        header.pack_start(name, True, True, 0)
        state = G.Label(xalign=1)
        state.get_style_context().add_class('route-state')
        header.pack_end(state, False, False, 0)
        root.pack_start(header, False, False, 0)

        def paragraph(css):
            item = G.Label(xalign=0)
            item.set_line_wrap(True)
            item.set_line_wrap_mode(2)
            item.set_width_chars(1)
            item.set_max_width_chars(40)
            item.set_hexpand(True)
            item.get_style_context().add_class(css)
            return item

        note = paragraph('route-note')
        root.pack_start(note, False, False, 0)
        root.pack_start(G.Separator(), False, False, 3)
        detail = G.Expander(label='技术详情')
        detail.get_accessible().set_name('查看此窗口连接与网页接口')
        root.pack_start(detail, False, False, 0)
        extra = paragraph('route-readback')
        scroller = self._picker_scroller(175)
        flow = None
        if self.route == 'nym' and ready and self.private:
            readings = G.Box(orientation=G.Orientation.VERTICAL, spacing=5)
            flow = paragraph('route-readback')
            flow.set_no_show_all(True)
            readings.pack_start(flow, False, False, 0)
            readings.pack_start(extra, False, False, 0)
            scroller.add(readings)
        else:
            scroller.add(extra)
        detail.add(scroller)
        # This consent and button label belong to exactly the offer on screen.
        allow_retry = self.reconnect_button.get_visible() and not ready
        actions = G.Box(orientation=G.Orientation.HORIZONTAL, spacing=8)
        root.pack_start(actions, False, False, 0)
        close = self._button('完成', lambda *_: self._dismiss_route_panel(picker))
        close.get_style_context().add_class('route-done')
        if allow_retry:
            retry = self._button(self.reconnect_button.get_label(),
                lambda *_: self._retry_from_panel(picker, tab, offer),
                self.reconnect_button.get_tooltip_text())
            retry.get_style_context().add_class('route-retry')
            actions.pack_end(retry, False, False, 0)
        actions.pack_end(close, False, False, 0)

        def refresh(summary, now_ready):
            if self._picker is not picker:
                return
            if (now_ready != ready or self.current() is not tab or self.reply_offer != offer
                    or allow_retry != (self.reconnect_button.get_visible() and not now_ready)):
                self._close_picker()
                return
            short = self.route_badge.get_label()
            text = summary.removeprefix(route_name(self.route) + ' · ' + short).removeprefix(' · ')
            if not text:
                text = ('普通浏览已就绪。能否打开网站还取决于当前网络和目标网站。' if not self.private else
                        '此窗口使用独立会话。关闭后不会保存浏览历史，已下载的文件会保留。')
            if now_ready and not self.private:
                problem = _standard_problem(self.route, self.controller)
                if problem:
                    text = problem
            if state.get_text() != short:
                state.set_text(short)
            if note.get_text() != text:
                note.set_text(text)
            if flow is not None:
                text = ''
                if now_ready and detail.get_expanded():
                    observe = getattr(self.controller, 'nym_flow_details', None)
                    if callable(observe):
                        text = observe() or ''
                if flow.get_text() != text:
                    flow.set_text(text)
                    flow.set_visible(bool(text))
            if not now_ready and detail.get_expanded():
                # Refresh only the existing control snapshot. Inspecting a
                # live page is always a separate, explicit disclosure.
                diagnostic = self._offline_route_detail()
                if extra.get_text() != diagnostic:
                    extra.set_text(diagnostic)
        picker.route_changed = refresh
        # No page script or network activity when opening the ordinary panel.
        # The optional disclosure reads the pre-existing isolated-world booleans.
        detail.connect('notify::expanded', lambda widget, *_:
            self._read_route_detail(picker, tab, extra, widget.get_expanded()))
        picker.show_all()
        refresh(self._route_summary, ready)
        if self._picker is picker:
            close.grab_focus()

    def _dismiss_route_panel(self, picker):
        if self._picker is picker:
            self._close_picker()
            self.route_badge.grab_focus()

    def _retry_from_panel(self, picker, tab, offer):
        if (self.destroying or self._picker is not picker or self.current() is not tab
                or offer != self.reply_offer or not self.reconnect_button.get_visible()):
            return
        self._close_picker()
        self._reconnect()

    def _offline_route_detail(self):
        try:
            stage = self.controller.connection_stage()
        except (AttributeError, OSError, ValueError):
            stage = None
        if not isinstance(stage, str) or not stage or len(stage) > 256:
            stage = '尚未收到可核对的连接阶段。'
        return stage + '\n当前没有可核对的转发记录。'

    def _read_route_detail(self, picker, tab, extra, expanded):
        if self.destroying or self._picker is not picker:
            return
        read = picker.route_read = object()
        extra.set_text('')
        if not expanded or tab is not self.current():
            return
        ready = self._ready()
        if not ready:
            extra.set_text(self._offline_route_detail())
            return
        try:
            details = self.controller.connection_details()
        except (AttributeError, OSError, ValueError):
            details = None
        if details is None:
            text = '当前没有可核对的转发记录。暂时无法读取统计信息。'
            if tab is not None and getattr(tab, 'load_trace', None) is not None:
                try:
                    text += '\n' + tab.load_trace.detail()
                except Exception:
                    pass
            extra.set_text(text)
            return
        count, local = details
        lines = [f'此窗口已转发 {count} 个 TCP 连接，不含连通性检查。',
                 '页面网络接口仅有本机回环。' if local else '未确认页面网络隔离。',
                 '域名交由所选线路解析。' if self.private else '域名由普通网络解析。']
        view = tab.view if tab else None
        inspect = (view is not None and not tab.internal and tab.committed
                   and not tab.opening and web_address(tab.url))
        if (self.private and tab and tab.transfers is not None and not tab.stopped
                and not tab.failed and not tab.home and not tab.internal):
            lines.insert(0, tab.transfers.detail())
        if tab is not None and getattr(tab, 'load_trace', None) is not None:
            try:
                lines.append(tab.load_trace.detail())
            except Exception:
                pass
        if inspect:
            settings = view.get_settings()
            lines.append('WebRTC 引擎开关' + ('已开启' if settings.get_property('enable-webrtc') else '已关闭'))
        def display(surface):
            extra.set_text('\n'.join([*lines, surface, '以上为展开时的状态，不能证明所有流量均已验证。']))
        display('正在读取此页的 WebRTC 接口…' if inspect else '打开网页后可查看 WebRTC 接口状态。')
        if not inspect:
            return
        starting_url = tab.url
        def finish(sender, result, *_):
            try:
                data = sender.evaluate_javascript_finish(result)
                label = rtc_surface_description(data.to_string() if data.is_string() else '')
            except Exception:
                label = '此页的 WebRTC 接口状态未知'
            if self._picker is not picker or self.destroying or picker.route_read is not read:
                return
            if (self.current() is not tab or tab.view is not sender or starting_url != tab.url
                    or tab.opening or not self._ready()):
                self._close_picker()
                return
            display(label)
        try:
            view.evaluate_javascript(RTC_SURFACE_SCRIPT, -1, 'ynx-network-readback-v1',
                                     'ynx-local-interface-check', None, finish, None)
        except Exception:
            if self._picker is picker and picker.route_read is read:
                display('此页的 WebRTC 接口状态未知')

    def _show_shortcuts(self, *_):
        dialog = self.Gtk.MessageDialog(transient_for=self.window, modal=True,
            message_type=self.Gtk.MessageType.INFO, buttons=self.Gtk.ButtonsType.CLOSE,
            text='快捷键 / Shortcuts')
        dialog.format_secondary_text('\n'.join(key + '    ' + title for key, title in SHORTCUTS)
            + '\n\nCtrl+Alt 系列由虚拟机处理，本窗口不截取；Ctrl+Q 只关闭当前浏览器窗口。')
        self.dialogs.add(dialog)
        dialog.run()
        self.dialogs.discard(dialog)
        dialog.destroy()

    def _close_picker(self):
        picker = getattr(self, '_picker', None)
        if picker is not None:
            self._picker = None
            picker.destroy()

    def _open_picker(self, anchor, name, width):
        self._close_picker()
        G = self.Gtk
        picker = self._picker = G.Popover.new(anchor)
        picker.set_position(G.PositionType.BOTTOM)
        picker.get_accessible().set_name(name)
        picker.get_style_context().add_class('ynx-picker')
        root = G.Box(orientation=G.Orientation.VERTICAL, spacing=5)
        root.set_size_request(width, -1)
        root.set_border_width(8)
        picker.add(root)
        def retire(widget):
            if self._picker is widget:
                self._picker = None
        picker.connect('destroy', retire)
        picker.connect('closed', lambda widget: widget.destroy() if self._picker is widget else None)
        return picker, root

    def _picker_scroller(self, height):
        G = self.Gtk
        scroller = G.ScrolledWindow()
        scroller.set_policy(G.PolicyType.NEVER, G.PolicyType.AUTOMATIC)
        scroller.set_min_content_height(42)
        scroller.set_max_content_height(max(100, min(height, self.window.get_allocated_height() - 248)))
        scroller.set_propagate_natural_height(True)
        return scroller

    def _tab_picker(self):
        return getattr(getattr(self, '_picker', None), 'tabs_changed', None)

    def _tabs_changed(self):
        # Only actual window/tab events enqueue work. _sync also runs on a
        # route timer and must not poll the picker or reset its selection.
        notify = self._tab_picker()
        if notify:
            notify()

    def _find_tab(self, *_):
        # No server, history or cross-window search. A row holds its tab object,
        # not an index that can be reassigned by a closing page.
        if self.destroying or not self.tabs:
            return
        G = self.Gtk
        picker, root = self._open_picker(self.tab_selector, '查找打开的标签', 332)
        title = G.Label(label='查找标签页', xalign=0)
        title.get_style_context().add_class('picker-heading')
        root.pack_start(title, False, False, 0)
        entry = G.SearchEntry()
        entry.set_placeholder_text('按标题或网站查找标签')
        entry.get_accessible().set_name('在本窗口查找标签')
        entry.set_max_length(256)
        entry.set_input_hints(G.InputHints.NO_SPELLCHECK | G.InputHints.NO_EMOJI)
        root.pack_start(entry, False, False, 0)
        scroller = self._picker_scroller(350)
        root.pack_start(scroller, True, True, 0)
        rows = G.ListBox()
        rows.set_selection_mode(G.SelectionMode.SINGLE)
        rows.get_accessible().set_name('本窗口中的标签')
        scroller.add(rows)
        empty = G.Label(label='这个窗口没有匹配的标签')
        empty.set_margin_top(10)
        empty.get_style_context().add_class('muted')
        root.pack_start(empty, False, False, 0)
        rows.set_sort_func(lambda a, b, *_: a.number - b.number)

        def add_row(tab, number):
            item = G.ListBoxRow()
            item.tab, item.number, item.summary = tab, number, None
            body = G.Box(spacing=9)
            body.get_style_context().add_class('found-tab')
            item.ordinal = G.Label(label=str(number))
            item.ordinal.set_width_chars(2)
            item.ordinal.get_style_context().add_class('ordinal')
            body.pack_start(item.ordinal, False, False, 0)
            details = G.Box(orientation=G.Orientation.VERTICAL)
            body.pack_start(details, True, True, 0)
            item.caption, item.site = G.Label(xalign=0), G.Label(xalign=0)
            for label, style in ((item.caption, 'result-title'), (item.site, 'result-host')):
                label.set_ellipsize(3)
                label.set_max_width_chars(25)
                label.get_style_context().add_class(style)
                details.pack_start(label, False, False, 0)
            item.here = G.Label(label='当前')
            item.here.get_style_context().add_class('here')
            body.pack_end(item.here, False, False, 0)
            item.add(body)
            body.show_all()
            rows.add(item)
            return item

        def highlight(_, selected):
            # GTK themes may hide selection while focus stays in SearchEntry.
            for row in rows.get_children():
                style = row.get_child().get_style_context()
                (style.add_class if row is selected else style.remove_class)('active-match')

        def refresh(*, typing=False):
            if self._picker is not picker or self.destroying:
                return
            selected = rows.get_selected_row()
            old_number = selected.number if selected is not None else 1
            existing = {row.tab: row for row in rows.get_children()}
            current, query = self.current(), entry.get_text()
            matches = []
            reordered = False
            for number, tab in enumerate(self.tabs, 1):
                row = existing.pop(tab, None)
                if row is None:
                    row = add_row(tab, number)
                elif row.number != number:
                    row.number = number
                    row.ordinal.set_text(str(number))
                    reordered = True
                summary = tab_summary(tab)
                if summary != row.summary:
                    row.summary = summary
                    caption, host = summary
                    if row.caption.get_text() != caption:
                        row.caption.set_text(caption)
                    if row.site.get_text() != host:
                        row.site.set_text(host)
                    row.site.set_visible(bool(host and host != caption))
                row.here.set_visible(tab is current)
                visible = tab_matches(summary, query)
                row.set_visible(visible)
                if visible:
                    matches.append(row)
            for stale in existing.values():
                rows.remove(stale)
            if reordered:
                rows.invalidate_sort()
            if selected not in matches:
                selected = min(matches, key=lambda r: abs(r.number - old_number), default=None)
                if typing and matches:
                    selected = matches[0]
                    scroller.get_vadjustment().set_value(0)
            if rows.get_selected_row() is not selected:
                rows.select_row(selected)
            empty.set_visible(not matches)
            scroller.set_visible(bool(matches))

        queued = False

        def flush():
            nonlocal queued
            queued = False
            refresh()
            return False

        def schedule():
            # switch-page can precede the new index. Wait for this GTK turn,
            # coalescing commit + title and close + automatic replacement.
            nonlocal queued
            if not queued and self._picker is picker:
                queued = True
                self.GLib.idle_add(flush)

        picker.tabs_changed = schedule
        picker.connect('destroy', lambda widget: setattr(widget, 'tabs_changed', None))

        def choose(_list, row):
            if self._picker is not picker or row is None or not row.get_visible():
                return
            chosen = row.tab
            # Enter may race a queued removal or a new filter result. Never
            # substitute another tab for the one the user saw highlighted.
            if chosen not in self.tabs or not tab_matches(tab_summary(chosen), entry.get_text()):
                refresh()
                return
            self._close_picker()
            if chosen in self.tabs and not self.destroying:
                self._select_tab(chosen)
                if chosen.editing or chosen.home:
                    self.address.grab_focus()
                elif chosen.view is not None:
                    chosen.view.grab_focus()
        def move(_, event):
            key = self.Gdk.keyval_name(event.keyval)
            if key not in ('Down', 'Up'):
                return False
            if self._picker is not picker:
                return False
            if queued:
                refresh()
            items = [r for r in rows.get_children() if r.get_visible()]
            if items:
                active = rows.get_selected_row()
                index = items.index(active) if active in items else 0
                row = items[(index + (1 if key == 'Down' else -1)) % len(items)]
                rows.select_row(row)
                alloc = row.get_allocation()
                scroller.get_vadjustment().clamp_page(alloc.y, alloc.y + alloc.height)
            return True
        rows.connect('row-selected', highlight)
        rows.connect('row-activated', choose)
        entry.connect('activate', lambda *_: choose(rows, rows.get_selected_row()) if self._picker is picker else None)
        entry.connect('changed', lambda *_: refresh(typing=True))
        entry.connect('key-press-event', move)
        entry.connect('stop-search', lambda *_: self._close_picker() if self._picker is picker else None)
        picker.show_all()
        refresh()
        entry.grab_focus()

    def _engine_menu(self, button):
        tab = self.current()
        if tab is None or self.destroying:
            return
        G = self.Gtk
        field = tab.home_field if tab and tab.home and button is tab.home_engine else None
        picker, root = self._open_picker(button, '选择搜索引擎', 282)
        title = G.Label(label='选择本次搜索引擎', xalign=0)
        title.get_style_context().add_class('picker-heading')
        root.pack_start(title, False, False, 0)
        remember = G.CheckButton(label='将所选引擎设为' + route_name(self.route) + '模式默认')
        remember.get_style_context().add_class('picker-option')
        remember.connect('toggled', lambda check: title.set_text(
            '选择默认搜索引擎' if check.get_active() else '选择本次搜索引擎'))
        root.pack_start(remember, False, False, 0)
        root.pack_start(G.Separator(), False, False, 1)
        scroller = self._picker_scroller(375)
        root.pack_start(scroller, True, True, 0)
        rows = G.Box(orientation=G.Orientation.VERTICAL, spacing=1)
        scroller.add(rows)
        selected = tab.temporary_engine or self.search.default()
        def choose(_, key):
            if self._picker is not picker:
                return
            persist = remember.get_active()
            self._close_picker()
            if self.destroying or self.current() is not tab:
                return
            if persist:
                self._default_engine(key)
                (field if field is not None and tab.home else self.address).grab_focus()
            else:
                self._temporary(key, field if tab.home else None)
        focus = None
        for key, name in self.search.engines().items():
            row = G.Button()
            row.set_relief(G.ReliefStyle.NONE)
            row.get_style_context().add_class('engine-choice')
            body = G.Box(spacing=8)
            text = G.Label(label=name, xalign=0)
            text.set_max_width_chars(24)
            text.set_ellipsize(3)
            body.pack_start(text, True, True, 0)
            desc = name
            if key == self.search.default():
                default = G.Label(label='默认')
                default.get_style_context().add_class('result-host')
                body.pack_start(default, False, False, 0)
                desc += '，默认'
            if key == selected:
                row.get_style_context().add_class('chosen')
                desc += '，已选'
                focus = row
            body.pack_end(G.Label(label='✓' if key == selected else '  '), False, False, 0)
            row.add(body)
            row.get_accessible().set_name(desc)
            row.connect('clicked', choose, key)
            rows.pack_start(row, False, False, 0)
        picker.show_all()
        if focus is not None:
            focus.grab_focus()

    def _temporary(self, key, field=None):
        tab = self.current()
        if tab is None or key not in self.search.engines():
            return
        tab.temporary_engine = key
        self._sync()
        (field if field is not None else self.address).grab_focus()

    def _default_engine(self, key):
        try:
            self.search.set_default(key)
            tab = self.current()
            if tab is not None:
                tab.temporary_engine = None
            self._sync()
        except OSError:
            self._notice('无法保存默认引擎，请检查剩余空间及目录权限。原设置已保留。')
        except ValueError as error:
            self._notice(str(error))

    def _custom_search(self, *_):
        dialog = self.Gtk.Dialog(title='自定义搜索引擎', transient_for=self.window, flags=self.Gtk.DialogFlags.MODAL)
        dialog.add_button('取消', self.Gtk.ResponseType.CANCEL)
        dialog.add_button('保存', self.Gtk.ResponseType.OK)
        name, template = self.search.custom()
        namefield = self.Gtk.Entry(text=name or '')
        templatefield = self.Gtk.Entry(text=template or '')
        templatefield.set_placeholder_text('HTTPS 地址，使用 {query} 代表搜索词')
        box = dialog.get_content_area()
        box.set_spacing(10)
        box.set_border_width(15)
        box.pack_start(self.Gtk.Label(label='名称'), False, False, 0)
        box.pack_start(namefield, False, False, 0)
        box.pack_start(templatefield, False, False, 0)
        dialog.show_all()
        self.dialogs.add(dialog)
        while dialog.run() == self.Gtk.ResponseType.OK:
            try:
                self.search.set_custom(namefield.get_text(), templatefield.get_text())
                break
            except ValueError as error:
                self._notice(str(error))
                templatefield.set_tooltip_text(str(error))
        self.dialogs.discard(dialog)
        dialog.destroy()
        self._sync()

    def _refresh_route_options(self):
        choices = route_choices(self.controller)
        if choices == getattr(self, 'route_options', ROUTES):
            return
        self.route_options = choices
        self._changing_routes = True
        try:
            self.mode.remove_all()
            for key, name in choices.items():
                self.mode.append(key, name)
            if self.route in choices:
                self.mode.set_active_id(self.route)
            else:
                self.mode.set_active(-1)
        finally:
            self._changing_routes = False

    def _mode_change(self, combo):
        if getattr(self, '_changing_routes', False):
            return
        mode = combo.get_active_id()
        choices = route_choices(self.controller)
        if mode and mode not in choices:
            self._notice('当前未提供此模式，未启动新的连接。')
            combo.set_active_id(self.route if self.route in choices else None)
            return
        if mode and mode != self.route:
            try:
                self.controller.launch(mode)
            except Exception as error:
                self._notice('无法打开模式：' + str(error))
            combo.set_active_id(self.route)

    def _cancel(self, *_):
        try:
            if bool(self.controller.ready()) or not self.controller.is_connecting() or bool(self.controller.ready()):
                return
        except Exception:
            return
        self._revoke()
        try:
            # _revoke may refresh status through UI callbacks. Do not turn a
            # just-completed connection into an implicit disconnect.
            if bool(self.controller.ready()):
                self._notice('连接已完成，未断开连接。当前加载已停止，可手动重试。')
                return
            self.controller.cancel()
        except Exception as error:
            self._notice('取消失败：' + str(error))

    def _disconnect(self, *_):
        if not self.private or not self._ready():
            return
        # Withdraw this window's permission before stopping views or the backend.
        self.user_disconnected = True
        self.disconnect_issue = ''
        self._revoke()
        try:
            self.controller.cancel()
        except Exception as error:
            self.disconnect_issue = '连接退出结果尚未确认；页面已停止联网。'
            self._notice('页面已停止联网；断开请求失败：' + str(error))

    def _reconnect(self, *_):
        if self.route not in route_choices(self.controller):
            self._notice('当前未提供此模式，未重新启动连接。')
            return
        was_paused = getattr(self, 'user_disconnected', False)
        try:
            if self._ready() or not self.controller.can_retry():
                return
            self._revoke()
            self.user_disconnected = False
            self.disconnect_issue = ''
            try:
                # Use only the offer that was shown on this button. A click
                # made before a status transition must not opt into a reset.
                ticket = getattr(self, 'reply_offer', None)
                if ticket is None:
                    self.controller.reconnect()
                else:
                    self.controller.reconnect(new_reply=ticket)
            except Exception:
                self.user_disconnected = was_paused
                raise
        except Exception as error:
            self._notice('重连失败：' + str(error))

    def _show_reconnect(self, tab, enabled):
        button = getattr(tab, 'reconnect', None)
        if button is None:
            return
        if enabled:
            offer = getattr(self, 'reply_offer', None)
            action = '新会话重连' if offer is not None else '重新连接'
            if tab.reconnect_offer != offer:
                button.set_label(action)
                button.set_tooltip_text(
                    '使用新的回复存储连接 Nym。先前的请求不会重发。' if offer is not None
                    else '仅恢复当前窗口的网络。网页需手动重试。')
                tab.reconnect_offer = offer
        else:
            tab.reconnect_offer = NO_RECONNECT_ACTION
        button.set_sensitive(enabled)
        button.set_visible(enabled)

    def _reconnect_from_error(self, tab):
        if (self.destroying or tab not in self.tabs or tab is not self.current()
                or not tab.lost_route or not tab.failed or tab.home
                or tab.reconnect_offer is NO_RECONNECT_ACTION
                or tab.reconnect_offer != getattr(self, 'reply_offer', None)):
            return
        self._show_reconnect(tab, False)
        self._reconnect()

    def _cancel_from_error(self, tab):
        if (not self.destroying and not self.revoking and tab in self.tabs and tab is self.current()
                and tab.lost_route and tab.failed and not tab.home and tab.recovery is not None
                and tab.recovery.busy and self.cancel_button.get_visible()):
            self._cancel()  # Rechecks the live controller, including a just-completed connection.

    def _sync_route_line(self, tab):
        if not hasattr(self, '_route_line_needed'):
            return
        centered = (tab.lost_route and tab.failed and not tab.home and not self._route_live
                    and tab.recovery is not None and bool(tab.recovery.heading))
        self.route_label.set_visible(self._route_line_needed and not centered)

    def _show_route_loss(self, tab, connecting, hold=None, *, stage='', retryable=True, context_state=''):
        # The interrupted request remains sealed in memory. Only presentation
        # changes here. A new context and an explicit user action are required.
        if not tab.lost_route or not tab.failed:
            return
        detail = stage.removeprefix(route_name(self.route) + ' · ').strip()
        paused = getattr(self, 'user_disconnected', False)
        has_page = tab.pending_method == 'GET' and bool(tab.pending_url)
        if context_state:
            headline, detail = context_state, ''
            message = '网页仍暂停，未重发之前的请求。'
        elif hold:
            headline = '连接已暂停'
            message = hold
            # A gateway timeout during registration carries both the first
            # cause and an unknown outcome. Preserve each statement once.
            cleanup = '。上次连接尚未确认退出，请关闭此窗口后重新打开。'
            if detail.endswith(cleanup):
                # The first stop predates the unresolved cleanup. Its cause
                # is still valid, but its original retry advice is obsolete.
                detail = detail.removesuffix(cleanup).removesuffix('，请重新连接')
                detail = detail.removesuffix('。请确认宿主网络稳定后重新连接')
            else:
                detail = detail.removesuffix(hold).rstrip('。')
        elif connecting:
            headline = '正在重新连接 ' + route_name(self.route)
            message = '网页已暂停。连接恢复后，由你决定是否重新打开。'
            if self.private:
                message = ('此页已暂停。连接恢复后，可手动重试。' if has_page
                           else '不会重发之前的操作。连接恢复后，请重新输入网址或搜索词。')
        else:
            headline = '连接已中断'
            message = self._interrupted_message(tab)
            # Match the existing localized controller observations for copy
            # only. No button or permission is inferred from a string.
            if self.private:
                if paused:
                    headline = '此窗口已断开连接'
                    detail = getattr(self, 'disconnect_issue', '') or ('' if retryable else '正在等待连接退出。')
                elif detail.rstrip('。') == '宿主报告网络暂不可用。恢复网络后请重新连接':
                    headline = '连接已中断' if retryable else '等待主机网络恢复'
                    detail = ('上次中断时主机报告网络不可用。现在可尝试重新连接。' if retryable
                              else '主机报告网络暂不可用。请检查电脑的网络连接。')
                elif self.route == 'nym' and detail.rstrip('。') == '连接网关时，安全握手或 WebSocket 升级超时':
                    headline = '无法连接 Nym 网关'
                elif detail.rstrip('。') == '已取消连接':
                    headline, detail = '已取消连接', ''
                if not retryable:
                    message = '网页已暂停，未重发之前的请求。'
                elif getattr(self, 'reply_offer', None) is not None:
                    message = ('点「新会话重连」恢复网络，再点「重试」打开此页。' if has_page
                               else '新会话不会重发之前的操作。连接后，请重新输入网址或搜索词。')
        # Only the known, fixed controller cause may be disclosed. Keep a
        # registration/cleanup hold visible even with details collapsed.
        diagnosis = ''
        if (self.route == 'nym' and not connecting and
                detail.rstrip('。') == '连接网关时，安全握手或 WebSocket 升级超时'):
            diagnosis, detail = detail.rstrip('。'), '与网关建立安全连接超时。'
        old_message = tab.route_message
        tab.route_message = message
        changed = False
        if tab.recovery is not None:
            changed = tab.recovery.update(headline, detail, connecting and not hold, diagnosis)
        if not changed and old_message == message:
            self._refresh_route_input(tab)
            return
        if getattr(self, 'notice_tab', None) is tab and getattr(self, 'notice_message', '') == tab.message:
            self.notice_until = 0
        if self.private:
            tab.title = headline if connecting or context_state else '私密连接已停止'
            self._tabs_changed()
            tab.label.set_text(tab.title)
            tab.label.set_tooltip_text(tab.title)
        tab.message = message
        if tab.error_headline is not None:
            tab.error_headline.set_text(headline)
        tab.error_label.set_text(message)
        tab.error_label.set_tooltip_text(message)
        self._refresh_route_input(tab)

    @staticmethod
    def _interrupted_message(tab):
        retry = tab.pending_method == 'GET' and bool(tab.pending_url)
        return ('当前窗口已停止联网。' +
                ('重新连接后，点「重试」打开原网页。' if retry else '重新连接后，请重新输入网址或搜索词。'))

    def _reconnected_tab(self, tab):
        # The old WebView was destroyed. A fresh route permits an explicit
        # safe retry only, never a replay of the interrupted request.
        if not getattr(tab, 'lost_route', False) or self.context is None or not self._ready():
            return
        allowed = (tab.pending_method == 'GET' and web_address(tab.pending_url) and
                   self.search.allows(tab.pending_url))
        tab.lost_route = False
        if tab.recovery is not None:
            tab.recovery.update()
        if self.private:
            tab.title = '连接已恢复'
            self._tabs_changed()
            tab.label.set_text(tab.title)
            tab.label.set_tooltip_text(tab.title)
        detail = '网页尚未重新打开。点「重试原页」打开此标签。' if allowed else '之前的操作未重发。请重新输入网址或搜索词。'
        tab.route_message = detail
        tab.message = '连接已恢复。' + detail
        if getattr(tab, 'error_headline', None) is not None:
            tab.error_headline.set_text('连接已恢复')
        tab.error_label.set_text(detail)
        tab.error_label.set_tooltip_text(tab.message)
        self._error_actions(tab, allowed)
        self._refresh_route_input(tab)
        if tab is self.current():
            self._notice(tab.message, tab)

    def _poll(self, *, shell_only=False):
        if self.destroying:
            return False
        if getattr(self, 'store', None) and self.store.take_error():
            self._notice('本地记录未能写入。请检查可用空间。')
        self._refresh_route_options()
        ready = self._ready()
        try:
            text = self.controller.status()
        except Exception:
            text = '无法读取连接状态'
        try:
            connecting = bool(self.controller.is_connecting())
            retryable = bool(self.controller.can_retry())
        except Exception:
            connecting = retryable = False
        offered = self.route in route_choices(self.controller)
        paused = getattr(self, 'user_disconnected', False)
        hold = None if ready else getattr(self.controller, 'retry_hold', lambda: None)()
        if not isinstance(hold, str):
            hold = None
        if not offered:
            text = '组合模式未开放，当前页面已停止联网。'
            retryable = False
        elif hold:
            # A requested disconnect must not mask a terminal unknown outcome.
            retryable = connecting = False
        elif ready and self.private and getattr(self, 'response_timeouts', 0) >= 2:
            text = '连续等待网页响应超时，可重试网页，或断开连接后重新连接。'
        elif paused:
            waiting = '已停止此窗口联网；等待连接退出，未自动重试。'
            retry = '已停止此窗口联网；可点击重新连接，之后手动重试网页。'
            text = getattr(self, 'disconnect_issue', '') or (retry if retryable and not connecting else waiting)
        # This is the controller's existing localized phase, before adding
        # window-level button guidance to the detailed summary.
        stage = text if isinstance(text, str) else ''
        ticket = None
        if self.route == 'nym' and not ready and retryable and not connecting and offered:
            ticket = getattr(self.controller, 'new_reply_offer', lambda: None)()
        if ticket is not None:
            text = (('连接已断开' if paused else text) + '。新会话不会重发之前的请求。')
        if ticket != getattr(self, 'reply_offer', None):
            self.reconnect_button.set_label('新会话重连' if ticket is not None else '重新连接')
            self.reconnect_button.set_tooltip_text(
                '保留此窗口的 Nym 身份和网关，使用新的回复存储。旧请求不会自动重发。'
                if ticket is not None else '重新建立所选线路，不会自动提交旧请求')
        self.reply_offer = ticket
        cancellable = connecting and not paused and offered
        can_reconnect = retryable and not connecting and offered
        summary = connection_status(self.route, ready, cancellable, can_reconnect, text)
        line = connection_detail(summary, self.route, ready, cancellable, can_reconnect)
        if getattr(self, '_route_summary', None) != summary:
            self._route_summary = summary
            self.route_label.set_text(line)
            # The line already wraps fully. Avoid a second floating copy
            # under the mouse during bootstrap, especially as seconds tick.
            self.route_label.set_tooltip_text(None if connecting and not ready else summary)
        badge = getattr(self, 'route_badge', None)
        if badge is not None:
            live = ready and offered and not paused
            waiting = connecting and not paused and offered and not live
            short = _route_ready_text(self.route) if live else ('正在连接' if waiting else '未连接')
            caption = route_name(self.route) + ' · ' + short
            if badge.get_label() != short:
                badge.set_label(short)
                badge.get_accessible().set_name(caption + '，查看连接详情')
                state = badge.get_style_context()
                state.remove_class('blocked')
                state.remove_class('connecting')
                if not live:
                    state.add_class('connecting' if waiting else 'blocked')
            badge.set_tooltip_text(summary + '\n点击查看连接详情')
            # The mode button and badge own the generated state. Keep the
            # cause and any live warning unless the recovery view shows it.
            self._route_live = live
            self._route_line_needed = bool(line)
        self.mode.set_tooltip_text(summary + '\n新模式在独立环境打开')
        self.cancel_button.set_visible(not ready and connecting and not getattr(self, 'user_disconnected', False))
        self.reconnect_button.set_visible(not ready and not connecting and retryable)
        disconnect = getattr(self, 'disconnect_button', None)
        if disconnect is not None:
            disconnect.set_visible(self.private and ready)
        refresh = getattr(getattr(self, '_picker', None), 'route_changed', None)
        if refresh:
            refresh(summary, ready and offered and not paused)
        context_state = ''
        if not ready and (self.context is not None or any(tab.private_wait is not None for tab in self.tabs)):
            self._revoke()
        elif ready and self.context is not None:
            now = time.monotonic()
            self._retire_download_views(now)
            for tab in list(self.tabs):
                if self.private and tab.transfers is not None and self._end_interrupted_preview(tab):
                    continue
                if tab.opening and tab.opening.timed_out(now):
                    note = ('浏览器页面启动超时。' if tab.opening.local_deadline is not None
                            else '网页请求没有启动。')
                    self._error(tab, note + '请手动重试。')
                elif tab.private_wait is not None:
                    self._check_private_wait(tab, tab.private_wait, now)
                if tab.first is not None:
                    self._update_first(tab, now)
                if tab.link_hint is not None:
                    self._update_link_hint(tab, now)
                if tab.opening and tab.opening.presentation is not None:
                    self._request_private_paint(tab, tab.view, tab.opening, now)
                if self.route in ('tor', 'nym') and (tab.slow_action is not None or tab.transfers is not None):
                    self._update_slow_action(tab, now)
        elif ready and self.context is None and not shell_only:
            try:
                self._make_context()
                for tab in list(self.tabs):
                    if getattr(tab, 'lost_route', False):
                        self._reconnected_tab(tab)
                current = self.current()
                if current is not None and current.restore_target:
                    self._resume_selected(current)
            except Exception as error:
                context_state = '无法创建浏览环境'
                self._notice('无法创建浏览上下文：' + str(error))
            if not self.private:
                self.GLib.idle_add(self._warm_standard_view)
        if ready and self.private and self.context is None:
            # The route can be ready before WebKit. Do not leave a stale
            # reconnect or cancel control on any tab while waiting for it.
            for tab in self.tabs:
                if getattr(tab, 'lost_route', False):
                    self._show_reconnect(tab, False)
                    self._show_route_loss(tab, False, context_state=context_state or '正在准备浏览环境')
        elif not ready:
            for tab in self.tabs:
                if getattr(tab, 'lost_route', False):
                    self._show_route_loss(tab, connecting and offered and not paused, hold,
                                          stage=stage, retryable=offered and retryable and not connecting)
                    self._show_reconnect(tab, bool(offered and retryable and not connecting
                                                   and tab.failed and not tab.home))
        for tab in list(self.tabs):
            self._finish_home_light(tab)
        self._sync()
        return True

    def _revoke(self):
        if self.revoking:
            return
        self._close_picker()
        self.response_timeouts = 0
        if (self.context is None and not self.download_views and not self.downloads and not self.dialogs and
                all(t.view is None and t.opening is None for t in self.tabs)):
            # Before the first connection there is nothing to revoke. The same
            # is true after a loss that was already handled by _poll.
            return
        self.revoking = True
        for dialog in list(self.dialogs):
            dialog.response(self.Gtk.ResponseType.CANCEL)
        for download in list(self.downloads):
            self._cancel_download(download)
        self._retire_download_views(0, shutdown=True, revoke=True)
        for tab in list(self.tabs):
            self._clear_load_trace(tab)
            self._forget_page_transfers(tab)
            self._release_prior(tab)
            self._release_first(tab)
            tab.first_retry = False
            self._discard_opening(tab, revoke=True)
            if tab.view is not None:
                tab.view.stop_loading()
                tab.view.terminate_web_process()
                self._web_container(tab, tab.view).destroy()
                tab.view = None
            candidate = tab.pending_url if tab.pending_method == 'GET' else ''
            if not candidate and tab.safe_restore and web_address(tab.url):
                candidate = tab.url
            candidate = candidate if web_address(candidate) and self.search.allows(candidate) else ''
            # Keep the ordinary saved document and all tabs. Private addresses are
            # only an in-memory manual retry candidate; neither mode auto-replays.
            if self.private:
                if tab.stopped_address_draft:
                    tab.draft, tab.editing, tab.stopped_address_draft = '', False, False
                tab.url = ''
                if not tab.editing:
                    tab.draft = ''
                tab.title = '私密连接已停止'
                tab.label.set_tooltip_text(tab.title)
                tab.safe_restore = False
                self.closed_tabs.clear()
            tab.label.set_text(tab.title[:22])
            tab.pending_url = candidate
            tab.pending_method = 'GET' if candidate else ''
            tab.restore_target = ''
            tab.committed = False
            tab.request_methods.clear()
            tab.lost_route = True
            self._error(tab, self._interrupted_message(tab), retry=False)
        if self.context is not None and self.context_signal is not None:
            self.context.disconnect(self.context_signal)
        self.context_signal = None
        self.context = self.manager = None
        self.revoking = False
        self._sync()

    def close_tab(self, tab):
        if tab not in self.tabs:
            return
        if not self._tab_picker():
            self._close_picker()
        self._clear_load_trace(tab)
        if tab.stopped_address_draft:
            tab.draft, tab.editing, tab.stopped_address_draft = '', False, False
        self._drop_private_wait(tab)
        self._release_prior(tab)
        self._release_first(tab)
        tab.first_retry = False
        self._discard_opening(tab)
        index = self.tabs.index(tab)
        active = self.current()
        parent, tab.local_result_parent = tab.local_result_parent, None
        record = retained_record(tab) if not self.private else None
        if record is not None:
            self.closed_tabs.append((record, index))
            del self.closed_tabs[:-MAX_CLOSED_TABS]
        self.tabs.remove(tab)
        for child in self.tabs:
            if child.local_result_parent is tab:
                child.local_result_parent = None
        self.notebook.remove_page(index)
        if tab.header is not None:
            tab.header.destroy()
        if tab.view:
            tab.view.stop_loading()
            tab.view.destroy()
        if not self.tabs and not self.destroying:
            self.new_tab()
        elif active in self.tabs:
            self.notebook.set_current_page(self.tabs.index(active))
        elif active is tab:
            for index, candidate in enumerate(self.tabs):
                if candidate is parent:
                    self.notebook.set_current_page(index)
                    break
        self._tabs_changed()
        self._persist()
        self._sync()

    def reopen_closed_tab(self):
        if self.private or not self.closed_tabs:
            self._notice('没有可重开的普通标签；私密窗口不保留关闭记录')
            return
        if len(self.tabs) >= MAX_TABS:
            self._notice('请先关闭部分标签后再重开')
            return
        record, index = self.closed_tabs.pop()
        tab = self.new_tab()
        if tab is None:
            self.closed_tabs.append((record, index))
            return
        self.tabs.remove(tab)
        index = min(index, len(self.tabs))
        self.tabs.insert(index, tab)
        self.notebook.reorder_child(tab.page, index)
        if tab.header is not None:
            self.tab_strip.reorder_child(tab.header, index)
        self.notebook.set_current_page(index)
        tab.url, tab.title, tab.safe_restore = record['url'], record['title'], record['safe']
        tab.label.set_text(tab.title[:22])
        if record['safe'] and self._available() and self.search.allows(tab.url):
            self._load(tab, tab.url)
        else:
            tab.home = False
            self._error(tab, '已重开保存地址。未重放未知请求或表单；请在地址栏按回车明确打开地址。', retry=False)
        self._tabs_changed()
        self._persist()
        self._sync()

    def _download_started(self, context, download):
        if context != self.context or not self._available():
            download.cancel()
            return
        if self.download_views:
            origin = download.get_web_view()
            if origin in self.download_views:
                self.download_views[origin] = 0
        request = download.get_request()
        if not self.search.allows(request.get_uri()):
            download.cancel()
            return
        row = self.Gtk.Box(spacing=8)
        label = self.Gtk.Label(label='等待选择保存位置', xalign=0)
        label.set_line_wrap(True)
        label.set_line_wrap_mode(2)
        label.set_width_chars(1)
        label.set_max_width_chars(90)
        label.set_selectable(True)
        row.pack_start(label, True, True, 0)
        cancel = self._button('取消', lambda *_: self._cancel_download(download))
        row.pack_start(cancel, False, False, 0)
        self.download_box.pack_start(row, False, False, 0)
        self.download_box.reorder_child(row, 0)
        self._show_downloads()
        row.show_all()
        self.downloads[download] = {'row': row, 'label': label, 'cancel': cancel,
                                    'cancelled': False, 'failed': False, 'stage': None, 'target': None}
        download.set_allow_overwrite(False)
        download.connect('decide-destination', self._destination)
        download.connect('notify::estimated-progress', self._download_progress)
        download.connect('failed', self._download_failed)
        download.connect('finished', self._download_finished)

    def _destination(self, download, filename):
        state = self.downloads.get(download)
        response = download.get_response()
        if (not state or state['cancelled'] or state['failed'] or state.get('chooser')
                or state['stage'] is not None or not self._available() or not response
                or response.get_status_code() >= 400 or not self.search.allows(response.get_uri())):
            self._cancel_download(download)
            return True
        G = self.Gtk
        # WebKitGTK >= 2.40 keeps this decision pending when we return True.
        # A recursive Gtk.Dialog.run() lets stop, failure and teardown reenter
        # WebKit while its original decide-destination frame is still live.
        try:
            directory = default_download_directory()
            dialog = G.FileChooserDialog(title='保存下载文件', transient_for=self.window,
                                         action=G.FileChooserAction.SAVE, modal=True)
            state['chooser'] = dialog
            self.dialogs.add(dialog)
            dialog.add_buttons('取消', G.ResponseType.CANCEL, '保存', G.ResponseType.OK)
            dialog.set_default_response(G.ResponseType.OK)
            if not dialog.set_current_folder(str(directory)):
                raise ValueError('无法选中下载目录')
            dialog.set_current_name(suggested_name(filename))
            dialog.connect('response', lambda owner, answer:
                           self._download_choice(download, state, owner, answer))
            dialog.connect('destroy', lambda owner:
                           self._chooser_destroyed(download, state, owner))
            dialog.show()
        except Exception as error:
            self._notice('下载目录不可用：' + str(error))
            self._cancel_download(download)
        return True

    def _dismiss_chooser(self, state):
        dialog = state.pop('chooser', None)
        if dialog is not None:
            self.dialogs.discard(dialog)
            dialog.destroy()

    def _chooser_destroyed(self, download, state, dialog):
        self.dialogs.discard(dialog)
        if state.get('chooser') is dialog:
            state.pop('chooser')
            if self.downloads.get(download) is state:
                self._cancel_download(download)

    def _download_choice(self, download, state, dialog, answer):
        if self.downloads.get(download) is not state or state.get('chooser') is not dialog:
            return
        try:
            target = dialog.get_filename() if answer == self.Gtk.ResponseType.OK else None
        except Exception:
            self._notice('未能读取保存位置，请重新选择。')
            target = None
        finally:
            self._dismiss_chooser(state)
        if (not target or state['cancelled'] or state['failed'] or not self._available()
                or self.downloads.get(download) is not state):
            if self.downloads.get(download) is state and not state['failed']:
                self._cancel_download(download)
            return
        response = download.get_response()
        if (not response or response.get_status_code() >= 400
                or not self.search.allows(response.get_uri())):
            self._cancel_download(download)
            return
        try:
            target = Path(target)
            if target.exists() or target.is_symlink():
                raise ValueError('文件已存在，请选择新名称；原文件未修改')
            directory = Path(tempfile.mkdtemp(prefix='.ynx-download-', dir=target.parent))
            stage = directory / 'payload.part'
            state['stage'], state['target'] = stage, target
            download.set_destination(stage.as_uri())
            if self.downloads.get(download) is state and not (state['failed'] or state['cancelled']):
                state['label'].set_text('下载中：' + target.name)
        except Exception as error:
            self._notice('无法保存：' + str(error))
            self._cancel_download(download)

    def _download_progress(self, download, *_):
        state = self.downloads.get(download)
        if state and not state['cancelled'] and not state['failed']:
            percent = int(download.get_estimated_progress() * 100)
            state['label'].set_text('下载中 ' + str(percent) + '% · ' + str(download.get_received_data_length()) + ' 字节')

    def _cancel_download(self, download):
        state = self.downloads.get(download)
        if state:
            if state['cancelled'] or state['failed']:
                return
            state['cancelled'] = True
            self._dismiss_chooser(state)
            state['label'].set_text('已取消下载')
            state['cancel'].set_sensitive(False)
        download.cancel()
        if state:
            self._clean_stage(state)

    def _clean_stage(self, state):
        stage = state.get('stage')
        if stage:
            try:
                stage.unlink(missing_ok=True)
                stage.parent.rmdir()
            except OSError as error:
                self._notice('下载临时文件清理失败：' + str(error))
            state['stage'] = None

    def _download_failed(self, download, error):
        state = self.downloads.get(download)
        if state:
            state['failed'] = True
            self._dismiss_chooser(state)
            state['label'].set_text('已取消下载' if state['cancelled'] else friendly_error(error.message, '下载', route=self.route))
            state['label'].set_tooltip_text(str(error.message))

    def _download_finished(self, download):
        state = self.downloads.pop(download, None)
        if not state:
            return
        self._dismiss_chooser(state)
        stage = state['stage']
        item = None
        try:
            if not state['cancelled'] and not state['failed']:
                if not self._available():
                    state['label'].set_text('连接已中断，未保存文件。请重新连接后再试。')
                    return
                if not stage or not stage.is_file() or not state.get('target'):
                    state['label'].set_text('下载结束时没有可保存的文件，请重试。')
                    return
                response = download.get_response()
                headers = response.get_http_headers() if response else None
                encoding = (headers.get_one('Content-Encoding') or '') if headers else ''
                length = headers.get_one('Content-Length') if headers else None
                declared = int(length) if length and length.isascii() and length.isdecimal() else None
                size = completed_download_size(stage, download.get_received_data_length(), declared, encoding)
                # Atomic no-overwrite publication on the selected filesystem.
                os.link(stage, state['target'])
                location = str(state['target'])
                summary = '已保存：' + location + ' · ' + str(size) + ' 字节'
                state['label'].set_text(summary)
                state['label'].set_tooltip_text(summary)
                self._notice(summary)
                if not self.private and self.route == 'standard' and self.store:
                    try:
                        item = self.store.add_download(location, size)
                    except (OSError, ValueError):
                        self._notice('文件已保存，未能写入下载记录')
        except (OSError, ValueError) as error:
            state['label'].set_text(friendly_error(str(error), '下载', route=self.route))
            state['label'].set_tooltip_text(str(error))
        finally:
            self._clean_stage(state)
            state['cancel'].set_sensitive(False)
            row = state.get('row')
            if row is not None:
                # A later show_all() must not bring back Cancel for a
                # completed item or keep its WebKit download alive.
                state['cancel'].destroy()
                self._add_dismiss_download(row, item)

    def _key(self, window, event):
        modifiers = self.Gdk.ModifierType
        key = self.Gdk.keyval_name(event.keyval) or ''
        action = shortcut_action(key,
            control=bool(event.state & modifiers.CONTROL_MASK),
            shift=bool(event.state & modifiers.SHIFT_MASK),
            alt=bool(event.state & modifiers.MOD1_MASK),
            super_key=bool(event.state & (modifiers.SUPER_MASK | modifiers.META_MASK)))
        if getattr(self, '_picker', None) is not None:
            if key == 'Escape':
                self._close_picker()
                return True
            keep_finder = self._tab_picker() and action and (action.startswith('tab-') or
                action in ('new', 'reopen', 'close', 'next-tab', 'previous-tab', 'last-tab'))
            if action and not keep_finder:
                self._close_picker()
        if action == 'connection':
            self._show_connection()
        elif action == 'find-tab':
            self._find_tab()
        elif action == 'engines':
            tab = self.current()
            self._engine_menu(tab.home_engine if tab and tab.home and tab.home_field is not None
                              and tab.home_field.has_focus() else self.engine)
        elif action == 'address':
            self.address.grab_focus()
            self.address.select_region(0, -1)
        elif action == 'new':
            self.new_tab()
        elif action == 'reopen':
            self.reopen_closed_tab()
        elif action == 'close':
            self.close_tab(self.current())
        elif action == 'bookmark':
            self._bookmark()
        elif action == 'downloads':
            self._toggle_downloads()
        elif action and (action.startswith('tab-') or action == 'last-tab'):
            index = len(self.tabs) - 1 if action == 'last-tab' else int(action.split('-', 1)[1]) - 1
            if 0 <= index < len(self.tabs):
                self.notebook.set_current_page(index)
        elif action == 'quit':
            self.window.close()
        elif action == 'reload':
            self.reload_stop()
        elif action in ('next-tab', 'previous-tab'):
            if self.tabs:
                index = (self.notebook.get_current_page() + (-1 if action == 'previous-tab' else 1)) % len(self.tabs)
                self.notebook.set_current_page(index)
        elif action == 'stop':
            tab = self.current()
            if not tab or not tab.view or not (tab.opening or tab.view.is_loading()):
                return False
            self.reload_stop(stop_only=True)
        elif action == 'back':
            self.go_back()
        elif action == 'forward':
            self.go_forward()
        else:
            return False
        return True

    def _close(self, *_):
        if self.destroying:
            return False
        self._close_picker()
        self._persist()
        if self.store and self.store.writable:
            try:
                self.store.save()
            except OSError:
                dialog = self.Gtk.MessageDialog(transient_for=self.window, modal=True,
                    message_type=self.Gtk.MessageType.WARNING, buttons=self.Gtk.ButtonsType.NONE,
                    text='无法保存最后的浏览记录')
                dialog.format_secondary_text('上次保存的记录仍然保留。可返回检查磁盘空间，或放弃这次未保存的更改。')
                dialog.add_button('继续浏览', self.Gtk.ResponseType.CANCEL)
                dialog.add_button('退出且不保存', self.Gtk.ResponseType.ACCEPT)
                dialog.set_default_response(self.Gtk.ResponseType.CANCEL)
                answer = dialog.run()
                dialog.destroy()
                if answer != self.Gtk.ResponseType.ACCEPT:
                    return True
        self.destroying = True
        self._cancel_paint_wait()
        if self.timer:
            self.GLib.source_remove(self.timer)
        for dialog in list(self.dialogs):
            dialog.response(self.Gtk.ResponseType.CANCEL)
            dialog.destroy()
        for download in list(self.downloads):
            self._cancel_download(download)
        self._retire_download_views(0, shutdown=True)
        for tab in self.tabs:
            self._clear_load_trace(tab)
            if tab.stopped_address_draft:
                tab.draft, tab.editing, tab.stopped_address_draft = '', False, False
            self._release_prior(tab)
            self._release_first(tab)
            self._discard_opening(tab)
            if tab.view:
                tab.view.stop_loading()
                tab.view.destroy()
        if self.context is not None and self.context_signal is not None:
            self.context.disconnect(self.context_signal)
        self.context_signal = None
        self.context = self.manager = None
        self.closed_tabs.clear()
        if getattr(self, 'asset_rules', None) is not None:
            self.asset_rules.close()
        if self.store:
            self.store.close()
        if self.Gtk.main_level() > 0:
            self.Gtk.main_quit()
        return False


def run(route, controller):
    """Normal guest entry. Returns when this process's sole window closes."""
    import gi
    gi.require_version('Gtk', '3.0')
    gi.require_version('WebKit2', '4.1')
    from gi.repository import Gtk, Gdk, GLib
    from search.engines import Search
    browser = Browser(route, controller, Gtk, Gdk, GLib, None, Search)
    Gtk.main()
    return browser
