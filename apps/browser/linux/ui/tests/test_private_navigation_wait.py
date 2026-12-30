"""Offline UI policy tests; no GTK, sockets, backend startup or user profile."""
import importlib.util
import os
from pathlib import Path
import sys
import types
import unittest
from unittest.mock import Mock, patch

SOURCE = Path(os.environ.get('YNX_UI_SOURCE', str(Path(__file__).resolve().parents[1] / 'browser.py')))
spec = importlib.util.spec_from_file_location('ynx_private_wait_test', SOURCE)
ui = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = ui
spec.loader.exec_module(ui)


class Widget:
    def __init__(self):
        self.text = ''; self.visible = ''; self.sensitive = True
    def set_text(self, value): self.text = value
    def set_label(self, value): self.text = value
    def get_parent(self): return self
    def pack_start(self, button, *_): self.sibling = button
    def set_tooltip_text(self, value): self.tooltip = value
    def set_visible(self, value): self.visible = value
    def set_sensitive(self, value): self.sensitive = value
    def set_visible_child_name(self, value): self.visible = value
    def child_set_property(self, *args): pass
    def show(self): pass
    def stop(self): pass


class Combo(Widget):
    def __init__(self):
        super().__init__(); self.rows = []; self.active = 'nym'
    def remove_all(self): self.rows.clear()
    def append(self, key, label): self.rows.append((key, label))
    def set_active_id(self, value): self.active = value
    def set_active(self, value): self.active = None
    def get_active_id(self): return self.active


class View:
    def __init__(self, uri):
        self.uri = uri; self.stops = 0; self.destroyed = 0; self.terminated = 0
        self.loading = True; self.on_stop = lambda: None
    def get_uri(self): return self.uri
    def is_loading(self): return self.loading
    def stop_loading(self): self.stops += 1; self.on_stop()
    def destroy(self): self.destroyed += 1
    def terminate_web_process(self): self.terminated += 1
    def can_go_back(self): return False
    def can_go_forward(self): return False


class Decision:
    def __init__(self, uri, *, main=True, attachment=False, status=200):
        self.uri = uri; self.main = main; self.attachment = attachment; self.status = status; self.events = []
    def get_response(self):
        headers = types.SimpleNamespace(get_one=lambda name: 'attachment; filename="owned.txt"' if self.attachment else None)
        return types.SimpleNamespace(get_uri=lambda: self.uri, get_status_code=lambda: self.status, get_http_headers=lambda: headers)
    def get_request(self): return types.SimpleNamespace(get_http_method=lambda: 'GET')
    def is_main_frame_main_resource(self): return self.main
    def is_mime_type_supported(self): return True
    def use(self): self.events.append('use')
    def ignore(self): self.events.append('ignore')
    def download(self): self.events.append('download')


