#!/usr/bin/env python3
"""Regression for the 640×505 desktop observed on a software-rendered VM.

Exercise real native controls and a deliberately offline controller. This
checks layout and keyboard reachability only. Do not send any site requests.
"""
import os
from pathlib import Path
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))


def check(folder):
    from ui.tests.gtk_smoke import ControllerFixture, Gtk, Gdk, GLib, WebKit2
    from ui.browser import Browser
    from search.engines import Search
    failures = []
    old_hook = sys.excepthook
    sys.excepthook = lambda kind, value, trace: failures.append(value)

    def draw():
        clock = window.get_frame_clock()
        frames = []
        watch = clock.connect('after-paint', lambda _: frames.append(True))
        loop = GLib.MainContext.default()
        limit = GLib.get_monotonic_time() + 5_000_000
        wake = GLib.timeout_add(75, lambda: True)
        try:
            for n in (1, 2, 3):
                window.queue_draw()
                while len(frames) < n:
                    assert GLib.get_monotonic_time() < limit, 'No GTK frame'
                    loop.iteration(True)
                    if failures:
                        raise failures[0]
        finally:
            clock.disconnect(watch)
            GLib.source_remove(wake)

    try:
        for route in ('tor', 'nym', 'standard'):
            controller = ControllerFixture()
            ui = Browser(route, controller, Gtk, Gdk, GLib, WebKit2, Search)
            window = ui.window
            try:
                window.resize(640, 505)
                draw()
                tab = ui.new_tab()
                assert tab is ui.current()
                until = GLib.get_monotonic_time() + 3_000_000
                while tab.home_engine.get_allocated_width() < 2:
                    assert GLib.get_monotonic_time() < until, 'second tab layout stalled'
                    GLib.MainContext.default().iteration(True)
                draw()
                width, height = window.get_size()
                print(route, width, height, 'address', ui.address.get_allocated_width(), flush=True)
                frame = Gdk.pixbuf_get_from_window(window.get_window(), 0, 0, width, height)
                frame.savev(str(folder / ('small-' + route + '.png')), 'png', [], [])
                assert (width, height) == (640, 505), (route, window.get_preferred_size())
                controls = [ui.address, ui.engine, ui.mode, ui.route_badge, ui.tab_selector,
                            tab.home_engine, tab.home_field, ui.reload]
                if ui.private:
                    controls.append(ui.reconnect_button)
                    assert not ui.disconnect_button.get_visible()
                else:
                    controls.append(ui.star_button)
                for control in controls:
                    assert control.get_mapped(), (route, control)
                    x, y = control.translate_coordinates(window, 0, 0)
                    assert 0 <= x < x + control.get_allocated_width() <= width, (route, control, x)
                    assert 0 <= y < y + control.get_allocated_height() <= height, (route, control, y)
                assert ui.address.get_allocated_width() >= 110
                ui._focus_address()
                assert window.get_focus() is ui.address
                assert not any(t.view for t in ui.tabs)
            finally:
                ui._close()
                window.destroy()
            if failures:
                raise failures[0]
    finally:
        sys.excepthook = old_hook


if __name__ == '__main__':
    if (not __debug__ or len(sys.argv) != 2 or os.environ.get('YNX_TEMPORARY_DISPLAY') != '1'
            or os.environ.get('YNX_OFFLINE_CONTROLS') != '1'):
        raise SystemExit('Requires a private Xvfb display and offline controls')
    os.umask(0o077)
    out = Path(sys.argv[1]).absolute()
    out.mkdir(mode=0o700)
    with tempfile.TemporaryDirectory(prefix='ynx-narrow-') as temp:
        os.environ.update(HOME=temp, XDG_DATA_HOME=temp + '/data', XDG_CONFIG_HOME=temp + '/config',
                          XDG_CACHE_HOME=temp + '/cache', GTK_THEME='Adwaita')
        check(out)
