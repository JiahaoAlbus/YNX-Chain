"""Offline presentation controls. No GI, files, display or network required."""
import shutil
import subprocess
import unittest
from unittest.mock import Mock, patch

import test_browser as fixture

ui = fixture.ui


class LinkPreviewTests(unittest.TestCase):
    source = 'https://source.example/search'
    target = 'https://target.example/path?private=not-for-display'

    def setUp(self):
        self.b = b = fixture.ControlTests().browser()
        b.route, b.controller.ready, b.store = 'nym', lambda: True, None
        b.Gtk, b.GLib, b.W, b.search = Mock(), Mock(), Mock(), Mock()
        b.Gtk.Box.side_effect = lambda **_: Mock()
        b._tabs_changed, b._sync, b._notice, b._persist = Mock(), Mock(), Mock(), Mock()
        b._button = lambda name, action, *_: Mock(caption=name, action=action)
        b._load = Mock()
        self.v = view = Mock()
        view.is_loading.return_value = view.get_mapped.return_value = view.get_sensitive.return_value = True
        view.get_uri.return_value = self.target
        view.get_title.return_value = 'A title does not establish first paint'
        view.get_settings().get_property.return_value = True
        self.tab = ui.Tab(Mock(), Mock(), Mock(), view=view, url=self.source, committed=True, home=False,
                          request_methods={}, first_host=Mock(), error_label=Mock(), retry_button=Mock(),
                          pending_method='POST', response_method='POST', response_url=self.target)
        self.other = ui.Tab(Mock(), Mock(), Mock())
        b.tabs = [self.tab, self.other]
        self.selected = 0
        b.current = lambda: b.tabs[self.selected]

    def switch(self, index):
        self.selected = index
        self.v.get_mapped.return_value = not index
        self.b._switch(None, self.b.current().page, index)

    def commit(self, cover=True):
        if cover:
            self.tab.prior = ui.PreviousPage(self.v, 'source.example', surface=object())
        with patch.object(ui.time, 'monotonic', return_value=100.0):
            self.b._load_changed(self.v, self.b.W.LoadEvent.COMMITTED, self.tab)
        if cover:
            return self.tab.prior, self.b.GLib.timeout_add.call_args.args[1]

    def finish(self):
        self.v.is_loading.return_value = False
        self.b._load_changed(self.v, self.b.W.LoadEvent.FINISHED, self.tab)

    def reply(self, raw, callback=None):
        callback = callback or self.v.call_async_javascript_function.call_args.args[-2]
        self.v.call_async_javascript_function_finish.return_value.to_string.return_value = raw
        callback(self.v, object())

    def no_replay(self):
        self.b._load.assert_not_called()
        self.v.load_uri.assert_not_called()
        self.v.reload.assert_not_called()
        self.v.go_back.assert_not_called()

    def reveal_button(self, prior):
        return prior.banner.pack_start.call_args_list[1].args[0]

    def test_preview_reveal_from_a_hidden_tab_cannot_remove_its_cover(self):
        prior, _ = self.commit()
        reveal = self.reveal_button(prior)
        self.switch(1)
        reveal.action(reveal)
        self.assertIs(self.tab.prior, prior)
        self.assertIsNotNone(prior.cover)
        self.v.set_sensitive.assert_called_once_with(False)
        self.assertIsNone(self.other.prior)
        self.no_replay()

    def test_explicit_preview_reveal_returns_owned_keyboard_focus_to_the_page(self):
        prior, _ = self.commit()
        reveal = self.reveal_button(prior)
        self.b.window = Mock()
        self.b.window.get_focus.return_value = reveal
        reveal.action(reveal)
        self.assertIsNone(self.tab.prior)
        self.v.grab_focus.assert_called_once_with()
        self.v.set_sensitive.assert_called_with(True)
        self.no_replay()

    def test_automatic_preview_release_never_takes_keyboard_focus(self):
        prior, _ = self.commit()
        self.b.window = Mock()
        self.b.window.get_focus.return_value = self.reveal_button(prior)
        self.b._reveal_link(self.tab, prior, before_paint=True)
        self.assertIsNone(self.tab.prior)
        self.v.grab_focus.assert_not_called()
        self.no_replay()

    def test_preview_reveal_does_not_take_focus_from_the_address_or_new_document(self):
        prior, _ = self.commit()
        reveal = self.reveal_button(prior)
        self.b.window = Mock()
        self.b.window.get_focus.return_value = object()  # e.g. the address editor
        reveal.action(reveal)
        self.v.grab_focus.assert_not_called()
        # The old event also cannot remove a new navigation's different cover.
        replacement = ui.PreviousPage(self.v, 'next.example', surface=object())
        self.tab.prior = replacement
        reveal.action(reveal)
        self.assertIs(self.tab.prior, replacement)
        self.v.grab_focus.assert_not_called()
        self.no_replay()

    def test_switch_and_hidden_commit_keep_only_the_source_tabs_cover(self):
        prior, observe = self.commit()
        stale = self.v.call_async_javascript_function.call_args.args[-2]
        self.switch(1)
        self.reply('layout-ready', stale)
        self.assertIs(self.tab.prior, prior)
        self.assertIsNone(self.other.prior)
        self.v.get_uri.return_value = 'https://landing.example/'
        self.b._load_changed(self.v, self.b.W.LoadEvent.STARTED, self.tab)
        self.b._load_changed(self.v, self.b.W.LoadEvent.COMMITTED, self.tab)
        self.assertEqual(self.tab.url, 'https://landing.example/')
        self.assertEqual(prior.origin, 'source.example')
        self.assertEqual(self.tab.page.add_overlay.call_count, 2)
        self.other.page.add_overlay.assert_not_called()
        with patch.object(ui.time, 'monotonic', return_value=107):
            self.assertTrue(observe())
            self.v.call_async_javascript_function.assert_called_once()
            self.switch(0)
            self.assertTrue(observe())
        self.assertEqual(self.v.call_async_javascript_function.call_count, 2)
        self.v.set_sensitive.assert_called_once_with(False)
        self.reply('{"available":true,"painted":true}')
        self.assertIsNone(self.tab.prior)
        self.assertIsNone(prior.surface)
        self.v.set_sensitive.assert_called_with(True)
        self.no_replay()

    def test_unpainted_css_limit_releases_pixels_and_keeps_stop_at_310_seconds(self):
        prior, observe = self.commit()
        self.reply('pending-layout')
        with patch.object(ui.time, 'monotonic', return_value=139.99):
            self.assertTrue(observe())
        stale = self.v.call_async_javascript_function.call_args.args[-2]
        self.assertIs(self.tab.prior, prior)
        with patch.object(ui.time, 'monotonic', return_value=140):
            self.assertFalse(observe())
        self.assertIsNone(self.tab.prior)
        self.assertIsNone(prior.surface)
        self.assertIsNone(prior.cover)
        self.assertIsNone(prior.banner)
        self.v.set_sensitive.assert_called_with(True)
        hint = self.tab.link_hint
        self.tab.first_host.pack_start.assert_called_once_with(hint.row, False, False, 0)
        self.assertIn('40 秒', hint.label.set_text.call_args.args[0])
        self.reply('layout-ready', stale)
        self.b._update_link_hint(self.tab, 410)
        text = hint.label.set_text.call_args.args[0]
        self.assertIn('310 秒', text)
        self.assertNotIn('private', text)
        self.assertNotIn('example', text)
        self.v.evaluate_javascript.assert_called_once()
        self.assertEqual(self.v.evaluate_javascript.call_args.args[:3],
                         (ui.PAINT_BOOLEAN_SCRIPT, -1, ui.PAINT_WORLD))
        stop = hint.row.pack_start.call_args_list[2].args[0]
        self.assertEqual(stop.caption, '停止')
        with patch.object(ui.time, 'monotonic', return_value=410):
            stop.action()
        self.assertTrue(self.tab.stopped)
        self.assertIs(self.tab.link_hint, hint)
        self.assertEqual(hint.ended, 410)
        self.assertIn('已停止', hint.label.set_text.call_args.args[0])
        hint.spinner.stop.assert_called()
        hint.stop.set_visible.assert_called_with(False)
        hint.home.set_visible.assert_called_with(True)
        # is_loading can remain true after stop_loading. Neither a delayed
        # click nor a stale paint result can resubmit a POST or lose Home.
        self.b.reload_stop()
        stop.action()
        self.assertIs(self.tab.link_hint, hint)
        self.v.stop_loading.assert_called_once()
        self.b._focus_address = Mock()
        hint.home.action()
        self.assertTrue(self.tab.home)
        self.assertIsNone(self.tab.link_hint)
        hint.row.destroy.assert_called_once()
        self.no_replay()

    def test_hidden_no_snapshot_wait_only_binds_its_own_current_view(self):
        self.switch(1)
        self.commit(cover=False)
        self.b._update_link_hint(self.tab, 104)
        self.tab.first_host.pack_start.assert_not_called()
        self.switch(0)
        self.b._update_link_hint(self.tab, 105)
        hint = self.tab.link_hint
        self.assertIsNotNone(hint.row)
        stop = hint.row.pack_start.call_args_list[2].args[0]
        stale = self.v.evaluate_javascript.call_args.args[-2]
        self.switch(1)
        stop.action()
        self.switch(0)
        self.commit(cover=False)
        self.b._update_link_hint(self.tab, 107)
        replacement = self.tab.link_hint
        self.assertIsNot(replacement, hint)
        result = self.v.evaluate_javascript_finish.return_value
        result.is_string.return_value = True
        result.to_string.return_value = '{"available":true,"painted":true}'
        stop.action()
        stale(self.v, object())
        self.assertIs(self.tab.link_hint, replacement)
        self.v.evaluate_javascript.call_args.args[-2](self.v, object())
        self.assertIsNone(self.tab.link_hint)
        self.v.stop_loading.assert_not_called()
        self.no_replay()

    def test_late_stop_does_not_reload_finished_post_and_dismiss_only_hides(self):
        self.commit(cover=False)
        self.b._update_link_hint(self.tab, 101)
        buttons = self.tab.link_hint.row.pack_start.call_args_list
        stop, dismiss = [item.args[0] for item in buttons[2:]]
        # Loading ends between the UI's stop guard and the command handler.
        self.v.is_loading.side_effect = [True, False]
        stop.action()
        self.v.is_loading.side_effect = None
        dismiss.action()
        self.assertIsNone(self.tab.link_hint)
        self.b._update_link_hint(self.tab, 150)
        self.assertIsNone(self.tab.link_hint)
        self.v.stop_loading.assert_not_called()
        self.no_replay()

    def interrupted(self, *, get=True):
        self.v.get_context.return_value = self.b.context
        self.tab.response_method = 'GET' if get else 'POST'
        self.tab.navigation_ticket = self.tab.started_ticket = object()
        prior, _ = self.commit()
        self.tab.transfers = ui.PageTransfers(began=90, total=2, ended=1, errors=1, main_known=True,
            main_headers=True, main_failed=True, main_ended=True, main_interrupted=True,
            main_error='GIO 44', committed_at=100)
        return prior

    def test_interrupted_main_with_stalled_style_ends_wait_without_replaying(self):
        for mode in ('nym', 'tor'):
            for get in (False, True):
                with self.subTest(mode=mode, get=get):
                    self.setUp()
                    self.b.route = mode
                    prior = self.interrupted(get=get)
                    self.tab.request_methods[self.target] = 'POST' if get else 'GET'
                    self.tab.editing, self.tab.draft = True, 'preserve draft'
                    transfers = self.tab.transfers
                    self.assertTrue(self.b._end_interrupted_preview(self.tab))
                    self.assertTrue(transfers.terminal and self.tab.failed and self.tab.first_retry)
                    self.assertFalse(self.tab.safe_restore)
                    self.assertIsNone(self.tab.transfers)
                    self.assertIsNone(prior.surface)
                    self.assertEqual(self.tab.draft, 'preserve draft')
                    self.assertEqual(self.tab.pending_method, 'GET' if get else '')
                    self.tab.retry_button.set_visible.assert_called_with(get)
                    self.assertNotIn('GIO 44', ui.friendly_error(self.tab.message))
                    self.assertNotIn('private=', self.tab.message)
                    self.v.stop_loading.assert_called_once_with()
                    self.no_replay()
                    self.finish()
                    self.assertTrue(self.tab.failed)

    def test_interruption_does_not_close_unrelated_or_already_visible_content(self):
        for cause in ('asset', 'cancel', 'partial', 'unobserved', 'stopped', 'failed', 'switch', 'replacement',
                      'moved', 'shown', 'changedContext', 'standard', 'routeLost', 'superseded'):
            with self.subTest(cause=cause):
                self.setUp()
                prior = self.interrupted()
                tab = self.tab
                if cause == 'asset':
                    tab.transfers.main_failed = False
                elif cause == 'cancel':
                    tab.transfers.main_interrupted = False
                elif cause == 'partial':
                    tab.transfers.main_ended = False
                elif cause == 'unobserved':
                    tab.transfers.committed_at = None
                elif cause == 'stopped':
                    tab.stopped = True
                elif cause == 'failed':
                    tab.failed = True
                elif cause == 'switch':
                    tab.navigation_ticket = object()
                elif cause == 'replacement':
                    self.b._observe_page_load(self.v, self.b.W.LoadEvent.STARTED, tab)
                elif cause == 'moved':
                    self.v.get_uri.return_value = self.source
                elif cause == 'shown':
                    self.b._release_prior(tab)
                elif cause == 'changedContext':
                    self.v.get_context.return_value = object()
                elif cause == 'standard':
                    self.b.route, self.b.private = 'standard', False
                elif cause == 'routeLost':
                    self.b.controller.ready = lambda: False
                else:
                    prior.view = Mock()
                self.assertFalse(self.b._end_interrupted_preview(tab))
                self.v.stop_loading.assert_not_called()
                self.no_replay()

    def test_return_home_discards_abandoned_request_without_losing_draft(self):
        for mode in ('nym', 'tor', 'standard'):
            with self.subTest(mode=mode):
                self.setUp()
                self.b.route, self.b.private = mode, mode != 'standard'
                tab = self.tab
                tab.committed, tab.view, tab.url = False, None, ''
                tab.pending_url, tab.pending_method = self.target, 'GET'
                tab.draft, tab.editing = '未发送的草稿', True
                self.b._error(tab, '响应已中断')
                self.b.notice_tab, self.b.notice_until = tab, 9999
                self.b._leave_error(tab)
                self.assertTrue(tab.home)
                self.assertFalse(tab.failed or tab.stopped or tab.message or tab.route_message)
                self.assertEqual((tab.pending_url, tab.pending_method), ('', ''))
                self.assertEqual((tab.draft, tab.editing), ('未发送的草稿', True))
                self.assertEqual(self.b.notice_until, 0)
                self.b._leave_error(tab)
                self.b.retry(tab)
                self.no_replay()

    def test_home_after_unconfirmed_document_must_not_redisplay_it(self):
        self.commit()
        self.v.can_go_back.return_value = False
        self.b._error(self.tab, '加载失败')
        self.b._leave_error(self.tab)
        self.assertTrue(self.tab.home)
        self.assertFalse(self.tab.failed or self.tab.committed or self.tab.safe_restore)
        self.b.go_back()
        self.assertTrue(self.tab.home)
        self.assertIsNone(self.tab.view)
        self.no_replay()

    def test_home_keeps_real_history_when_previous_entry_can_be_revisited(self):
        self.commit()
        self.v.can_go_back.return_value = True
        self.v.get_back_forward_list().get_back_item().get_uri.return_value = self.source
        self.b._error(self.tab, '加载失败')
        self.b.show_home()
        self.assertTrue(self.tab.home)
        self.assertFalse(self.tab.failed or self.tab.committed or self.tab.safe_restore)
        self.assertIs(self.tab.view, self.v)
        self.no_replay()
        self.b.go_back()
        self.v.go_back.assert_called_once_with()
        self.assertTrue(self.tab.home)
        self.tab.spinner = Mock()
        self.b._load_changed(self.v, self.b.W.LoadEvent.STARTED, self.tab)
        self.assertFalse(self.tab.home or self.tab.failed or self.tab.committed)
        self.assertIs(self.tab.view, self.v)
        self.v.load_uri.assert_not_called()
        self.v.reload.assert_not_called()

    def test_committed_preview_failure_back_uses_native_history_instead_of_failed_view(self):
        for mode in ('nym', 'tor', 'standard'):
            with self.subTest(mode=mode):
                self.setUp()
                self.b.route, self.b.private = mode, mode != 'standard'
                prior, _ = self.commit()
                self.tab.draft, self.tab.editing = 'unsubmitted draft', True
                self.v.can_go_back.return_value = True
                self.v.get_back_forward_list().get_back_item().get_uri.return_value = self.source
                self.b._error(self.tab, '网页连接意外中断', retry=False)
                self.assertTrue(self.tab.first_retry)
                self.assertFalse(self.tab.safe_restore)
                self.assertTrue(self.b._can_return(self.tab))
                self.b._leave_error(self.tab)
                self.v.go_back.assert_called_once_with()
                self.assertTrue(self.tab.failed)  # native policy has not accepted/started Back yet
                self.tab.spinner = Mock()
                self.b._load_changed(self.v, self.b.W.LoadEvent.STARTED, self.tab)
                self.assertFalse(self.tab.failed or self.tab.home or self.tab.committed)
                self.assertEqual((self.tab.draft, self.tab.editing), ('unsubmitted draft', True))
                self.assertIs(self.b.current(), self.tab)
                self.b._load.assert_not_called()
                self.v.load_uri.assert_not_called()
                self.v.reload.assert_not_called()
                self.assertIsNone(self.tab.prior)
                self.assertIsNone(prior.surface)

    def test_cancelled_native_post_history_keeps_the_failure_instead_of_exposing_blank(self):
        self.commit()
        self.v.can_go_back.return_value = True
        self.v.get_back_forward_list().get_back_item().get_uri.return_value = self.source
        self.b._error(self.tab, '原失败原因', retry=False)
        self.b._leave_error(self.tab)
        self.b.dialogs = set()
        self.b.window = Mock()
        self.b.Gtk.MessageDialog.return_value.run.return_value = self.b.Gtk.ResponseType.CANCEL
        request = Mock(get_uri=lambda: self.source, get_http_method=lambda: 'POST')
        action = Mock(get_request=lambda: request, is_redirect=lambda: False,
                      get_navigation_type=lambda: self.b.W.NavigationType.BACK_FORWARD)
        decision = Mock(get_navigation_action=lambda: action)
        self.b._policy(self.v, decision, self.b.W.PolicyDecisionType.NAVIGATION_ACTION, self.tab)
        decision.ignore.assert_called_once_with()
        decision.use.assert_not_called()
        self.b.Gtk.MessageDialog.return_value.run.assert_called_once_with()
        self.assertTrue(self.tab.failed and self.tab.first_retry)
        self.assertEqual(self.tab.message, '原失败原因')
        self.assertIs(self.tab.view, self.v)
        self.b._load.assert_not_called()
        self.v.load_uri.assert_not_called()
        self.v.reload.assert_not_called()

    def test_failed_preview_without_http_history_returns_home_without_request(self):
        for target in (None, 'about:blank', 'file:///fixture', 'javascript:fixture'):
            with self.subTest(target=target):
                self.setUp()
                self.commit()
                self.v.can_go_back.return_value = target is not None
                self.v.get_back_forward_list().get_back_item().get_uri.return_value = target
                self.b._error(self.tab, '网页连接意外中断', retry=False)
                self.assertFalse(self.b._can_return(self.tab))
                self.b._leave_error(self.tab)
                self.assertTrue(self.tab.home)
                self.no_replay()

    def test_uncommitted_failure_can_still_reveal_the_retained_source_document(self):
        self.tab.prior = ui.PreviousPage(self.v, 'source.example', surface=object(),
                                         cover=Mock(), banner=Mock(), committed=False)
        self.v.get_uri.return_value = self.source
        self.v.can_go_back.return_value = True
        self.b._error(self.tab, '下一页尚未提交就失败', retry=False)
        self.assertFalse(self.tab.first_retry)
        self.b._leave_error(self.tab)
        self.assertFalse(self.tab.failed or self.tab.home)
        self.assertTrue(self.tab.committed)
        self.assertEqual(self.tab.url, self.source)
        self.no_replay()

    def test_unpainted_post_cannot_gain_get_retry_from_same_uri_frame(self):
        self.commit()
        self.tab.request_methods[self.target] = 'GET'  # a later frame is not main-response authority
        self.b._load_failed(self.v, self.b.W.LoadEvent.COMMITTED, self.target,
                            Mock(message='failure', matches=lambda *_: False), self.tab)
        self.assertEqual(self.tab.pending_method, '')
        self.tab.retry_button.set_visible.assert_called_with(False)
        self.assertTrue(self.tab.first_retry)
        self.no_replay()

    def test_confirmed_main_get_keeps_manual_retry_after_unpainted_failure(self):
        self.tab.response_method, self.tab.response_status = 'GET', 200
        self.commit()
        self.tab.request_methods[self.target] = 'POST'  # cannot erase the matched main GET either
        self.b._load_failed(self.v, self.b.W.LoadEvent.COMMITTED, self.target,
                            Mock(message='failure', matches=lambda *_: False), self.tab)
        self.assertEqual(self.tab.pending_method, 'GET')
        self.tab.retry_button.set_visible.assert_called_with(True)
        self.assertTrue(self.tab.first_retry)
        self.no_replay()

    def test_failure_supersedes_inline_hint_and_blocks_late_actions(self):
        self.commit(cover=False)
        self.b._update_link_hint(self.tab, 102)
        hint = self.tab.link_hint
        stop = hint.row.pack_start.call_args_list[2].args[0]
        self.b._error(self.tab, 'TLS 证书验证失败', retry=False)
        stop.action()
        self.assertTrue(self.tab.failed)
        self.assertIsNone(self.tab.link_hint)
        self.tab.stack.set_visible_child_name.assert_called_with('error')
        self.tab.retry_button.set_sensitive.assert_called_with(False)
        hint.row.destroy.assert_called_once()
        self.no_replay()

    def test_finished_or_lost_view_cannot_resurrect_loading_controls(self):
        self.commit(cover=False)
        self.b._update_link_hint(self.tab, 102)
        hint = self.tab.link_hint
        self.finish()
        self.assertIsNone(self.tab.link_hint)
        hint.row.destroy.assert_called_once()
        self.v.is_loading.return_value = True
        prior, observe = self.commit()
        self.tab.lost_route = True
        self.assertFalse(observe())
        self.b._reveal_link(self.tab, prior)
        self.assertIsNone(self.tab.link_hint)
        self.assertIsNone(prior.surface)
        self.no_replay()

    @unittest.skipUnless(shutil.which('node'), 'requires Node for the isolated layout script')
    def test_only_empty_forwarders_wait_and_unresolved_styles_do_not_report_layout(self):
        subprocess.run(['node', '-e', """
            const assert=require('node:assert/strict'), vm=require('node:vm');
            const entries=[], queue=[], sheets=[];
            const body={offsetWidth:600,offsetHeight:400,childNodes:[],hasChildNodes(){return !!this.childNodes.length;}};
            let width=0, meta=false;
            const document={body,documentElement:{},scripts:[],readyState:'interactive',
                querySelector:()=>meta,head:{querySelectorAll:()=>sheets},
                createRange:()=>({selectNodeContents(){},getBoundingClientRect:()=>({width,height:16})})};
            const world=vm.createContext({document,requestAnimationFrame:f=>queue.push(f),
                getComputedStyle:el=>el,matchMedia:q=>({matches:q==='screen'}),
                performance:{getEntriesByType:()=>entries},PerformanceObserver:{supportedEntryTypes:['paint']}});
            const run=()=>vm.runInContext('(function(){'+process.argv[1]+'})()',world);
            const layout=async()=>{const r=run();queue.shift()();queue.shift()();assert.equal(await r,'layout-ready');};
            (async()=>{
                body.childNodes=[{nodeType:3},{nodeType:8}];meta=true;
                assert.equal(run(),'empty-handoff');
                body.childNodes.push({nodeType:1,tagName:'SCRIPT',getClientRects:()=>[]});
                meta=false;document.scripts=[{}];assert.equal(run(),'empty-handoff');
                width=8;await layout();
                body.childNodes=[{nodeType:1,tagName:'H1'}];
                sheets.push({sheet:null,media:'screen',relList:{contains:()=>false}});
                assert.equal(run(),'pending-layout');assert.equal(queue.length,0);
                sheets[0].media='print';await layout();
                sheets[0].media='screen';sheets[0].sheet={};body.opacity='0';
                assert.equal(run(),'pending-layout');body.opacity='1';await layout();
                document.scripts=[];body.childNodes=[];document.readyState='complete';
                body.offsetHeight=0;assert.equal(JSON.parse(run()).painted,false);
                entries.push({name:'first-contentful-paint'});assert.equal(JSON.parse(run()).painted,true);
            })().catch(e=>{console.error(e);process.exitCode=1;});
        """, ui.PRIOR_DISPLAY_SCRIPT], check=True, timeout=8)
