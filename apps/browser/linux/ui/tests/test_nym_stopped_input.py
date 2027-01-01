"""Nym first-load Stop keeps only an editable, window-local address.

Actual UI methods with the existing GTK/WebKit stand-ins; no GUI or network.
"""
from types import SimpleNamespace
from unittest import TestCase, main
from unittest.mock import Mock

import test_private_navigation as fixture

Browser = fixture.Browser
Tab = fixture.Tab


class NymStoppedInputTests(TestCase):
    target = 'https://example.org/owned?q=private#fragment'

    def browser(self, route='nym', existing=False):
        owner = fixture.NavigationTests()
        self.addCleanup(owner.doCleanups)
        return owner.session(route=route, existing=existing)

    def start(self, route='nym', existing=False):
        browser, tab, prior, created = self.browser(route, existing)
        browser._load(tab, self.target)
        tab.draft, tab.editing = 'old visible input', False
        return browser, tab, prior, created

    def render_address(self, browser):
        browser.address = Mock()
        browser.address.get_text.return_value = ''
        browser.back, browser.forward, browser.reload = Mock(), Mock(), Mock()
        browser.engine = Mock()
        browser._sync_route_line = Mock()
        browser._sync_home_light = Mock()
        browser._sync_status = Mock()
        browser._set_engine_caption = Mock()
        browser._navigation_image = Mock()
        Browser._sync(browser)
        return browser.address

    def test_first_stop_keeps_exact_get_visible_without_creating_retry_authority(self):
        browser, tab, _, created = self.start()
        browser.reload_stop(stop_only=True)
        self.assertTrue(tab.home and tab.stopped)
        self.assertIsNone(tab.view)
        self.assertTrue(tab.editing, 'Stop hid the only entered destination')
        self.assertEqual(tab.draft, self.target)
        self.assertTrue(tab.stopped_address_draft)
        self.assertEqual(tab.pending_url, '')
        self.assertFalse(tab.unsent_submission)
        self.assertEqual(len(created), 1)
        self.render_address(browser).set_text.assert_called_with(self.target)
        browser._load = Mock()
        browser.retry(tab)
        browser._load.assert_not_called()
        browser.address.get_text.return_value = tab.draft
        Browser._submit(browser, browser.address, tab)
        browser._load.assert_called_once_with(tab, self.target)
        self.assertFalse(tab.stopped_address_draft)

    def test_stop_after_main_response_before_paint_still_preserves_only_text(self):
        browser, tab, _, created = self.start()
        view, = created
        browser._load_changed(view, 2, tab)
        browser._policy(view, fixture.policy(self.target), 1, tab)
        view.get_uri.return_value = self.target
        browser._policy(view, fixture.policy(self.target), 3, tab)
        browser._load_changed(view, 2, tab)
        self.assertTrue(tab.opening.presentation.committed)
        self.assertFalse(tab.committed)
        late_paint = view.evaluate_javascript.call_args.args[5]
        browser.reload_stop(stop_only=True)
        view.evaluate_javascript_finish.return_value.is_string.return_value = True
        view.evaluate_javascript_finish.return_value.to_string.return_value = '{"available":true,"painted":true}'
        late_paint(view, object())
        self.assertIsNone(tab.view)
        self.assertEqual(tab.draft, self.target)
        self.assertTrue(tab.editing and tab.stopped_address_draft)
        self.assertEqual(tab.pending_url, '')

    def test_reentrant_loss_during_stop_cannot_restore_the_target(self):
        browser, tab, _, created = self.start()
        view, = created
        view.stop_loading.side_effect = lambda: setattr(browser._ready, 'return_value', False)
        browser.reload_stop(stop_only=True)
        self.assertFalse(tab.stopped_address_draft)
        self.assertFalse(tab.editing)
        self.assertNotEqual(tab.draft, self.target)

    def test_newer_user_input_is_not_overwritten_by_stop(self):
        browser, tab, _, _ = self.start()
        tab.draft, tab.editing = '下一条尚未提交', True
        browser.reload_stop(stop_only=True)
        self.assertEqual(tab.draft, '下一条尚未提交')
        self.assertTrue(tab.editing)
        self.assertFalse(getattr(tab, 'stopped_address_draft', False))

    def test_unknown_method_old_document_and_other_routes_keep_original_behavior(self):
        for route, existing, method in [('nym', False, 'POST'), ('nym', False, ''),
                                        ('nym', True, 'GET'), ('tor', False, 'GET'),
                                        ('standard', False, 'GET')]:
            with self.subTest(route=route, existing=existing, method=method):
                browser, tab, _, _ = self.start(route, existing)
                tab.pending_method = method
                browser.reload_stop(stop_only=True)
                self.assertFalse(getattr(tab, 'stopped_address_draft', False))
                self.assertEqual(tab.draft, 'old visible input')

    def test_switching_tabs_and_opening_standard_window_never_copy_the_address(self):
        browser, tab, _, _ = self.start()
        browser.reload_stop(stop_only=True)
        other = Tab(None, Mock(), Mock(), request_methods={})
        browser.tabs.append(other)
        browser.current = lambda: other
        self.render_address(browser).set_text.assert_not_called()
        self.assertEqual(other.draft, '')
        self.assertEqual(tab.draft, self.target)
        browser.controller = SimpleNamespace(launch=Mock(), chain_available=False)
        combo = Mock()
        combo.get_active_id.return_value = 'standard'
        browser._mode_change(combo)
        browser.controller.launch.assert_called_once_with('standard')
        ordinary, new_tab, _, _ = self.browser('standard', False)
        self.assertEqual(new_tab.draft, '')
        ordinary._load = Mock()
        ordinary._load.assert_not_called()

    def test_close_drops_automatic_address_and_never_creates_closed_tab_record(self):
        browser, tab, _, _ = self.start()
        browser.reload_stop(stop_only=True)
        browser._tab_picker = Mock(return_value=False)
        browser._close_picker = Mock()
        browser.notebook = Mock()
        browser.destroying = True
        browser.close_tab(tab)
        self.assertEqual(tab.draft, '')
        self.assertFalse(tab.editing or tab.stopped_address_draft)
        self.assertEqual(browser.closed_tabs, [])
        self.assertNotIn(tab, browser.tabs)

    def test_window_close_clears_temporary_address_without_saving_private_tabs(self):
        browser, tab, _, _ = self.start()
        browser.reload_stop(stop_only=True)
        browser._close_picker = Mock()
        browser._cancel_paint_wait = Mock()
        browser.timer = None
        browser.Gtk.main_level.return_value = 0
        self.assertFalse(browser._close())
        self.assertEqual(tab.draft, '')
        self.assertFalse(tab.editing or tab.stopped_address_draft)
        self.assertIsNone(browser.context)
        self.assertEqual(browser.closed_tabs, [])

    def test_loss_clears_automatic_address_but_preserves_later_manual_edit(self):
        for edited in (False, True):
            with self.subTest(edited=edited):
                browser, tab, _, _ = self.start()
                browser.reload_stop(stop_only=True)
                if edited:
                    browser.syncing = False
                    Browser._draft_changed(browser, SimpleNamespace(get_text=lambda: 'new local draft'))
                browser._close_picker = Mock()
                browser._revoke()
                self.assertEqual(tab.draft, 'new local draft' if edited else '')
                self.assertFalse(tab.stopped_address_draft)
                self.assertEqual(tab.pending_url, '')
                self.assertTrue(tab.lost_route)
                browser._load = Mock()
                browser._reconnected_tab(tab)
                browser._load.assert_not_called()


if __name__ == '__main__':
    main()
