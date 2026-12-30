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
    from search.engines import Search, ONION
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

    def bounds(control):
        assert control.get_mapped(), (route, control)
        x, y = control.translate_coordinates(window, 0, 0)
        right, bottom = x + control.get_allocated_width(), y + control.get_allocated_height()
        assert 0 <= x < right <= width and 0 <= y < bottom <= height, (route, control, x, y, right, bottom)
        return x, y, right, bottom

    def selected(active):
        for item in ui.tabs:
            assert item.toggle.get_active() == (item is active)
            assert item.header.get_style_context().has_class('selected') == (item is active)

    def fully_visible(item):
        # A child clipped by GtkViewport can still be mapped and its screen
        # coordinates can be inside the main window (under the '+' button).
        left, top, right, bottom = bounds(ui.tab_scroll)
        close = item.header.get_children()[-1]
        for control in (item.header, item.toggle, close):
            x, y, end, low = bounds(control)
            assert left <= x < end <= right and top <= y < low <= bottom, (
                route, 'clipped tab', ui.tabs.index(item), (left, top, right, bottom), (x, y, end, low))
        assert min(close.get_allocated_width(), close.get_allocated_height()) >= 24
        return close

    def two_tabs():
        assert len(ui.tabs) == 2
        fully_visible(ui.tabs[0])
        fully_visible(ui.tabs[1])

    def capture(name):
        assert ui.context is None and not any(item.view for item in ui.tabs)
        assert window.get_size() == (640, 505), (route, window.get_preferred_size())
        frame = Gdk.pixbuf_get_from_window(window.get_window(), 0, 0, width, height)
        frame.savev(str(folder / ('small-' + name + '.png')), 'png', [], [])

    def tor_prompt():
        # Test both real GTK entries even when the source route is offline.
        # The fixture may receive a seat name only, never a URL or query.
        launches = []
        original = controller.launch
        controller.launch = launches.append

        def open_offer(entry):
            entry.set_text(ONION)
            entry.emit('activate')
            draw()
            picker = ui._picker
            assert picker.onion_offer and picker.get_mapped()
            children = picker.get_child().get_children()
            assert ONION not in ''.join(l.get_text() for l in children[:-1])
            cancel, launch = children[-1].get_children()
            assert cancel.get_label() == '取消' and launch.get_label() == '打开 Tor 窗口'
            assert cancel.is_focus()
            for child in (cancel, launch):
                assert child.get_mapped() and child.get_allocated_width() >= 40
                assert child.get_allocated_height() >= 24
            return cancel, launch

        try:
            cancel, _ = open_offer(tab.home_field)
            cancel.clicked()
            assert ui._picker is None and tab.home_field.get_text() == ONION and not launches
            open_offer(ui.address)
            ui.address.set_text('')
            assert ui._picker is None and not launches
            open_offer(tab.home_field)
            ui._select_tab(ui.tabs[0])
            draw()
            assert ui._picker is None and not launches
            ui._select_tab(tab)
            draw()
            _, launch = open_offer(ui.address)
            launch.clicked()
            assert launches == ['tor'] and ui._picker is None
            assert ui.current() is tab and ui.mode.get_active_id() == route
            assert tab.temporary_engine == 'local' and ui.search.default() == default
            assert ui.context is None and not any(t.view for t in ui.tabs)
        finally:
            controller.launch = original
            ui.address.set_text('')
            tab.home_field.set_text('')
            ui._close_picker()

    def recovery_states():
        controls = tab.recovery

        def render():
            ui._poll(shell_only=True)
            draw()
            assert not ui.route_label.get_visible()
            assert not tab.retry_button.get_visible()
            assert bounds(tab.error_headline)[3] <= bounds(controls.phase)[1]
            assert bounds(controls.phase)[3] <= bounds(tab.error_label)[1]
            assert bounds(tab.error_label)[3] <= bounds(tab.error_return)[1]

        controller.status = lambda: '宿主报告网络暂不可用。恢复网络后请重新连接'
        # The host event is the previous disconnect cause. The current
        # controller state independently determines whether retry is possible.
        controller.can_retry = lambda: False
        controller.new_reply_offer = lambda: 17
        render()
        assert tab.error_headline.get_text() == '等待主机网络恢复'
        assert '主机报告网络暂不可用' in controls.phase.get_text()
        assert not tab.reconnect.get_visible() and ui.reply_offer is None
        capture('nym-host-down')
        controller.can_retry = lambda: True
        render()
        assert tab.error_headline.get_text() == '连接已中断'
        assert '上次中断' in controls.phase.get_text() and '现在可尝试' in controls.phase.get_text()
        assert tab.reconnect.get_label() == '新会话重连' and ui.reply_offer == 17
        assert bounds(tab.reconnect)[2] < bounds(tab.error_return)[0]
        capture('nym-offline')
        controller.can_retry = lambda: False
        controller.is_connecting = lambda: True
        controller.status = lambda: '正在获取节点详情 · 已读 975 KiB · 27 秒'
        render()
        ui._select_tab(ui.tabs[0])
        draw()
        assert ui.route_label.get_mapped() and controller.status() in ui.route_label.get_text()
        ui._select_tab(tab)
        render()
        assert not tab.reconnect.get_visible()
        assert bounds(controls.spinner)[2] <= bounds(tab.error_headline)[0]
        assert bounds(controls.cancel)[2] < bounds(tab.error_return)[0]
        controls.cancel.grab_focus()
        controller.status = lambda: '正在获取节点详情 · 已读 990 KiB · 28 秒'
        render()
        assert window.get_focus() is controls.cancel and controls.phase.get_text() == controller.status()
        capture('nym-progress')
        controller.can_retry = lambda: True
        controller.is_connecting = lambda: False
        failure = '连接网关时，安全握手或 WebSocket 升级超时'
        controller.status = lambda: failure
        render()
        assert '安全连接超时' in controls.phase.get_text() and '网关' in tab.error_headline.get_text()
        assert 'WebSocket' not in controls.phase.get_text()
        assert controls.disclosure.get_mapped() and not controls.disclosure.get_expanded()
        assert controls.reason.get_text() == failure, (controls.reason.get_text(), failure)
        assert not controls.reason.get_mapped(), "technical cause visible before expanding"
        assert not controls.spinner.get_visible() and not controls.cancel.get_visible()
        assert bounds(tab.reconnect)[2] < bounds(tab.error_return)[0]
        capture('nym-gateway-error')
        controls.disclosure.set_expanded(True)
        render()
        assert controls.reason.get_mapped() and controls.disclosure.get_expanded()
        assert bounds(tab.error_return)[3] <= bounds(controls.disclosure)[1]
        assert bounds(controls.reason)[3] < height
        capture('nym-gateway-details')
        controller.retry_hold = lambda: '上次网关注册结果尚未确认，已暂停重连。请保留现有资料并核对原注册结果。'
        controller.status = lambda: failure + '。' + controller.retry_hold()
        render()
        assert not tab.reconnect.get_visible() and not ui.reconnect_button.get_visible()
        assert controller.retry_hold() == tab.error_label.get_text()
        assert '安全连接超时' in controls.phase.get_text() and controls.reason.get_text() == failure
        capture('nym-unknown')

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
                capture(route)
                controls = [ui.address, ui.engine, ui.mode, ui.route_badge, ui.tab_selector,
                            tab.home_engine, tab.home_field, ui.reload]
                if ui.private:
                    controls.append(ui.reconnect_button)
                    assert not ui.disconnect_button.get_visible()
                else:
                    controls.append(ui.star_button)
                for control in controls:
                    bounds(control)
                assert ui.address.get_allocated_width() >= 110
                assert tab.home_field.get_allocated_width() >= 165
                # Leave room for content on a software-rendered 640 x 505 guest.
                assert bounds(ui.reload.get_parent())[3] <= 96
                assert ui.reload.get_allocated_width() >= 32
                assert tab.home_field.get_allocated_height() >= 36
                assert ui.route_badge.get_style_context().has_class('blocked')
                selected(tab)
                two_tabs()
                close = fully_visible(tab)
                before = bounds(close)
                assert min(close.get_allocated_width(), close.get_allocated_height()) >= 24
                original = tab.label.get_text()
                tab.label.set_text('标题变化时关闭按钮应保持原位' * 3)
                draw()
                assert bounds(close) == before, (route, before, bounds(close))
                two_tabs()
                tab.label.set_text(original)
                default = ui.search.default()
                ui._temporary('local', tab.home_field)
                draw()
                assert window.get_focus() is tab.home_field
                two_tabs()
                assert ui.address.get_allocated_width() >= 110
                assert tab.home_field.get_allocated_width() >= 165
                for control in (ui.engine, tab.home_engine):
                    assert control.get_style_context().has_class('temporary')
                    assert '仅本次' in control.get_accessible().get_name()
                ui._select_tab(ui.tabs[0])
                draw()
                selected(ui.tabs[0])
                two_tabs()
                assert not ui.engine.get_style_context().has_class('temporary')
                assert '默认' in ui.engine.get_accessible().get_name()
                ui._select_tab(tab)
                draw()
                selected(tab)
                two_tabs()
                assert ui.engine.get_style_context().has_class('temporary') and ui.search.default() == default
                if route in ('standard', 'nym'):
                    tor_prompt()
                    draw()
                tab.home_field.grab_focus()
                assert window.get_focus() is tab.home_field
                ui._focus_address()
                assert window.get_focus() is ui.address
                assert not any(t.view for t in ui.tabs)
                if ui.private:
                    # Exercise a disconnected layout without starting any
                    # controller or acquiring the right to retry a request.
                    tab.lost_route = True
                    ui._error(tab, ui._interrupted_message(tab), retry=False)
                    ui._poll(shell_only=True)
                    draw()
                    assert ui.reconnect_button.get_style_context().has_class('recover-action')
                    assert not tab.retry_button.get_visible() and not tab.retry_button.get_sensitive()
                    assert tab.reconnect.get_sensitive() and tab.error_return.get_sensitive()
                    main, back = bounds(tab.reconnect), bounds(tab.error_return)
                    assert main[1] == back[1] and main[2] + 8 <= back[0], (route, main, back)
                    assert bounds(tab.error_label)[3] <= main[1]
                    assert tab.error_headline.get_text() not in tab.error_label.get_text()
                    assert not ui.status.get_visible() and not ui.status.get_text()
                    tab.reconnect.grab_focus()
                    assert window.get_focus() is tab.reconnect
                    draw()
                    capture(route + '-recovery')
                    if route == 'nym':
                        recovery_states()
                    ui._notice('独立控件提示', tab)
                    ui._sync_status()
                    assert ui.status.get_visible() and ui.status.get_text() == '独立控件提示'
                else:
                    # Active header must survive a rapid run of new tabs,
                    # range changes, a long title and stale selection idles.
                    for _ in range(8):
                        ui.new_tab()
                    last = ui.current()
                    last.label.set_text('带长标题的新标签' * 5)
                    ui.address.set_text('未提交的控件草稿')
                    draw()
                    scroll = ui.tab_scroll.get_hadjustment()
                    assert scroll.get_upper() > scroll.get_page_size()
                    assert scroll.get_value() > 0
                    fully_visible(last)
                    assert window.get_focus() is ui.address
                    ui._select_tab(ui.tabs[0])
                    ui._select_tab(ui.tabs[4])
                    draw()
                    fully_visible(ui.tabs[4])
                    ui._select_tab(ui.tabs[0])
                    draw()
                    fully_visible(ui.tabs[0])
                    ui._select_tab(last)
                    ui._focus_address()
                    draw()
                    selected(last)
                    assert ui.address.get_text() == '未提交的控件草稿'
                    close = fully_visible(last)
                    place = (scroll.get_value(), bounds(close))
                    last.label.set_text('短标题')
                    draw()
                    assert (scroll.get_value(), bounds(close)) == place
                    assert window.get_focus() is ui.address
                    if window.get_screen().get_width() >= 1280:
                        for target in (1280, 640):
                            window.resize(target, 505)
                            draw()
                            width, height = window.get_size()
                            assert (width, height) == (target, 505)
                            fully_visible(last)
                            assert window.get_focus() is ui.address
                            assert ui.address.get_text() == '未提交的控件草稿'
                    close.clicked()
                    draw()
                    assert last not in ui.tabs and len(ui.tabs) == 9
                    fully_visible(ui.current())
                    # The same in-page Help action must work at minimum
                    # size, without submitting the draft or opening a site.
                    page = ui.current()
                    ui._error(page, 'SOCKSv5 proxy connection not allowed by ruleset', retry=False)
                    ui._poll(shell_only=True)
                    draw()
                    assert not page.retry_button.get_visible()
                    assert bounds(page.error_connection)[1] >= bounds(page.error_return)[3]
                    page.error_connection.grab_focus()
                    assert window.get_focus() is page.error_connection
                    capture('standard-recovery')
                    page.error_connection.clicked()
                    draw()
                    assert ui._picker is not None and ui._picker.get_visible()
                    ui._close_picker()
                    assert page.failed and page is ui.current()
                    assert ui.context is None and not any(item.view for item in ui.tabs)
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
