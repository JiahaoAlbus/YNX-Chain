"""Local result child tab ownership. Offline controller/WebKit stand-ins only."""
from types import SimpleNamespace as Obj
from unittest.mock import Mock
import json
import unittest
import test_browser as fixture

ui = fixture.ui


class LocalResultTabTests(unittest.TestCase):
    target = 'https://docs.python.org/3/library/sqlite3.html'

    def browser(self, mode):
        b = fixture.InteractionCompletionTests()._controller(private=mode != 'standard')
        b.route, b.context = mode, object()
        original = b.new_tab
        related_calls = []
        def new(related=None):
            tab = original()
            tab.view = Mock()
            tab.view.get_context.return_value = b.context
            tab.loading_label = fixture.Widget()
            tab.request_methods = {}
            related_calls.append(related)
            return tab
        b.new_tab = new
        b.Gdk = Obj(ModifierType=Obj(CONTROL_MASK=1, SHIFT_MASK=2, MOD1_MASK=4, SUPER_MASK=8, META_MASK=16),
                    keyval_name=lambda name: name)
        b._mount_private_presentation = Mock()
        b._start_private_wait = Mock()
        # GtkNotebook chooses an adjacent page when its active child is removed.
        def removed(index):
            b.selected = b.tabs[min(index, len(b.tabs) - 1)] if b.tabs else None
        b.notebook.remove_page = removed
        source = b.new_tab()
        source.internal, source.home = True, False
        source.view.get_uri.return_value = 'about:blank'
        source.draft = 'private query text'
        unrelated = b.new_tab()
        b.selected = source
        b.actions.clear()
        action = Obj(get_request=lambda: Obj(get_uri=lambda: self.target, get_http_method=lambda: 'GET'))
        return b, source, unrelated, action, related_calls

    def test_popup_preserves_source_and_uses_the_owned_route_context(self):
        for mode in ('standard', 'tor', 'nym'):
            with self.subTest(mode=mode):
                b, source, _, action, calls = self.browser(mode)
                context = b.context
                source_view = source.view
                result = b._create_popup(source_view, action, source)
                child = b.current()
                self.assertIs(result, child.view)
                self.assertIsNot(child, source)
                self.assertIs(calls[-1], source_view)
                self.assertIs(b.context, context)
                self.assertEqual(b.route, mode)
                self.assertTrue(source.internal)
                self.assertIs(source.view, source_view)
                self.assertEqual((child.pending_url, child.pending_method), (self.target, 'GET'))
                source_view.load_uri.assert_not_called()
                source_view.load_html.assert_not_called()
                source_view.stop_loading.assert_not_called()
                self.assertFalse(b.actions)
                if mode == 'standard':
                    self.assertIsNone(child.opening)
                else:
                    self.assertTrue(child.opening.admitted and child.opening.handoff_complete)

    def test_closing_child_returns_to_nonadjacent_results_but_not_for_background_close(self):
        for mode in ('standard', 'tor', 'nym'):
            with self.subTest(mode=mode):
                b, source, unrelated, action, _ = self.browser(mode)
                b._create_popup(source.view, action, source)
                child = b.current()
                self.assertTrue(b._key(None, Obj(keyval='w', state=1)))
                self.assertIs(b.current(), source)
                self.assertIsNone(child.local_result_parent)
                self.assertIn(unrelated, b.tabs)
                self.assertTrue(source.internal)
                self.assertEqual(source.draft, 'private query text')
                b._create_popup(source.view, action, source)
                child = b.current()
                b.selected = unrelated
                b.close_tab(child)
                self.assertIs(b.current(), unrelated)
                if mode != 'standard':
                    self.assertEqual(b.closed_tabs, [])

    def test_closed_source_has_normal_fallback_and_unknown_popup_gets_no_new_privilege(self):
        b, source, unrelated, action, _ = self.browser('tor')
        b._create_popup(source.view, action, source)
        child = b.current()
        b.close_tab(source)
        self.assertIsNone(child.local_result_parent)
        self.assertIs(b.current(), child)
        b.close_tab(child)
        self.assertIs(b.current(), unrelated)
        for reason in ('view', 'closed', 'opening', 'revoked', 'invalid'):
            with self.subTest(reason=reason):
                b, source, _, action, _ = self.browser('nym')
                view = source.view
                if reason == 'view': view = object()
                elif reason == 'closed': b.tabs.remove(source)
                elif reason == 'opening': source.opening = object()
                elif reason == 'revoked': b._available = lambda: False
                else:
                    b.search.allows = lambda _: False
                count = len(b.tabs)
                self.assertIsNone(b._create_popup(view, action, source))
                self.assertEqual(len(b.tabs), count)
                self.assertFalse(b.actions)

    def test_about_blank_alone_does_not_get_local_result_return_ownership(self):
        b, source, unrelated, action, _ = self.browser('nym')
        source.internal = False
        b._create_popup(source.view, action, source)
        child = b.current()
        self.assertIsNone(child.local_result_parent)
        b.close_tab(child)
        self.assertIs(b.current(), unrelated)  # existing ordinary popup behavior

    def test_popup_keeps_the_original_unknown_or_post_method_without_replaying(self):
        for method in ('POST', ''):
            with self.subTest(method=method):
                b, source, _, _, _ = self.browser('tor')
                action = Obj(get_request=lambda: Obj(get_uri=lambda: self.target, get_http_method=lambda: method))
                b._create_popup(source.view, action, source)
                child = b.current()
                self.assertEqual(child.pending_method, method)
                self.assertEqual(child.request_methods[self.target], method)
                self.assertFalse(b.actions)
                source.view.load_uri.assert_not_called()
                source.view.load_html.assert_not_called()

    def test_local_query_does_not_enter_normal_saved_tab_records(self):
        b, source, _, action, _ = self.browser('standard')
        b._create_popup(source.view, action, source)
        child = b.current()
        child.url, child.title = self.target, 'sqlite3 document'
        b.store = Obj(data={}, save=Mock())
        b.restoring = False
        ui.Browser._persist(b)
        self.assertNotIn(source.draft, json.dumps(b.store.data))
        self.assertEqual([row['url'] for row in b.store.data['tabs']], [self.target])


if __name__ == '__main__':
    unittest.main()
