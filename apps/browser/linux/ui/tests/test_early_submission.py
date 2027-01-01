"""A rejected private Enter is a local draft, never a navigation queue."""
import sys
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

import test_browser as fixture

ui = fixture.ui


class EarlySubmission(unittest.TestCase):
    def build(self, route):
        b = fixture.ControlTests().browser()
        t = ui.Tab(None, None, None)
        b.tabs = [t]
        b.context = None
        b.route, b.private = route, route != 'standard'
        b.syncing, b._picker = False, None
        b.address = Mock()
        b.address.get_text.return_value = 'two words 保密'
        b._draft_box, b._button = Mock(), Mock(side_effect=lambda *args: Mock(activate=args[1]))
        b.controller = SimpleNamespace(ready=Mock(return_value=False))
        b.search = Mock()
        b.search.default.return_value = 'duckduckgo'
        b._load, b._persist, b._revoke, b._sync = Mock(), Mock(), Mock(), Mock()
        b.submit(b.address.get_text(), t)
        self.assertTrue(t.unsent_submission)
        self.assertEqual(t.draft, b.address.get_text())
        b.notice_until = 0
        return b, t

    def test_blocked_enter_is_actionable_when_ready_without_auto_send(self):
        for mode in ('nym', 'tor'):
            with self.subTest(mode=mode):
                b, t = self.build(mode)
                b._sync_draft_action(t)
                self.assertIn('未发送', b._page_status(t))
                b.controller.ready.return_value = True
                b._sync_draft_action(t)
                b._button.assert_not_called()
                b.context = object()
                b._sync_draft_action(t)
                b._sync_draft_action(t)
                self.assertEqual(b._button.call_count, 1)
                button = b._draft_box.pack_end.call_args.args[0]
                b._sync_status()
                self.assertIn('前往', b.status.text)
                self.assertIn('回车', b.status.text)
                self.assertNotIn(t.draft, b.status.text)
                b._load.assert_not_called()
                b.search.resolve.assert_not_called()
                b._persist.assert_not_called()
                b.search.resolve.return_value = ('url', 'https://controlled.invalid/')
                b._tab_picker = lambda: False
                with patch.object(sys, 'path', [str(fixture.MODULE.parents[1]), *sys.path]):
                    button.activate(button)
                    button.activate(button)
                b.search.resolve.assert_called_once_with(t.draft, None)
                b._load.assert_called_once_with(t, 'https://controlled.invalid/')
                self.assertFalse(t.unsent_submission)

    def test_no_old_click_on_edit_switch_disconnect_or_context_replacement(self):
        for change in ('edit', 'tab', 'context', 'disconnect', 'light', 'closed', 'engine', 'picker'):
            with self.subTest(change=change):
                b, t = self.build('nym')
                b.controller.ready.return_value = True
                b.context = object()
                b._sync_draft_action(t)
                button = b._draft_box.pack_end.call_args.args[0]
                if change == 'edit':
                    b.address.get_text.return_value = 'new input'
                    b._draft_changed(b.address)
                    b.address.get_text.return_value = 'two words 保密'
                    b._draft_changed(b.address)
                elif change == 'tab':
                    b.tabs.insert(0, ui.Tab(None, None, None))
                    b._sync_draft_action(b.current())
                    b.tabs.pop(0)
                elif change == 'context':
                    b.context = object()
                elif change == 'disconnect':
                    b.controller.ready.return_value = False
                elif change == 'light':
                    t.home_light_pending = object()
                elif change == 'closed':
                    b.destroying = True
                elif change == 'engine':
                    t.temporary_engine = 'google'
                else:
                    b._picker = object()
                button.activate(button)
                b.search.resolve.assert_not_called()
                b._load.assert_not_called()
                b._persist.assert_not_called()

    def test_other_status_and_profiles_are_not_overwritten(self):
        b, t = self.build('standard')
        b._sync_draft_action(t)
        self.assertEqual(b._page_status(t), '')
        b._button.assert_not_called()
        b, t = self.build('nym')
        b.controller.ready.return_value = True
        b.context = object()
        b._notice('下载失败', t)
        b._sync_draft_action(t)
        b._sync_status()
        self.assertEqual(b.status.text, '下载失败')
        t.home = False
        t.failed = True
        t.message = 'TLS certificate error'
        self.assertIn('此网页', b._page_status(t))


if __name__ == '__main__':
    unittest.main()
