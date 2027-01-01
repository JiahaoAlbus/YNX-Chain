"""Offline integration of Browser and WebKitGTK main-frame navigation.

Requires a disposable network namespace with only loopback, an unprivileged
account, a disposable home, X11 and a private dbus session. No transport
process, Tor, Nym, or public website participates. Waits use real clocks.
Append --wait-preview-limit to keep the CSS response pending for the full
visual limit. Without it the user explicitly selects "显示新页".
--stop-unpainted exercises Esc before paint. --stop-covered clicks the
preview's Stop button directly instead of revealing the page.
The ordinary --stop-unpainted branch also checks a queued background Reveal
click, owned keyboard activation/focus and the existing preview button bounds.
--failed-preview and --failed-first reset a committed document while CSS is
pending. Check the error action, native history or return to an empty tab.
"""
import json
import os
from pathlib import Path
import socket
import socketserver
import struct
import sys
import threading
import time
from types import SimpleNamespace

import gi
gi.require_version('Gtk', '3.0')
gi.require_version('WebKit2', '4.1')
from gi.repository import Gtk, Gdk, GLib, WebKit2
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from ui.browser import Browser, PRIVATE_RESPONSE_SECONDS
from search.engines import Search

HOST = 'main.invalid'
LANDING = 'landing.invalid'
SOURCE = 'http://' + HOST + '/source'
TARGET = 'http://' + HOST + '/final'
DESTINATION = 'http://' + LANDING + '/visible'
DOC = b"""<!doctype html><title>Starting page</title>
<h1>Controlled document</h1>
<a id="stop" href="/cancelled">stop</a>
<a id="stall" href="/late">timeout</a>
<a id="final" href="/jump">jump</a>
<a id="middle" href="/middle">intermediate</a>
<a id="meta" href="/meta">refresh</a>
<a id="styled" href="http://landing.invalid/styled">styled</a>
<a id="hidden" href="http://landing.invalid/hidden">background</a>
<a id="broken" href="http://landing.invalid/truncated">controlled failure</a>"""
events = []
faults = []
# The first-paint suite imports the same proxy without this CLI's stop flags.
stop_unpainted = stop_covered = failed_preview = failed_first = False
first_snapshot = threading.Event()
finish_jump = threading.Event()
meta_snapshot = threading.Event()
style_snapshot = threading.Event()
resource_status_snapshot = threading.Event()
finish_style = threading.Event()
failure_headers = threading.Event()
failure_body = threading.Event()
tick = time.monotonic
origin = tick()


def note(event, **details):
    events.append(dict(event=event, ms=round((tick() - origin) * 1000), **details))
    print(json.dumps(events[-1], ensure_ascii=False), flush=True)


class Session:
    """UI fixture only. Cannot attach a real controller or open another mode."""
    def ready(self):
        return True

    def status(self):
        return '隔离控件测试'

    def can_retry(self):
        return False

    def is_connecting(self):
        return False

    def attach(self, window):
        self.window = window

    def launch(self, mode):
        raise AssertionError("unexpected new mode")


