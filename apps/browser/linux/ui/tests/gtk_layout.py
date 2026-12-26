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
    from ui.tests.gtk_smoke import ControllerFixture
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

    def wait(test, timeout=45):
        until = GLib.get_monotonic_time() + timeout * 1_000_000
        while not test():
            if failures:
                raise failures[0]
            assert GLib.get_monotonic_time() < until, 'GTK event timeout'
            timeout_id = GLib.timeout_add(80, lambda: True)
            try:
                ctx.iteration(True)
            finally:
                GLib.source_remove(timeout_id)

    def paint():
        drawn = []
        def after_paint(clock):
            drawn.append(clock.get_frame_counter())
        clock = window.get_frame_clock()
        watch = clock.connect('after-paint', after_paint)
        window.queue_draw()
        wait(lambda: len(drawn) > 0)
        clock.disconnect(watch)

    def snapshot():
        top = window.get_window()
        frame = Gdk.pixbuf_get_from_window(top, 0, 0, top.get_width(), top.get_height())
        assert frame and 760 <= frame.get_width() <= 1500 and 480 <= frame.get_height() <= 900
        return frame

    def capture(output, *, results=False):
        paint()
        frame = snapshot()
        if results:
            # A committed title can precede the first composited WebKit frame.
            # Require ink in the document and a distinct row of blue links well
            # below its heading. Save exactly the frame that met the checks.
            def painted_results():
                nonlocal frame
                frame = snapshot()
                data, stride = frame.get_pixels(), frame.get_rowstride()
                channels = frame.get_n_channels()
                blue_rows = ink_rows = 0
                for y in range(158, frame.get_height() - 50, 3):
                    row = stride * y
                    ink = blue = 0
                    for x in range(110, frame.get_width() - 110, 3):
                        i = row + channels * x
                        r, g, b = data[i:i+3]
                        ink += r < 140 and g < 160 and b < 175
                        blue += b > r + 90 and b > g + 45
                    blue_rows += y > 295 and blue >= 3
                    ink_rows += ink >= 5
                    if blue_rows >= 2 and ink_rows >= 6:
                        return True
                return False
            wait(painted_results, 30)
        assert not output.exists()
        frame.savev(str(output), 'png', [], [])

    control = ControllerFixture()
    control.is_ready = True
    control.status = lambda: '普通网络'
    only_controls = os.getenv('YNX_OFFLINE_CONTROLS') == '1'
    if only_controls:
        control.is_ready = False
        control.status = lambda: '当前处于离线状态'
    ui = Browser('standard', control, Gtk, Gdk, GLib, WebKit2, Search)
    window = ui.window
    try:
        first = ui.current()
        wait(lambda: window.get_mapped() and first.home_field.get_mapped())
        assert first.home and ui.search.default() == 'bing'
        assert first.home_engine.get_label() == ui.engine.get_label() == 'Bing'
        assert ui.route_label.get_visible() == only_controls and ui.route_badge.get_visible()
        def children(parent):
            if isinstance(parent, Gtk.Container):
                for item in parent.get_children():
                    yield item
                    yield from children(item)
        def named(name):
            return next(item for item in children(ui._picker)
                        if isinstance(item, Gtk.Button) and item.get_accessible().get_name() == name)
        ui.route_badge.clicked()
        wait(lambda: ui._picker is not None and ui._picker.get_mapped())
        assert not ui.dialogs
        disclosure = next(item for item in children(ui._picker) if isinstance(item, Gtk.Expander))
        assert not disclosure.get_expanded()
        capture(folder / 'connection-panel.png')
        disclosure.set_expanded(True)
        wait(lambda: any(isinstance(item, Gtk.Label) and '可核对的转发记录' in item.get_text()
                         for item in children(ui._picker)))
        capture(folder / 'connection-detail.png')
        named('完成').clicked()
        wait(lambda: ui._picker is None)
        ui.engine.clicked()
        wait(lambda: ui._picker is not None and ui._picker.get_mapped())
        assert len([item for item in children(ui._picker) if isinstance(item, Gtk.CheckButton)]) == 1
        capture(folder / 'engine-picker.png')
        preference = next(item for item in children(ui._picker) if isinstance(item, Gtk.CheckButton))
        preference.set_active(True)
        assert any(isinstance(c, Gtk.Label) and c.get_text() == '选择默认搜索引擎' for c in children(ui._picker))
        preference.set_active(False)
        named('Google').clicked()
        assert ui._picker is None and first.temporary_engine == 'google' and ui.search.default() == 'bing'
        extra = ui.new_tab()
        assert extra.temporary_engine is None and ui.engine.get_label() == 'Bing'
        ui.tab_selector.clicked()
        wait(lambda: ui._picker is not None and ui._picker.get_mapped())
        field = next(item for item in children(ui._picker) if isinstance(item, Gtk.SearchEntry))
        rows = next(item for item in children(ui._picker) if isinstance(item, Gtk.ListBox))
        field.set_text('missing.example')
        assert rows.get_selected_row() is None and not any(row.get_visible() for row in rows.get_children())
        field.emit('activate')
        assert ui._picker and ui.current() is extra
        field.set_text('标签')
        assert len([r for r in rows.get_children() if r.get_visible()]) == 2
        def press(symbol):
            event = Gdk.Event.new(Gdk.EventType.KEY_PRESS)
            event.keyval = symbol
            event.state = Gdk.ModifierType(0)
            event.window = field.get_window()
            assert field.emit('key-press-event', event)
            chosen = rows.get_selected_row()
            assert [r for r in rows.get_children() if
                    r.get_child().get_style_context().has_class('active-match')] == [chosen]
            return chosen.tab
        assert press(Gdk.KEY_Down) is extra
        assert press(Gdk.KEY_Up) is first
        selected = rows.get_selected_row()
        ui._select_tab(first)
        wait(lambda: selected.here.get_visible())
        ui._select_tab(extra)
        wait(lambda: not selected.here.get_visible())
        assert rows.get_selected_row() is selected and field.is_focus() and field.get_text() == '标签'
        field.emit('activate')
        assert ui._picker is None and ui.current() is first and ui.engine.get_label() == 'Google'
        ui.close_tab(extra)
        first.temporary_engine = None
        ui._sync()
        if only_controls:
            first.home_field.set_text('中文 + & / ?')
            first.home_field.emit('activate')
            assert first.home and first.view is None and ui.context is None
            first.home_field.set_text('')
            assert '未连接' in ui.route_badge.get_label()
            capture(folder / 'offline-controls.png')
            ui.new_tab()
            window.resize(810, 540)
            wait(lambda: window.get_size()[0] <= 830)
            paint()
            assert len(ui.tabs) == 2 and ui.address.get_allocated_width() >= 115
            assert all(t.view is None for t in ui.tabs) and ui.context is None
            # Keyboard selection and scroll stay put when another tab becomes
            # current, even in a small offline window with a long strip.
            for _ in range(10):
                ui.new_tab()
            ui.tab_selector.clicked()
            wait(lambda: ui._picker is not None and ui._picker.get_mapped())
            field = next(item for item in children(ui._picker) if isinstance(item, Gtk.SearchEntry))
            rows = next(item for item in children(ui._picker) if isinstance(item, Gtk.ListBox))
            scroll = next(item for item in children(ui._picker) if isinstance(item, Gtk.ScrolledWindow))
            adjustment = scroll.get_vadjustment()
            wait(lambda: adjustment.get_upper() > adjustment.get_page_size() > 0)
            for _ in range(10):
                press(Gdk.KEY_Down)
            paint()
            selected, value = rows.get_selected_row(), adjustment.get_value()
            assert selected.tab is ui.tabs[10] and value > 0
            ui._select_tab(first)
            wait(lambda: rows.get_children()[0].here.get_visible())
            paint()
            assert rows.get_selected_row() is selected and field.is_focus()
            assert abs(adjustment.get_value() - value) < 1
            assert all(t.view is None for t in ui.tabs) and ui.context is None
            ui._close_picker()
            if failures:
                raise failures[0]
            print('Offline GTK controls only. WebKit sandbox, engine and networking NOT TESTED.')
            return
        assert not ui.star_button.get_sensitive()
        capture(folder / 'new-tab.png')
        wait(lambda: ui.context is not None and first.view is not None)
        first.home_field.set_text('中文 + & / ?')
        ui._temporary('google', first.home_field)
        assert first.home_engine.get_label() == ui.engine.get_label() == 'Google'
        assert first.home_field.get_text() == '中文 + & / ?' and ui.search.default() == 'bing'
        ui._temporary('local', first.home_field)
        first.home_field.set_text('sqlite3')
        ui.tab_selector.clicked()
        wait(lambda: ui._picker is not None and ui._picker.get_mapped())
        field = next(item for item in children(ui._picker) if isinstance(item, Gtk.SearchEntry))
        rows = next(item for item in children(ui._picker) if isinstance(item, Gtk.ListBox))
        before = rows.get_children()[0]
        field.set_text('本机文档')
        field.set_position(2)
        assert rows.get_selected_row() is None
        # The actual bundled WebKit result commits while this picker is open.
        first.home_field.emit('activate')
        wait(lambda: first.internal and not first.view.is_loading()
             and first.view.get_title() == 'YNX Search · 本机文档', 60)
        wait(lambda: rows.get_selected_row() is before and before.site.get_mapped())
        assert before.caption.get_text() == 'YNX Search' and before.site.get_text() == '本机文档'
        assert field.is_focus() and field.get_text() == '本机文档' and field.get_position() == 2
        ui._close_picker()
        assert not ui.star_button.get_sensitive()
        assert first.temporary_engine is None and ui.search.default() == 'bing'
        assert 'library/sqlite3.html' in ui.search.resolve('sqlite3', 'local')[1]
        capture(folder / 'local-results.png', results=True)
        second = ui.new_tab()
        assert second and ui.current() is second
        window.resize(810, 540)
        wait(lambda: window.get_size()[0] <= 830)
        paint()
        assert second.home_field.get_allocated_width() >= 165
        assert ui.address.get_allocated_width() >= 115
        assert ui.mode.get_mapped()
        capture(folder / 'two-tabs.png')
        ui.tab_selector.clicked()
        wait(lambda: ui._picker is not None and ui._picker.get_mapped())
        capture(folder / 'tab-picker.png')
        rows = next(item for item in children(ui._picker) if isinstance(item, Gtk.ListBox))
        selected = rows.get_selected_row()
        ui.close_tab(second)
        wait(lambda: rows.get_children() == [selected] and selected.here.get_visible())
        assert ui.current() is first and selected.tab is first and rows.get_selected_row() is selected
        ui._close_picker()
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
        from ui.tests.gtk_seat import check_selector
        check_selector(output)
        check(output)


if __name__ == '__main__':
    main()
