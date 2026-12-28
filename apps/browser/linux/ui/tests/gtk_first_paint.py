"""Exercise a real WebKit initial private navigation before first paint.

Run only inside the isolated Debian desktop (loopback, Xvfb, fresh use).
These checks do not start or qualify a privacy network.
Append --manual-reveal to exercise Show, keyboard Stop and the local return
on the second page instead of stopping it from the initial overlay.
"""
import os
from pathlib import Path
import socket
import socketserver
import sys
import threading
import time
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parent))
from gtk_link_wait import (Browser, Proxy, Session, Gtk, Gdk, GLib, WebKit2, Search, faults,
                           note, until, observed, LANDING, finish_style, style_snapshot)


def exercise(folder, *, manual=False, reduced=False):
    browser = Browser('nym', Session(), Gtk, Gdk, GLib, WebKit2, Search)
    tab = browser.current()
    window = browser.window
    until(lambda: browser.context is not None and window.get_mapped())
    screen = window.get_screen()
    width, height = min(1200, screen.get_width()), min(760, screen.get_height())
    window.resize(width, height)
    until(lambda: window.get_size() == (width, height))

    def capture(name):
        frame = Gdk.pixbuf_get_from_window(window.get_window(), 0, 0, width, height)
        assert frame.get_width() == width and frame.get_height() == height
        frame.savev(str(folder / (name + '.png')), 'png', [], [])

    def waiting(path):
        browser._load(tab, 'http://' + LANDING + '/' + path)
        css = '/style.css' if path == 'styled' else '/hidden.css'
        until(lambda: observed('request', css) and tab.opening and tab.opening.presentation
              and tab.opening.presentation.committed and tab.transfers and tab.transfers.main_ended)
        overlay = tab.opening.presentation
        until(lambda: overlay.reveal.get_mapped() and overlay.message.get_mapped()
              and '等待 1 项资源' in overlay.message.get_text())
        start = time.monotonic()
        until(lambda: time.monotonic() - start > .3)
        assert window.get_size() == (width, height)
        assert tab.opening.presentation is overlay and not overlay.retired
        assert not tab.committed and not tab.view.get_sensitive()
        assert overlay.first_site.get_text() == LANDING and overlay.first_site.get_mapped()
        for item in (overlay.hint, overlay.reveal, overlay.message, overlay.first_site):
            x, y = item.translate_coordinates(window, 0, 0)
            w, h = item.get_allocated_width(), item.get_allocated_height()
            assert 0 < x < x + w < width and 0 < y < y + h < height
            if item is overlay.hint:
                assert abs(x + w / 2 - width / 2) < 8 and height * .34 < y + h / 2 < height * .73
        assert observed('request', '/' + path) == observed('request', css) == 1
        capture(path + '-pending')
        return overlay

    def lighter(overlay):
        assert not tab.slow_action and tab.transfers.ended < tab.transfers.total
        original_context, original_view = browser.context, tab.view
        until(lambda: tab.slow_action and tab.slow_action.open_lite.get_mapped()
              and tab.slow_action.open_lite.get_allocated_width() > 1, 32)
        assert tab.opening and not overlay.retired and not observed('peer_closed', '/hidden.css')
        assert observed('request', '/hidden') == 1
        button = tab.slow_action.open_lite
        x, y = button.translate_coordinates(window, 0, 0)
        assert 0 <= x < x + button.get_allocated_width() <= width
        assert 0 <= y < y + button.get_allocated_height() <= height
        assert window.get_size() == (width, height)
        capture('slow-assets')
        button.clicked()
        fresh = browser.current()
        assert fresh is not tab and fresh.reduced
        until(lambda: observed('peer_closed', '/hidden.css') and fresh.committed and not fresh.opening
              and fresh.view.get_sensitive() and not fresh.view.is_loading(), 22)
        assert observed('request', '/hidden.css') == 1 and observed('request', '/hidden') == 2
        assert fresh.url == 'http://' + LANDING + '/hidden' and fresh.committed_status == 200
        assert not fresh.failed and fresh.safe_restore and tab.home and not tab.view
        assert not fresh.view.get_settings().get_property('enable-webrtc')
        assert fresh.view.get_context() == original_context and fresh.view != original_view
        assert browser.private and browser.route == 'nym' and browser.manager.is_ephemeral()
        assert fresh.reduced_bar.get_mapped() and not tab.slow_action
        until(lambda: fresh.reduced_bar.restore.get_allocated_width() > 1)
        def printed():
            # Wait for the GTK frame, not just the WebKit callback. On this
            # controlled page the only dark pixels at the top are the heading.
            if (fresh.view.get_title() != 'Awaiting styles' or not fresh.view.get_mapped()
                    or fresh.view.get_allocated_width() < 400):
                return False
            x, y = fresh.view.translate_coordinates(window, 0, 0)
            if x < 0 or y < 0 or x + 388 > width or y + 85 > height:
                return False
            area = Gdk.pixbuf_get_from_window(window.get_window(), x, y, 388, 85)
            raw, stride, channels = area.get_pixels(), area.get_rowstride(), area.get_n_channels()
            def ink(col, row):
                offset = row * stride + col * channels
                return max(raw[offset:offset+3]) < 65
            return sum(ink(x, y) for y in range(7, 75) for x in range(5, 365)) > 450
        until(printed, 8)
        capture('reduced-page')
        fresh.reduced_bar.restore.clicked()
        assert not fresh.reduced_bar and not fresh.reduced and not fresh.view.is_loading()
        assert observed('request', '/hidden.css') == 1 and observed('request', '/hidden') == 2
        # Refresh is a separate user operation. Styles must be requested anew.
        browser.reload_stop()
        until(lambda: observed('request', '/hidden.css') == 2)
        assert observed('request', '/hidden') == 3 and not fresh.failed
        browser.reload_stop(stop_only=True)
        until(lambda: observed('peer_closed', '/hidden.css') == 2)
        note('manual_reduced_reopen', width=width, originalRequests=1,
             reducedRequests=1, blockedStyleRequests=0, fullRefreshRequests=1)

    def manual_stop(overlay):
        began = tab.transfers.began
        view = tab.view
        overlay.reveal.clicked()
        until(lambda: tab.link_hint and tab.link_hint.row and tab.link_hint.row.get_mapped()
              and tab.link_hint.seconds >= 1)
        hint = tab.link_hint
        assert tab.opening is None and overlay.retired and view.get_sensitive()
        assert tab.view is view and tab.stack.get_visible_child_name() == 'web'
        assert hint.manual and hint.since == began and hint.ended is None
        assert f'{hint.seconds} 秒' in hint.label.get_text()
        assert '等待 1 项资源' in hint.label.get_text() and hint.stop.get_mapped()
        assert not hint.home.get_mapped() and not observed('peer_closed', '/hidden.css')
        capture('manual-waiting')
        event = SimpleNamespace(keyval=Gdk.keyval_from_name('Escape'), state=0)
        assert browser._key(window, event)
        until(lambda: observed('peer_closed', '/hidden.css') and not view.is_loading()
              and hint.home.get_mapped() and hint.home.get_allocated_width() > 1)
        assert tab.stopped and tab.link_hint is hint and hint.ended is not None
        assert '已停止' in hint.label.get_text() and hint.seconds == int(hint.ended - began)
        assert not hint.stop.get_mapped() and not hint.spinner.get_mapped()
        assert hint.home.get_sensitive() and hint.home.get_label() == '返回新标签页'
        x, y = hint.home.translate_coordinates(window, 0, 0)
        assert 0 <= x < x + hint.home.get_allocated_width() <= width
        assert 0 <= y < y + hint.home.get_allocated_height() <= height
        assert window.get_size() == (width, height)
        capture('manual-stopped')
        hint.home.clicked()
        until(lambda: tab.home and tab.stack.get_visible_child_name() == 'home'
              and tab.stack.get_visible_child().get_mapped())
        assert tab.link_hint is None and tab.opening is None and tab.private_wait is None
        assert browser.current() is tab and not view.is_loading()
        assert tab.label.get_text() == '新标签页'
        assert observed('request', '/hidden') == observed('request', '/hidden.css') == 1
        note('manual_reveal_esc_return', width=width, seconds=hint.seconds)

    style_snapshot.set()
    try:
        overlay = waiting('styled')
        finish_style.set()
        until(lambda: overlay.retired and not tab.opening and tab.committed
              and tab.view.get_sensitive() and not tab.view.is_loading())
        note('first_paint_after_blocker', width=width, height=height)
        assert observed('request', '/styled') == 1
        capture('ready')
        browser.new_tab()
        tab = browser.current()
        overlay = waiting('hidden')
        if reduced:
            lighter(overlay)
            return
        if manual:
            manual_stop(overlay)
            return
        stop = next(v for v in overlay.hint.get_children()[-1].get_children()
                    if v.get_label() == '停止')
        assert stop.get_sensitive() and stop.get_mapped()
        stop.clicked()
        until(lambda: tab.opening is None and observed('peer_closed', '/hidden.css'))
        assert tab.home and not tab.committed and not tab.view and not tab.transfers
        assert observed('request', '/hidden') == observed('request', '/hidden.css') == 1
        note('first_load_stopped', width=width)
    finally:
        finish_style.set()
        browser.window.close()
        until(lambda: browser.destroying)


if __name__ == '__main__':
    assert __debug__ and os.getuid() != 0 and os.getenv('YNX_TEMPORARY_DISPLAY') == '1'
    assert [name for _, name in socket.if_nameindex()] == ['lo']
    assert Path.home().resolve().parent.is_relative_to(Path('/tmp'))
    assert sys.argv[1:] in (['results'], ['results', '--manual-reveal'], ['results', '--reduced'])
    out = Path('results')
    out.mkdir(mode=0o700)
    old = sys.excepthook

    def trap(t, v, tb):
        faults.append(v)
        old(t, v, tb)

    sys.excepthook = trap
    socketserver.ThreadingTCPServer.allow_reuse_address = True
    with socketserver.ThreadingTCPServer(('127.0.0.1', 19050), Proxy) as server:
        server.daemon_threads = True
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            exercise(out, manual='--manual-reveal' in sys.argv[2:], reduced='--reduced' in sys.argv[2:])
        finally:
            server.shutdown()
    if faults:
        raise faults[0]
