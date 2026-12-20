"""Offline GTK TERM check in a disposable Linux namespace and profile.

Real owned UI, persistence and TERM delivery. No systemd session, no real
transport or network. Only the loopback server from gtk_link_wait is used.
"""
import json
import os
from pathlib import Path
import signal
import socket
import socketserver
import sys
import threading
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from gtk_link_wait import (Browser, SOURCE, Proxy, Session, Gtk, Gdk, GLib, WebKit2,
                           Search, faults, note, until)
from guest.route import Controller, install_shutdown_handler


class ClosingController(Session):
    request_shutdown = Controller.request_shutdown


def main():
    assert __debug__ and os.getuid() != 0 and os.getenv("YNX_TEMPORARY_DISPLAY") == "1"
    assert [name for _, name in socket.if_nameindex()] == ['lo']
    assert Path.home().resolve().parent.is_relative_to(Path('/tmp'))
    assert not os.getenv('XDG_DATA_HOME') and not (Path.home() / '.local').exists()
    old_hook = sys.excepthook

    def trap(t, v, tb):
        faults.append(v)
        old_hook(t, v, tb)
    sys.excepthook = trap
    controller = ClosingController()
    previous = install_shutdown_handler(controller, GLib)
    try:
        browser = Browser('standard', controller, Gtk, Gdk, GLib, WebKit2, Search)
        tab = browser.current()
        until(lambda: browser.context is not None)
        browser._load(tab, SOURCE)
        until(lambda: tab.committed and tab.view.get_title() == 'Starting page')
        assert tab.view.get_context().get_sandbox_enabled()
        assert browser.manager.get_tls_errors_policy() == WebKit2.TLSErrorsPolicy.FAIL
        profile = browser.store.path
        # This entry is in RAM only until the real close callback flushes it.
        sentinel = dict(url=SOURCE, title="Before shutdown")
        browser.store.data['bookmarks'].append(sentinel)
        assert not profile.exists() or sentinel not in json.loads(profile.read_bytes())['bookmarks']
        note('term_scheduled')
        before = time.monotonic()
        proc = os.getpid()
        timer = threading.Timer(.18, os.kill, (proc, signal.SIGTERM))
        timer.start()
        Gtk.main()
        timer.join()
        elapsed = time.monotonic() - before
        if faults:
            raise faults[0]
        assert controller._shutdown_requested and browser.destroying
        state = json.loads(profile.read_bytes())
        assert state['tabs'][0]['url'] == SOURCE
        assert sentinel in state['bookmarks']
        assert elapsed < 12
        note('gtk_term_saved', ms_to_return=round(elapsed * 1000), bookmark=True, tab=True)
    finally:
        signal.signal(signal.SIGTERM, previous)


if __name__ == '__main__':
    socketserver.ThreadingTCPServer.allow_reuse_address = True
    with socketserver.ThreadingTCPServer(('127.0.0.1', 19050), Proxy) as server:
        server.daemon_threads = True
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            main()
        finally:
            server.shutdown()
