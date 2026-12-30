"""Offline render ownership; no GTK/WebKit, route changes, clocks or network."""
from types import SimpleNamespace
from unittest.mock import Mock
import unittest

import test_browser as fixture
import test_route_recovery as recovery

ui = fixture.ui


class StatusOwnershipTests(unittest.TestCase):
    def recovering(self):
        case = recovery.RouteRecoveryTests()
        case.setUp()
        return case.b, case.state, case.read

    def test_offline_line_does_not_repeat_badge_and_actions(self):
        b, state, _ = self.recovering()
        b._poll()
        self.assertNotIn('Nym · 未连接', b.route_label.text)
        self.assertNotIn('可重新连接', b.route_label.text)
        self.assertIn(recovery.HOST, b.route_label.text)
        self.assertIn('Nym · 未连接', b._route_summary)
        self.assertTrue(b.reconnect_button.is_visible)
        self.assertEqual(b.reconnect_button.text, '新会话重连')
        b._load.assert_not_called()

    def test_connecting_phase_retains_all_observed_progress_and_cancel(self):
        b, state, _ = self.recovering()
        state.text = 'Nym · 正在获取节点详情 · 已读 975 KiB · 27 秒'
        state.connecting, state.retryable, state.ticket = True, False, None
        b._poll()
        self.assertEqual(b.route_label.text, '正在获取节点详情 · 已读 975 KiB · 27 秒')
        self.assertEqual(b.current().recovery.phase.text, '正在获取节点详情 · 已读 975 KiB · 27 秒')
        self.assertTrue(b.cancel_button.is_visible)
        self.assertFalse(b.reconnect_button.is_visible)
        b.controller.cancel.assert_not_called()
        b._load.assert_not_called()

    def test_unknown_registration_hold_is_visible_and_never_becomes_retryable(self):
        b, state, page = self.recovering()
        state.hold = recovery.HOLD
        state.text = recovery.HANDSHAKE + '。' + recovery.HOLD
        b._poll()
        self.assertIn(recovery.HOLD, b.route_label.text)
        self.assertEqual(page.error_label.text, recovery.HOLD)
        self.assertFalse(b.reconnect_button.is_visible)
        b._reconnect_from_error(page)
        b.controller.reconnect.assert_not_called()
        b._load.assert_not_called()

    def waiting(self, mapped=True):
        b = fixture.ControlTests().browser()
        view = SimpleNamespace(is_loading=lambda: True, get_uri=lambda: 'https://new.invalid/')
        panel = SimpleNamespace(committed=True, retired=False, message=object(),
                                hint=SimpleNamespace(get_mapped=lambda: mapped))
        tab = ui.Tab(None, None, None, home=False, view=view,
                     opening=SimpleNamespace(presentation=panel, previous=None), pending_url='https://new.invalid/')
        b.tabs = [tab]
        return b, tab, panel

    def test_visible_first_frame_hint_owns_wait_but_does_not_claim_success(self):
        b, tab, panel = self.waiting()
        b._sync_status()
        self.assertFalse(b.status.is_visible)
        self.assertFalse(tab.committed)
        self.assertIsNotNone(tab.opening)
        panel.hint = SimpleNamespace(get_mapped=lambda: False)
        b._sync_status()
        self.assertTrue(b.status.is_visible)
        self.assertIn('等待', b.status.text)

    def test_missing_mapping_retired_or_other_tab_cannot_hide_selected_feedback(self):
        b, tab, panel = self.waiting()
        for hint in (None, object(), SimpleNamespace(get_mapped=lambda: None)):
            panel.hint = hint
            self.assertIn('等待', b._page_status(tab))
        def retired_widget():
            raise RuntimeError('owned widget is retired')
        panel.hint = SimpleNamespace(get_mapped=retired_widget)
        self.assertIn('等待', b._page_status(tab))
        panel.hint = SimpleNamespace(get_mapped=lambda: True)
        panel.retired = True
        self.assertIn('等待', b._page_status(tab))
        other = ui.Tab(None, None, None, home=False, view=tab.view, pending_url='https://other.invalid/')
        b.tabs.append(other)
        b.current = lambda: other
        b._sync_status()
        self.assertIn('other.invalid', b.status.text)

    def test_transfer_notice_and_error_never_disappear_behind_wait_hint(self):
        b, tab, _ = self.waiting()
        b._notice('下载失败：目标文件已存在', tab)
        b._sync_status()
        self.assertTrue(b.status.is_visible)
        self.assertIn('下载失败', b.status.text)
        b.notice_until = 0
        tab.failed, tab.message = True, 'TLS certificate error'
        self.assertIn('此网页', b._page_status(tab))

    def test_inline_link_wait_only_suppresses_footer_while_mapped_and_expanded(self):
        b, tab, _ = self.waiting()
        tab.opening = None
        tab.link_hint = SimpleNamespace(manual=True, collapsed=False,
                                        row=SimpleNamespace(get_mapped=lambda: True))
        self.assertEqual(b._page_status(tab), '')
        tab.link_hint.row = SimpleNamespace(get_mapped=lambda: False)
        self.assertIn('尚未确认', b._page_status(tab))
        tab.link_hint.collapsed = True
        self.assertIn('尚未确认', b._page_status(tab))
        tab.stopped = True
        self.assertIn('已停止', b._page_status(tab))


if __name__ == '__main__':
    unittest.main()
