"""Per-tab home preference. Offline only; no GI, request or real profile."""
from contextlib import nullcontext
from types import SimpleNamespace as Obj
from unittest.mock import Mock, patch
import unittest
import test_browser as fixture
ui = fixture.ui


class Choice:
    active = True
    def get_active(self): return self.active
    def set_active(self, value): self.active = value
    def set_visible(self, value): self.visible = value
    def set_sensitive(self, value): self.sensitive = value
    def set_label(self, value): self.label = value
    def handler_block(self, signal): return nullcontext()


class HomeLight(unittest.TestCase):
    mode = 'nym'
    def browser(self):
        b = ui.Browser.__new__(ui.Browser)
        b.route, b.private, b.context = self.mode, True, object()
        b.destroying = b.revoking = False
        tab = ui.Tab(None, None, None, draft='first draft', editing=True,
                     temporary_engine='google', home_field=Mock(), first_host=Mock())
        tab.home_light, tab.home_light_signal = Choice(), 1
        b.tabs, b.current = [tab], lambda: tab
        b._ready = lambda: True
        b._available = lambda: b.context is not None
        b.asset_rules = Obj(rule=None, working=True, prepare=Mock(), request=Mock())
        b._notice, b._load, b.new_tab = Mock(), Mock(), Mock()
        b.W, b.GLib, b.Gtk = Mock(), Mock(), Mock()
        b._button = Mock(return_value=Mock())
        return b, tab

    def test_same_tab_preserves_latest_input_and_temporary_engine_without_replay(self):
        b, tab = self.browser()
        b._choose_home_light(tab.home_light, tab)
        tab.draft = 'new input typed during compilation'
        b.asset_rules.rule, b.asset_rules.working = object(), False
        b._finish_home_light(tab)
        self.assertIs(tab.reduced, b.asset_rules.rule)
        self.assertEqual(tab.reduced_route, self.mode)
        self.assertEqual(tab.draft, 'new input typed during compilation')
        self.assertEqual(tab.temporary_engine, 'google')
        self.assertEqual(len(b.tabs), 1)
        b._choose_home_light(tab.home_light, tab)  # stale event cannot add a second bar
        tab.first_host.pack_start.assert_called_once()
        tab.home_field.set_text.assert_not_called()
        b.asset_rules.request.assert_not_called()
        b._load.assert_not_called()
        b.new_tab.assert_not_called()

    def test_pending_enter_neither_resolves_nor_constructs_a_normal_view(self):
        b, tab = self.browser()
        b.search = Obj(resolve=Mock(side_effect=AssertionError('resolved while pending')))
        b._choose_home_light(tab.home_light, tab)
        b.submit('typed while pending', tab)
        self.assertEqual(tab.draft, 'typed while pending')
        with self.assertRaises(RuntimeError): ui.Browser._view(b, tab)
        b.search.resolve.assert_not_called()
        b._load.assert_not_called()
        b.asset_rules.rule, b.asset_rules.working = object(), False
        b._finish_home_light(tab)
        b._load.assert_not_called()  # readiness is not another Enter

    def test_fail_cancel_expiry_or_changed_owners_never_apply(self):
        for reason in ('cancel', 'expiry', 'context', 'route', 'selected', 'closed', 'store', 'failed'):
            with self.subTest(reason=reason):
                b, tab = self.browser()
                with patch.object(ui.time, 'monotonic', return_value=100):
                    b._choose_home_light(tab.home_light, tab)
                if reason == 'cancel':
                    tab.home_light.active = False
                    b._choose_home_light(tab.home_light, tab)
                elif reason == 'context': b.context = object()
                elif reason == 'route': b.route = 'tor' if self.mode == 'nym' else 'nym'
                elif reason == 'selected': b.current = lambda: None
                elif reason == 'closed': b.tabs.clear()
                elif reason == 'store': b.asset_rules = Obj(rule=None, working=False)
                b.asset_rules.working = False
                b.asset_rules.rule = None if reason == 'failed' else object()
                with patch.object(ui.time, 'monotonic', return_value=106 if reason == 'expiry' else 101):
                    b._finish_home_light(tab)
                self.assertIsNone(tab.reduced)
                self.assertIsNone(tab.home_light_pending)
                self.assertEqual(tab.draft, 'first draft')
                self.assertEqual(tab.temporary_engine, 'google')
                b._load.assert_not_called()
                b.new_tab.assert_not_called()

    def test_failed_compile_during_enter_never_falls_back_to_full_request(self):
        b, tab = self.browser()
        b._choose_home_light(tab.home_light, tab)
        b.asset_rules.working = False
        b.search = Obj(resolve=Mock(side_effect=AssertionError('fallback')))
        b.submit('must not fall back', tab)
        b.search.resolve.assert_not_called()
        b._load.assert_not_called()
        self.assertEqual(tab.draft, 'must not fall back')

    def test_standard_chain_existing_document_and_lost_route_cannot_select(self):
        for reason in ('standard', 'chain', 'view', 'lost', 'notprivate'):
            with self.subTest(reason=reason):
                b, tab = self.browser()
                if reason in ('standard', 'chain'): b.route = reason
                elif reason == 'view': tab.view = object()
                elif reason == 'lost': tab.lost_route = True
                else: b.private = False
                b._choose_home_light(tab.home_light, tab)
                b.asset_rules.prepare.assert_not_called()
                b._load.assert_not_called()
                self.assertIsNone(tab.reduced)

    def test_home_choice_supersedes_an_older_menu_callback_without_extra_tab(self):
        b, tab = self.browser()
        b.asset_rules.request = lambda W, glib, complete: setattr(b, 'old_menu_callback', complete)
        b._new_reduced_tab()
        tab.home_light.active = True
        b._choose_home_light(tab.home_light, tab)
        b.asset_rules.rule, b.asset_rules.working = object(), False
        b.old_menu_callback(b.asset_rules.rule)
        b._finish_home_light(tab)
        self.assertIs(tab.reduced, b.asset_rules.rule)
        b.new_tab.assert_not_called()
        b._load.assert_not_called()


class TorHomeLight(HomeLight):
    mode = 'tor'


if __name__ == '__main__': unittest.main()
