"""Same-view main-document timeout regression; no GI, sockets or VM.

Uses the original private-wait fixture and actual Browser handlers. View/DOM,
controller and WebKit signals are explicit doubles; no live GTK claim.
"""
import types
import unittest
from unittest.mock import patch
import test_private_navigation_wait as fixture
import test_private_presentation as presentation

Widget, View, Decision, ui = fixture.Widget, fixture.View, fixture.Decision, fixture.ui


class MainResponse(Decision):
    def __init__(self, uri, method='GET', **kwargs):
        super().__init__(uri, **kwargs)
        self.method = method

    def get_request(self):
        return types.SimpleNamespace(get_http_method=lambda: self.method)


def action(uri, method='GET', redirect=False):
    events = []
    request = types.SimpleNamespace(get_uri=lambda: uri, get_http_method=lambda: method,
                                    get_http_headers=lambda: None)
    navigation = types.SimpleNamespace(get_request=lambda: request, is_redirect=lambda: redirect,
                                       get_navigation_type=lambda: 0)
    return types.SimpleNamespace(get_navigation_action=lambda: navigation,
                                 use=lambda: events.append('use'), ignore=lambda: events.append('ignore'), events=events)


class LinkWaitTests(unittest.TestCase):
    target = 'https://destination.example/article'

    def browser(self, route='nym', uri_at_start=None):
        browser, tab, candidate, view = fixture.TimeoutUITests().browser(route)
        tab.view = view
        tab.opening = None
        tab.private_wait = None
        tab.pending_url = tab.pending_method = ''
        tab.request_methods = {}
        tab.response_method, tab.response_url, tab.response_status = 'GET', tab.url, 200
        tab.committed_response_url, tab.committed_status = tab.url, 200
        view.uri = uri_at_start or tab.url
        view.document = {'marker': object(), 'query': '原搜索表单'}
        view.get_title = lambda: 'Original search'
        view.back_calls = 0
        view.can_go_back = lambda: True
        view.go_back = lambda: setattr(view, 'back_calls', view.back_calls + 1)
        browser.W.LoadEvent.REDIRECTED = 4
        browser.W.PolicyError = types.SimpleNamespace(quark=lambda: 1, FRAME_LOAD_INTERRUPTED_BY_POLICY_CHANGE=9)
        browser.W.NetworkError = types.SimpleNamespace(quark=lambda: 2, CANCELLED=1)
        return browser, tab, view

    def start(self, browser, tab, view, method='GET', now=0):
        decision = action(self.target, method)
        with patch.object(ui.time, 'monotonic', return_value=now):
            browser._policy(view, decision, 2, tab)
            browser._load_changed(view, 1, tab)
        self.assertEqual(decision.events, ['use'])
        return tab.private_wait

    def tick(self, browser, tab, watch, now):
        self.assertIsNotNone(watch, 'In-page main-frame navigation has no watchdog')
        with patch.object(ui.time, 'monotonic', return_value=now):
            browser._check_private_wait(tab, watch, now)

    def test_real_main_start_arms_while_the_old_uri_is_still_visible(self):
        browser, tab, view = self.browser()
        watch = self.start(browser, tab, view)
        self.assertIsNotNone(watch, 'In-page main-frame navigation has no watchdog')
        self.assertIsNone(watch.opening)
        self.assertEqual(watch.started, 0)
        self.assertIn('新页面', browser._page_status(tab))
        self.assertNotIn('HTTP 200', browser._page_status(tab))
        self.assertNotIn('old.example', browser._page_status(tab))
        self.tick(browser, tab, watch, 27)
        self.assertIn('27 秒', browser._page_status(tab))
        self.assertEqual(view.stops, 0)

    def test_timeout_stops_only_the_same_view_keeps_source_and_cannot_replay_unknown(self):
        browser, tab, view = self.browser()
        document = view.document
        watch = self.start(browser, tab, view, method='POST')
        self.assertIsNotNone(watch)
        def cancelled():
            self.assertIsNone(tab.private_wait)
            self.assertTrue(tab.stopped)
            browser._load_failed(view, 1, self.target, object(), tab)
        view.on_stop = cancelled
        self.tick(browser, tab, watch, 105)
        self.assertEqual((view.stops, view.terminated, view.destroyed), (1, 0, 0))
        self.assertIs(tab.view, view)
        self.assertIs(view.document, document)
        self.assertEqual(tab.url, 'https://old.example/form')
        self.assertTrue(tab.failed)
        self.assertFalse(tab.retry_button.sensitive)
        self.assertIs(tab.retry_button.visible, False)
        self.assertNotIn('GET', tab.error_label.text)
        self.assertIn('返回上一页', tab.error_label.text)
        self.assertIn('未自动重试', tab.message)
        browser.go_back()
        self.assertEqual(view.back_calls, 0)
        self.assertFalse(tab.failed)
        self.assertEqual(tab.stack.visible, 'web')
        self.assertEqual(tab.draft, '中文未提交')
        browser.go_back()
        self.assertEqual(view.back_calls, 1)

    def test_each_private_mode_uses_original_first_response_limit(self):
        for route, limit in [('nym', 105), ('tor', 75), ('chain', 105)]:
            with self.subTest(route=route):
                browser, tab, view = self.browser(route)
                watch = self.start(browser, tab, view)
                self.assertIsNotNone(watch)
                self.tick(browser, tab, watch, limit - .1)
                self.assertEqual(view.stops, 0)
                self.tick(browser, tab, watch, limit)
                self.assertEqual(view.stops, 1)

    def test_response_updates_real_target_and_only_authoritative_main_method_allows_retry(self):
        browser, tab, view = self.browser()
        watch = self.start(browser, tab, view)
        self.assertIsNotNone(watch)
        self.assertEqual(tab.pending_method, '')
        view.uri = self.target
        browser._uri(tab)
        self.assertEqual(tab.pending_url, self.target)
        self.assertEqual(tab.url, 'https://old.example/form')
        with patch.object(ui.time, 'monotonic', return_value=30):
            browser._policy(view, MainResponse(self.target), 1, tab)
        self.assertEqual(watch.response_at, 30)
        self.assertEqual(tab.pending_method, 'GET')
        self.tick(browser, tab, watch, 74.9)
        self.assertEqual(view.stops, 0)
        self.tick(browser, tab, watch, 75)
        self.assertTrue(tab.retry_button.sensitive)
        self.assertIs(tab.retry_button.visible, True)
        self.assertEqual(view.stops, 1)

    def test_post_main_response_does_not_become_a_get_retry(self):
        browser, tab, view = self.browser(uri_at_start=self.target)
        watch = self.start(browser, tab, view, method='POST')
        self.assertIsNotNone(watch)
        with patch.object(ui.time, 'monotonic', return_value=30):
            browser._policy(view, MainResponse(self.target, 'POST'), 1, tab)
        self.tick(browser, tab, watch, 75)
        self.assertEqual(tab.pending_method, 'POST')
        self.assertFalse(tab.retry_button.sensitive)

    def test_redirect_keeps_the_original_clock_and_updates_only_pending_identity(self):
        browser, tab, view = self.browser(uri_at_start=self.target)
        watch = self.start(browser, tab, view)
        self.assertIsNotNone(watch)
        view.uri = 'https://destination.example/final'
        with patch.object(ui.time, 'monotonic', return_value=80):
            browser._policy(view, action(view.uri, redirect=True), 2, tab)
            browser._load_changed(view, 4, tab)
        self.assertIs(tab.private_wait, watch)
        self.assertEqual(watch.started, 0)
        self.assertEqual(tab.pending_url, view.uri)
        with patch.object(ui.time, 'monotonic', return_value=104):
            browser._policy(view, MainResponse(view.uri), 1, tab)
        self.tick(browser, tab, watch, 148.9)
        self.assertEqual(view.stops, 0)
        self.tick(browser, tab, watch, 149)
        self.assertEqual(view.stops, 1)

    def test_iframe_action_and_response_never_arm_or_extend_main_wait(self):
        browser, tab, view = self.browser()
        with patch.object(ui.time, 'monotonic', return_value=10):
            browser._policy(view, action('https://frame.example/'), 2, tab)
            browser._policy(view, MainResponse('https://frame.example/', main=False), 1, tab)
        self.assertIsNone(tab.private_wait)
        watch = self.start(browser, tab, view)
        self.assertIsNotNone(watch)
        with patch.object(ui.time, 'monotonic', return_value=60):
            browser._policy(view, MainResponse(self.target, main=False), 1, tab)
        self.assertIsNone(watch.response_at)
        self.tick(browser, tab, watch, 105)
        self.assertEqual(view.stops, 1)

    def test_commit_retires_wait_before_resources_or_scripts_can_outlive_it(self):
        browser, tab, view = self.browser(uri_at_start=self.target)
        watch = self.start(browser, tab, view)
        self.assertIsNotNone(watch)
        with patch.object(ui.time, 'monotonic', return_value=5):
            browser._policy(view, MainResponse(self.target), 1, tab)
        browser._load_changed(view, 2, tab)
        self.assertIsNone(tab.private_wait)
        self.tick(browser, tab, watch, 500)
        self.assertEqual((view.stops, view.terminated), (0, 0))
        self.assertEqual(tab.url, self.target)
        self.assertEqual(tab.committed_status, 200)

    def test_download_retires_main_wait_without_stopping_or_destroying_origin(self):
        browser, tab, view = self.browser(uri_at_start=self.target)
        watch = self.start(browser, tab, view)
        self.assertIsNotNone(watch)
        d = MainResponse(self.target, attachment=True)
        def download():
            self.assertIsNone(tab.private_wait)
            d.events.append('download')
        d.download = download
        browser._policy(view, d, 1, tab)
        self.tick(browser, tab, watch, 500)
        self.assertEqual(d.events, ['download'])
        self.assertEqual((view.stops, view.destroyed, view.terminated), (0, 0, 0))
        self.assertIs(tab.view, view)
        self.assertEqual(tab.stack.visible, 'web')

    def test_stop_and_back_with_main_wait_do_not_skip_the_retained_source(self):
        for name in ('reload_stop', 'go_back'):
            browser, tab, view = self.browser()
            watch = self.start(browser, tab, view)
            self.assertIsNotNone(watch)
            getattr(browser, name)()
            self.assertIsNone(tab.private_wait)
            self.tick(browser, tab, watch, 500)
            self.assertEqual((view.stops, view.back_calls), (1, 0))
            self.assertEqual(tab.stack.visible, 'web')

    def test_finished_without_commit_or_idle_view_is_never_timed_out(self):
        for callback in (True, False):
            browser, tab, view = self.browser()
            watch = self.start(browser, tab, view)
            self.assertIsNotNone(watch)
            view.loading = False
            if callback:
                browser._load_changed(view, 3, tab)
            self.tick(browser, tab, watch, 500)
            self.assertIsNone(tab.private_wait)
            self.assertEqual((view.stops, view.destroyed), (0, 0))

    def test_new_navigation_and_closed_tab_retire_old_timer_authority(self):
        browser, tab, view = self.browser(uri_at_start=self.target)
        old = self.start(browser, tab, view)
        self.assertIsNotNone(old)
        fresh = self.start(browser, tab, view, now=100)
        self.assertIsNot(fresh, old)
        self.tick(browser, tab, old, 500)
        self.assertEqual(view.stops, 0)
        browser.tabs.remove(tab)
        self.tick(browser, tab, fresh, 500)
        self.assertEqual(view.stops, 0)

    def test_background_wait_updates_only_its_tab_and_never_selects_it(self):
        browser, tab, view = self.browser()
        watch = self.start(browser, tab, view)
        self.assertIsNotNone(watch)
        selected = ui.Tab(Widget(), Widget(), Widget(), view=View('https://selected.example/'), home=False, committed=True)
        browser.tabs.append(selected)
        browser.current = lambda: selected
        browser.status.text = 'selected document'
        self.tick(browser, tab, watch, 105)
        self.assertIs(browser.current(), selected)
        self.assertEqual((selected.view.stops, browser.status.text), (0, 'selected document'))

    def test_route_loss_then_reconnect_never_replays_unknown_form_or_pending_link(self):
        browser, tab, view = self.browser()
        self.assertIsNotNone(self.start(browser, tab, view, method='POST'))
        browser.controller.ready = lambda: False
        browser._poll()
        self.assertIsNone(tab.private_wait)
        self.assertIsNone(browser.context)
        self.assertIsNone(tab.view)
        browser.controller.ready = lambda: True
        browser._make_context = lambda: setattr(browser, 'context', object())
        browser._poll()
        self.assertEqual(tab.restore_target, '')
        self.assertFalse(tab.lost_route)
        self.assertIsNone(tab.view)
        self.assertIn('连接已恢复', tab.message)

    def test_stopped_old_start_commit_and_finish_cannot_rearm_without_a_new_action(self):
        browser, tab, view = self.browser(uri_at_start=self.target)
        watch = self.start(browser, tab, view)
        browser.reload_stop()
        # stop_loading is asynchronous, so is_loading may still be true.
        browser._load_changed(view, 1, tab)
        browser._load_changed(view, 2, tab)
        browser._load_changed(view, 3, tab)
        self.assertIsNone(tab.private_wait)
        self.assertTrue(tab.stopped)
        self.assertEqual(tab.url, 'https://old.example/form')
        fresh = self.start(browser, tab, view, now=100)
        self.assertIsNotNone(fresh)
        self.assertIsNot(fresh, watch)
        self.assertFalse(tab.stopped)

    def test_stopped_late_main_response_is_rejected_but_frame_response_is_not(self):
        browser, tab, view = self.browser(uri_at_start=self.target)
        self.start(browser, tab, view)
        browser.reload_stop()
        late = MainResponse(self.target)
        browser._policy(view, late, 1, tab)
        self.assertEqual(late.events, ['ignore'])
        frame = MainResponse('https://destination.example/frame', main=False)
        browser._policy(view, frame, 1, tab)
        self.assertEqual(frame.events, ['use'])
        self.assertEqual(tab.url, 'https://old.example/form')
        self.assertIsNone(tab.private_wait)
        # A newly admitted main navigation is not permanently disabled.
        self.start(browser, tab, view, now=110)
        current = MainResponse(self.target)
        browser._policy(view, current, 1, tab)
        self.assertEqual(current.events, ['use'])

    def test_reentrant_new_same_view_navigation_is_not_overwritten_by_timeout_error(self):
        browser, tab, view = self.browser(uri_at_start=self.target)
        old = self.start(browser, tab, view)
        current = []
        def begin_new():
            view.on_stop = lambda: None
            current.append(self.start(browser, tab, view, now=110))
        view.on_stop = begin_new
        self.tick(browser, tab, old, 105)
        self.assertIs(tab.private_wait, current[0])
        self.assertFalse(tab.failed)
        self.assertFalse(tab.stopped)
        self.tick(browser, tab, old, 500)
        self.assertEqual(view.stops, 1)

    def test_frame_method_cannot_turn_a_main_post_failure_into_retry_get(self):
        browser, tab, view = self.browser(uri_at_start=self.target)
        self.start(browser, tab, view, method='POST')
        with patch.object(ui.time, 'monotonic', return_value=10):
            browser._policy(view, MainResponse(self.target, 'POST'), 1, tab)
            browser._policy(view, action(self.target, 'GET'), 2, tab)
        error = types.SimpleNamespace(matches=lambda *_: False, message='controlled failure')
        browser._load_failed(view, 1, self.target, error, tab)
        self.assertEqual(tab.pending_method, 'POST')
        self.assertFalse(tab.retry_button.sensitive)
        self.assertIsNone(tab.private_wait)

    def test_only_a_user_retry_after_a_proved_main_get_issues_one_request(self):
        browser, tab, view = self.browser(uri_at_start=self.target)
        watch = self.start(browser, tab, view)
        with patch.object(ui.time, 'monotonic', return_value=10):
            browser._policy(view, MainResponse(self.target), 1, tab)
        self.tick(browser, tab, watch, 55)
        calls = []
        browser._load = lambda *args: calls.append(args)
        browser.retry(tab)
        self.assertEqual(calls, [(tab, self.target)])
        tab.pending_method = 'POST'
        browser.retry(tab)
        self.assertEqual(len(calls), 1)

    def test_stop_never_degenerates_into_reload_when_webkit_turns_idle_first(self):
        browser, tab, view = self.browser()
        self.start(browser, tab, view)
        view.loading = False
        view.reload = lambda: self.fail('The Stop/Reload race replayed a request')
        browser.reload_stop()
        self.assertIsNone(tab.private_wait)
        self.assertEqual(view.stops, 1)

    def test_local_document_without_network_admission_is_not_timed(self):
        browser, tab, view = self.browser()
        tab.url, tab.internal, tab.committed = '', True, False
        tab.request_methods.clear()
        view.uri = 'about:blank'
        tab.spinner = types.SimpleNamespace(start=lambda: None)
        browser._load_changed(view, 1, tab)
        self.assertIsNone(tab.private_wait)

    def test_standard_main_navigation_keeps_existing_non_watch_behavior(self):
        browser, tab, view = self.browser('standard')
        self.start(browser, tab, view)
        self.assertIsNone(tab.private_wait)
        self.assertEqual(view.stops, 0)


