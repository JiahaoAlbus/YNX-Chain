"""Offline UI and Search controller checks only. No guest or network."""
from html.parser import HTMLParser
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace as NS
from unittest import TestCase, main
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from ui.browser import Browser, Tab, private_navigation_html, same_private_target
from search.engines import Search


class Markup(HTMLParser):
    def __init__(self, source):
        super().__init__()
        self.tags = []
        self.feed(source)
        self.close()

    def handle_starttag(self, tag, attrs):
        self.tags.append((tag, dict(attrs)))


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
                  loading_label=Mock(), retry_button=Mock(), error_label=Mock(), request_methods={})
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

    def test_markup_preserves_one_literal_destination(self):
        url = self.url + '&amp;x="<img/src=https://bad.invalid>"#tail'
        for prior, delay in ((True, 2), (False, 0)):
            tags = Markup(private_navigation_html(url, prior)).tags
            self.assertEqual([t for t, _ in tags], ['meta'] * 4)
            self.assertIn("default-src 'none'", tags[1][1]['content'])
            self.assertIn("form-action 'none'", tags[1][1]['content'])
            self.assertEqual(tags[2][1], {'name': 'referrer', 'content': 'no-referrer'})
            self.assertEqual(tags[3][1], {'http-equiv': 'refresh', 'content': f'{delay};url={url}'})
        for url in ('javascript:alert(1)', 'file:///tmp/untrusted', 'https://user:pass@host/', 'https://host/\n'):
            with self.assertRaises(ValueError):
                private_navigation_html(url, False)
        self.assertTrue(same_private_target('https://example.org/', 'https://example.org:443'))
        self.assertFalse(same_private_target(self.url + '&x', self.url))
        self.assertFalse(same_private_target(self.url.replace('https', 'http'), self.url))

    def test_success_keeps_prior_until_real_response_and_never_calls_load_uri(self):
        for route in ('tor', 'nym'):
            b, t, prior, created = self.session(route)
            b._load(t, self.url)
            view, = created
            view.load_html.assert_called_once_with(private_navigation_html(self.url, True), None)
            view.restore_session_state.assert_called_once_with(prior.get_session_state.return_value)
            view.load_uri.assert_not_called()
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
            b._present_private(t, view, t.opening, t.opening.presentation, confirmed=True)
            prior.destroy.assert_called_once_with()
            self.assertIsNone(t.opening)
            self.assertTrue(t.committed)
            self.assertEqual((t.url, t.committed_status), (target, 200))
            t.stack.add_named.assert_any_call(view, 'web')
            self.assertIsNone(b.store)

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
                view.load_uri.assert_not_called()
                view.load_html.assert_called_once_with(private_navigation_html(target, False), None)
                view.restore_session_state.assert_not_called()

    def test_rejects_route_loss_mismatch_referrer_duplicate_and_write(self):
        for case in ('lost', 'mismatch', 'referrer', 'duplicate', 'expired', 'write', 'loopback', 'redirect_to_local'):
            b, t, prior, created = self.session()
            b._load(t, self.url)
            view, = created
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
