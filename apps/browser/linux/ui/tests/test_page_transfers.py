"""Page hints are transfer observations only, never authorization or replay."""
import gc
import unittest
import weakref
from unittest.mock import Mock, patch
import test_browser as fixture

ui = fixture.ui


class Resource:
    def __init__(self):
        self.events = {}
        self.response = None

    def connect(self, event, callback):
        self.events[event] = callback

    def get_response(self):
        return self.response

    def fire(self, event):
        self.events[event](self)


class PageTransferTests(unittest.TestCase):
    def setUp(self):
        self.b = b = fixture.ControlTests().browser()
        self.v = view = Mock()
        b.W = Mock()
        self.t = tab = ui.Tab(Mock(), Mock(), Mock(), home=False, view=view)
        b.tabs = [tab]
        self.first = Resource()
        view.get_main_resource.return_value = self.first
        self.start()

    def start(self):
        with patch.object(ui.time, 'monotonic', return_value=100):
            self.b._observe_page_load(self.v, self.b.W.LoadEvent.STARTED, self.t)

    def observe(self, resource):
        request = Mock()
        self.b._observe_resource(self.v, resource, request, self.t)
        self.assertEqual(request.mock_calls, [])

    def test_header_completion_and_render_blockers_are_distinct(self):
        b, tab = self.b, self.t
        p = tab.transfers
        self.observe(self.first)
        self.assertIn('等待响应', p.detail())
        self.first.response = object()
        self.first.fire('notify::response')
        self.assertIn('接收尚未结束', p.detail())
        self.assertEqual(b._page_transfer_note(tab), '')
        with patch.object(ui.time, 'monotonic', return_value=101.75):
            b._observe_page_load(self.v, b.W.LoadEvent.COMMITTED, tab)
        self.assertIn('1.8 秒', p.detail())
        self.assertIn('等待主文档', b._page_transfer_note(tab))
        style = Resource()
        self.observe(style)
        self.first.fire('finished')
        self.assertIn('等待 1 项资源', b._page_transfer_note(tab))
        self.assertEqual((p.total, p.ended), (2, 1))
        style.fire('failed')
        style.fire('finished')
        style.fire('finished')
        self.assertEqual((p.total, p.ended, p.errors), (2, 2, 1))
        self.assertIn('失败或取消 1', p.detail())
        self.assertFalse(tab.committed)
        self.assertFalse(tab.safe_restore)
        self.v.load_uri.assert_not_called()

    def test_old_doc_and_view_do_not_touch_new_navigation(self):
        self.observe(self.first)
        previous = self.t.transfers
        self.start()
        self.first.fire('failed')
        self.first.fire('finished')
        self.b._observe_resource(Mock(), Resource(), Mock(), self.t)
        self.assertTrue(previous.terminal)
        self.assertEqual((self.t.transfers.total, previous.errors, previous.ended), (0, 0, 0))
        self.b._observe_page_load(self.v, self.b.W.LoadEvent.REDIRECTED, self.t)
        self.observe(self.first)
        self.b._forget_page_transfers(self.t)
        self.first.fire('failed')
        self.first.fire('finished')
        self.assertIsNone(self.t.transfers)
        self.assertEqual(self.b._page_transfer_note(self.t), '')

    def test_failure_never_becomes_success_or_replay(self):
        self.t.transfers.committed_at = 102.0
        self.observe(self.first)
        self.first.fire('failed')
        self.first.fire('finished')
        self.assertIn('未完成', self.b._page_transfer_note(self.t))
        self.assertNotIn('已接收', self.t.transfers.summary())
        self.assertEqual(self.t.pending_method, '')
        self.t.stopped = True
        self.assertEqual(self.b._page_transfer_note(self.t), '')
        self.observe(Resource())
        self.assertEqual(self.t.transfers.total, 1)

    def test_cancelled_resource_is_distinct_from_an_http_redirect_or_an_early_eof(self):
        for domain, code, cancelled in [('WebKitNetworkError', 302, True),
                                       ('WebKitPolicyError', 302, False),
                                       ('soup-session-error-quark', 302, False),
                                       ('WebKitNetworkError', 301, False),
                                       ('WebKitNetworkError', '302', False)]:
            with self.subTest(domain=domain, code=code):
                self.start()
                self.first = self.v.get_main_resource.return_value = Resource()
                self.observe(self.first)
                self.first.events['failed'](self.first, Mock(domain=domain, code=code))
                self.first.fire('finished')
                p = self.t.transfers
                self.assertEqual((p.errors, p.ended), (1, 1))
                self.assertTrue(p.main_failed)
                self.assertFalse(p.main_interrupted)
                self.assertEqual('已取消' in p.summary(), cancelled)
                self.assertEqual('主文档请求已取消' in p.detail(), cancelled)
                self.assertNotIn('302', p.summary())
                self.v.load_uri.assert_not_called()

    def test_private_details_allow_only_error_identifiers_never_gerror_text(self):
        self.observe(self.first)
        redact = 'https://person.example/private'
        fail = Mock(domain='WebKitNetworkError', code=302, message=redact)
        self.first.events['failed'](self.first, fail)
        for domain, code in [(redact, 1), ('g-io-error-quark', True),
                             ('g-io-error-quark', 90000), ('g-io-error-quark', 24)]:
            r = Resource()
            self.observe(r)
            r.events['failed'](r, Mock(domain=domain, code=code, message=redact))
        detail = self.t.transfers.detail()
        self.assertNotIn(redact, detail)
        self.assertIn('WebKit 302', detail)
        self.assertIn('GIO 24', detail)
        self.assertNotIn('302', self.t.transfers.summary())

    def test_opening_started_tracks_admitted_document_even_before_handoff(self):
        b, tab = self.b, self.t
        b.private = True
        b.context = object()
        b._ready = lambda: True
        self.v.is_loading.return_value = True
        tab.navigation_ticket, previous = object(), object()
        tab.started_ticket = previous
        opening = Mock(admitted=False, handoff_complete=False, presentation=None)
        tab.opening = opening
        # The inert about:blank handoff must not consume the network ticket.
        b._load_changed(self.v, b.W.LoadEvent.STARTED, tab)
        self.assertIs(tab.started_ticket, previous)
        opening.admitted = True
        # WebKit emits STARTED before COMMITTED makes the new view active.
        b._load_changed(self.v, b.W.LoadEvent.STARTED, tab)
        self.assertIs(tab.started_ticket, tab.navigation_ticket)
        first = tab.started_ticket
        tab.navigation_ticket = object()
        b._load_changed(self.v, b.W.LoadEvent.REDIRECTED, tab)
        self.assertIs(tab.started_ticket, first)
        self.assertIsNot(tab.started_ticket, tab.navigation_ticket)
        self.v.stop_loading.assert_not_called()

    def test_blank_handoff_and_resource_cap(self):
        self.t.opening = Mock(admitted=False)
        self.start()
        self.assertIsNone(self.t.transfers)
        self.t.opening.admitted = True
        self.start()
        self.observe(self.first)
        for _ in range(255):
            self.observe(Resource())
        extra = Resource()
        self.observe(extra)
        self.assertFalse(extra.events)
        self.first.fire('finished')
        self.assertIn('仅前 256', self.t.transfers.detail())
        self.assertEqual(self.t.transfers.summary(), '')