class Proxy(socketserver.StreamRequestHandler):
    def handle(self):
        try:
            self.respond()
        except Exception as exc:
            faults.append(exc)

    def respond(self):
        self.connection.settimeout(5)
        version, n = self.rfile.read(2)
        assert version == 5 and 0 in self.rfile.read(n)
        self.wfile.write(b'\x05\0')
        assert self.rfile.read(4) == b'\x05\x01\0\x03'
        host = self.rfile.read(self.rfile.read(1)[0]).decode('ascii')
        assert host in (HOST, LANDING) and self.rfile.read(2) == b'\0P'
        self.wfile.write(b'\x05\0\0\x01\x7f\0\0\x01\x00\x50')
        # WebKit may open a spare connection and leave it idle after the
        # SOCKS handshake. Only allow silence before the first HTTP byte.
        # Partial requests still fail and each expected GET is counted.
        try:
            first = self.rfile.read(1)
        except TimeoutError:
            note('idle_tunnel_closed_before_http')
            return
        if not first:
            return
        line = first + self.rfile.readline(1499)
        method, path, _ = line.decode('ascii').strip().split()
        allowed = (('/source', '/cancelled', '/late', '/jump', '/final', '/favicon.ico', '/middle', '/meta')
                   if host == HOST else ('/visible', '/meta-stop', '/favicon.ico', '/styled', '/style.css',
                                         '/hidden', '/hidden.css', '/pending.png', '/truncated', '/truncated.css'))
        assert method == 'GET' and path in allowed
        for _ in range(90):
            field = self.rfile.readline(4096)
            if field == b'\r\n':
                break
            assert field
        else:
            raise AssertionError('unexpected headers')
        note('request', path=path)
        if path == '/truncated':
            assert failure_headers.wait(12)
            content = (b'<!doctype html><title>Incomplete</title>'
                       b'<link rel="stylesheet" href="/truncated.css"><h1>Incomplete document</h1>')
            # Make WebKit receive a full data chunk before closing the main
            # response. Short prefixes may wait for EOF in the network process.
            content += b'<!--' + b'x' * (128 * 1024) + b'-->'
            self.wfile.write(b'HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nConnection: close\r\nContent-Length: '
                             + str(len(content) + 1024).encode('ascii') + b'\r\n\r\n' + content)
            self.wfile.flush()
            assert failure_body.wait(12)
            # Simulate a real connection loss. Some WebKitGTK/libsoup
            # versions accept a half-close after Content-Length as EOF.
            self.connection.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack('ii', 1, 0))
            self.connection.close()
            note('controlled_main_connection_reset')
            return
        if (path in ('/late', '/cancelled', '/meta-stop', '/hidden.css', '/pending.png', '/truncated.css')
                or (path == '/style.css' and stop_unpainted)):
            self.connection.settimeout(135)
            try:
                assert self.connection.recv(1) == b""
            except ConnectionResetError:
                pass
            note('peer_closed', path=path)
            return
        code = b'200 OK'
        kind = b'text/html'
        if path == '/jump':
            code = b'302 Found\r\nLocation: /final'
        content = DOC if path == '/source' else (
            b'<!doctype html><title>Arrived</title><p>Arrived</p>' if path == '/final' else b'')
        if path == '/middle':
            assert first_snapshot.wait(12)
            # A page with nonzero layout but no visible content may forward
            # via script. A sized empty body is not proof of a displayed site.
            content = (b'<!doctype html><style>body {min-height:100vh}</style>'
                       b'<body>\n<!-- forwarding -->\n<script>setTimeout(()=>location.replace("'
                       + DESTINATION.encode('ascii') + b'"),1600)</script>\n</body>')
        elif path == '/meta':
            assert meta_snapshot.wait(12)
            content = (b'<!doctype html><meta http-equiv="refresh" content="0;url=http://'
                       + LANDING.encode('ascii') + b'/meta-stop"><body>\n<!-- empty -->\n</body>')
        elif path == '/visible':
            assert finish_jump.wait(12)
            content = b'<!doctype html><title>Destination</title><p>A visible destination.</p>'
            if resource_status_snapshot.is_set():
                content += b'<img src="/pending.png" alt="controlled pending image">'
        elif path in ('/styled', '/hidden'):
            if path == '/styled':
                assert style_snapshot.wait(12)
            sheet = b'/style.css' if path == '/styled' else b'/hidden.css'
            content = (b'<!doctype html><title>Awaiting styles</title><link rel="stylesheet" href="'
                       + sheet + b'"><body><h1>Controlled heading</h1>')
            if path == '/styled' and resource_status_snapshot.is_set():
                content += b'<img src="/pending.png" alt="controlled pending image">'
            content += b'</body>'
        elif path == '/style.css':
            assert finish_style.wait(58)
            kind = b'text/css'
            content = b'h1 { color: navy; }'
        self.wfile.write(b'HTTP/1.1 ' + code + b'\r\nContent-Type: ' + kind + b'\r\nConnection: close\r\nContent-Length: '
                         + str(len(content)).encode('ascii') + b'\r\n\r\n' + content)


def until(test, seconds=12):
    end = tick() + seconds
    while tick() < end:
        if faults:
            raise faults[0]
        if test():
            return
        if not GLib.MainContext.default().iteration(False):
            time.sleep(.008)
    raise TimeoutError('no expected WebKit state')


def observed(kind, path):
    return sum(e['event'] == kind and e.get('path') == path for e in events)


