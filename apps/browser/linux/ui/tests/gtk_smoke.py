#!/usr/bin/env python3
"""Actual GTK/WebKit component smoke, no sockets or backend admission.

Run in Debian13 arm64 with a display, e.g. xvfb-run -a python3 PATH/gtk_smoke.py.
Uses a temporary XDG data directory; fixed local HTML via load_html, no HTTP.
Fake controller/search are named explicitly: this is not route isolation QA.
"""
import json
import os
from pathlib import Path
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
import gi
gi.require_version('Gtk', '3.0')
gi.require_version('WebKit2', '4.1')
from gi.repository import Gtk, Gdk, GLib, WebKit2
from ui.browser import Browser, LocalStore, default_download_directory


class ControllerFixture:
    is_ready = False
    def ready(self):
        return self.is_ready
    def status(self):
        return '离线控件测试'
    def can_retry(self):
        return not self.is_ready
    def is_connecting(self):
        return False
    def attach(self, window):
        self.window = window
    def launch(self, mode):
        raise AssertionError('Unexpected mode launch')
    def cancel(self):
        self.is_ready = False
    def reconnect(self):
        self.is_ready = False


class SearchFixture:
    def __init__(self, route):
        pass
    def engines(self):
        return {'owned': '离线控件测试'}
    def default(self):
        return 'owned'
    def allows(self, url):
        return url == 'about:blank'
    def resolve(self, text, engine_id=None):
        return 'local', '<title>YNX离线控件</title><p id="owned">仅本地HTML</p>'


