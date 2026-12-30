"""Address and search handling for the Linux UI. This module never opens sockets."""
import base64
import hashlib
import html
import ipaddress
import json
import os
from pathlib import Path
import re
import stat
import tempfile
import time
import unicodedata
from urllib.parse import parse_qsl, quote, unquote, urlsplit, urlunsplit

# The same endpoint and engine as BrowserSearchProvider and BrowserEmbeddedSearch.
# https://raw.githubusercontent.com/duckduckgo/duckduckgo-help-pages/master/_docs/privacy/no-tracking.md
ONION = "duckduckgogg42xjoc72x3sjasowoarfbgcmvfimaftt6twagswzczad.onion"
APPS = {
    "bing": ("Bing", "https://www.bing.com/search?q={query}"),
    "google": ("Google", "https://www.google.com/search?q={query}"),
    "yandex": ("Yandex", "https://yandex.com/search/?text={query}"),
    "ddg": ("DuckDuckGo", "https://duckduckgo.com/?q={query}"),
}
TOR_SEARCH = ("DuckDuckGo · onion", "https://" + ONION + "/?q={query}")
TOR_LITE = ("DuckDuckGo Lite · onion", "https://" + ONION + "/lite/?q={query}")
HTTPS_LITE = ("DuckDuckGo Lite", "https://lite.duckduckgo.com/lite/?q={query}")
DOTS = str.maketrans({k: "." for k in "。．｡"})
PROTOCOL = re.compile(r"^([A-Za-z][A-Za-z0-9+.-]*):")
LABEL = re.compile(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?")
HEX = re.compile(r"%(?![0-9A-Fa-f]{2})")
LOCAL_PINS = {
    "portable-doc-search.js": "7a3f76bdd0ed8aa44ae328c142e423c1556e6a410025f66b307a55cd59a3357d",
    "python-docs.json": "65337250511a9a7024af0543cc7538764ccf837996f7acbd8d1788119b201ea0",
}


def unsafe_chars(text):
    return any(unicodedata.category(c) in ("Cc", "Cs", "Cf") for c in text)


def mentions_onion(text):
    # Never recover from an unparseable onion address by making a keyword search.
    for _ in range(5):
        normalized = unicodedata.normalize("NFKC", text).translate(DOTS).casefold()
        normalized = "".join(c for c in normalized if not c.isspace() and not unsafe_chars(c))
        if ".onion" in normalized:
            return True
        decoded = unquote(text)
        if decoded == text:
            return False
        text = decoded
    return True


def onion_domain(host):
    if not host.endswith(".onion"):
        return False
    service = host.split(".")[-2]
    if not re.fullmatch(r"[a-z2-7]{56}", service):
        return False
    raw = base64.b32decode(service.upper())
    return (raw[-1] == 3 and
            hashlib.sha3_256(b".onion checksum" + raw[:32] + b"\x03").digest()[:2] == raw[32:34])


def normalize_host(host):
    if not host or unsafe_chars(host) or any(c in host for c in "%@/\\ #?"):
        raise ValueError("网址中的主机名无效")
    host = host.translate(DOTS).removesuffix(".")
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        name = host.encode("idna").decode("ascii").lower()
        labels = name.split(".")
        if (len(name) > 253 or len(labels) < 2 or not all(LABEL.fullmatch(s) for s in labels)
                or labels[-1] in {"localhost", "local", "internal", "home", "lan", "arpa"}
                or re.fullmatch(r"(?:\d+|0x[0-9a-f]+)", labels[-1])):
            raise ValueError("请使用完整的互联网地址")
        if labels[-1] == "onion" and not onion_domain(name):
            raise ValueError("请核对完整的 v3 onion 地址")
        return name
    if not ip.is_global or ip.is_multicast:
        raise ValueError("虚拟机版不连接本地或保留地址")
    return str(ip)


def checked_url(url, route):
    if (not isinstance(url, str) or len(url) > 16384 or unsafe_chars(url) or "\\" in url
            or not url.lower().startswith(("http://", "https://"))):
        raise ValueError("仅支持 HTTP 和 HTTPS 网页")
    p = urlsplit(url)
    if (not p.hostname or "@" in p.netloc or p.netloc.endswith(":")
            or "%" in p.netloc or p.port == 0):
        raise ValueError("请核对网址，移除内嵌的账号和密码")
    host = normalize_host(p.hostname)
    if host.endswith(".onion") and route not in ("tor", "chain"):
        raise ValueError("此地址需要 Tor，请手动打开 Tor 窗口")
    if route not in ("tor", "chain") and mentions_onion(url):
        raise ValueError("此地址包含 onion 名称，请在 Tor 窗口打开")
    if route != "standard":
        try:
            ipaddress.ip_address(host)
        except ValueError:
            pass
        else:
            raise ValueError("隐私窗口请使用域名，避免在本机解析网址")
    authority = ("[" + host + "]") if ":" in host else host
    if p.port is not None:
        authority += ":" + str(p.port)
    return urlunsplit((p.scheme, authority,
                       quote(p.path, safe="/:%@!$&'()*+,;=-._~"),
                       quote(p.query, safe="/:?@!$&'()*+,;=-._~%"),
                       quote(p.fragment, safe="/:?@!$&'()*+,;=-._~%")))


def is_onion_address(text):
    """Local eligibility for offering a blank Tor window, never a destination."""
    if not isinstance(text, str) or len(text) > 16384 or unsafe_chars(text):
        return False
    value = text.strip()
    if not mentions_onion(value):
        return False
    if value.startswith("//"):
        value = "https:" + value
    elif not value.lower().startswith(("http://", "https://")):
        if any(c.isspace() for c in value):
            return False
        value = "https://" + value
    try:
        host = urlsplit(checked_url(value, "tor")).hostname
        return bool(host and onion_domain(host))
    except (UnicodeError, ValueError):
        return False


def validated_engine(name, template, route):
    if not isinstance(name, str) or not isinstance(template, str):
        raise ValueError("请填写名称和搜索地址")
    name, template = name.strip(), template.strip()
    if (not name or len(name) > 40 or unsafe_chars(name) or name.casefold() in
            {v[0].casefold() for v in APPS.values()} |
            {"ynx search", "firefox", TOR_SEARCH[0].casefold(), TOR_LITE[0].casefold(), HTTPS_LITE[0].casefold()}):
        raise ValueError("请为自定义引擎取一个不同的名称")
    if (len(template) > 2048 or template.count("{query}") != 1 or HEX.search(template)
            or any(c.isspace() for c in template) or "#" in template
            or not template.lower().startswith("https://")):
        raise ValueError("请填写含一个 {query} 参数的 HTTPS 地址")
    checked_url(template.replace("{query}", "test"), route)
    parts = urlsplit(template)
    fields = parse_qsl(parts.query, keep_blank_values=True, strict_parsing=True, errors="strict")
    if (not any(x.partition("=")[2] == "{query}" for x in parts.query.split("&"))
            or sum(v == "{query}" for _, v in fields) != 1
            or len({k for k, _ in fields}) != len(fields)
            or any(not k or unsafe_chars(k) or "{query}" in k for k, _ in fields)):
        raise ValueError("请使用单独的参数，例如 ?q={query}，不要重复参数名")
    return name, template


def _read_private(path, limit):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as f:
        info = os.fstat(fd)
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid()
                or info.st_mode & 0o022 or info.st_size > limit):
            raise ValueError("本机配置不可读")
        blob = f.read(limit + 1)
        if len(blob) > limit or len(blob) != info.st_size:
            raise ValueError("配置读取期间变动")
    return json.loads(blob)