class TimeoutUITests(unittest.TestCase):
    def browser(self, route='nym', admitted=True):
        browser = ui.Browser.__new__(ui.Browser)
        browser.route = route; browser.private = route != 'standard'
        browser.controller = types.SimpleNamespace(ready=lambda: True, status=lambda: '后端已连接',
            is_connecting=lambda: False, can_retry=lambda: False, chain_available=route == 'chain')
        browser.route_options = ui.route_choices(browser.controller) if hasattr(ui, 'route_choices') else dict(ui.ROUTES)
        browser._changing_routes = False
        browser.destroying = browser.revoking = False
        browser.context = object(); browser.context_signal = None; browser.manager = object()
        browser.downloads = {}; browser.dialogs = set(); browser.closed_tabs = []; browser.store = None
        browser.download_views = {}
        browser.mode = Combo(); browser.route_label = Widget(); browser.status = Widget()
        browser._button = lambda text, callback, *_: Mock(caption=text, action=callback)
        browser.cancel_button = Widget(); browser.reconnect_button = Widget(); browser.disconnect_button = Widget()
        browser._sync = lambda: None; browser._persist = lambda: None
        browser._load = lambda *_: self.fail('A timeout/readiness notification must not replay a request')
        browser.search = types.SimpleNamespace(allows=ui.web_address)
        browser.W = types.SimpleNamespace(PolicyDecisionType=types.SimpleNamespace(RESPONSE=1, NAVIGATION_ACTION=2),
            NavigationType=types.SimpleNamespace(FORM_RESUBMITTED=3, RELOAD=4, BACK_FORWARD=5),
            LoadEvent=types.SimpleNamespace(STARTED=1, COMMITTED=2, FINISHED=3))
        old = View('https://old.example/form')
        view = View('https://next.example/page')
        tab = ui.Tab(Widget(), Widget(), Widget(), view=view, url=old.uri, title='Owned form',
            committed=True, home=False, safe_restore=True, draft='中文未提交', editing=True,
            pending_url=view.uri, pending_method='GET', request_methods={view.uri: 'GET'},
            error_label=Widget(), retry_button=Widget(), loading_label=Widget())
        tab.opening = ui.PrivateNavigation(view.uri, old, 15, admitted=admitted)
        tab.private_wait = types.SimpleNamespace(opening=tab.opening, view=view, started=0,
                                                 response_at=None, warned=False) if admitted else None
        browser.tabs = [tab]; browser.current = lambda: tab
        return browser, tab, view, old

    def tick(self, browser, tab, now):
        with patch.object(ui.time, 'monotonic', return_value=now):
            browser._check_private_wait(tab, tab.private_wait, now)

    def test_admitted_navigation_has_a_hard_bound(self):
        browser, tab, view, old = self.browser()
        watch, opening = tab.private_wait, tab.opening
        def retired_before_stop():
            self.assertIsNot(tab.private_wait, watch)
            self.assertIsNot(tab.opening, opening)
        view.on_stop = retired_before_stop
        with patch.object(ui.time, 'monotonic', return_value=106): browser._poll()
        self.assertEqual(view.stops, 1, 'An admitted private navigation must not wait indefinitely')
        self.assertEqual(view.destroyed, 1)
        self.assertIs(tab.view, old)
        self.assertEqual((old.stops, old.destroyed), (0, 0))
        self.assertEqual((tab.url, tab.draft), ('https://old.example/form', '中文未提交'))
        self.assertIn('未自动重试', tab.message)
        self.assertIn('Timeout', tab.error_label.tooltip)
        self.assertEqual(tab.message, tab.error_label.tooltip)
        self.assertIn('网站没有及时响应', tab.error_label.text)
        self.assertNotIn('Timeout', tab.error_label.text)

    def test_notice_is_not_failure_or_connected_page_success(self):
        browser, tab, view, old = self.browser()
        self.tick(browser, tab, 12)
        self.assertTrue(tab.private_wait.warned)
        self.assertIn('Esc', browser._page_status(tab))
        self.assertFalse(tab.failed)
        self.assertEqual(view.stops, 0)

    def test_long_wait_updates_the_visible_hint_without_replaying_or_closing(self):
        browser, tab, view, old = self.browser()
        presentation = ui.PrivatePresentation(message=Widget(), reveal=Widget())
        tab.opening.presentation = presentation
        self.tick(browser, tab, 12.8)
        self.assertIn("12 秒", presentation.message.text)
        self.assertIn("等待网站响应", presentation.message.text)
        self.assertFalse(presentation.reveal.visible)
        # The response can arrive in the same elapsed second.
        tab.private_wait.response_at = 12.9
        self.tick(browser, tab, 12.95)
        self.assertIn("已收到响应", presentation.message.text)
        self.tick(browser, tab, 26)
        self.assertIn("26 秒", presentation.message.text)
        self.assertEqual(tab.private_wait.started, 0)
        self.assertEqual((view.stops, old.destroyed), (0, 0))
        presentation.committed = True
        presentation.message.set_text('committed')
        self.tick(browser, tab, 27)
        self.assertEqual(presentation.message.text, 'committed')

    def test_consecutive_timeouts_offer_recovery_without_replay_or_disconnection(self):
        browser, tab, view, _ = self.browser()
        browser.response_timeouts = 1
        self.tick(browser, tab, 106)
        browser._poll()
        self.assertIn('连续', browser.route_label.text)
        self.assertIn('断开', browser.route_label.text)
        self.assertTrue(browser.controller.ready())
        self.assertTrue(browser.disconnect_button.visible)
        self.assertEqual(view.stops, 1)
        self.assertEqual(browser.response_timeouts, 2)
        browser._disconnect()
        self.assertEqual(browser.response_timeouts, 0)

    def test_only_the_matching_main_response_resets_navigation_failures(self):
        browser, tab, view, old = self.browser()
        browser.response_timeouts = 2
        browser._mark_private_response(tab, old, view.uri)
        browser._mark_private_response(tab, view, 'https://unrelated.example/')
        self.assertEqual(browser.response_timeouts, 2)
        browser._mark_private_response(tab, view, view.uri)
        self.assertEqual(browser.response_timeouts, 0)
        self.tick(browser, tab, tab.private_wait.response_at + 200)
        self.assertEqual(browser.response_timeouts, 0)
        browser._poll()
        self.assertNotIn('连续', browser.route_label.text)

    def test_tor_and_nym_have_the_approved_first_response_budgets(self):
        for route, limit in [('tor', 75), ('nym', 105), ('chain', 105)]:
            browser, tab, view, old = self.browser(route)
            self.tick(browser, tab, limit - 0.1)
            self.assertEqual(view.stops, 0)
            self.tick(browser, tab, limit)
            self.assertEqual(view.stops, 1)

    def test_main_response_has_only_45_more_seconds(self):
        browser, tab, view, old = self.browser()
        with patch.object(ui.time, 'monotonic', return_value=30):
            browser._policy(view, Decision(view.uri), 1, tab)
        self.assertEqual(tab.private_wait.response_at, 30)
        self.tick(browser, tab, 74.9); self.assertEqual(view.stops, 0)
        self.tick(browser, tab, 75); self.assertEqual(view.stops, 1)

    def test_total_budget_is_150_seconds_and_late_response_cannot_extend_it(self):
        browser, tab, view, old = self.browser('chain')
        tab.private_wait.response_at = 105
        self.tick(browser, tab, 149.9); self.assertEqual(view.stops, 0)
        self.tick(browser, tab, 150); self.assertEqual(view.stops, 1)
        browser, tab, view, old = self.browser()
        tab.private_wait.response_at = 106
        self.tick(browser, tab, 106); self.assertEqual(view.stops, 1)

    def test_iframe_or_old_response_cannot_advance_the_budget(self):
        browser, tab, view, old = self.browser()
        with patch.object(ui.time, 'monotonic', return_value=20):
            browser._policy(view, Decision(view.uri, main=False), 1, tab)
            browser._policy(view, Decision(old.uri), 1, tab)
        self.assertIsNone(tab.private_wait.response_at)

    def test_redirect_admission_does_not_restart_the_clock(self):
        browser, tab, view, old = self.browser()
        watch = tab.private_wait
        tab.pending_url = view.uri = 'https://redirect.example/final'
        with patch.object(ui.time, 'monotonic', return_value=80):
            browser._start_private_wait(tab, view, tab.opening)
        self.assertIs(tab.private_wait, watch)
        self.assertEqual(watch.started, 0)

    def test_attachment_cancels_watch_without_stopping_the_download(self):
        browser, tab, view, old = self.browser()
        tab.message = '上一请求超时'
        decision = Decision(view.uri, attachment=True)
        def download_with_reentrant_check():
            self.assertIsNone(tab.private_wait, 'Retire the watchdog before the download callback can run')
            decision.events.append('download')
        decision.download = download_with_reentrant_check
        browser._policy(view, decision, 1, tab)
        self.assertEqual(decision.events, ['download'])
        self.assertIsNone(tab.private_wait)
        self.assertIsNone(tab.opening)
        self.assertIs(tab.view, old)
        self.assertEqual(view.stops, 0)
        self.assertEqual(view.destroyed, 0)
        self.assertIn(view, browser.download_views)
        browser._retire_download_views(0)
        self.assertEqual(view.destroyed, 0)
        item = types.SimpleNamespace(get_web_view=lambda: view,
            get_request=lambda: types.SimpleNamespace(get_uri=lambda: 'file:///not-admitted'),
            cancel=lambda: None)
        browser._download_started(browser.context, item)
        self.assertEqual(view.destroyed, 0)
        browser._retire_download_views(0)
        self.assertEqual(view.destroyed, 1)
        self.assertEqual((tab.pending_url, tab.pending_method, tab.message), ('', '', ''))
        self.assertEqual(tab.stack.visible, 'web')

    def test_download_conversion_cannot_override_reentrant_route_revocation(self):
        browser, tab, view, old = self.browser()
        decision = Decision(view.uri, attachment=True)
        def revoked():
            browser._discard_opening(tab, revoke=True)
            tab.lost_route, tab.failed = True, True
            tab.stack.set_visible_child_name('error')
        decision.download = revoked
        browser._policy(view, decision, 1, tab)
        self.assertTrue(tab.lost_route)
        self.assertEqual(tab.stack.visible, 'error')
        self.assertFalse(browser.download_views)

    def test_detached_download_source_expires_and_is_revoked_with_its_route(self):
        for revoke in (True, False):
            browser, tab, view, old = self.browser()
            browser._policy(view, Decision(view.uri, attachment=True), 1, tab)
            if revoke:
                browser._revoke()
            else:
                browser._retire_download_views(browser.download_views[view])
            self.assertEqual((view.stops, view.terminated, view.destroyed), (int(revoke), int(revoke), 1))
            self.assertFalse(browser.download_views)

    def test_subframe_attachment_must_not_erase_main_navigation_or_its_error(self):
        for code in (200, 503):
            browser, tab, view, old = self.browser()
            decision = Decision('https://next.example/sub', main=False, attachment=True, status=code)
            browser._policy(view, decision, 1, tab)
            self.assertEqual(decision.events, ['download' if code == 200 else 'ignore'])
            self.assertEqual(tab.pending_url, view.uri)
            self.assertIsNotNone(tab.opening)
            self.assertIsNotNone(tab.private_wait)
            self.assertFalse(tab.failed)
            self.assertFalse(tab.home)

    def test_error_attachment_is_terminal_without_saving_or_waiting(self):
        browser, tab, view, old = self.browser()
        decision = Decision(view.uri, attachment=True, status=403)
        browser._policy(view, decision, 1, tab)
        self.assertEqual(decision.events, ['ignore'])
        self.assertIsNone(tab.private_wait)
        self.assertIs(tab.view, old)
        self.assertEqual(view.stops, 1)
        self.assertEqual(old.stops, 0)

    def test_actual_navigation_admission_arms_once_then_redirect_keeps_the_budget(self):
        browser, tab, view, old = self.browser(admitted=False)
        def action_decision(uri, redirect=False):
            request=types.SimpleNamespace(get_uri=lambda:uri,get_http_method=lambda:'GET',get_http_headers=lambda:None)
            action=types.SimpleNamespace(get_request=lambda:request,is_redirect=lambda:redirect,get_navigation_type=lambda:0)
            return types.SimpleNamespace(get_navigation_action=lambda:action,use=lambda:None,ignore=lambda:self.fail('Expected admission'))
        with patch.object(ui.time, 'monotonic', return_value=10):
            browser._policy(view,action_decision(view.uri),2,tab)
        watch=tab.private_wait
        self.assertIsNotNone(watch)
        self.assertEqual(watch.started,10)
        view.uri='https://redirect.example/final'
        with patch.object(ui.time, 'monotonic', return_value=20):
            browser._policy(view,action_decision(view.uri,True),2,tab)
        self.assertIs(tab.private_wait,watch)
        self.assertEqual(watch.started,10)
        with patch.object(ui.time, 'monotonic', return_value=25):
            browser._policy(view,Decision(view.uri),1,tab)
        self.assertEqual(watch.response_at,25)

    def test_timeout_back_returns_the_previous_document_without_a_request(self):
        browser, tab, view, old = self.browser()
        self.tick(browser,tab,106)
        browser.go_back()
        self.assertIs(tab.view,old)
        self.assertFalse(tab.failed)
        self.assertEqual(tab.stack.visible,'web')
        self.assertEqual(tab.draft,'中文未提交')
        self.assertEqual((old.stops,old.destroyed),(0,0))

    def test_subframe_download_keeps_main_document_watch(self):
        browser, tab, view, old = self.browser()
        watch = tab.private_wait
        browser._policy(view, Decision(view.uri, main=False, attachment=True), 1, tab)
        self.assertIs(tab.private_wait, watch)
        self.assertIs(tab.view, view)
        self.assertEqual(view.destroyed, 0)

    def test_commit_retires_watch_even_if_subresources_keep_loading(self):
        browser, tab, view, old = self.browser()
        tab.response_method, tab.response_url = 'GET', view.uri
        browser._load_changed(view, 2, tab)
        self.assertIsNone(tab.private_wait)
        self.assertIsNotNone(tab.opening)  # Commit is not the first content frame.
        with patch.object(ui.time, 'monotonic', return_value=1000): browser._poll()
        self.assertTrue(view.loading)
        self.assertEqual((view.stops, view.destroyed), (0, 0))

    def test_stop_and_back_keep_previous_document_and_retire_old_tick(self):
        for action in ['reload_stop', 'go_back']:
            browser, tab, view, old = self.browser()
            watch = tab.private_wait
            getattr(browser, action)()
            browser._check_private_wait(tab, watch, 1000)
            self.assertIs(tab.view, old)
            self.assertEqual((old.stops, old.destroyed), (0, 0))
            self.assertEqual(view.stops, 1)
            self.assertEqual(tab.draft, '中文未提交')

    def test_old_tick_same_url_or_closed_tab_cannot_touch_a_new_navigation(self):
        browser, tab, view, old = self.browser()
        stale = tab.private_wait
        new_view = View(view.uri)
        tab.opening = ui.PrivateNavigation(view.uri, old, 1000, admitted=True)
        tab.view = new_view
        tab.private_wait = ui.PrivateNavigationWait(tab.opening, new_view, 100)
        browser._check_private_wait(tab, stale, 1000)
        self.assertEqual(new_view.stops, 0)
        browser.tabs.clear()
        browser._check_private_wait(tab, tab.private_wait, 1000)
        self.assertEqual(new_view.stops, 0)

    def test_connection_loss_revokes_context_and_never_auto_replays(self):
        browser, tab, view, old = self.browser()
        browser.controller.ready = lambda: False
        browser._poll()
        self.assertIsNone(browser.context)
        self.assertIsNone(tab.private_wait)
        self.assertIsNone(tab.view)
        browser.controller.ready = lambda: True
        browser._make_context = lambda: setattr(browser, 'context', object())
        browser._poll()
        self.assertEqual(tab.restore_target, '')

    def test_background_timeout_cannot_replace_the_selected_tabs_notice(self):
        browser, tab, view, old = self.browser()
        other = ui.Tab(Widget(), Widget(), Widget(), view=View('https://selected.example/'), home=False, committed=True)
        browser.tabs.append(other)
        browser.current = lambda: other
        browser.status.text = 'selected page notice'
        self.tick(browser, tab, 106)
        self.assertEqual(browser.status.text, 'selected page notice')
        self.assertEqual(other.view.stops, 0)
        self.assertIs(browser.current(), other)

    def test_late_old_webkit_callbacks_cannot_replace_new_same_url_navigation(self):
        browser, tab, view, old = self.browser()
        next_view = View(view.uri)
        tab.view = next_view
        tab.opening = ui.PrivateNavigation(view.uri, old, 200, admitted=True)
        watch = ui.PrivateNavigationWait(tab.opening, next_view, 100)
        tab.private_wait = watch
        browser._load_changed(view, 2, tab)
        browser._load_failed(view, 1, view.uri, object(), tab)
        self.assertIs(tab.private_wait, watch)
        self.assertFalse(tab.failed)
        self.assertEqual(next_view.stops, 0)

    def test_ordinary_document_is_not_timed_out(self):
        browser, tab, view, old = self.browser('standard')
        self.tick(browser, tab, 1000)
        self.assertIsNone(tab.private_wait)
        self.assertEqual((view.stops, old.stops), (0, 0))


