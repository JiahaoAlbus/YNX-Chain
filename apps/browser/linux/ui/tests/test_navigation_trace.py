"""Bounded local main-resource event ordering; no GTK, sockets or websites."""
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import test_page_transfers as resources
import test_private_navigation as navigation

ui = resources.ui


class NavigationTraceTests(unittest.TestCase):
    def fixture(self):
        owner = resources.PageTransferTests()
        owner.setUp()
        self.addCleanup(owner.doCleanups)
        return owner, owner.b, owner.t, owner.v

    def at(self, seconds, callback, *args):
        with patch.object(ui.time, 'monotonic', return_value=seconds):
            return callback(*args)

    def test_current_main_cancellation_order_is_visible_and_does_not_become_success(self):
        owner, browser, tab, view = self.fixture()
        self.at(100.1, owner.observe, owner.first)
        owner.first.response = object()
        self.at(101, owner.first.fire, 'notify::response')
        self.at(102, browser._observe_page_load, view, browser.W.LoadEvent.COMMITTED, tab)
        self.at(103, owner.first.events['failed'], owner.first,
                SimpleNamespace(domain='WebKitNetworkError', code=302, message='PRIVATE-INPUT'))
        self.at(103.1, owner.first.fire, 'finished')
        self.at(104, browser._observe_page_load, view, browser.W.LoadEvent.FINISHED, tab)
        text = tab.load_trace.detail()
        positions = [text.index(code) for code in ('start', 'main-bind', 'main-response',
                                                   'commit', 'main-failed', 'main-finished', 'load-finished')]
        self.assertEqual(positions, sorted(positions))
        self.assertIn('+3.000s n1 r1 当前n1/r1 main-failed · WebKit 302', text)
        self.assertNotIn('PRIVATE-INPUT', text)
        self.assertTrue(tab.transfers.main_failed and tab.transfers.main_cancelled)
        self.assertIn('已取消', tab.transfers.summary())
        snapshot = list(tab.load_trace.events)
        self.assertEqual(tab.load_trace.detail(), text)
        self.assertEqual(tab.load_trace.events, snapshot)
        view.load_uri.assert_not_called()

    def test_old_resource_after_new_start_keeps_its_own_navigation_and_retired_flag(self):
        owner, browser, tab, view = self.fixture()
        self.at(100.1, owner.observe, owner.first)
        original, trace = tab.transfers, tab.load_trace
        self.at(105, browser._observe_page_load, view, browser.W.LoadEvent.STARTED, tab)
        current = resources.Resource()
        view.get_main_resource.return_value = current
        self.at(105.1, owner.observe, current)
        self.at(106, owner.first.events['failed'], owner.first,
                SimpleNamespace(domain='WebKitNetworkError', code=302))
        self.assertIs(trace, tab.load_trace)
        self.assertIn('n1 r1 当前n2/r2 main-failed · WebKit 302 · 已退役', trace.detail())
        self.assertFalse(tab.transfers.main_failed)
        self.assertTrue(original.terminal)
        self.at(107, browser._observe_page_load, view, browser.W.LoadEvent.REDIRECTED, tab)
        self.assertIn('n2 r0 当前n2/r2 redirect', trace.detail())

    def test_replaced_main_and_late_callbacks_are_distinct_from_same_resource_duplicates(self):
        owner, _, tab, view = self.fixture()
        self.at(100.1, owner.observe, owner.first)
        self.at(100.2, owner.observe, owner.first)
        current = resources.Resource()
        view.get_main_resource.return_value = current
        self.at(101, owner.observe, current)
        self.at(102, owner.first.events['failed'], owner.first,
                SimpleNamespace(domain='g-tls-error-quark', code=7))
        text = tab.load_trace.detail()
        self.assertIn('main-duplicate', text)
        self.assertIn('n1 r1 当前n1/r2 main-failed · TLS 7 · 非当前资源', text)
        self.assertFalse(tab.transfers.main_failed)

    def test_view_failure_without_resource_identity_stays_explicitly_unbound(self):
        owner, browser, tab, view = self.fixture()
        self.at(100.1, owner.observe, owner.first)
        problem = Mock(domain='WebKitNetworkError', code=302, message='PRIVATE')
        problem.matches.return_value = True  # Existing policy conversion path stays unchanged.
        browser._error = Mock()
        self.at(101, browser._load_failed, view, browser.W.LoadEvent.COMMITTED,
                'https://private.invalid/SECRET', problem, tab)
        self.assertIn('n0 r0 当前n1/r1 view-failed · WebKit 302', tab.load_trace.detail())
        self.assertNotIn('SECRET', tab.load_trace.detail())
        self.assertFalse(tab.transfers.main_failed)
        browser._error.assert_not_called()

    def test_trace_capacity_clock_fields_and_error_privacy_are_bounded(self):
        trace = ui.NavigationTrace(0)
        trace.next_navigation()
        trace.next_resource()
        with patch.object(ui.time, 'monotonic', return_value=10**12):
            for _ in range(100):
                trace.note('main-failed', 1, 1, 1, 'https://private.invalid/query?SECRET', 7)
            trace.note('https://private.invalid/SECRET', 1, 1, 1)
        self.assertEqual(len(trace.events), 32)
        self.assertEqual(trace.dropped, 68)
        text = trace.detail()
        self.assertNotIn('SECRET', text)
        self.assertNotIn('https', text)
        self.assertIn('+86400.000s', text)
        self.assertLess(len(text.encode()), 8192)
        trace.navigation = 65535
        self.assertEqual(trace.next_navigation(), 0)
        old = list(trace.events)
        trace.note('start')
        self.assertEqual(trace.events, old)
        self.assertIn('停止记录', trace.detail())

    def test_diagnostic_exception_does_not_change_real_resource_failure_or_finish(self):
        class BrokenTrace:
            def next_resource(self):
                raise RuntimeError('no diagnostic storage')
            def note(self, *_):
                raise RuntimeError('no diagnostic storage')
        counter = ui.PageTransfers(100, trace=BrokenTrace())
        resource = resources.Resource()
        counter.observe(resource, main=True)
        resource.events['failed'](resource, SimpleNamespace(domain='WebKitNetworkError', code=302))
        resource.fire('finished')
        self.assertEqual((counter.total, counter.ended, counter.errors), (1, 1, 1))
        self.assertTrue(counter.main_failed and counter.main_cancelled)

    def test_trace_start_failure_cannot_prevent_the_original_resource_counter(self):
        owner, browser, tab, view = self.fixture()
        class BrokenTrace:
            def next_navigation(self):
                raise RuntimeError('diagnostic unavailable')
            def note(self, *_):
                raise RuntimeError('diagnostic unavailable')
        tab.load_trace = BrokenTrace()
        self.at(110, browser._observe_page_load, view, browser.W.LoadEvent.STARTED, tab)
        self.assertIsNotNone(tab.transfers)
        self.assertIsNone(tab.transfers.trace)
        self.at(111, owner.observe, owner.first)
        owner.first.fire('finished')
        self.assertEqual((tab.transfers.total, tab.transfers.ended), (1, 1))

    def test_stop_is_retained_for_details_until_clear_without_a_retry_or_address(self):
        owner = navigation.NavigationTests()
        self.addCleanup(owner.doCleanups)
        browser, tab, _, _ = owner.session(existing=False)
        browser._load(tab, 'https://example.org/test?PRIVATE')
        trace = tab.load_trace = ui.NavigationTrace(100)
        trace.next_navigation()
        tab.transfers = ui.PageTransfers(100, trace=trace, trace_navigation=1)
        browser.reload_stop(stop_only=True)
        self.assertIsNone(tab.transfers)
        self.assertIn('ui-stop', trace.detail())
        self.assertNotIn('PRIVATE', trace.detail())
        picker, extra = SimpleNamespace(), Mock()
        browser._picker = picker
        browser.controller = SimpleNamespace(connection_details=lambda: (1, True))
        browser._read_route_detail(picker, tab, extra, True)
        self.assertIn('ui-stop', extra.set_text.call_args.args[0])
        browser.controller.connection_details = lambda: None
        browser._read_route_detail(picker, tab, extra, True)
        self.assertIn('无法读取统计', extra.set_text.call_args.args[0])
        self.assertIn('ui-stop', extra.set_text.call_args.args[0])
        count = len(trace.events)
        browser._clear_load_trace(tab)
        trace.note('main-failed', 1, 1, 1, 'WebKit 302')
        self.assertIsNone(tab.load_trace)
        self.assertEqual(len(trace.events), count)

    def test_close_revoke_and_tab_retirement_clear_the_trace(self):
        for action in ('close_tab', '_revoke', '_close'):
            with self.subTest(action=action):
                owner = navigation.NavigationTests()
                self.addCleanup(owner.doCleanups)
                browser, tab, _, _ = owner.session(existing=False)
                trace = tab.load_trace = ui.NavigationTrace(100)
                browser._close_picker = Mock()
                browser._tab_picker = Mock(return_value=False)
                browser.notebook = Mock()
                browser.timer = None
                browser._cancel_paint_wait = Mock()
                browser.Gtk.main_level.return_value = 0
                if action == 'close_tab':
                    browser.destroying = True
                    browser.close_tab(tab)
                else:
                    getattr(browser, action)()
                self.assertIsNone(tab.load_trace)
                self.assertTrue(trace.closed)

    def test_new_view_discards_old_trace_without_a_network_action(self):
        owner = navigation.NavigationTests()
        self.addCleanup(owner.doCleanups)
        browser, tab, _, _ = owner.session(existing=False)
        old = tab.load_trace = ui.NavigationTrace(100)
        browser.W.WebView = Mock()
        view = browser.W.WebView.new_with_context.return_value = Mock()
        view.get_context.return_value = browser.context
        view.get_settings.return_value.get_property.return_value = False
        browser._view = ui.Browser._view.__get__(browser)
        browser._view(tab)
        self.assertTrue(old.closed)
        self.assertIsNone(tab.load_trace)
        view.load_uri.assert_not_called()
        view.load_html.assert_not_called()


if __name__ == '__main__':
    unittest.main()
