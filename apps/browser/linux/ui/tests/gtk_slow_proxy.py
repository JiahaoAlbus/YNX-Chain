"""GTK regression for address-bar requests. Use a disposable Linux network
namespace with only loopback, an unprivileged user, D-Bus and a display.
The local origin performs no DNS lookup and never connects to any host.
This checks WebKit's navigation behavior, not Tor or Nym connectivity.
"""
import os
import socket
import socketserver
import sys
import threading
import time
from pathlib import Path

import gi
gi.require_version('Gtk', '3.0')
gi.require_version('WebKit2', '4.1')
from gi.repository import Gtk, GLib, WebKit2 as W  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from ui.browser import private_address_document  # noqa: E402

HOSTS = ('first.invalid', 'second.invalid', 'third.invalid')
PATH = '/?q=%E4%B8%AD%20A%2BB&lang=en'
TARGETS = ['http://' + name + PATH for name in HOSTS]
SEQUENCE = [0, 1, 2, 1, 0, 1, 2]


class ControlledProxy(socketserver.StreamRequestHandler):
    def handle(self):
        self.connection.settimeout(8)
        try:
            version, size = self.rfile.read(2)
            assert version == 5 and 0 in self.rfile.read(size)
            self.wfile.write(b'\x05\0')
            assert self.rfile.read(4) == b'\x05\x01\0\x03'
            host = self.rfile.read(self.rfile.read(1)[0]).decode('ascii')
            assert host in HOSTS and self.rfile.read(2) == b'\0P'
            if host == HOSTS[1] and not self.server.delayed:
                self.server.delayed = True
                time.sleep(12)
            self.wfile.write(bytes([5, 0, 0, 1]) + bytes(6))
            line = self.rfile.readline(4096)
            assert line == f'GET {PATH} HTTP/1.1\r\n'.encode()
            for _ in range(96):
                field = self.rfile.readline(4096)
                if field == b'\r\n':
                    break
                assert field and not field.lower().startswith(b'referer:')
            else:
                raise ValueError('unexpected request')
            self.server.received.append(host)
            self.wfile.write(b'HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n'
                             b'Content-Length: 2\r\nConnection: close\r\n\r\nOK')
        except Exception as exc:
            self.server.errors.append(type(exc).__name__)


def check(server):
    context = W.WebContext.new_ephemeral()
    context.set_sandbox_enabled(True)
    manager = context.get_website_data_manager()
    manager.set_tls_errors_policy(W.TLSErrorsPolicy.FAIL)
    manager.set_network_proxy_settings(W.NetworkProxyMode.CUSTOM,
        W.NetworkProxySettings.new('socks5://127.0.0.1:' + str(server.server_address[1]), []))
    actual, windows = [], []

    def failed(view, event, uri, error):
        server.errors.append((error.domain, error.code))
        Gtk.main_quit()
        return True

    def advance(view, event):
        if event != W.LoadEvent.FINISHED or view.get_uri() in ('', None, 'about:blank'):
            return
        try:
            step = len(actual)
            expected = SEQUENCE[step]
            history = view.get_back_forward_list()
            assert view.get_uri() == TARGETS[expected]
            assert history.get_length() == min(step + 1, 3)
            actual.append(expected)
            if len(actual) == len(SEQUENCE):
                Gtk.main_quit()
            elif step < 2:
                GLib.idle_add(navigate, view, step + 1)
            else:
                GLib.idle_add(view.go_back if step < 4 else view.go_forward)
        except Exception as exc:
            server.errors.append((type(exc).__name__, len(actual)))
            Gtk.main_quit()

    def navigate(old, index):
        view = W.WebView.new_with_context(context)
        view.get_settings().set_property('enable-webrtc', False)
        view.connect('load-changed', advance)
        view.connect('load-failed', failed)
        window = Gtk.Window()
        windows.append(window)
        window.add(view)
        window.show_all()
        if old:
            view.restore_session_state(old.get_session_state())
        view.load_html(private_address_document(TARGETS[index]), 'about:blank')
        return False

    navigate(None, 0)
    GLib.timeout_add_seconds(40, Gtk.main_quit)
    Gtk.main()
    if server.errors or actual != SEQUENCE or not server.delayed or server.received[:3] != list(HOSTS):
        raise RuntimeError((server.errors, actual, server.received))
    print('LOCAL WEBKIT ONLY', W.get_major_version(), W.get_minor_version(),
          W.get_micro_version(), 'delayed SOCKS, three pages, two back, two forward', actual)


if __name__ == '__main__':
    if not __debug__ or not os.getuid() or {x for _, x in socket.if_nameindex()} != {'lo'}:
        raise SystemExit('Requires normal Python, non-root and a loopback-only namespace')
    with socketserver.ThreadingTCPServer(('127.0.0.1', 0), ControlledProxy) as server:
        server.received, server.errors, server.delayed = [], [], False
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            check(server)
        finally:
            server.shutdown()