class DisconnectTests(unittest.TestCase):
    def test_private_disconnect_withdraws_admission_before_revoke_and_backend_cancel(self):
        browser, tab, view, old = TimeoutUITests().browser()
        events = []
        original_revoke = browser._revoke
        def revoke():
            self.assertFalse(browser._ready())
            events.append('revoke')
            original_revoke()
        browser._revoke = revoke
        browser.controller.cancel = lambda: events.append('cancel')
        browser._disconnect()
        self.assertEqual(events, ['revoke', 'cancel'])
        self.assertIsNone(browser.context)
        self.assertIsNone(tab.view)
        self.assertIsNone(tab.private_wait)
        browser._make_context = lambda: self.fail('Late backend ready must not recreate context')
        browser._poll()
        self.assertTrue(browser.user_disconnected)
        self.assertFalse(browser.disconnect_button.visible)

    def test_standard_has_no_disconnect_action_or_button(self):
        browser, tab, view, old = TimeoutUITests().browser('standard')
        browser._revoke = lambda: self.fail('Standard must not be disconnected by this action')
        browser.controller.cancel = lambda: self.fail('Standard backend must not be cancelled')
        browser._disconnect(); browser._poll()
        self.assertFalse(browser.disconnect_button.visible)
        self.assertEqual(view.stops, 0)

    def test_stale_connecting_cancel_does_not_disconnect_a_ready_route(self):
        browser, tab, view, old = TimeoutUITests().browser()
        browser.controller.is_connecting = lambda: True
        browser.controller.cancel = lambda: self.fail('Ready route must not be cancelled by stale connecting button')
        browser._revoke = lambda: self.fail('Ready route must not be revoked')
        browser._cancel()
        self.assertFalse(getattr(browser, 'user_disconnected', False))

    def test_connecting_to_ready_transition_during_cancel_does_not_disconnect(self):
        browser, tab, view, old = TimeoutUITests().browser()
        state = {'ready': False}
        browser.controller.ready = lambda: state['ready']
        def connecting():
            state['ready'] = True
            return True
        browser.controller.is_connecting = connecting
        browser.controller.cancel = lambda: self.fail('Fresh ready connection must survive')
        browser._revoke = lambda: self.fail('Fresh ready must be rechecked before UI revocation')
        browser._cancel()

    def test_ready_transition_during_revocation_does_not_cancel_the_backend(self):
        browser, tab, view, old = TimeoutUITests().browser()
        state = {'ready': False}
        browser.controller.ready = lambda: state['ready']
        browser.controller.is_connecting = lambda: True
        browser._revoke = lambda: state.update(ready=True)
        browser.controller.cancel = lambda: self.fail('UI callbacks reported ready; do not disconnect it')
        browser._cancel()
        self.assertIn('未断开', browser.status.text)

    def test_explicit_retry_releases_pause_but_does_not_replay(self):
        browser, tab, view, old = TimeoutUITests().browser()
        browser.user_disconnected = True
        browser.controller.can_retry = lambda: True
        events = []
        browser.controller.reconnect = lambda: events.append('reconnect')
        browser._reconnect()
        self.assertEqual(events, ['reconnect'])
        self.assertFalse(browser.user_disconnected)
        browser._make_context = lambda: setattr(browser, 'context', object())
        browser._poll()
        self.assertEqual(tab.restore_target, '')

    def test_paused_status_does_not_offer_retry_before_backend_cleanup(self):
        browser, tab, view, old = TimeoutUITests().browser()
        browser.user_disconnected = True
        browser.controller.is_connecting = lambda: True
        browser._poll()
        self.assertIn('等待连接退出', browser.route_label.text)
        self.assertNotIn('正在连接 · 可取消', browser.route_label.text)
        self.assertFalse(browser.reconnect_button.visible)
        self.assertFalse(browser.cancel_button.visible)

    def test_disconnect_failure_remains_locally_paused(self):
        browser, tab, view, old = TimeoutUITests().browser()
        def fail(): raise OSError('owned fixture cannot confirm stop')
        browser.controller.cancel = fail
        browser._disconnect()
        self.assertTrue(browser.user_disconnected)
        self.assertFalse(browser._ready())
        self.assertIn('未确认', browser.disconnect_issue)


