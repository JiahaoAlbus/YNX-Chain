"""Offline integration of Browser and WebKitGTK main-frame navigation.

Requires a disposable network namespace with only loopback, an unprivileged
account, a disposable home, X11 and a private dbus session. No transport
process, Tor, Nym, or public website participates. Waits use real clocks.
"""
import json
import os
from pathlib import Path
import socket
import socketserver
import sys
import threading
import time

import gi
gi.require_version('Gtk', '3.0')
gi.require_version('WebKit2', '4.1')
from gi.repository import Gtk, Gdk, GLib, WebKit2
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from ui.browser import Browser, PRIVATE_RESPONSE_SECONDS
from search.engines import Search

HOST = 'main.invalid'
SOURCE = 'http://' + HOST + '/source'
TARGET = 'http://' + HOST + '/final'
DOC = b"""<!doctype html><title>Starting page</title>
<h1>Controlled document</h1>
<a id="stop" href="/cancelled">stop</a>
<a id="stall" href="/late">timeout</a>
<a id="final" href="/jump">jump</a>
<a id="middle" href="/middle">intermediate</a>"""
events = []
faults = []
first_snapshot = threading.Event()
finish_jump = threading.Event()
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
        assert host == HOST and self.rfile.read(2) == b'\0P'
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
        assert method == 'GET' and path in ('/source', '/cancelled', '/late', '/jump', '/final', '/favicon.ico',
                                            '/middle', '/visible')
        for _ in range(90):
            field = self.rfile.readline(4096)
            if field == b'\r\n':
                break
            assert field
        else:
            raise AssertionError('unexpected headers')
        note('request', path=path)
        if path in ('/late', '/cancelled'):
            self.connection.settimeout(135)
            try:
                assert self.connection.recv(1) == b""
            except ConnectionResetError:
                pass
            note('peer_closed', path=path)
            return
        code = b'200 OK'
        if path == '/jump':
            code = b'302 Found\r\nLocation: /final'
        content = DOC if path == '/source' else (
            b'<!doctype html><title>Arrived</title><p>Arrived</p>' if path == '/final' else b'')
        if path == '/middle':
            assert first_snapshot.wait(12)
            # A page with nonzero layout but no visible content may forward
            # via script. A sized empty body is not proof of a displayed site.
            content = (b'<!doctype html><style>body {min-height:100vh}</style>'
                       b'<script>setTimeout(()=>location.replace("/visible"),1600)</script><body></body>')
        elif path == '/visible':
            assert finish_jump.wait(12)
            content = b'<!doctype html><title>Destination</title><p>A visible destination.</p>'
        self.wfile.write(b'HTTP/1.1 ' + code + b'\r\nContent-Type: text/html\r\nConnection: close\r\nContent-Length: '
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


def run(mode, timeout):
    browser = Browser(mode, Session(), Gtk, Gdk, GLib, WebKit2, Search)
    tab = browser.current()
    until(lambda: browser.context is not None)
    browser._load(tab, SOURCE)
    until(lambda: tab.committed and not tab.opening and tab.view.get_title() == 'Starting page')
    view = tab.view
    assert not view.get_settings().get_property('enable-webrtc')
    assert view.get_context().get_sandbox_enabled()
    assert browser.manager.get_tls_errors_policy() == WebKit2.TLSErrorsPolicy.FAIL
    note("source_ready", mode=mode)

    def click(name):
        view.evaluate_javascript("document.getElementById('" + name + "').click()", -1, None, None, None, None, None)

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
    click('middle')
    try:
        until(lambda: observed('request', '/middle') and tab.prior and tab.prior.surface is not None)
        original = tab.prior
        first_snapshot.set()
        until(lambda: observed('request', '/visible') and tab.private_wait is not None)
        # Let late paint callbacks and snapshot completion run while the final
        # request is in flight. They must not expose the blank redirect document.
        frame = []
        GLib.timeout_add(360, lambda: frame.append(True))
        until(lambda: frame)
        note('intermediate', same=tab.prior is original, cover=bool(tab.prior and tab.prior.cover))
        assert tab.prior is original and original.cover and not view.get_sensitive()
    finally:
        first_snapshot.set()
        finish_jump.set()
    until(lambda: view.get_title() == 'Destination' and tab.prior is None and view.get_sensitive())
    assert observed('request', '/middle') == observed('request', '/visible') == 1
    note('intermediate_released', mode=mode)
    browser.window.close()
    until(lambda: browser.destroying)
    if faults:
        raise faults[0]


if __name__ == '__main__':
    assert __debug__ and os.getuid() != 0 and os.getenv("YNX_TEMPORARY_DISPLAY") == "1"
    assert [name for _, name in socket.if_nameindex()] == ['lo']
    assert Path.home().resolve().parent.is_relative_to(Path('/tmp'))
    assert sys.argv[1] in ('tor', 'nym') and sys.argv[2] in ('cancel', 'timeout')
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
            run(sys.argv[1], sys.argv[2] == 'timeout')
        finally:
            server.shutdown()
    note('offline_gtk_pass', network='loopback only')