class VisibleResourceStatus(unittest.TestCase):
    def browser(self):
        b = fixture.ControlTests().browser()
        view = Mock()
        view.get_uri.return_value = 'https://current.invalid/page'
        view.is_loading.return_value = True
        ticket = object()
        tab = ui.Tab(None, None, None, view=view, home=False, committed=True,
                     url=view.get_uri(), committed_response_url=view.get_uri(), committed_status=200,
                     navigation_ticket=ticket, started_ticket=ticket,
                     transfers=ui.PageTransfers(began=100, committed_at=101, total=4, ended=2,
                                                errors=1, main_known=True, main_ended=True))
        b.tabs = [tab]
        b.controller.ready = lambda: True
        return b, tab

    def test_main_response_resource_wait_errors_and_stop_hint_are_distinct(self):
        for mode in ('tor', 'nym'):
            with self.subTest(mode=mode):
                b, tab = self.browser()
                b.route = mode
                with patch.object(ui.time, 'monotonic', return_value=176):
                    text = b._page_status(tab)
                for value in ('HTTP 200', '主文档已接收', '等待 2 项资源', '1 项失败或取消', '76 秒', 'Esc 停止'):
                    self.assertIn(value, text)
                self.assertNotIn('已显示', text)  # response is never a paint claim

    def test_cancelled_main_must_not_look_like_a_successful_http_200(self):
        for route in ('standard', 'tor', 'nym'):
            b, tab = self.browser()
            b.route = route
            tab.transfers.main_failed = True
            tab.transfers.main_error = 'WebKit 302'
            tab.transfers.main_cancelled = True
            for loading in (True, False):
                with self.subTest(route=route, loading=loading):
                    tab.view.is_loading.return_value = loading
                    text = b._page_status(tab)
                    self.assertIn('已取消', text)
                    self.assertIn('可能不完整', text)
                    self.assertNotIn('HTTP 200', text)
                    self.assertNotIn('302', text)
                    self.assertNotIn('主文档已接收', text)
                    self.assertEqual('Esc' in text, loading)
                    tab.view.load_uri.assert_not_called()
                    tab.view.reload.assert_not_called()
            for obj, key, val in [(tab, 'navigation_ticket', object()), (tab, 'stopped', True),
                    (tab, 'pending_url', 'https://next.invalid/'), (tab, 'internal', True),
                    (tab, 'committed_response_url', 'https://previous.invalid/'),
                    (tab.transfers, 'committed_at', None), (tab.transfers, 'terminal', True)]:
                with self.subTest(route=route, field=key), patch.object(obj, key, val):
                    self.assertNotIn('已取消', b._page_status(tab))
            tab.transfers.main_error = 'TLS 7'
            tab.transfers.main_cancelled = False
            self.assertIn('未完成', b._page_status(tab))
            self.assertNotIn('已取消', b._page_status(tab))
            tab.transfers.main_failed = False
            self.assertIn('HTTP 200', b._page_status(tab))

    def test_narrow_status_preserves_the_entire_message_as_tooltip(self):
        b, tab = self.browser()
        b._sync_status()
        self.assertEqual(getattr(b.status, 'tooltip', None), b.status.text)
        self.assertIn('项资源', b.status.text)

    def test_old_navigation_unknown_partial_and_pending_target_do_not_borrow_counters(self):
        b, tab = self.browser()
        for obj, key, val in [(tab, 'navigation_ticket', object()), (tab, 'navigation_ticket', None),
                (tab, 'pending_url', 'https://next.invalid/'),
                (tab, 'committed_response_url', 'https://old.invalid/'), (tab, 'committed_status', 0),
                (tab.transfers, 'main_known', False), (tab.transfers, 'main_failed', True),
                (tab.transfers, 'main_ended', False), (tab.transfers, 'partial', True),
                (tab.transfers, 'terminal', True)]:
            with self.subTest(key=key), patch.object(obj, key, val):
                self.assertNotIn('项资源', b._page_status(tab))
        tab.stopped = True
        self.assertEqual(b._page_status(tab), '已停止加载')

    def test_stop_hint_is_omitted_when_its_actual_dispatch_would_not_stop(self):
        b, tab = self.browser()
        unavailable = [('destroying', True), ('revoking', True), ('context', None),
                       ('_picker', object()), ('dialogs', {object()})]
        for key, val in unavailable:
            with self.subTest(key=key), patch.object(b, key, val, create=True):
                self.assertNotIn('Esc', b._page_status(tab))
        b.controller.ready = lambda: False
        self.assertNotIn('Esc', b._page_status(tab))
        b.current = lambda: None
        self.assertNotIn('项资源', b._page_status(tab))

    def test_http_failure_is_not_hidden_and_another_tab_never_receives_old_status(self):
        b, tab = self.browser()
        tab.committed_status = 429
        self.assertIn('HTTP 429', b._page_status(tab))
        b.tabs.append(ui.Tab(None, None, None))
        b.current = lambda: b.tabs[-1]
        b._sync_status()
        self.assertEqual(b.status.text, '')
        self.assertIsNone(b.status.tooltip)