class ChainChoiceTests(unittest.TestCase):
    def test_only_an_exact_available_flag_adds_the_option(self):
        for value in [None, False, 1, 'true']:
            self.assertEqual(list(ui.route_choices(types.SimpleNamespace(chain_available=value))), ['standard', 'tor', 'nym'])
        self.assertEqual(ui.route_choices(types.SimpleNamespace(chain_available=True))['chain'], 'Nym＋Tor')
        self.assertEqual(ui.connection_status('chain', True, False, False), 'Nym＋Tor · 已连接')

    def test_chain_constructor_rejects_missing_capability_before_gtk_or_search(self):
        with self.assertRaises(ValueError): ui.Browser('chain', object(), None, None, None, None, None)

    def test_flag_revocation_removes_option_and_denies_ready(self):
        browser, tab, view, old = TimeoutUITests().browser('chain')
        browser.controller.chain_available = False
        browser._refresh_route_options()
        self.assertNotIn('chain', dict(browser.mode.rows))
        self.assertFalse(browser._ready())

    def test_unavailable_or_available_mode_click_uses_no_url(self):
        browser, tab, view, old = TimeoutUITests().browser()
        calls = []
        browser.controller.launch = lambda *args: calls.append(args)
        browser.mode.active = 'chain'
        browser._mode_change(browser.mode)
        self.assertFalse(calls)
        browser.controller.chain_available = True
        browser.mode.active = 'chain'
        browser._mode_change(browser.mode)
        self.assertEqual(calls, [('chain',)])


if __name__ == '__main__':
    unittest.main()
