"""Resource-limited re-open is an explicit, scoped GET. No hosts or GI."""
import importlib.util
import json
import os
from pathlib import Path
from types import SimpleNamespace as Obj
import tempfile
import unittest
from unittest.mock import Mock, patch

import test_browser

ui = test_browser.ui
spec = importlib.util.spec_from_file_location('ynx_test_reduced', Path(ui.__file__).with_name('reduced.py'))
assets = importlib.util.module_from_spec(spec)
spec.loader.exec_module(assets)
SITE = 'https://fixture.invalid/文?q=visible%20text'


class SlowDocument(unittest.TestCase):
    def setUp(self):
        self.p = p = Obj(method='GET', status=200, response_url=SITE, uri=SITE, committed=True, retired=False)
        self.v = view = Obj(get_uri=lambda: SITE, is_loading=lambda: True)
        self.tab = tab = Obj(view=view, committed=False, pending_url=SITE, pending_method='GET',
            opening=Obj(presentation=p, handoff_complete=True, followup_started=None),
            private_wait=None, reduced=None, transfers=ui.PageTransfers(0, 3, 1, committed_at=1),
            lost_route=False, stopped=False, failed=False, internal=False)
        self.b = b = ui.Browser.__new__(ui.Browser)
        b.context, b.private, b.route = object(), True, 'nym'
        b.revoking = b.destroying = False
        b.tabs, b.current = [tab], lambda: tab
        b.search = Obj(allows=lambda uri: uri == SITE)
        b.asset_rules = Obj(rule=object())
        b._available = lambda: True
        b.reload_stop, b.new_tab, b._load = Mock(), Mock(), Mock()
        self.row = tab.slow_action = Obj(view=view, target=SITE, transfers=tab.transfers,
                                         context=b.context, destroy=Mock())

    def test_only_current_unfinished_matching_get_after_wait(self):
        b, t = self.b, self.tab
        self.assertEqual(b._slow_document(t, 13), SITE)
        self.assertIsNone(b._slow_document(t, 12.99))
        for obj, key, bad in ((b, 'route', 'tor'), (b, 'private', False), (b, 'revoking', True),
                (b, 'current', lambda: None), (t, 'pending_method', 'POST'),
                (self.p, 'method', 'POST'), (self.p, 'method', ''),
                (self.p, 'status', 202), (self.p, 'status', 403), (self.p, 'status', 429),
                (self.p, 'response_url', SITE + '&mismatch'), (t, 'pending_url', SITE + '#changed'),
                (t.opening, 'followup_started', 2), (t, 'stopped', True), (t, 'failed', True),
                (t, 'lost_route', True), (t, 'reduced', object()), (t, 'private_wait', object()),
                (t.transfers, 'ended', 3), (t.transfers, 'terminal', True),
                (self.v, 'get_uri', lambda: SITE + '?'), (self.v, 'is_loading', lambda: False)):
            with self.subTest(key=key, value=bad), patch.object(obj, key, bad):
                self.assertIsNone(b._slow_document(t, 18))
                b._open_reduced(t, self.row)
        b.reload_stop.assert_not_called()
        b.new_tab.assert_not_called()

    def test_same_view_requires_a_safe_committed_get(self):
        b, t = self.b, self.tab
        t.opening, t.committed, t.pending_url, t.prior = None, True, '', None
        t.link_hint = object()
        t.url = t.committed_response_url = SITE
        t.safe_restore, t.committed_status = True, 200
        self.assertEqual(b._slow_document(t, 15), SITE)
        for key, val in [('safe_restore', False), ('committed_response_url', SITE + '#other'),
                         ('committed_status', 302), ('link_hint', None)]:
            with self.subTest(key=key), patch.object(t, key, val):
                self.assertIsNone(b._slow_document(t, 15))

    def test_stale_button_or_revoked_route_cannot_open_new_tab(self):
        b, t = self.b, self.tab
        for obj, key in [(b, 'context'), (t, 'view'), (t, 'transfers'), (t, 'slow_action')]:
            with patch.object(obj, key, object()):
                b._open_reduced(t, self.row)
        with patch.object(b, '_available', return_value=False):
            b._open_reduced(t, self.row)
        b.reload_stop.assert_not_called()
        def revoke(**_):
            t.stopped = True
            b.context = object()
        b.reload_stop.side_effect = revoke
        b._open_reduced(t, self.row)
        b._open_reduced(t, self.row)
        b.reload_stop.assert_called_once_with(stop_only=True)
        self.row.destroy.assert_called_once_with()
        b.new_tab.assert_not_called()
        b._load.assert_not_called()

    def test_restore_affects_only_this_tab_and_does_not_reload(self):
        b, t = self.b, self.tab
        t.reduced_bar = row = Mock()
        t.reduced = token = object()
        t.view, t.opening.previous = Mock(), Mock()
        b._notice = Mock()
        b._restore_assets(t, row)
        b._restore_assets(t, row)
        for view in (t.view, t.opening.previous):
            view.get_user_content_manager().remove_filter.assert_called_once_with(token)
            view.reload.assert_not_called()
            view.load_uri.assert_not_called()
        row.destroy.assert_called_once_with()
        self.assertIsNone(t.reduced)
        b._load.assert_not_called()


