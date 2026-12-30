"""Offline UI draft/retry separation; no network, GTK or user profile."""
from types import SimpleNamespace
from unittest.mock import Mock
import unittest
import test_route_recovery as fixture

ui, Widget = fixture.ui, fixture.Widget


class Action(fixture.Button):
    def __init__(self, parent, text='', callback=None):
        super().__init__()
        self.parent, self.text, self.callback = parent, text, callback
        self.destroyed = False

    def get_parent(self):
        return self.parent

    def set_no_show_all(self, _):
        pass

    def get_style_context(self):
        return Mock()

    def destroy(self):
        self.destroyed = True

    def click(self):
        self.callback(self)



class UnsentRecoveryTests(unittest.TestCase):
    def browser(self):
        case = fixture.RouteRecoveryTests()
        case.setUp()
        b, state, tab = case.b, case.state, case.read
        parent = SimpleNamespace(pack_start=Mock())
        tab.retry_button = Action(parent, '重试')
        tab.edit_draft_button = Action(parent, '编辑地址', lambda *_: b.focus_route_draft(tab))
        b.address = Mock()
        b._button = lambda text, callback, tooltip=None: Action(parent, text, callback)
        b._available = lambda: state.ready and b.context is not None
        b._persist = Mock()
        return b, state, tab

    def test_site_retry_keeps_a_new_edit_separate_from_a_proved_get(self):
        b, state, tab = self.browser()
        state.ready, tab.lost_route = True, False
        tab.route_message = ''
        tab.draft, tab.editing = '新输入 + not yet sent', True
        target = tab.pending_url
        b._load.side_effect = lambda page, url: setattr(page, 'editing', False)
        b.retry(tab)
        b._load.assert_called_once_with(tab, target)
        self.assertTrue(tab.editing)
        self.assertEqual(tab.draft, '新输入 + not yet sent')
        tab.pending_method = 'POST'
        b.retry(tab)
        b._load.assert_called_once_with(tab, target)

    def test_old_host_cause_is_not_reported_as_present_network_state(self):
        b, state, tab = self.browser()
        b._poll()
        self.assertEqual(tab.error_headline.text, '连接已中断')
        self.assertIn('上次中断', tab.recovery.phase.text)
        self.assertIn('可尝试', tab.recovery.phase.text)
        self.assertTrue(tab.reconnect.is_visible)
        state.retryable, state.ticket = False, None
        b._poll()
        self.assertEqual(tab.error_headline.text, '等待主机网络恢复')
        b._load.assert_not_called()

    def test_offline_enter_stays_visible_in_card_and_is_never_resolved_or_replayed(self):
        b, state, tab = self.browser()
        b.search.resolve = Mock(side_effect=AssertionError('offline resolution'))
        b._poll()
        original = tab.pending_url
        b.submit('qa-unsent.invalid', tab)
        b.notice_until = 0
        b._poll()
        self.assertIn('尚未发送', tab.error_label.text)
        self.assertEqual(tab.draft, 'qa-unsent.invalid')
        self.assertTrue(tab.editing)
        self.assertEqual(tab.pending_url, original)
        self.assertEqual(b.tabs[0].draft, '')
        self.assertNotIn('qa-unsent.invalid', b._route_summary)
        self.assertNotIn('qa-unsent.invalid', tab.error_label.text)
        self.assertEqual(tab.discard_button.text, '放弃草稿，恢复原地址')
        b._reconnect_from_error(tab)
        b.controller.reconnect.assert_called_once_with(new_reply=17)
        state.ready, state.ticket = True, None
        b._poll()
        self.assertIn('尚未发送', tab.error_label.text)
        self.assertEqual(tab.draft, 'qa-unsent.invalid')
        b.search.resolve.assert_not_called()
        b._load.assert_not_called()
        b._persist.assert_not_called()
        b.search.resolve = Mock(return_value=('url', 'https://qa-unsent.invalid/'))
        b.submit('qa-unsent.invalid', tab)  # a new, explicit Enter after ready
        b.search.resolve.assert_called_once_with('qa-unsent.invalid', None)
        b._load.assert_called_once_with(tab, 'https://qa-unsent.invalid/')
        self.assertFalse(tab.unsent_submission or tab.editing)

    def test_explicit_discard_restores_original_address_without_sending_then_retry_is_separate(self):
        b, state, tab = self.browser()
        b._poll()
        b.submit('qa-unsent.invalid', tab)
        state.ready, state.ticket = True, None
        b._poll()
        target = tab.pending_url
        tab.discard_button.click()  # a distinct explicit local action
        self.assertFalse(tab.editing or tab.unsent_submission)
        self.assertEqual(tab.draft, '')
        self.assertEqual(tab.pending_url, target)
        self.assertEqual(tab.retry_button.text, '重试原页')
        self.assertTrue(tab.retry_button.sensitive)
        b._load.assert_not_called()
        b.retry(tab)
        b._load.assert_called_once_with(tab, target)

    def test_discard_returns_keyboard_focus_to_restored_address(self):
        b, state, tab = self.browser()
        b._poll()
        b.submit('qa-unsent.invalid', tab)
        state.ready, state.ticket = True, None
        b._poll()
        target = tab.pending_url
        tab.discard_button.click()
        b.address.grab_focus.assert_called_once_with()
        b.address.select_region.assert_called_once_with(0, -1)
        self.assertEqual(tab.pending_url, target)
        self.assertFalse(tab.edit_draft_button.is_visible)
        b._load.assert_not_called()

    def test_recovered_draft_has_local_edit_primary_but_offline_does_not(self):
        b, state, tab = self.browser()
        b._poll()
        b.submit('qa-unsent.invalid', tab)
        self.assertFalse(tab.edit_draft_button.is_visible)
        state.ready, state.ticket = True, None
        b._poll()
        self.assertTrue(tab.edit_draft_button.is_visible)
        b._poll()
        b.address.grab_focus.assert_not_called()  # progress never steals focus
        tab.edit_draft_button.click()
        b.address.grab_focus.assert_called_once_with()
        b.address.select_region.assert_called_once_with(0, -1)
        self.assertEqual(tab.draft, 'qa-unsent.invalid')
        b._load.assert_not_called()
        b._persist.assert_not_called()

    def test_old_or_background_edit_action_never_moves_focus(self):
        b, state, tab = self.browser()
        b._poll()
        b.submit('qa-unsent.invalid', tab)
        b.focus_route_draft(tab)  # still offline
        b.address.grab_focus.assert_not_called()
        state.ready, state.ticket = True, None
        b._poll()
        b.current = lambda: b.tabs[0]
        b.focus_route_draft(tab)
        b.address.grab_focus.assert_not_called()
        b.current = lambda: tab
        b._picker = object()
        b.focus_route_draft(tab)
        b.address.grab_focus.assert_not_called()
        b._picker = None
        b.destroying = True
        b.focus_route_draft(tab)
        b.address.grab_focus.assert_not_called()
        b._load.assert_not_called()

    def test_editing_after_reconnect_updates_action_without_discarding_or_sending(self):
        b, state, tab = self.browser()
        b._poll()
        state.ready, state.ticket = True, None
        b._poll()
        b.syncing = False
        b._draft_changed(SimpleNamespace(get_text=lambda: 'next-unsent.invalid'))
        self.assertEqual(tab.discard_button.text, '放弃草稿，恢复原地址')
        self.assertIn('按回车', tab.error_label.text)
        self.assertNotIn('重试', tab.error_label.text)
        self.assertNotIn('连接已恢复', tab.error_label.text)
        self.assertFalse(tab.retry_button.is_visible)
        tab.discard_button.click()
        self.assertTrue(tab.retry_button.is_visible)
        self.assertIn('重试原页', tab.error_label.text)
        self.assertNotIn('next-unsent.invalid', tab.error_label.text)
        b._load.assert_not_called()
        b._persist.assert_not_called()

    def test_refresh_and_direct_retry_never_discard_or_send_a_draft(self):
        b, state, tab = self.browser()
        b._poll()
        b.submit('qa-unsent.invalid', tab)
        state.ready, state.ticket = True, None
        b._poll()
        tab.view = Mock()
        tab.view.is_loading.return_value = False
        b._tabs_changed = Mock()
        b.Gdk = SimpleNamespace(
            keyval_name=lambda _: 'r',
            ModifierType=SimpleNamespace(CONTROL_MASK=1, SHIFT_MASK=2, MOD1_MASK=4, SUPER_MASK=8, META_MASK=16))
        self.assertTrue(b._key(None, SimpleNamespace(keyval=0, state=1)))
        self.assertEqual(tab.draft, 'qa-unsent.invalid')
        b.reload_stop()  # toolbar refresh uses the same actual dispatch
        self.assertEqual(tab.draft, 'qa-unsent.invalid')
        b.retry(tab)
        self.assertEqual(tab.draft, 'qa-unsent.invalid')
        self.assertTrue(tab.editing and tab.unsent_submission)
        b._load.assert_not_called()
        tab.view.reload.assert_not_called()

    def test_discard_snapshot_rejects_old_input_background_tab_and_changed_target(self):
        b, state, tab = self.browser()
        b._poll()
        b.submit('first-unsent.invalid', tab)
        old_button = tab.discard_button
        b.syncing = False
        b._draft_changed(SimpleNamespace(get_text=lambda: 'second-unsent.invalid'))
        old_button.click()
        self.assertEqual(tab.draft, 'second-unsent.invalid')
        button = tab.discard_button
        original_current = b.current
        b.current = lambda: b.tabs[0]
        button.click()
        self.assertEqual(tab.draft, 'second-unsent.invalid')
        b.current = original_current
        original_url = tab.pending_url
        tab.pending_url = 'https://changed.invalid/'
        button.click()
        self.assertEqual(tab.draft, 'second-unsent.invalid')
        tab.pending_url = original_url
        button.text = 'Localized discard label'  # text never grants authority
        button.click()
        self.assertEqual(tab.draft, '')
        self.assertIsNone(tab.discard_button)
        b._load.assert_not_called()

    def test_pending_post_never_gains_retry_and_unknown_hold_remains_visible(self):
        b, state, tab = self.browser()
        tab.pending_url, tab.pending_method = '', 'POST'
        b._poll()
        b.submit('qa-unsent.invalid', tab)
        state.text, state.hold, state.retryable = fixture.HOST, fixture.HOLD, False
        b._poll()
        self.assertIn(fixture.HOLD, tab.error_label.text)
        self.assertFalse(tab.reconnect.is_visible)
        self.assertEqual(tab.discard_button.text, '放弃草稿')
        tab.discard_button.click()
        self.assertFalse(tab.retry_button.is_visible)
        b._load.assert_not_called()
        b.controller.reconnect.assert_not_called()

    def test_private_revocation_keeps_only_active_in_memory_draft_and_destroys_view(self):
        b, state, tab = self.browser()
        view = Mock()
        tab.view, tab.url = view, tab.pending_url
        tab.draft, tab.editing, tab.safe_restore = 'qa-unsent.invalid', True, True
        for page in b.tabs:
            page.request_methods = {}
        b.context, b.context_signal, b.manager = Mock(), 4, object()
        b._revoke = ui.Browser._revoke.__get__(b)
        b._web_container = lambda *_: view
        b._revoke()
        self.assertEqual(tab.draft, 'qa-unsent.invalid')
        self.assertTrue(tab.editing)
        self.assertEqual(tab.url, '')
        self.assertIsNone(tab.view)
        self.assertIsNone(b.context)
        view.stop_loading.assert_called_once()
        view.terminate_web_process.assert_called_once()
        self.assertEqual(tab.request_methods, {})
        b._load.assert_not_called()
        b._persist.assert_not_called()


if __name__ == '__main__':
    unittest.main()