def main():
    rows = []
    failures = []
    previous_hook = sys.excepthook
    def record_failure(kind, value, trace):
        failures.append(kind.__name__)
        previous_hook(kind, value, trace)
    sys.excepthook = record_failure
    with tempfile.TemporaryDirectory(prefix='ynx-ui-smoke-') as profile:
        os.environ['XDG_DATA_HOME'] = profile
        sample = Path(profile) / '历史文件.csv'
        sample.write_bytes(b'abc')
        records = LocalStore(Path(profile) / 'ynx-browser' / 'standard')
        records.add_download(sample, 3)
        records.close()
        for mode in ['standard', 'tor', 'nym']:
            controller = ControllerFixture()
            browser = Browser(mode, controller, Gtk, Gdk, GLib, WebKit2, SearchFixture)
            browser.window.hide()
            assert browser.context is None
            assert all(tab.view is None for tab in browser.tabs)
            assert not browser.download_box.get_children()
            browser._toggle_downloads()
            if mode == 'standard':
                restored, = browser.download_box.get_children()
                label, forget = restored.get_children()
                assert sample.name in label.get_text() and '3 字节' in label.get_text()
                browser._toggle_downloads()
                browser._toggle_downloads()
                assert len(browser.download_box.get_children()) == 1
                assert forget.get_label() == '移除记录'
                forget.clicked()
                assert not browser.download_panel.get_visible() and sample.read_bytes() == b'abc'
                assert not browser.store.saved_downloads()
                browser.store.add_download(sample, 3)
            else:
                assert not browser.download_panel.get_visible() and not browser.download_box.get_children()
            controller.is_ready = True
            browser._poll()
            assert browser.context is not None
            assert not browser.reconnect_button.get_visible()
            assert not browser.cancel_button.get_visible()
            # Exercise the real toolbar wiring, not a hand-built button.
            assert browser.disconnect_button.get_parent() is browser.mode.get_parent()
            assert browser.disconnect_button.get_visible() == (mode != 'standard')
            assert browser.disconnect_button.get_sensitive()
            # Real GTK properties: long connection details are not a nine-character label.
            long_status = '真实状态文本控件 · 等待本模式网络响应，不表示当前网页已打开。' * 3
            controller.status = lambda: long_status
            browser._poll()
            assert long_status in browser.route_label.get_text()
            expected = '已就绪' if mode == 'standard' else '已连接'
            assert browser.route_label.get_text() == long_status.strip()
            assert expected in browser.route_badge.get_tooltip_text()
            assert long_status.strip() in browser.route_badge.get_tooltip_text()
            assert browser.route_label.get_visible()
            assert browser.route_badge.get_label() == expected
            assert browser.route_label.get_line_wrap()
            assert int(browser.route_label.get_ellipsize()) == 0
            assert browser.route_label.get_parent() is not browser.mode.get_parent()
            assert browser.context.is_ephemeral() == (mode != 'standard')
            assert not browser.notebook.get_show_tabs()
            first = browser.current()
            assert first.home_field.get_sensitive()
            first.home_field.set_text('owned fixture')
            first.home_field.emit('activate')
            view = first.view
            assert view.get_context() == browser.context
            assert not view.get_settings().get_property('enable-webrtc')
            assert browser.manager.get_tls_errors_policy() == WebKit2.TLSErrorsPolicy.FAIL
            deadline = GLib.get_monotonic_time() + 5_000_000
            while (view.is_loading() or view.get_title() != 'YNX离线控件') and GLib.get_monotonic_time() < deadline:
                GLib.MainContext.default().iteration(False)
            assert view.get_title() == 'YNX离线控件'
            second = browser.new_tab()
            assert browser.current() is second and second.toggle.get_active()
            first.toggle.clicked()
            assert browser.current() is first and not second.toggle.get_active()
            second.toggle.clicked()
            assert browser.current() is second and not first.toggle.get_active()
            browser.address.set_text('保留的草稿')
            browser.notebook.set_current_page(0)
            while GLib.MainContext.default().pending():
                GLib.MainContext.default().iteration(False)
            browser.notebook.set_current_page(1)
            browser._sync()
            assert browser.address.get_text() == '保留的草稿'
            assert first.view is view
            assert browser.status.get_text() != 'HTTPS · cn.bing.com · HTTP 200'
            assert first.header.get_parent() is browser.tab_strip
            assert second.header.get_parent() is browser.tab_strip
            reopen = Gdk.Event.new(Gdk.EventType.KEY_PRESS)
            reopen.keyval = Gdk.KEY_T
            reopen.state = Gdk.ModifierType.CONTROL_MASK | Gdk.ModifierType.SHIFT_MASK
            # Native Gdk event routed to production handler; not an OS key injection.
            before = len(browser.tabs)
            browser.close_tab(second)
            browser._key(browser.window, reopen)
            assert len(browser.tabs) == before - 1  # Blank tabs have no replayable record.
            for key in ['0', '1', '2', '3']:
                reserved = Gdk.Event.new(Gdk.EventType.KEY_PRESS)
                reserved.keyval = Gdk.keyval_from_name(key)
                reserved.state = Gdk.ModifierType.CONTROL_MASK | Gdk.ModifierType.MOD1_MASK
                assert browser._key(browser.window, reserved) is False
            if mode == 'standard':
                controller.is_ready = False
            else:
                browser.disconnect_button.clicked()
                assert not controller.is_ready and browser.user_disconnected
                assert browser.context is None
            browser._poll()
            assert browser.context is None and all(tab.view is None for tab in browser.tabs)
            assert browser.reconnect_button.get_visible()
            assert not browser.disconnect_button.get_visible()
            assert not browser.cancel_button.get_visible()
            assert not browser.downloads
            if mode != 'standard':
                lost = browser.current()
                assert lost.failed and lost.lost_route and lost.reconnect.get_visible()
                assert lost.reconnect.get_sensitive() and not lost.retry_button.get_visible()
                if mode == 'tor':
                    browser.reconnect_button.clicked()
                else:
                    lost.reconnect.clicked()
                    assert not lost.reconnect.get_visible()
                assert not browser.user_disconnected and browser.context is None
                controller.is_ready = True
                browser._poll()
                assert browser.context is not None and browser.disconnect_button.get_visible()
                assert not browser.reconnect_button.get_visible()
                assert not lost.reconnect.get_visible() and not lost.retry_button.get_visible()
                assert all(tab.view is None for tab in browser.tabs)
            rows.append({'mode': mode, 'lateContextDenied': True, 'localHTMLLoaded': True,
                         'sameContext': True, 'webRTCDisabled': True, 'TLSFail': True,
                         'tabDraftKept': True, 'revokedAllViews': True})
            browser._close()
            browser.window.destroy()
            for _ in range(64):
                if not GLib.MainContext.default().iteration(False):
                    break
        directory = default_download_directory(Path(profile))
        chooser = Gtk.FileChooserDialog(title='离线保存目录控件', action=Gtk.FileChooserAction.SAVE)
        assert chooser.set_current_folder(str(directory))
        deadline = GLib.get_monotonic_time() + 2_000_000
        while chooser.get_current_folder() != str(directory) and GLib.get_monotonic_time() < deadline:
            GLib.MainContext.default().iteration(False)
        assert chooser.get_current_folder() == str(directory)
        chooser.destroy()
        files = list(Path(profile).rglob('browser.json'))
        assert len(files) == 1
    sys.excepthook = previous_hook
    assert not failures, f'Unhandled GTK callback exceptions: {failures}'
    print(json.dumps({'status': 'PASS', 'actualGTKWebKit': True, 'network': False,
                      'routeControllerAndSearch': 'OFFLINE_FIXTURES', 'rows': rows}, ensure_ascii=False))


if __name__ == '__main__':
    main()