class EmptyNymTab(unittest.TestCase):
    def setUp(self):
        b = self.b = ui.Browser.__new__(ui.Browser)
        b.context, b.private, b.route = object(), True, 'nym'
        b.revoking = b.destroying = False
        b.tabs = [Obj(view=object())]
        b.current = lambda: b.tabs[-1]
        b.asset_rules = assets.AssetRules()
        b.asset_rules.prepare = Mock()
        b.asset_rules.working = True
        b.asset_rules._store = self.store = Mock()
        self.rule = self.store.save_finish.return_value
        self.rule.get_identifier.return_value = assets.NAME
        b._available = Mock(return_value=True)
        b._notice = Mock()
        b.W, b.Gtk, b.GLib = Mock(), Mock(), Mock()
        b._button = Mock(return_value=Mock())
        b.new_tab = Mock(side_effect=self.fresh)
        b.reload_stop, b._load, b._view = Mock(), Mock(), Mock()
        self.menu = []
        b._popup_menu = lambda sender, rows: self.menu.extend(rows)

    def fresh(self):
        blank = Obj(home=True, view=None, opening=None, reduced=None, first_host=Mock())
        self.b.tabs.append(blank)
        return blank

    def test_nym_menu_opens_one_empty_light_tab_without_request_or_replay(self):
        b = self.b
        b._menu(None)
        action, = (act for name, act in self.menu if '轻量标签' in name)
        action()
        action()
        b.new_tab.assert_not_called()
        b.asset_rules._saved(self.store, object())
        b.new_tab.assert_called_once_with()
        self.assertIs(b.current().reduced, self.rule)
        self.assertIsNotNone(b.current().reduced_bar)
        self.assertIsNone(b.current().view)
        b._restore_assets(b.current(), b.current().reduced_bar)
        self.assertIsNone(b.current().reduced)
        b.reload_stop.assert_not_called()
        b._load.assert_not_called()
        b._view.assert_not_called()

    def test_new_light_tab_never_crosses_tabs_sessions_or_route_loss(self):
        for mutated in ('route', 'private', 'context', 'revoking', 'destroying', 'tab', 'lost', 'failed', 'closed'):
            with self.subTest(mutated=mutated):
                case = EmptyNymTab()
                case.setUp()
                b = case.b
                b._new_reduced_tab()
                if mutated == 'tab':
                    case.fresh()
                elif mutated == 'closed':
                    b.asset_rules.close()
                elif mutated == 'lost':
                    b._available.return_value = False
                elif mutated == 'failed':
                    case.store.save_finish.side_effect = ValueError()
                else:
                    setattr(b, mutated, {'route': 'tor', 'private': False, 'context': object()}.get(mutated, True))
                b.asset_rules._saved(case.store, object())
                b.new_tab.assert_not_called()
                b._load.assert_not_called()
                if mutated == 'failed':
                    self.assertIn('未能', b._notice.call_args[0][0])

    def test_other_modes_do_not_offer_or_prepare_light_tabs(self):
        for mode in ('tor', 'standard', 'chain'):
            self.menu.clear()
            self.b.route = mode
            self.b._menu(None)
            self.assertFalse(any('轻量标签' in name for name, _ in self.menu))
            self.b._new_reduced_tab()
        self.b.asset_rules.prepare.assert_not_called()
        self.b.new_tab.assert_not_called()

    def test_late_completion_waits_for_another_explicit_request(self):
        b = self.b
        with patch.object(ui.time, 'monotonic', return_value=100):
            b._new_reduced_tab()
        with patch.object(ui.time, 'monotonic', return_value=106):
            b.asset_rules._saved(self.store, object())
        b.new_tab.assert_not_called()
        self.assertIn('菜单', b._notice.call_args[0][0])
        b._new_reduced_tab()
        b.new_tab.assert_called_once_with()
        b._load.assert_not_called()

    def test_warm_rule_has_no_extra_activation_or_filter_on_existing_tab(self):
        b = self.b
        b.asset_rules._saved(self.store, object())
        before = b.current()
        b._new_reduced_tab()
        self.assertIs(b.current().reduced, self.rule)
        self.assertFalse(hasattr(before, 'reduced'))
        b._load.assert_not_called()
        b.new_tab.assert_called_once_with()


class RuleScope(unittest.TestCase):
    def test_only_static_assets(self):
        rule, = json.loads(assets.RULES)
        self.assertEqual(rule['action'], {'type': 'block'})
        self.assertEqual(set(rule['trigger']['resource-type']), {'image', 'style-sheet', 'font', 'media'})

    def test_requires_private_directory_and_cleans_up_on_late_callback(self):
        api = Mock()
        store = api.UserContentFilterStore.new.return_value
        with tempfile.TemporaryDirectory() as raw:
            folder = Path(raw).resolve()
            with patch.dict(os.environ, XDG_RUNTIME_DIR=str(folder)):
                folder.chmod(0o755)
                assets.AssetRules().prepare(api, Mock())
                api.UserContentFilterStore.new.assert_not_called()
                folder.chmod(0o700)
                active = assets.AssetRules()
                active.prepare(api, Mock())
                active.prepare(api, Mock())
                store.save.assert_called_once()
                self.assertEqual(len(list(folder.iterdir())), 1)
                active.close()
                self.assertFalse(list(folder.iterdir()))
                active._saved(store, object())
                self.assertIsNone(active.rule)

    def test_mismatched_private_context_is_destroyed(self):
        api, rule = Mock(), Mock()
        rule.get_identifier.return_value = assets.NAME
        with self.assertRaises(RuntimeError):
            assets.new_reduced_view(api, object(), rule)
        api.WebView.return_value.destroy.assert_called_once_with()
        api.UserContentManager.new.return_value.add_filter.assert_called_once_with(rule)


if __name__ == '__main__':
    unittest.main()
