"""Offline private recovery. The UI reads the controller's existing localized snapshot."""
from types import SimpleNamespace
import unittest
from unittest.mock import Mock

import test_browser as fixture

ui, Widget = fixture.ui, fixture.Widget
HOST = '宿主报告网络暂不可用。恢复网络后请重新连接'
HANDSHAKE = '连接网关时，安全握手或 WebSocket 升级超时'
HOLD = '上次网关注册结果尚未确认，已暂停重连。请保留现有资料并核对原注册结果。'


class Button(Widget):
    is_visible = False

    def get_visible(self):
        return getattr(self, 'is_visible', False)

    def get_label(self):
        return self.text


class RouteRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.b = b = fixture.ControlTests().browser()
        b.route, b.context, b.dialogs = 'nym', None, set()
        b.search = SimpleNamespace(allows=lambda address: address.startswith('https://'))
        b.route_label, b.cancel_button, b.reconnect_button = Widget(), Button(), Button()
        b.route_badge = Mock()
        self.state = s = SimpleNamespace(ready=False, connecting=False, retryable=True,
                                         text=HOST, ticket=17, hold=None)
        b.controller = SimpleNamespace(
            ready=lambda: s.ready, status=lambda: s.text, is_connecting=lambda: s.connecting,
            can_retry=lambda: s.retryable, retry_hold=lambda: s.hold, new_reply_offer=lambda: s.ticket,
            reconnect=Mock(), cancel=Mock())
        b._make_context = lambda: setattr(b, 'context', object())
        b._load, b._revoke = Mock(), Mock()
        b._sync = lambda: b._sync_route_line(b.current())
        self.pages = [ui.Tab(None, Widget(), Widget(), home=False, lost_route=True, failed=True,
                             error_label=Widget(), error_headline=Widget(), reconnect=Button(),
                             retry_button=Widget(), pending_method=method, pending_url=address,
                             draft=address, editing=True)
                      for method, address in [('', ''), ('GET', 'https://target.invalid/?private')]]
        b.tabs = self.pages
        for page in b.tabs:
            page.recovery = ui.RouteFeedback(Widget(), Mock(), Button(), disclosure=Mock(), reason=Widget())
            b._error_actions(page, False)
        self.write, self.read = self.pages
        b.current = lambda: self.read

    def test_actual_host_loss_then_progress_then_gateway_failure(self):
        b, page, s = self.b, self.read, self.state
        b._poll()
        self.assertEqual(page.error_headline.text, '连接已中断')
        self.assertIn('上次中断', page.recovery.phase.text)
        self.assertTrue(page.reconnect.is_visible)
        self.assertEqual(page.reconnect.text, '新会话重连')
        self.assertIn(HOST, b.route_label.text)
        self.assertFalse(b.route_label.is_visible)
        b._reconnect_from_error(page)
        b._reconnect_from_error(page)
        b.controller.reconnect.assert_called_once_with(new_reply=17)
        s.connecting, s.retryable, s.ticket = True, False, None
        s.text = '正在获取节点详情 · 已读 975 KiB · 27 秒'
        b._poll()
        self.assertEqual(page.recovery.phase.text, s.text)
        self.assertTrue(page.recovery.cancel.is_visible)
        self.assertFalse(page.reconnect.is_visible or page.retry_button.is_visible)
        s.text = '正在连接 Nym 网关 · 32 秒'
        b._poll()
        self.assertEqual(page.recovery.phase.text, s.text)
        s.text, s.connecting, s.retryable, s.ticket = HANDSHAKE, False, True, 18
        b._poll()
        for item in b.tabs:
            self.assertIn('网关', item.error_headline.text)
            self.assertEqual(item.recovery.phase.text, '与网关建立安全连接超时。')
            self.assertNotIn('WebSocket', item.recovery.phase.text)
            self.assertIn('安全握手或 WebSocket 升级超时', item.recovery.reason.text)
            item.recovery.disclosure.set_visible.assert_called_with(True)
            self.assertNotIn('private', item.recovery.phase.text + item.error_label.text)
            self.assertFalse(item.recovery.cancel.is_visible or item.retry_button.is_visible)
            self.assertTrue(item.reconnect.is_visible and item.reconnect.sensitive)
        self.assertIn(HANDSHAKE, b.route_label.text)
        self.assertFalse(b.route_label.is_visible)
        self.assertEqual(page.draft, page.pending_url)
        b._load.assert_not_called()

    def test_ready_context_only_enables_a_separate_explicit_get(self):
        b, read, s = self.b, self.read, self.state
        s.text = HANDSHAKE
        b._poll()
        b._reconnect_from_error(read)
        s.ready, s.retryable, s.ticket = True, False, None
        s.text = 'Nym · 已连接'
        b._poll(shell_only=True)
        self.assertTrue(read.lost_route)
        self.assertFalse(read.retry_button.is_visible)
        b._poll()
        self.assertTrue(read.retry_button.is_visible and read.retry_button.sensitive)
        self.assertFalse(self.write.retry_button.is_visible or self.write.retry_button.sensitive)
        self.assertIn('未重发', self.write.error_label.text)
        for page in b.tabs:
            self.assertEqual(page.error_headline.text, '连接已恢复')
            self.assertFalse(page.recovery.phase.is_visible or page.recovery.cancel.is_visible)
            self.assertFalse(page.reconnect.is_visible)
            self.assertNotIn('WebSocket', page.error_label.text)
        b._load.assert_not_called()
        b.retry(read)
        b._load.assert_called_once_with(read, 'https://target.invalid/?private')

    def test_registration_unknown_preserves_first_cause_and_disables_all_route_actions(self):
        b, s = self.b, self.state
        s.text, s.hold = HANDSHAKE + '。' + HOLD, HOLD
        b._poll()
        self.assertIn('安全连接超时', self.read.recovery.phase.text)
        self.assertEqual(self.read.recovery.reason.text, HANDSHAKE)
        self.assertNotIn(HOLD, self.read.recovery.phase.text)
        self.assertEqual(self.read.error_label.text, HOLD)
        for page in b.tabs:
            self.assertFalse(page.reconnect.is_visible or page.recovery.cancel.is_visible)
            self.assertFalse(page.retry_button.sensitive)
            b._reconnect_from_error(page)
        b.controller.reconnect.assert_not_called()
        b._load.assert_not_called()

    def test_open_details_stay_open_while_idle_but_never_survive_a_new_attempt(self):
        b, s, view = self.b, self.state, self.read.recovery
        s.text = HANDSHAKE
        b._poll()
        view.disclosure.set_expanded.reset_mock()
        b._poll()
        view.disclosure.set_expanded.assert_not_called()
        self.assertEqual(view.reason.text, HANDSHAKE)
        self.assertNotIn('WebSocket', view.phase.text)
        s.text, s.connecting, s.retryable = '正在连接 Nym 网关', True, False
        b._poll()
        view.disclosure.set_expanded.assert_called_once_with(False)
        view.disclosure.set_visible.assert_called_with(False)
        self.assertEqual(view.reason.text, '')
        self.assertTrue(view.busy)
        b._load.assert_not_called()

    def test_cleanup_unknown_does_not_offer_reconnect_or_repeat_exit_guidance(self):
        b, s = self.b, self.state
        s.text = '网络发生变化，请重新连接。上次连接尚未确认退出，请关闭此窗口后重新打开。'
        s.hold = '上次连接的清理状态不明，请关闭这个窗口后再试'
        b._poll()
        self.assertEqual(self.read.recovery.phase.text, '网络发生变化')
        self.assertEqual(self.read.error_label.text, s.hold)
        self.assertFalse(self.read.reconnect.is_visible or self.read.retry_button.is_visible)
        self.assertIn(s.text, b.route_label.text)
        b.controller.reconnect.assert_not_called()

    def test_ready_without_a_context_clears_cancel_without_enabling_replay(self):
        b, s = self.b, self.state
        s.text, s.connecting, s.retryable, s.ticket = '正在连接 Nym 网关', True, False, None
        b._poll()
        self.assertTrue(self.read.recovery.cancel.is_visible)
        s.text, s.ready, s.connecting = 'Nym · 已连接', True, False
        b._poll(shell_only=True)
        self.assertFalse(self.read.recovery.cancel.is_visible)
        setup = b._make_context
        b._make_context = Mock(side_effect=RuntimeError('fixture'))
        b._poll()
        for page in b.tabs:
            self.assertIn('浏览环境', page.error_headline.text)
            self.assertFalse(page.recovery.busy or page.retry_button.is_visible or page.reconnect.is_visible)
            self.assertTrue(page.lost_route)
        b._make_context = setup
        b._poll()
        self.assertTrue(self.read.retry_button.is_visible)
        self.assertFalse(self.write.retry_button.is_visible)
        b._load.assert_not_called()

    def test_cancel_is_bound_to_the_visible_lost_tab_and_live_attempt(self):
        b, s = self.b, self.state
        s.connecting, s.retryable, s.ticket = True, False, None
        s.text = '正在连接 Nym 网关 · 12 秒'
        b._poll()
        b._cancel_from_error(self.write)
        b.controller.cancel.assert_not_called()
        b._cancel_from_error(self.read)
        b.controller.cancel.assert_called_once()
        s.ready, s.connecting = True, False
        b._cancel_from_error(self.read)
        b.controller.cancel.assert_called_once()
        b._load.assert_not_called()

    def test_switching_to_home_restores_status_and_a_ready_warning_is_not_suppressed(self):
        b, s = self.b, self.state
        b._poll()
        home = ui.Tab(None, Widget(), Widget())
        b.tabs.append(home)
        b._sync_route_line(home)
        self.assertTrue(b.route_label.is_visible)
        b._sync_route_line(self.read)
        self.assertFalse(b.route_label.is_visible)
        s.text, s.ready, s.retryable, s.ticket = '会话即将到期', True, False, None
        b._poll()
        self.assertTrue(b.route_label.is_visible)
        self.assertIn('即将到期', b.route_label.text)


if __name__ == '__main__':
    unittest.main()
