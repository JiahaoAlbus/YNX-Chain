"""Offline UI and Search controller checks only. No guest or network."""
from html.parser import HTMLParser
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace as NS
from unittest import TestCase, main
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from ui.browser import Browser, Tab, same_private_target, PAINT_BOOLEAN_SCRIPT, PAINT_WORLD
from search.engines import Search


def policy(url, method='GET', redirect=False, referer=None, download=False):
    headers = NS(get_one=lambda k: referer if k.lower() == 'referer' else None)
    req = NS(get_uri=lambda: url, get_http_method=lambda: method, get_http_headers=lambda: headers)
    action = NS(get_request=lambda: req, get_navigation_type=lambda: 'other', is_redirect=lambda: redirect)
    response = NS(get_uri=lambda: url, get_http_headers=lambda: headers, get_status_code=lambda: 200)
    return NS(ignore=Mock(), use=Mock(), download=Mock(), get_navigation_action=lambda: action,
              get_request=lambda: req, get_response=lambda: response,
              is_main_frame_main_resource=lambda: True, is_mime_type_supported=lambda: not download)


class NavigationTests(TestCase):
    url = 'https://example.org/search?a=1&b=2'

    def session(self, route='nym', existing=True):
        home = tempfile.TemporaryDirectory()
        self.addCleanup(home.cleanup)
        b = Browser.__new__(Browser)
        b.search = Search(route, home.name)
        b.private = route != 'standard'
        b.route = route
        b.context = object()
        b.context_signal = None
        b.revoking = b.destroying = False
        b.downloads, b.dialogs, b.closed_tabs = {}, set(), []
        b.download_views = {}
        b.store = None
        b._ready = Mock(return_value=True)
        b.Gtk = Mock()
        b._sync = b._notice = b._persist = Mock()
        b.W = NS(LoadEvent=NS(STARTED=1, COMMITTED=2, FINISHED=3),
                 PolicyDecisionType=NS(NAVIGATION_ACTION=1, NEW_WINDOW_ACTION=2, RESPONSE=3),
                 NavigationType=NS(FORM_RESUBMITTED=1, RELOAD=2, BACK_FORWARD=3),
                 PolicyError=NS(quark=lambda: 1, FRAME_LOAD_INTERRUPTED_BY_POLICY_CHANGE=3))
        prior = Mock() if existing else None
        if prior:
            prior.get_back_forward_list().get_current_item().get_uri.return_value = 'https://prior.example/'
        tab = Tab(None, Mock(), Mock(), view=prior, url='https://prior.example/' if prior else '',
                  committed=existing, home=not existing, safe_restore=existing, spinner=Mock(),
                  loading_label=Mock(), retry_button=Mock(), error_label=Mock(), first_host=Mock(), request_methods={})
        b.tabs = [tab]
        b.current = lambda: tab
        created = []

        def create(slot):
            if slot.view is None:
                view = Mock()
                view.get_uri.return_value = 'about:blank'
                view.get_title.return_value = 'Example page'
                view.is_loading.return_value = False
                view.get_back_forward_list().get_current_item().get_uri.return_value = 'https://prior.example/'
                slot.view = view
                created.append(view)
            return slot.view
        b._view = create
        return b, tab, prior, created

    def assert_private_get(self, view, target):
        """One user-directed GET, no code, resource loads or delayed retry."""
        nodes = []
        class Document(HTMLParser):
            def handle_starttag(self, tag, attrs):
                nodes.append((tag, dict(attrs)))
        view.load_html.assert_called_once()
        body, base = view.load_html.call_args.args
        self.assertEqual(base, 'about:blank')
        parser = Document()
        parser.feed(body)
        parser.close()
        self.assertEqual(nodes, [
            ('meta', {'charset': 'utf-8'}),
            ('meta', {'http-equiv': 'Content-Security-Policy',
                      'content': "default-src 'none'; base-uri 'none'; form-action 'none'"}),
            ('meta', {'name': 'referrer', 'content': 'no-referrer'}),
            ('meta', {'http-equiv': 'refresh', 'content': '0;url=' + target}),
        ])
        view.load_uri.assert_not_called()
        view.load_request.assert_not_called()
        for call in view.evaluate_javascript.call_args_list:
            self.assertEqual(call.args[:4], (PAINT_BOOLEAN_SCRIPT, -1, PAINT_WORLD, 'ynx-local-presentation'))

    def test_recovered_empty_slot_tracks_request_without_exposing_query(self):
        for route in ('tor', 'nym', 'chain'):
            with self.subTest(route=route):
                b, t, prior, created = self.session(route, existing=False)
                t.home, t.failed, t.lost_route = False, True, True
                t.pending_method, t.pending_url = 'GET', self.url
                b._reconnected_tab(t)
                self.assertEqual(t.title, '连接已恢复')
                b.retry(t)
                candidate, = created
                self.assert_private_get(candidate, self.url)
                self.assertEqual(t.title, '正在打开网页…')
                t.label.set_text.assert_called_with(t.title)
                t.label.set_tooltip_text.assert_called_with(t.title)
                self.assertFalse(t.url or t.committed)
                b._load_changed(candidate, 2, t)
                b._policy(candidate, policy(self.url), 1, t)
                candidate.get_uri.return_value = self.url
                b._policy(candidate, policy(self.url), 3, t)
                b._load_changed(candidate, 2, t)
                candidate.get_title.return_value = ''
                self.assertEqual(t.title, '正在打开网页…')
                b._present_private(t, candidate, t.opening, t.opening.presentation, confirmed=True)
                self.assertEqual(t.title, 'example.org')
                t.label.set_tooltip_text.assert_called_with('example.org')
                candidate.get_title.return_value = 'A real title'
                b._title(t)
                self.assertEqual(t.title, 'A real title')

    def test_empty_slot_pause_error_and_retained_page_have_distinct_captions(self):
        b, t, _, created = self.session(existing=False)
        b._load(t, self.url)
        b.reload_stop()
        self.assertTrue(t.home)
        self.assertEqual(t.title, '新标签页')
        t.label.set_text.assert_called_with(t.title)
        b._load(t, self.url)
        b._error(t, '网站没有响应')
        self.assertEqual(t.title, '暂时无法打开')
        t.label.set_text.assert_called_with(t.title)
        b.retry(t)
        self.assertEqual(t.title, '正在打开网页…')
        self.assertEqual(len(created), 3)
        b, t, prior, _ = self.session(existing=True)
        t.title = 'Previous article'
        b._load(t, self.url)
        self.assertEqual(t.title, 'Previous article')
        b.reload_stop()
        self.assertIs(t.view, prior)
        self.assertEqual(t.title, 'Previous article')

    def test_private_load_preserves_one_literal_destination(self):
        target = self.url + '&amp;x="<img/src=https://bad.invalid>"#tail'
        for route in ('tor', 'nym', 'chain'):
            for existing in (True, False):
                with self.subTest(route=route, existing=existing):
                    b, t, prior, created = self.session(route, existing=existing)
                    b._load(t, target)
                    view, = created
                    self.assert_private_get(view, target)
                    view.evaluate_javascript.assert_not_called()
                    if existing:
                        calls = view.method_calls
                        restored = next(i for i, c in enumerate(calls) if c[0] == 'restore_session_state')
                        loaded = next(i for i, c in enumerate(calls) if c[0] == 'load_html')
                        self.assertLess(restored, loaded)
                        prior.destroy.assert_not_called()
                    else:
                        view.restore_session_state.assert_not_called()
        self.assertTrue(same_private_target('https://example.org/', 'https://example.org:443'))
        self.assertFalse(same_private_target(self.url + '&x', self.url))
        self.assertFalse(same_private_target(self.url.replace('https', 'http'), self.url))

    def test_invalid_target_or_unrestorable_history_sends_no_request(self):
        for target in ('javascript:alert(1)', 'file:///tmp/untrusted',
                       'https://user:pass@host/', 'https://host/\n'):
            b, t, prior, created = self.session()
            with self.assertRaises(ValueError):
                b._open_private(t, target)
            self.assertEqual(created, [])
            prior.destroy.assert_not_called()
        for failure in ('missing_state', 'mismatched_item', 'route_lost'):
            with self.subTest(failure=failure):
                b, t, prior, created = self.session()
                if failure == 'missing_state':
                    prior.get_session_state.return_value = None
                else:
                    original = b._view
                    def create(slot):
                        view = original(slot)
                        if failure == 'mismatched_item':
                            view.get_back_forward_list().get_current_item().get_uri.return_value = 'https://wrong.example/'
                        else:
                            b._ready.return_value = False
                        return view
                    b._view = create
                with self.assertRaises(ValueError):
                    b._open_private(t, self.url)
                if failure == 'route_lost':
                    self.assertIsNone(t.view)
                    self.assertIsNone(b.context)
                    prior.destroy.assert_called_once_with()
                else:
                    self.assertIs(t.view, prior)
                    prior.destroy.assert_not_called()
                for view in created:
                    view.load_uri.assert_not_called()
                    view.load_html.assert_not_called()
                    view.destroy.assert_called_once_with()

    def test_cold_renderer_has_no_get_until_local_commit(self):
        for route in ('tor', 'nym', 'chain'):
            with self.subTest(route=route), patch('ui.browser.time.monotonic', return_value=100) as clock:
                b, t, prior, created = self.session(route, existing=False)
                b._load(t, self.url)
                view, = created
                opening = t.opening
                self.assertEqual(opening.expires, 0)
                self.assertFalse(opening.timed_out(116))
                clock.return_value = 121
                b._load_changed(view, 2, t)
                self.assertEqual(opening.expires, 136)
                clock.return_value = 131
                b._load_changed(view, 2, t)
                self.assertEqual(opening.expires, 136)
                req = policy(self.url)
                b._policy(view, req, 1, t)
                req.use.assert_called_once()
                self.assertTrue(opening.admitted)
                self.assertFalse(opening.timed_out(200))
                self.assert_private_get(view, self.url)

    def test_unprepared_and_expired_local_documents_cannot_start_network(self):
        for event in ('early', 'late', 'stopped'):
            with self.subTest(event=event), patch('ui.browser.time.monotonic', return_value=100) as clock:
                b, t, prior, created = self.session()
                b._load(t, self.url)
                view, = created
                opening = t.opening
                self.assertTrue(opening.timed_out(145))
                if event == 'stopped':
                    b.reload_stop()
                if event != 'early':
                    clock.return_value = 145 if event == 'late' else 109
                    b._load_changed(view, 2, t)
                request = policy(self.url)
                b._policy(view, request, 1, t)
                request.ignore.assert_called_once()
                request.use.assert_not_called()
                self.assertFalse(opening.admitted)
                self.assertEqual(opening.expires, 0)
                self.assertIs(t.view, prior)

    def test_success_keeps_prior_until_real_response(self):
        for route in ('tor', 'nym', 'chain'):
            b, t, prior, created = self.session(route)
            b._load(t, self.url)
            view, = created
            self.assert_private_get(view, self.url)
            view.restore_session_state.assert_called_once_with(prior.get_session_state.return_value)
            for event in (1, 2, 3):
                b._load_changed(view, event, t)
            self.assertEqual(t.url, 'https://prior.example/')
            self.assertEqual(t.pending_url, self.url)
            prior.destroy.assert_not_called()
            nav = policy(self.url)
            b._policy(view, nav, 1, t)
            nav.use.assert_called_once_with()
            t.opening.expires = 0  # Local deadline no longer governs admitted TLS.
            target = 'https://example.org/final'
            redirected = policy(target, redirect=True)
            b._policy(view, redirected, 1, t)
            redirected.use.assert_called_once_with()
            view.get_uri.return_value = target
            response = policy(target)
            b._policy(view, response, 3, t)
            response.use.assert_called_once_with()
            b._load_changed(view, 2, t)
            # COMMITTED alone no longer replaces the prior web view.
            prior.destroy.assert_not_called()
            self.assertTrue(t.opening.presentation.committed)
            stage = t.opening.presentation.stage
            b._present_private(t, view, t.opening, t.opening.presentation, confirmed=True)
            prior.destroy.assert_called_once_with()
            self.assertIsNone(t.opening)
            self.assertTrue(t.committed)
            self.assertEqual((t.url, t.committed_status), (target, 200))
            t.stack.child_set_property.assert_any_call(stage, 'name', 'web')
            t.stack.set_visible_child_name.assert_any_call('web')
            stage.destroy.assert_not_called()
            self.assertIsNone(b.store)

    def test_recovery_download_returns_to_empty_slot_not_old_route_caption(self):
        b, t, _, created = self.session('tor', existing=False)
        t.home, t.failed, t.lost_route = False, True, True
        t.pending_method, t.pending_url = 'GET', self.url
        b._reconnected_tab(t)
        b.retry(t)
        view, = created
        b._load_changed(view, 2, t)
        b._policy(view, policy(self.url), 1, t)
        response = policy(self.url, download=True)
        b._policy(view, response, 3, t)
        response.download.assert_called_once_with()
        self.assertTrue(t.home)
        self.assertFalse(t.url or t.committed or t.pending_url)
        self.assertEqual(t.title, '新标签页')
        t.label.set_tooltip_text.assert_called_with(t.title)

    def test_committed_host_replaces_previous_title_before_saving(self):
        b, t, view, _ = self.session('standard', existing=True)
        t.title = 'Title from an unrelated site'
        view.get_uri.return_value = self.url
        view.get_title.return_value = None
        t.response_url, t.response_method = self.url, 'GET'
        saved = []
        b._persist = lambda: saved.append((t.url, t.title))
        b._commit_document(view, t)
        self.assertEqual(saved, [(self.url, 'example.org')])
        b._title(t)
        self.assertTrue(t.awaiting_title)
        self.assertEqual(t.title, 'example.org')
        t.label.set_tooltip_text.assert_called_with('example.org')

    def test_back_forward_during_handoff_cancels_without_replay(self):
        for action in ('go_back', 'go_forward'):
            with self.subTest(action=action):
                b, t, prior, created = self.session()
                b._load(t, self.url)
                candidate, = created
                getattr(b, action)()
                self.assertIs(t.view, prior)
                self.assertIsNone(t.opening)
                candidate.stop_loading.assert_called_once_with()
                candidate.destroy.assert_called_once_with()
                prior.go_back.assert_not_called()
                prior.go_forward.assert_not_called()
                prior.load_uri.assert_not_called()
                prior.reload.assert_not_called()
                self.assert_private_get(candidate, self.url)

    def test_back_forward_after_presenting_uses_native_history_only(self):
        b, t, prior, created = self.session()
        b._load(t, self.url)
        candidate, = created
        b._load_changed(candidate, 2, t)
        b._policy(candidate, policy(self.url), 1, t)
        candidate.get_uri.return_value = self.url
        b._policy(candidate, policy(self.url), 3, t)
        b._load_changed(candidate, 2, t)
        b._present_private(t, candidate, t.opening, t.opening.presentation, confirmed=True)
        candidate.can_go_back.return_value = True
        candidate.can_go_forward.return_value = True
        b.go_back()
        b.go_forward()
        candidate.go_back.assert_called_once_with()
        candidate.go_forward.assert_called_once_with()
        self.assert_private_get(candidate, self.url)
        candidate.reload.assert_not_called()
        prior.load_uri.assert_not_called()

    def test_restored_post_history_still_requires_confirmation(self):
        b, t, prior, created = self.session()
        b._load(t, self.url)
        candidate, = created
        b._load_changed(candidate, 2, t)
        b._policy(candidate, policy(self.url), 1, t)
        candidate.get_uri.return_value = self.url
        b._policy(candidate, policy(self.url), 3, t)
        b._load_changed(candidate, 2, t)
        b._present_private(t, candidate, t.opening, t.opening.presentation, confirmed=True)
        b.window = Mock()
        b.Gtk.ResponseType = NS(OK=1, CANCEL=2)
        b.Gtk.MessageDialog.return_value.run.return_value = 2
        replay = policy('https://prior.example/', method='POST')
        replay.get_navigation_action().get_navigation_type = lambda: b.W.NavigationType.BACK_FORWARD
        b._policy(candidate, replay, 1, t)
        b.Gtk.MessageDialog.assert_called_once()
        replay.ignore.assert_called_once_with()
        replay.use.assert_not_called()
        self.assert_private_get(candidate, self.url)
        prior.load_uri.assert_not_called()

    def test_real_search_keeps_route_and_ordinary_path(self):
        for route in ('standard', 'tor', 'nym'):
            b, t, _, created = self.session(route, existing=False)
            kind, target = b.search.resolve('ice & snow')
            self.assertEqual(kind, 'url')
            b._load(t, target)
            view, = created
            if route == 'standard':
                view.load_uri.assert_called_once_with(target)
                view.load_html.assert_not_called()
            else:
                self.assert_private_get(view, target)
            view.restore_session_state.assert_not_called()

    def test_rejects_route_loss_mismatch_referrer_duplicate_and_write(self):
        for case in ('lost', 'mismatch', 'referrer', 'duplicate', 'expired', 'write', 'loopback', 'redirect_to_local'):
            b, t, prior, created = self.session()
            b._load(t, self.url)
            view, = created
            b._load_changed(view, 2, t)
            if case == 'lost':
                b._ready.return_value = False
            if case in ('duplicate', 'redirect_to_local'):
                b._policy(view, policy(self.url), 1, t)
            if case == 'expired':
                t.opening.expires = 0
            action = policy('http://127.0.0.1/' if case in ('loopback', 'redirect_to_local')
                            else self.url + ('x' if case == 'mismatch' else ''),
                            method='POST' if case == 'write' else 'GET', redirect=case == 'redirect_to_local',
                            referer='https://prior.example/' if case == 'referrer' else None)
            b._policy(view, action, 1, t)
            action.ignore.assert_called_once_with()
            action.use.assert_not_called()
            self.assertIsNone(t.opening)
            view.destroy.assert_called_once_with()
            if case == 'lost':
                view.terminate_web_process.assert_called_once_with()
                prior.terminate_web_process.assert_called_once_with()
                self.assertIsNone(t.view)
                self.assertIsNone(b.context)
            else:
                self.assertIs(t.view, prior)
                prior.destroy.assert_not_called()

    def test_stop_between_loads_and_stale_callbacks(self):
        b, t, prior, created = self.session()
        b._load(t, self.url)
        view, = created
        b._load_changed(view, 3, t)
        b.reload_stop()
        self.assertIs(t.view, prior)
        self.assertTrue(t.stopped)
        self.assertEqual(t.pending_url, '')
        view.stop_loading.assert_called_once_with()
        view.destroy.assert_called_once_with()
        prior.reload.assert_not_called()
        b._load(t, self.url + 'x')
        stale = policy(self.url)
        b._policy(view, stale, 1, t)
        stale.ignore.assert_called_once_with()
        self.assertIs(t.view, created[1])
        self.assertFalse(t.opening.admitted)

    def test_download_tls_failure_and_connection_failure_restore_prior_without_replay(self):
        for kind in ('download', 'tls', 'handshake'):
            b, t, prior, created = self.session()
            b._load(t, self.url)
            view, = created
            b._load_changed(view, 2, t)
            b._policy(view, policy(self.url), 1, t)
            if kind == 'download':
                response = policy(self.url, download=True)
                b._policy(view, response, 3, t)
                response.download.assert_called_once_with()
                view.stop_loading.assert_not_called()
                self.assertFalse(t.failed)
            elif kind == 'tls':
                b._tls_failed(view, self.url, None, 1, t)
                self.assertEqual(t.pending_method, '')
                t.retry_button.set_sensitive.assert_called_with(False)
                self.assertTrue(t.failed)
            else:
                b._load_failed(view, 1, self.url, NS(matches=lambda *_: False, message='test'), t)
                self.assertTrue(t.failed)
            self.assertIs(t.view, prior)
            self.assertIsNone(t.opening)
            self.assertEqual(len(created), 1)
            prior.destroy.assert_not_called()
            prior.load_uri.assert_not_called()
            prior.reload.assert_not_called()


if __name__ == '__main__':
    main()