def run(mode, timeout, wait_limit=False):
    browser = Browser(mode, Session(), Gtk, Gdk, GLib, WebKit2, Search)
    tab = browser.current()
    until(lambda: browser.context is not None)
    if failed_first:
        try:
            url = 'http://' + LANDING + '/truncated'
            browser._load(tab, url)
            until(lambda: observed('request', '/truncated') == 1 and tab.opening)
            view = tab.view
            assert not view.get_settings().get_property('enable-webrtc')
            assert view.get_context().get_sandbox_enabled()
            failure_headers.set()
            until(lambda: tab.opening and tab.opening.presentation
                  and tab.opening.presentation.committed and observed('request', '/truncated.css') == 1)
            failure_body.set()
            until(lambda: tab.failed)
            until(lambda: observed('peer_closed', '/truncated.css') == 1)
            assert tab.pending_method == 'GET' and tab.pending_url == url
            assert tab.view is None and tab.opening is None and not tab.committed
            assert tab.error_return.get_mapped() and tab.error_return.get_label() == '返回新标签页'
            assert tab.retry_button.get_mapped() and tab.retry_button.get_sensitive()
            assert browser.current() is tab
            tab.error_return.clicked()
            until(lambda: tab.home and not tab.failed)
            assert tab.stack.get_visible_child_name() == 'home'
            assert not tab.message and not tab.pending_method and not tab.pending_url
            assert not tab.retry_button.get_visible() and not tab.retry_button.get_sensitive()
            assert not browser.back.get_sensitive()
            assert observed('request', '/truncated') == observed('request', '/truncated.css') == 1
            note('failed_first_returned', mode=mode, home=True, automaticRetries=0)
        finally:
            failure_headers.set()
            failure_body.set()
            browser.window.close()
            until(lambda: browser.destroying)
        return
    browser._load(tab, SOURCE)
    until(lambda: tab.committed and not tab.opening and tab.view.get_title() == 'Starting page')
    view = tab.view
    assert not view.get_settings().get_property('enable-webrtc')
    assert view.get_context().get_sandbox_enabled()
    assert browser.manager.get_tls_errors_policy() == WebKit2.TLSErrorsPolicy.FAIL
    note("source_ready", mode=mode)

    def click(name):
        view.evaluate_javascript("document.getElementById('" + name + "').click()", -1, None, None, None, None, None)

    def key(name, state=0):
        event = SimpleNamespace(keyval=Gdk.keyval_from_name(name), state=state)
        assert browser._key(browser.window, event)

    def select(number):
        key(str(number), Gdk.ModifierType.CONTROL_MASK)
        until(lambda: browser.current() is browser.tabs[number - 1] and browser.current().page.get_mapped())

    def covered(original):
        assert tab.prior is original and original.cover and original.banner
        assert original.origin == HOST and original.surface is not None
        assert original.cover.get_parent() is tab.page and original.banner.get_parent() is tab.page
        assert original.cover.get_mapped() and original.banner.get_mapped()
        assert not view.get_sensitive() and '上页预览' in original.banner.get_children()[0].get_text()

    if failed_preview:
        try:
            other = browser.new_tab()
            select(1)
            click('broken')
            until(lambda: observed('request', '/truncated') == 1 and tab.prior
                  and tab.prior.surface is not None)
            prior = tab.prior
            failure_headers.set()
            until(lambda: prior.committed and observed('request', '/truncated.css') == 1)
            assert not view.get_sensitive() and prior.cover.get_mapped()
            failure_body.set()
            try:
                until(lambda: tab.failed)
            except TimeoutError:
                note('failed_preview_timed_out', mode=mode, loading=view.is_loading(),
                     mainFailed=tab.transfers.main_failed, mainEnded=tab.transfers.main_ended,
                     mainError=tab.transfers.main_error, committed=prior.committed)
                raise
            until(lambda: observed('peer_closed', '/truncated.css') == 1)
            assert tab.first_retry and not tab.safe_restore
            assert browser.current() is tab and other.home and other.view is None
            assert tab.error_return.get_label() == '返回上一页'
            assert tab.error_return.get_mapped() and tab.error_return.get_sensitive()
            tab.error_return.clicked()
            until(lambda: not tab.failed and tab.url == SOURCE and view.get_title() == 'Starting page')
            assert browser.current() is tab and tab.view is view and not tab.home
            assert tab.prior is None and prior.surface is None
            assert observed('request', '/truncated') == observed('request', '/truncated.css') == 1
            note('failed_preview_returned', mode=mode, nativeHistory=True, sameView=True,
                 unrelatedTabUnchanged=other.home, automaticRetries=0)
        finally:
            failure_headers.set()
            failure_body.set()
            browser.window.close()
            until(lambda: browser.destroying)
        return

    def awaiting_styles():
        click('styled')
        until(lambda: observed('request', '/styled') and tab.prior and tab.prior.surface is not None)
        original = tab.prior
        style_snapshot.set()
        until(lambda: observed('request', '/style.css') and tab.url == 'http://' + LANDING + '/styled'
              and view.get_title() == 'Awaiting styles')
        until(lambda: tick() - original.since >= 1.3)
        covered(original)
        until(lambda: tab.transfers and tab.transfers.main_ended and tab.transfers.total > tab.transfers.ended)
        assert not tab.transfers.main_failed and '项资源' in browser._page_transfer_note(tab)
        assert original.banner.get_children()[2].get_label() == '停止'
        note('blocked_styles_preview', mode=mode, main=tab.transfers.main_ended,
             pending=tab.transfers.total - tab.transfers.ended, failed=tab.transfers.errors)
        if stop_covered:
            original.banner.get_children()[2].clicked()
            assert original.surface is None and original.cover is None and original.banner is None
            return
        if not wait_limit:
            reveal = original.banner.get_children()[1]
            # Reuse this preview and the same pending CSS request. A queued
            # old button event must not reveal a hidden tab or select it.
            other = browser.new_tab()
            until(lambda: browser.current() is other and not view.get_mapped())
            reveal.clicked()
            assert browser.current() is other and tab.prior is original
            assert original.cover is not None and not view.get_sensitive()
            select(1)
            until(lambda: original.banner.get_mapped())
            window = browser.window
            for button in original.banner.get_children()[1:]:
                assert button.get_mapped() and button.get_sensitive()
                x, y = button.translate_coordinates(window, 0, 0)
                w, h = button.get_allocated_width(), button.get_allocated_height()
                assert 0 <= x < x + w <= window.get_allocated_width()
                assert 0 <= y < y + h <= window.get_allocated_height()
            reveal.grab_focus()
            until(lambda: window.get_focus() is reveal)
            assert reveal.activate(), 'native Reveal widget has no activation'
            until(lambda: window.get_focus() is view)
            assert observed('request', '/source') == observed('request', '/styled') == 1
            assert observed('request', '/style.css') == 1
            note('preview_reveal_owned_focus', mode=mode, backgroundRevealBlocked=True,
                 width=window.get_allocated_width(), mainRequests=1, assetRequests=1)
        until(lambda: tab.prior is None and tab.link_hint and tab.link_hint.row
              and tab.link_hint.row.get_mapped(), 46 if wait_limit else 5)
        elapsed = tick() - original.since
        assert not wait_limit or elapsed >= 40
        assert original.surface is None and original.cover is None and original.banner is None
        assert tab.link_hint.row.get_parent() is tab.first_host
        assert view.get_sensitive() and view.is_loading() and tab.stack.get_visible_child_name() == 'web'
        assert '秒' in tab.link_hint.label.get_text() and 'invalid' not in tab.link_hint.label.get_text()
        note('styles_loading_inline', mode=mode, waited=round(elapsed, 2), manual=not wait_limit)

    if stop_unpainted:
        try:
            awaiting_styles()
            if not stop_covered:
                key("Escape")
            until(lambda: observed('peer_closed', '/style.css') and tab.stopped)
            hint = tab.link_hint
            assert hint and hint.ended is not None and hint.row.get_mapped(), 'no stopped-page controls'
            assert '已停止' in hint.label.get_text() and not hint.spinner.get_visible()
            assert hint.home.get_mapped() and not hint.stop.get_visible()
            assert browser.reload_icon == 'view-refresh-symbolic'
            # No implicit resubmit from another refresh, tab change or delayed load callback.
            key('r', Gdk.ModifierType.CONTROL_MASK)
            key('t', Gdk.ModifierType.CONTROL_MASK)
            until(lambda: browser.current() is not tab)
            select(1)
            until(lambda: hint.home.get_mapped())
            assert tab.stopped and tab.link_hint is hint and '正在加载' not in browser._page_status(tab)
            hint.home.clicked()
            until(lambda: tab.home and tab.link_hint is None)
            assert tab.stack.get_visible_child_name() == 'home' and not tab.prior
            assert observed('request', '/source') == observed('request', '/styled') == 1
            assert observed('request', '/style.css') == 1
            note('unpainted_link_stopped', mode=mode, waitedForExpiry=wait_limit, onPreview=stop_covered,
                 requestsAfterStop=0, returnedHome=True)
        finally:
            style_snapshot.set()
            finish_style.set()
            browser.window.close()
            until(lambda: browser.destroying)
        return

    click('stop')
    until(lambda: observed('request', '/cancelled') and tab.private_wait is not None
          and '新页面' in browser.status.get_text())
    assert tab.view is view and tab.private_wait.opening is None and tab.committed
    note('wait_visible')
    browser.reload_stop()
    until(lambda: tab.private_wait is None and not view.is_loading())
    assert not tab.failed and tab.url == SOURCE and view.get_title() == 'Starting page'
    until(lambda: observed('peer_closed', '/cancelled') == 1, 5)
    note('cancel_kept_document', closed=True)
    if timeout:
        click('stall')
        until(lambda: observed('request', '/late') and tab.private_wait is not None)
        started = tab.private_wait.started
        limit = PRIVATE_RESPONSE_SECONDS[mode]
        until(lambda: tab.failed or not view.is_loading(), limit + 12)
        note('after_stall', elapsed=round(tick() - started, 2), failed=tab.failed,
             counter=browser.response_timeouts, retry=tab.retry_button.get_sensitive())
        assert tab.failed and not tab.retry_button.get_sensitive()
        assert not tab.retry_button.get_visible()
        assert tab.error_return.get_visible() and tab.error_return.get_label() == '返回上一页'
        assert 'GET' not in tab.error_label.get_text()
        assert tab.private_wait is None and browser.response_timeouts == 1
        assert tick() - started >= limit
        until(lambda: observed('peer_closed', '/late') == 1, 5)
        tab.error_return.clicked()
        until(lambda: not tab.failed and tab.view is view and view.get_title() == 'Starting page')
    click('final')
    until(lambda: tab.committed and tab.url == TARGET and tab.view.get_title() == 'Arrived')
    assert tab.private_wait is None and tab.view is view and not tab.failed
    assert observed('request', '/late') == int(timeout) and observed('request', '/cancelled') == 1
    assert observed('request', '/jump') == observed('request', '/final') == 1
    note('redirect_ok', mode=mode, late_peer_closed=observed('peer_closed', '/late'))
    browser._load(tab, SOURCE)
    until(lambda: tab.committed and not tab.opening and tab.view.get_title() == 'Starting page')
    view = tab.view
    other = browser.new_tab()
    assert other.home and other.prior is None
    select(1)
    until(lambda: view.get_mapped())
    click('middle')
    try:
        until(lambda: observed('request', '/middle') and tab.prior and tab.prior.surface is not None)
        original = tab.prior
        first_snapshot.set()
        until(lambda: observed('request', '/visible') and tab.private_wait is not None)
        note('intermediate', same=tab.prior is original, cover=bool(tab.prior and tab.prior.cover))
        covered(original)
        select(2)
        until(lambda: not view.get_mapped() and browser.address.get_text() == '')
        assert other.home and other.prior is None and browser.address.get_text() == ''
        # Let late frame callbacks and the normal observer run offscreen.
        frame = []
        GLib.timeout_add(360, lambda: frame.append(True))
        until(lambda: frame)
        assert tab.prior is original and not original.cover.get_mapped() and not original.banner.get_mapped()
        select(1)
        until(lambda: view.get_mapped())
        covered(original)
        assert tab.view is view and tab.private_wait and tab.url == 'http://' + HOST + '/middle'
        note('switch_retained_source_preview', mode=mode)
    finally:
        first_snapshot.set()
        finish_jump.set()
    until(lambda: view.get_title() == 'Destination' and tab.prior is None and view.get_sensitive())
    assert tab.url == DESTINATION and original.surface is None and original.banner is None
    assert observed('request', '/middle') == observed('request', '/visible') == 1
    note('intermediate_released', mode=mode)
    # This time the intermediate document commits on the hidden tab. Stopping
    # its cross-origin request must not reissue it or reactivate old controls.
    browser._load(tab, SOURCE)
    until(lambda: tab.committed and not tab.opening and tab.view.get_title() == 'Starting page')
    view = tab.view
    click('meta')
    try:
        until(lambda: observed('request', '/meta') and tab.prior and tab.prior.surface is not None)
        original = tab.prior
        select(2)
        until(lambda: not view.get_mapped())
        assert other.home and other.prior is None
    finally:
        meta_snapshot.set()
    until(lambda: tab.url == 'http://' + HOST + '/meta')
    select(1)
    until(lambda: observed('request', '/meta-stop') and tab.private_wait and view.get_mapped())
    covered(original)
    key('Escape')
    until(lambda: observed('peer_closed', '/meta-stop') and not view.is_loading())
    assert observed('request', '/meta') == observed('request', '/meta-stop') == 1
    assert tab.prior is None and tab.private_wait is None and view.get_sensitive() and tab.stopped
    assert original.surface is None and original.banner is None and original.cover is None
    note('hidden_commit_cancelled', mode=mode)

    # A genuine nonempty document, with a render-blocking stylesheet. The
    # heading and a successful main response are not evidence of first paint.
    browser._load(tab, SOURCE)
    until(lambda: tab.committed and not tab.opening and tab.view.get_title() == 'Starting page')
    view = tab.view
    try:
        awaiting_styles()
    finally:
        style_snapshot.set()
        finish_style.set()
    until(lambda: not view.is_loading() and tab.link_hint is None)
    assert not tab.failed and not tab.stopped and view.get_sensitive() and tab.view is view
    assert observed('request', '/styled') == observed('request', '/style.css') == 1
    note('styles_completed', mode=mode)

    # A navigation that starts on an unmapped WebView must not capture the
    # selected tab's pixels. On return its real Stop button cancels only it.
    browser._load(tab, SOURCE)
    until(lambda: tab.committed and not tab.opening and tab.view.get_title() == 'Starting page')
    view = tab.view
    select(2)
    until(lambda: not view.get_mapped() and browser.address.get_text() == '')
    click('hidden')
    until(lambda: observed('request', '/hidden.css') and tab.url == 'http://' + LANDING + '/hidden')
    assert tab.prior is None and other.home and other.link_hint is None and other.prior is None
    select(1)
    until(lambda: tab.link_hint and tab.link_hint.row and tab.link_hint.row.get_mapped())
    assert tab.prior is None and view.get_sensitive() and view.is_loading()
    stop = tab.link_hint.row.get_children()[2]
    assert stop.get_label() == '停止'
    stop.clicked()
    until(lambda: observed('peer_closed', '/hidden.css') and not view.is_loading())
    assert tab.link_hint is None and tab.prior is None and tab.stopped
    assert observed('request', '/hidden') == observed('request', '/hidden.css') == 1
    assert tab.transfers is None
    note('no_preview_stopped', mode=mode)
    browser.window.close()
    until(lambda: browser.destroying)
    if faults:
        raise faults[0]