class MainResourceOwnershipTests(unittest.TestCase):
    def fixture(self, route):
        browser, tab = VisibleResourceStatus().browser()
        browser.route, browser.private = route, route != 'standard'
        tab.transfers = fixture.ui.PageTransfers(began=100)
        return browser, tab, tab.transfers

    def observe(self, browser, tab, resource, *, main=True):
        if main:
            tab.view.get_main_resource.return_value = resource
        browser._observe_resource(tab.view, resource, Mock(), tab)

    @staticmethod
    def cancel(resource):
        resource.events['failed'](resource, Mock(domain='WebKitNetworkError', code=302))

    def test_explicit_replacement_main_is_not_poisoned_by_prior_cancel_before_or_after(self):
        for route in ('standard', 'tor', 'nym'):
            for late in (False, True):
                with self.subTest(route=route, late=late):
                    browser, tab, counts = self.fixture(route)
                    old, current = Resource(), Resource()
                    self.observe(browser, tab, old)
                    if not late:
                        self.cancel(old)
                    self.observe(browser, tab, current)
                    counts.committed_at = 101
                    current.response = object()
                    current.fire('notify::response')
                    current.fire('finished')
                    if late:
                        self.cancel(old)
                    old.fire('finished')
                    self.assertFalse(counts.main_failed or counts.main_cancelled)
                    self.assertEqual((counts.total, counts.ended, counts.errors), (2, 2, 1))
                    self.assertEqual(counts.main_replacements, 1)
                    self.assertIn('主资源观察已切换 1 次', counts.detail())
                    self.assertIn('主文档已接收', counts.summary())
                    self.assertNotIn('已取消', browser._page_status(tab))
                    tab.view.load_uri.assert_not_called()
                    tab.view.reload.assert_not_called()

    def test_unknown_resource_or_duplicate_main_never_erases_a_true_current_error(self):
        for route in ('standard', 'tor', 'nym'):
            with self.subTest(route=route):
                browser, tab, counts = self.fixture(route)
                current = Resource()
                self.observe(browser, tab, current)
                self.cancel(current)
                # No explicit new main-resource event: paint/headers/assets
                # and even a duplicate observer registration are not success.
                self.observe(browser, tab, Resource(), main=False)
                self.observe(browser, tab, current)
                current.response = object()
                current.fire('notify::response')
                current.fire('finished')
                counts.committed_at = 101
                self.assertTrue(counts.main_failed and counts.main_cancelled)
                self.assertEqual(counts.main_error, 'WebKit 302')
                self.assertIn('已取消', browser._page_status(tab))
                self.assertEqual(counts.total, 2)
                self.assertEqual(counts.main_replacements, 0)

    def test_prior_response_finish_cannot_complete_or_supply_headers_to_current_main(self):
        browser, tab, counts = self.fixture('nym')
        old, current = Resource(), Resource()
        self.observe(browser, tab, old)
        old.response = object()
        old.fire('notify::response')
        counts.committed_at = 101
        self.observe(browser, tab, current)
        old.fire('finished')
        self.assertFalse(counts.main_headers or counts.main_ended)
        self.assertIsNone(counts.committed_at)
        self.assertEqual((counts.total, counts.ended), (2, 1))
        self.assertIn('等待响应', counts.detail())
        current.response = object()
        current.fire('finished')
        self.assertTrue(counts.main_headers and counts.main_ended)

    def test_new_main_failure_and_manual_stop_are_not_hidden_by_replacement(self):
        for route in ('standard', 'tor', 'nym'):
            with self.subTest(route=route):
                browser, tab, counts = self.fixture(route)
                old, current = Resource(), Resource()
                self.observe(browser, tab, old)
                self.cancel(old)
                self.observe(browser, tab, current)
                current.events['failed'](current, Mock(domain='g-tls-error-quark', code=7))
                current.fire('finished')
                counts.committed_at = 101
                self.assertTrue(counts.main_failed)
                self.assertFalse(counts.main_cancelled)
                self.assertEqual(counts.main_error, 'TLS 7')
                self.assertIn('未完成', browser._page_status(tab))
                tab.stopped = True
                self.assertEqual(browser._page_status(tab), '已停止加载')
                self.assertTrue(counts.main_failed)

    def test_observation_does_not_retain_the_resource_or_read_its_address(self):
        counts = fixture.ui.PageTransfers(began=100)
        resource = Resource()
        reference = weakref.ref(resource)
        counts.observe(resource, main=True)
        del resource
        gc.collect()
        self.assertIsNone(reference())
        self.assertIsNone(counts.main_observation())

    def test_previous_navigation_terminal_still_discards_every_late_callback(self):
        browser, tab, counts = self.fixture('nym')
        old = Resource()
        self.observe(browser, tab, old)
        browser._forget_page_transfers(tab)
        self.cancel(old)
        old.fire('finished')
        self.assertTrue(counts.terminal)
        self.assertEqual((counts.errors, counts.ended), (0, 0))
        self.assertIsNone(tab.transfers)


if __name__ == '__main__':
    unittest.main()