class BeforePaintNavigationTests(unittest.TestCase):
    """A script starts another main document in the as-yet unshown WebView."""
    target = 'https://second.example/path'
    final = 'https://third.example/results'

    def opening(self, route='nym'):
        sample = presentation.PresentationTests()
        browser, tab, view, previous = sample.browser()
        browser.route = route
        browser.controller.chain_available = route == 'chain'
        browser.route_options = ui.route_choices(browser.controller)
        browser.W.LoadEvent.REDIRECTED = 4
        browser.W.PolicyError = types.SimpleNamespace(quark=lambda: 1, FRAME_LOAD_INTERRUPTED_BY_POLICY_CHANGE=9)
        browser.W.NetworkError = types.SimpleNamespace(quark=lambda: 2, CANCELLED=1)
        self.sent = []
        browser._load = lambda _, uri: self.sent.append(uri)
        with patch.object(ui.time, 'monotonic', return_value=1):
            sample.commit(browser, tab, view)
        self.assertIsNone(tab.private_wait)
        self.assertIsNotNone(tab.opening)
        return browser, tab, view, previous

    def start(self, browser, tab, view, method='GET', target=None, at=10):
        target = target or self.target
        request = action(target, method)
        with patch.object(ui.time, 'monotonic', return_value=at):
            browser._policy(view, request, 2, tab)
            self.assertEqual(request.events, ['use'])
            view.uri = target
            browser._load_changed(view, 1, tab)
        return tab.private_wait

    def tick(self, browser, now):
        with patch.object(ui.time, 'monotonic', return_value=now):
            browser._poll()

    @staticmethod
    def failure(cancel=False):
        return types.SimpleNamespace(message='controlled', matches=lambda q, c: cancel and (q, c) == (2, 1))

    def test_second_document_never_waits_forever_or_inherits_first_get(self):
        for route in ('tor', 'nym', 'chain'):
            with self.subTest(route=route):
                b, t, v, previous = self.opening(route)
                self.start(b, t, v)
                deadline = 10 + ui.PRIVATE_RESPONSE_SECONDS[route]
                self.tick(b, deadline - 0.1)
                self.assertEqual(v.stops, 0)
                self.tick(b, deadline)
                self.assertEqual(v.stops, 1)
                self.assertIs(t.view, previous)
                self.assertTrue(t.failed and previous.sensitive)
                self.assertFalse(t.retry_button.sensitive or t.retry_button.visible)
                self.assertIsNone(t.private_wait)
                self.assertEqual(self.sent, [])

    def test_post_failure_before_response_never_gets_a_get_retry(self):
        for same in (False, True):
            with self.subTest(same=same):
                b, t, v, previous = self.opening()
                self.start(b, t, v, 'POST', v.uri if same else self.target)
                b._policy(v, action(v.uri, 'GET'), 2, t)  # an iframe action proves nothing
                b._load_failed(v, 1, v.uri, self.failure(), t)
                self.assertTrue(t.failed)
                self.assertFalse(t.retry_button.sensitive or t.retry_button.visible)
                b.retry(t)
                self.assertEqual(self.sent, [])
                self.assertIs(t.view, previous)
                self.assertEqual(t.draft, '中文未提交')

    def test_only_current_matching_main_response_proves_method(self):
        for method in ('POST', 'GET'):
            with self.subTest(method=method):
                b, t, v, previous = self.opening()
                watch = self.start(b, t, v, method)
                self.assertIsNotNone(watch)
                self.assertEqual(t.pending_method, '')
                b._policy(v, MainResponse(self.target, 'GET', main=False), 1, t)
                b._policy(v, MainResponse('https://next.example/page'), 1, t)
                self.assertIsNone(watch.response_at)
                self.assertEqual(t.pending_method, '')
                with patch.object(ui.time, 'monotonic', return_value=20):
                    b._policy(v, MainResponse(self.target, method), 1, t)
                b._policy(v, action(self.target, 'GET'), 2, t)
                self.assertEqual(t.pending_method, method)
                self.tick(b, 64.9)
                self.assertIs(t.view, v)
                self.tick(b, 65)
                self.assertTrue(t.failed)
                self.assertIs(t.view, previous)
                self.assertEqual(self.sent, [])
                self.assertEqual(t.retry_button.sensitive, method == 'GET')
                b.retry(t)
                self.assertEqual(self.sent, [self.target] if method == 'GET' else [])

    def test_redirect_does_not_renew_budget_or_transfer_retry_to_next_url(self):
        b, t, v, previous = self.opening()
        watch = self.start(b, t, v)
        self.assertIsNotNone(watch)
        with patch.object(ui.time, 'monotonic', return_value=30):
            b._policy(v, MainResponse(self.target), 1, t)
        self.assertEqual(t.pending_method, 'GET')
        with patch.object(ui.time, 'monotonic', return_value=72):
            b._policy(v, action(self.final, redirect=True), 2, t)
            v.uri = self.final
            b._load_changed(v, 4, t)
            b._uri(t)
        self.assertIs(t.private_wait, watch)
        self.assertEqual((watch.started, watch.response_at), (10, 30))
        self.assertEqual((t.pending_url, t.pending_method), (self.final, ''))
        self.tick(b, 75)
        self.assertTrue(t.failed)
        self.assertIs(t.view, previous)
        self.assertFalse(t.retry_button.sensitive)
        self.assertEqual(self.sent, [])

    def test_redirect_before_location_update_withdraws_even_a_confirmed_get(self):
        b, t, v, _ = self.opening()
        watch = self.start(b, t, v)
        with patch.object(ui.time, 'monotonic', return_value=30):
            b._policy(v, MainResponse(self.target), 1, t)
        b._load_changed(v, 4, t)  # WebKit has not notified the new URI yet
        self.assertEqual(t.pending_method, '')
        self.assertEqual((watch.started, watch.response_at), (10, 30))
        self.tick(b, 75)
        self.assertFalse(t.retry_button.sensitive)
        self.assertEqual(self.sent, [])

    def test_late_get_cannot_overwrite_the_main_post_for_the_same_uri(self):
        b, t, v, _ = self.opening()
        self.start(b, t, v, 'POST')
        with patch.object(ui.time, 'monotonic', return_value=30):
            b._policy(v, MainResponse(self.target, 'POST'), 1, t)
            b._policy(v, MainResponse(self.target, 'GET'), 1, t)
        self.assertNotEqual(t.pending_method, 'GET')
        self.tick(b, 75)
        self.assertTrue(t.failed)
        self.assertFalse(t.retry_button.sensitive)
        b.retry(t)
        self.assertEqual(self.sent, [])

    def test_superseded_provisional_get_does_not_authorize_same_target_post(self):
        b, t, v, _ = self.opening()
        self.start(b, t, v)
        watch = self.start(b, t, v, 'POST', at=38)
        self.assertIsNotNone(watch)
        with patch.object(ui.time, 'monotonic', return_value=40):
            b._policy(v, MainResponse(self.target, 'GET'), 1, t)
        self.assertEqual((watch.started, watch.response_at), (10, None))
        self.assertEqual(t.pending_method, '')
        self.tick(b, 115)
        self.assertTrue(t.failed)
        self.assertFalse(t.retry_button.sensitive)
        self.assertEqual(self.sent, [])

    def test_multiple_unpainted_commits_cannot_extend_the_first_followup_budget(self):
        b, t, v, previous = self.opening()
        old = self.start(b, t, v)
        self.assertIsNotNone(old)
        with patch.object(ui.time, 'monotonic', return_value=20):
            b._policy(v, MainResponse(v.uri), 1, t)
            b._load_changed(v, 2, t)
        self.assertIsNone(t.private_wait)
        watch = self.start(b, t, v, 'POST', self.final, at=60)
        self.assertIsNot(watch, old)
        b._check_private_wait(t, old, 311)
        self.assertIs(t.private_wait, watch)
        self.assertIs(t.view, v)
        self.assertEqual(watch.started, 10)
        self.tick(b, 115)
        self.assertTrue(t.failed)
        self.assertIs(t.view, previous)
        self.assertFalse(t.retry_button.visible)
        self.assertEqual(self.sent, [])

    def test_stop_then_new_explicit_address_rejects_old_signals(self):
        b, t, v, previous = self.opening()
        watch = self.start(b, t, v, 'POST')
        self.assertIsNotNone(watch)
        b.reload_stop(stop_only=True)
        self.assertIs(t.view, previous)
        self.assertTrue(previous.sensitive)
        self.assertIsNone(t.private_wait)
        b._check_private_wait(t, watch, 311)
        b._load_failed(v, 1, v.uri, self.failure(), t)
        v.respond(True)
        late = MainResponse(self.target)
        b._policy(v, late, 1, t)
        self.assertEqual(late.events, ['ignore'])
        b.retry(t)
        self.assertEqual(self.sent, [])
        self.assertIs(t.view, previous)
        self.assertFalse(t.failed)
        self.assertEqual(t.draft, '中文未提交')
        # Only a new user-directed load may start another handoff.
        b._open_private = lambda _, uri: self.sent.append(uri)
        ui.Browser._load(b, t, self.final)
        self.assertEqual(self.sent, [self.final])
        self.assertEqual((t.pending_url, t.pending_method), (self.final, 'GET'))
        b._check_private_wait(t, watch, 500)
        b._load_failed(v, 1, self.target, self.failure(), t)
        self.assertEqual(self.sent, [self.final])
        self.assertFalse(t.failed)

    def test_old_cancellation_cannot_abort_new_commit_or_late_resources(self):
        b, t, v, previous = self.opening()
        source = v.uri
        watch = self.start(b, t, v)
        b._load_failed(v, 1, source, self.failure(cancel=True), t)
        self.assertIs(t.view, v)
        self.assertIsNotNone(watch)
        b._policy(v, MainResponse(v.uri), 1, t)
        b._load_changed(v, 2, t)
        self.assertIsNone(t.private_wait)
        v.respond(True, index=0)
        self.assertIsNotNone(t.opening)
        b._check_private_wait(t, watch, 311)
        self.tick(b, 311)
        self.assertEqual(v.stops, 0)
        v.loading = False
        b._load_changed(v, 3, t)
        v.respond(True, index=1)
        self.assertIsNone(t.opening)
        self.assertIs(t.view, v)
        self.assertEqual(t.url, self.target)
        self.assertEqual(previous.destroyed, 1)
        self.assertEqual(self.sent, [])


if __name__ == '__main__':
    unittest.main()
