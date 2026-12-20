"""Native new-tab layout and input regression on a dedicated, empty X display.

Only a Standard control fixture is displayed. The query uses the actual
bundled index with JavaScriptCore and WebKit. No external traffic is required.
This is a visual/control check, not connectivity or host-install evidence.
"""
import json
import os
from pathlib import Path
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from ui.browser import Browser
from search.engines import Search


def check(folder):
    from gtk_smoke import ControllerFixture
    import gi
    gi.require_version('Gtk', '3.0')
    gi.require_version('Gdk', '3.0')
    gi.require_version('WebKit2', '4.1')
    from gi.repository import Gtk, Gdk, GLib, WebKit2
    failures = []
    original = sys.excepthook

    def failure(kind, value, trace):
        failures.append(value)
        original(kind, value, trace)

    sys.excepthook = failure
    ctx = GLib.MainContext.default()

    def wait(test, timeout=5):
        until = GLib.get_monotonic_time() + timeout * 1_000_000
        while not test():
            if failures:
                raise failures[0]
            assert GLib.get_monotonic_time() < until, 'GTK event timeout'
            GLib.timeout_add(40, lambda: False)
            ctx.iteration(True)

    def paint():
        drawn = []
        def after_paint(clock):
            drawn.append(clock.get_frame_counter())
        clock = window.get_frame_clock()
        watch = clock.connect('after-paint', after_paint)
        window.queue_draw()
        wait(lambda: len(drawn) > 0)
        clock.disconnect(watch)

    def capture(output):
        paint()
        top = window.get_window()
        frame = Gdk.pixbuf_get_from_window(top, 0, 0, top.get_width(), top.get_height())
        assert frame and 760 <= frame.get_width() <= 1500 and 480 <= frame.get_height() <= 900
        assert not output.exists()
        frame.savev(str(output), 'png', [], [])

    control = ControllerFixture()
    control.is_ready = True
    control.status = lambda: '普通网络'
    ui = Browser('standard', control, Gtk, Gdk, GLib, WebKit2, Search)
    window = ui.window
    try:
        first = ui.current()
        wait(lambda: window.get_mapped() and first.home_field.get_mapped())
        assert first.home and ui.search.default() == 'bing'
        assert first.home_engine.get_label() == ui.engine.get_label() == 'Bing'
        assert not ui.route_label.get_visible() and ui.route_badge.get_visible()
        assert not ui.star_button.get_sensitive()
        capture(folder / 'new-tab.png')
        wait(lambda: ui.context is not None and first.view is not None)
        first.home_field.set_text('中文 + & / ?')
        ui._temporary('google', first.home_field)
        assert first.home_engine.get_label() == ui.engine.get_label() == 'Google'
        assert first.home_field.get_text() == '中文 + & / ?' and ui.search.default() == 'bing'
        ui._temporary('local', first.home_field)
        first.home_field.set_text('sqlite3')
        first.home_field.emit('activate')
        wait(lambda: first.internal and not first.view.is_loading()
             and first.view.get_title() == 'YNX Search · 本机文档', 15)
        assert not ui.star_button.get_sensitive()
        assert ui.temporary_engine is None and ui.search.default() == 'bing'
        assert 'library/sqlite3.html' in ui.search.resolve('sqlite3', 'local')[1]
        capture(folder / 'local-results.png')
        second = ui.new_tab()
        assert second and ui.current() is second
        window.resize(810, 540)
        wait(lambda: window.get_size()[0] <= 830)
        paint()
        assert second.home_field.get_allocated_width() >= 165
        assert ui.address.get_allocated_width() >= 115
        assert ui.mode.get_mapped()
        capture(folder / 'two-tabs.png')
        ui.close_tab(second)
        assert ui.current() is first
        if failures:
            raise failures[0]
        print(json.dumps({'indexQuery': 'sqlite3', 'sizes': [1180, 810],
                          'scope': 'Standard control fixture, bundled local index only', 'webkit': [
                              WebKit2.get_major_version(), WebKit2.get_minor_version(),
                              WebKit2.get_micro_version()]}))
    finally:
        ui._close()
        window.destroy()
        sys.excepthook = original


def main():
    if not __debug__ or len(sys.argv) != 2 or os.getenv('YNX_TEMPORARY_DISPLAY') != '1':
        raise SystemExit('Use a dedicated Xvfb display. Set YNX_TEMPORARY_DISPLAY=1 and specify an empty output path.')
    output = Path(sys.argv[1]).absolute()
    output.mkdir(mode=0o700)
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix='ynx-layout-') as temp:
        os.environ.update(HOME=temp, XDG_DATA_HOME=temp + '/data', XDG_CONFIG_HOME=temp + '/config',
                          XDG_CACHE_HOME=temp + '/cache', GTK_THEME='Adwaita')
        check(output)


if __name__ == '__main__':
    main()
