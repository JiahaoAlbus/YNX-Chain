"""Private manual reveal. Exercise real UI handlers without GTK, network or a profile."""
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import test_private_presentation as fixture

ui = fixture.ui


class ManualRevealTests(unittest.TestCase):
    def setUp(self):
        self.b, self.t, self.v, _ = fixture.PresentationTests().browser(previous=False)
        self.t.first_host = fixture.Widget()
        self.t.error_return = Mock()
        self.t.transfers = ui.PageTransfers(began=100, total=9, ended=2, errors=1,
                                           main_known=True, main_failed=True, committed_at=106)
        def label(**kwargs):
            item = fixture.Widget(**kwargs)
            item.set_ellipsize = lambda *_: None
            return item
        self.b.Gtk.Label = label
        self.v.get_mapped = lambda: self.b.current() is self.t
        self.v.get_settings = lambda: SimpleNamespace(find_property=lambda *_: None, get_property=lambda *_: True)
        self.v.reload = Mock(side_effect=AssertionError('Unexpected reload'))
        self.v.go_back = Mock(side_effect=AssertionError('Unexpected network history request'))
        timer = patch.object(ui.time, 'monotonic', return_value=106)
        self.clock = timer.start()
        self.addCleanup(timer.stop)
        self.b._load_changed(self.v, self.b.W.LoadEvent.COMMITTED, self.t)
        self.v.respond(False)
        self.clock.return_value = 370

    def reveal(self):
        self.t.opening.presentation.reveal.callback(None)
        self.assertIsNone(self.t.opening)
        self.assertTrue(self.v.sensitive)
        self.assertIsNotNone(self.t.link_hint)
        self.assertIsNotNone(self.t.link_hint.row)
        return self.t.link_hint

    @staticmethod
    def button(hint, text):
        return next(c for c in hint.row.children if c.text == text)

    def test_manual_reveal_retains_original_elapsed_and_stop_leaves_a_local_exit(self):
        hint = self.reveal()
        self.assertEqual(hint.since, 100)
        self.assertIn('270 秒', hint.label.text)
        self.assertIn('未完成', hint.label.text)
        self.assertFalse(hint.spinner.visible)
        self.assertNotIn('example', hint.label.text)
        self.clock.return_value = 421
        self.button(hint, '停止').callback(None)
        self.assertEqual(self.v.stops, 1)
        self.assertIs(self.t.link_hint, hint)
        self.assertIn('321 秒', hint.label.text)
        self.assertIn('已停止', hint.label.text)
        self.assertFalse(self.button(hint, '停止').visible)
        self.assertTrue(self.button(hint, '返回新标签页').visible)
        self.v.respond(True, index=1)  # delayed observation after Stop is stale
        self.b._update_link_hint(self.t, 500)
        self.assertIs(self.t.link_hint, hint)
        self.assertIn('321 秒', hint.label.text)
        self.button(hint, '返回新标签页').callback(None)
        self.assertEqual(self.t.stack.visible, 'home')
        self.assertTrue(self.t.home)
        self.assertEqual(self.t.label.text, '新标签页')
        self.assertEqual(self.b.notice_until, 0)
        self.assertEqual(self.t.draft, '中文未提交')
        self.assertIsNone(self.t.link_hint)
        self.assertEqual(self.v.stops, 1)

    def test_hiding_the_bar_is_not_a_paint_and_esc_still_offers_recovery(self):
        self.t.transfers.main_failed = False
        hint = self.reveal()
        self.button(hint, '收起').callback(None)
        self.assertFalse(hint.row.visible)
        self.b.reload_stop(stop_only=True)
        self.assertTrue(hint.row.visible)
        self.assertTrue(self.button(hint, '返回新标签页').visible)
        self.assertEqual(self.v.stops, 1)

    def test_finished_before_reveal_does_not_claim_success_or_offer_to_stop_an_idle_view(self):
        self.v.loading = False
        self.b._load_changed(self.v, self.b.W.LoadEvent.FINISHED, self.t)
        hint = self.reveal()
        self.assertFalse(self.button(hint, '停止').visible)
        self.assertTrue(self.button(hint, '返回新标签页').visible)
        self.assertNotIn('HTTP 200', self.b._page_status(self.t))
        self.assertNotIn('HTTPS', self.b._page_status(self.t))
        self.b.reload_stop(stop_only=True)
        self.assertEqual(self.v.stops, 0)

    def test_no_original_clock_never_starts_a_new_elapsed_counter(self):
        self.t.transfers = None
        hint = self.reveal()
        self.b._update_link_hint(self.t, 815)
        self.assertNotIn('秒', hint.label.text)
        self.assertTrue(hint.stop.visible)

    def test_hidden_tab_cannot_consume_a_late_reveal(self):
        opening = self.t.opening
        self.b.current = lambda: None
        opening.presentation.reveal.callback(None)
        self.assertIs(self.t.opening, opening)
        self.assertFalse(self.v.sensitive)
        self.assertIsNone(self.t.link_hint)

    def test_stop_at_finished_transition_never_reloads_the_unconfirmed_view(self):
        hint = self.reveal()
        self.v.loading = False  # WebKit has gone idle before FINISHED updates the toolbar
        self.b.reload_stop()
        self.assertTrue(hint.home.visible)
        self.assertFalse(hint.stop.visible)
        self.assertEqual(self.v.stops, 0)
        self.v.reload.assert_not_called()

    def test_failed_page_retry_cannot_be_authorized_by_an_unrelated_frame_get(self):
        self.t.opening.presentation.method = 'POST'
        self.t.request_methods[self.v.uri] = 'GET'
        self.reveal()
        self.b.W.PolicyError = SimpleNamespace(quark=lambda: 1, FRAME_LOAD_INTERRUPTED_BY_POLICY_CHANGE=1)
        self.b.W.NetworkError = SimpleNamespace(quark=lambda: 2, CANCELLED=2)
        error = SimpleNamespace(matches=lambda *_: False, message='offline')
        self.b._load_failed(self.v, None, self.v.uri, error, self.t)
        self.assertTrue(self.t.failed)
        self.assertFalse(self.t.retry_button.visible)
        self.assertFalse(self.t.pending_method)
        self.b.go_back()
        self.assertTrue(self.t.home)
        self.assertEqual(self.t.stack.visible, 'home')

    def test_finish_without_paint_has_a_stable_elapsed_time_until_positive_observation(self):
        self.t.transfers.main_failed = False
        hint = self.reveal()
        self.clock.return_value = 372
        self.v.loading = False
        self.b._load_changed(self.v, self.b.W.LoadEvent.FINISHED, self.t)
        self.assertIn('272 秒', hint.label.text)
        self.assertIn('未确认', hint.label.text)
        self.assertFalse(hint.spinner.visible)
        self.b._update_link_hint(self.t, 501)
        self.assertIn('272 秒', hint.label.text)
        self.v.respond(True, index=1)
        self.assertIsNone(self.t.link_hint)
        self.assertEqual(hint.row.destroyed, 1)
        self.assertTrue(self.v.sensitive)

    def test_tls_failure_cannot_return_to_the_blank_committed_document(self):
        hint = self.reveal()
        stop = self.button(hint, '停止')
        self.b._tls_failed(self.v, self.v.uri, None, 1, self.t)
        self.assertIsNone(self.t.link_hint)
        self.assertFalse(self.t.retry_button.sensitive)
        self.t.error_return.set_label.assert_called_with('返回新标签页')
        stop.callback(None)
        self.assertEqual(self.t.stack.visible, 'error')
        self.b._leave_error(self.t)
        self.assertEqual(self.t.stack.visible, 'home')
        self.assertEqual(self.v.stops, 0)

    def test_stale_buttons_cannot_act_on_another_tab_or_replacement_navigation(self):
        hint = self.reveal()
        stop = self.button(hint, '停止')
        self.b.current = lambda: None
        stop.callback(None)
        self.b.current = lambda: self.t
        self.b._load_changed(self.v, self.b.W.LoadEvent.STARTED, self.t)
        stop.callback(None)
        self.v.respond(True, index=1)
        self.assertEqual(self.v.stops, 0)
        self.assertIsNone(self.t.link_hint)
        self.assertIsNotNone(self.t.private_wait)


if __name__ == '__main__':
    unittest.main()