def _assets():
    values = []
    for file, expected in LOCAL_PINS.items():
        raw = (Path(__file__).parent / file).read_bytes()
        if hashlib.sha256(raw).hexdigest() != expected:
            raise ValueError("本机索引版本不匹配")
        values.append(raw.decode("utf-8"))
    return values


def _evaluate(query, snapshot):
    # Reuse the very same Search JS and title catalog as the native app.
    # Raw strings are data values, never executable source.
    import gi
    gi.require_version("JavaScriptCore", "4.1")
    from gi.repository import JavaScriptCore as JSC
    engine, catalog = _assets()
    context = JSC.Context.new()
    for key, value in {"_q": query, "_catalog": catalog, "_local": json.dumps(snapshot),
                       "_now": str(int(time.time() * 1000))}.items():
        context.set_value(key, JSC.Value.new_string(context, value))
    result = context.evaluate(engine + "\nJSON.stringify(YNXSearchDocs(_q, JSON.parse(_catalog), "
                              "JSON.parse(_local), Number(_now)));", -1)
    if context.get_exception() is not None or not result.is_string():
        raise ValueError("搜索模块未就绪")
    return json.loads(result.to_string())


class Search:
    def __init__(self, route, home=None):
        if route not in ("standard", "tor", "nym", "chain"):
            raise ValueError("未知网络模式")
        self.route = route
        self.root = (Path(home) if home is not None else Path.home()) / ".config" / "ynx-browser"
        self.pref = self.root / ("engines-" + route + ".json")
        self.snapshot = self.root / "search" / "index.json"
        self.observed = self.root / "search-profile-seen"
        self._providers = {**APPS, "ddg-lite": HTTPS_LITE}
        if route in ("tor", "chain"):
            self._providers = {"onion": TOR_SEARCH, "onion-lite": TOR_LITE, **self._providers}
        self._default = {"standard": "bing", "tor": "onion", "nym": "ddg", "chain": "onion"}[route]
        self._explicit = False
        self._invalid = False
        try:
            pref = _read_private(self.pref, 16384)
            if not isinstance(pref, dict) or pref.get("mode") != route or pref.get("version") != 1:
                raise ValueError("偏好版本不匹配")
            if pref.get("custom"):
                self._providers["custom"] = validated_engine(*pref["custom"], route)
            if pref.get("selected") is not None:
                if not isinstance(pref["selected"], str) or pref["selected"] not in self.engines():
                    raise ValueError("找不到选择的搜索引擎")
                self._default = pref["selected"]
                self._explicit = True
        except FileNotFoundError:
            pass
        except (OSError, ValueError, TypeError, RecursionError):
            self._invalid = True
        # Only the unconfigured defaults prefer the low-bandwidth version.
        # A user's explicit choice of the original engine keeps its URL.
        if not self._invalid and not self._explicit:
            if route in ("tor", "chain"):
                self._default = "onion-lite"
            elif route == "nym":
                self._default = "ddg-lite"

    def _save(self, selected, custom):
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        data = {"version": 1, "mode": self.route, "selected": selected, "custom": custom}
        fd, tmp = tempfile.mkstemp(prefix=".pref-", dir=self.root)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, self.pref)
        finally:
            Path(tmp).unlink(missing_ok=True)

    def default(self):
        return self._default

    def engines(self):
        return {**{k: v[0] for k, v in self._providers.items()}, "local": "YNX Search · 本机文档"}

    def set_default(self, engine_id):
        if engine_id not in self.engines():
            raise ValueError("请选择可用的搜索引擎")
        self._save(engine_id, self._providers.get("custom"))
        self._default, self._explicit, self._invalid = engine_id, True, False

    def custom(self):
        return self._providers.get("custom", ("", ""))

    def set_custom(self, name, template):
        item = validated_engine(name, template, self.route)
        self._save(self._default if self._explicit else None, item)
        self._providers["custom"] = item

    def allows(self, url):
        try:
            checked_url(url, self.route)
            return True
        except (ValueError, TypeError):
            return False

    def _results(self, query):
        if len(query.encode("utf-16-le")) > 512:
            raise ValueError("本机文档搜索支持最多 256 个字符")
        try:
            try:
                snapshot = _read_private(self.snapshot, 4_194_304)
                if not isinstance(snapshot, dict):
                    raise ValueError("本机索引格式错误")
                self.observed.touch(mode=0o600, exist_ok=True)
            except FileNotFoundError:
                if self.observed.exists():
                    raise ValueError("已有的本机索引无法读取")
                snapshot = None
            data = _evaluate(query, snapshot)
            if data.get("state") != "ok":
                raise ValueError("索引不可用")
            links = []
            for hit in data["results"]:
                url = checked_url(hit["url"], self.route)
                if not url.startswith("https://docs.python.org/3/library/"):
                    raise ValueError("索引链接异常")
                links.append('<article><a target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer" href="' +
                             html.escape(url, quote=True) + '">' + html.escape(hit["title"]) +
                             '</a><small>' + html.escape(url) + '</small></article>')
            last = str(data["updatedAt"] or "")[:10]
            summary = f'Python 标准库文档 · {int(data["count"])} 篇'
            if last:
                summary += " · 更新于 " + html.escape(last)
            status = f"找到 {len(links)} 条结果" if links else "未找到匹配结果"
        except (ImportError, AttributeError, OSError, ValueError, TypeError, KeyError, RecursionError) as exc:
            raise ValueError("本机索引不可用。可以从地址栏选择其他引擎，查询尚未发送。") from exc
        return """<!doctype html><html lang="zh"><meta charset="utf-8">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
        <meta name="referrer" content="no-referrer"><title>YNX Search · 本机文档</title>
        <style>body{margin:0 auto;padding:6vh 6vw;max-width:760px;color:#13223f;background:white;
        font:16px system-ui;overflow-wrap:anywhere}b,a{color:#002fa7}h1{font-size:28px;margin-bottom:10px}
        small{display:block;color:#58677e;margin-top:6px}article{border-bottom:1px solid #dbe2ec;padding:18px 0}
        a{font-size:19px;text-decoration:none}a:hover{text-decoration:underline}
        p{color:#52627c;line-height:1.6}b{letter-spacing:1px}
        @media(prefers-color-scheme:dark){body{background:#121824;color:#e0e7ff}b,a{color:#8eb8ff}p,small{color:#a9b6ca}}</style>
        <b>YNX Search</b><h1>""" + html.escape(query) + "</h1><p>" + status + " · " + summary + \
            "</p><p>仅在本机搜索标题。点击结果将在当前网络模式的新标签中打开。关闭新标签可返回结果。</p>" + \
            ("".join(links) if links else "<p>试试“数据库”“时区”或“压缩文件”，或从地址栏选择互联网搜索引擎。</p>") + "</html>"

    def resolve(self, text, engine_id=None):
        if not isinstance(text, str) or unsafe_chars(text):
            return "error", "请核对输入，移除控制字符"
        value = text.strip()
        if not value or len(value) > 16384:
            return "error", "请输入有效的网址或搜索内容"
        try:
            looks_onion = mentions_onion(value)
            if looks_onion and self.route not in ("tor", "chain"):
                if not is_onion_address(value):
                    return "error", "请核对完整的 v3 onion 地址。未向网站或搜索引擎发送内容。"
                return "onion", "请先打开 Tor 窗口，再手动输入 onion 地址。当前未发送请求。"
            url = None
            if value.lower().startswith(("https://", "http://")):
                url = value
            elif value.startswith("//"):
                url = "https:" + value
            elif not any(c.isspace() for c in value):
                authority = re.split(r"[/?#]", value, maxsplit=1)[0]
                if ("." in authority.translate(DOTS) or authority.startswith("[")
                        or re.fullmatch(r"localhost(?::\d+)?", authority, re.I)):
                    url = "https://" + value
            if PROTOCOL.match(value) and not value.lower().startswith(("http://", "https://")):
                if not re.fullmatch(r"[^:/?#]+:\d+(?:[/?#].*)?", value):
                    raise ValueError("只支持 HTTP 和 HTTPS 地址")
            if looks_onion and (not url or not onion_domain(normalize_host(urlsplit(url).hostname))):
                return "onion", "请直接输入有效的 v3 onion 地址。未向搜索引擎提交。"
            if url:
                return "url", checked_url(url, self.route)
            if (value.startswith(("\\", "/")) or re.search(r"^[^ ]+@[^ ]+$", value)):
                raise ValueError("请核对地址，未将此内容提交给搜索引擎")
            if self._invalid and engine_id is None:
                raise ValueError("已保存的搜索引擎配置无法读取，请重新选择默认引擎")
            key = self._default if engine_id is None else engine_id
            if key == "local":
                return "local", self._results(value)
            if key not in self._providers:
                raise ValueError("请选择可用的搜索引擎")
            result = self._providers[key][1].replace("{query}", quote(value, safe=""))
            return "url", checked_url(result, self.route)
        except (ValueError, TypeError, UnicodeError) as exc:
            return "error", str(exc) if isinstance(exc, ValueError) and not isinstance(exc, UnicodeError) else "请核对网址或搜索内容"