if __name__ == '__main__':
    assert __debug__ and os.getuid() != 0 and os.getenv("YNX_TEMPORARY_DISPLAY") == "1"
    assert [name for _, name in socket.if_nameindex()] == ['lo']
    assert Path.home().resolve().parent.is_relative_to(Path('/tmp'))
    assert sys.argv[1] in ('tor', 'nym') and sys.argv[2] in ('cancel', 'timeout')
    assert sys.argv[3:] in ([], ['--wait-preview-limit'], ['--stop-unpainted'],
                            ['--stop-unpainted', '--wait-preview-limit'], ['--stop-covered'],
                            ['--failed-preview'], ['--failed-first'])
    failed_preview = '--failed-preview' in sys.argv[3:]
    failed_first = '--failed-first' in sys.argv[3:]
    stop_covered = '--stop-covered' in sys.argv[3:]
    stop_unpainted = stop_covered or '--stop-unpainted' in sys.argv[3:]
    assert not (stop_unpainted or failed_preview or failed_first) or sys.argv[2] == 'cancel'
    old_hook = sys.excepthook
    def trap(t, v, tb):
        faults.append(v)
        old_hook(t, v, tb)
    sys.excepthook = trap
    socketserver.ThreadingTCPServer.allow_reuse_address = True
    with socketserver.ThreadingTCPServer(('127.0.0.1', 19050), Proxy) as server:
        server.daemon_threads = True
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            run(sys.argv[1], sys.argv[2] == 'timeout', '--wait-preview-limit' in sys.argv[3:])
        finally:
            server.shutdown()
    note('offline_gtk_pass', network='loopback only')
