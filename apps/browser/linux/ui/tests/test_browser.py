"""Offline controller/storage tests. These do not claim GTK or VM acceptance."""
import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import types
import unittest

MODULE = Path(__file__).resolve().parents[1] / 'browser.py'
spec = importlib.util.spec_from_file_location('ynx_linux_browser_test', MODULE)
ui = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = ui
spec.loader.exec_module(ui)


class Widget:
    def __init__(self):
        self.text = ''
        self.sensitive = True
        self.visible = ''

    def set_text(self, text):
        self.text = text

    def set_label(self, text):
        self.text = text

    def set_sensitive(self, value):
        self.sensitive = value

    def set_image(self, value):
        self.image = value

    def show(self):
        self.is_visible = True

    def set_visible(self, value):
        self.is_visible = value

    def set_tooltip_text(self, text):
        self.tooltip = text

    def set_visible_child_name(self, value):
        self.visible = value


class Download:
    def __init__(self):
        self.cancelled = False

    def cancel(self):
        self.cancelled = True

    def get_response(self):
        return None

    def get_received_data_length(self):
        return 8


class StoreTests(unittest.TestCase):
    def test_standard_download_reopen_forget_preserves_bytes_and_no_url(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / '普通 下载.csv'
            path.write_bytes(b'12345678')
            store = ui.LocalStore(directory)
            for i in range(ui.MAX_STANDARD_DOWNLOADS + 1):
                store.add_download(Path(directory) / str(i), 123)
            store.add_download(path, path.stat().st_size)
            store.close()
            restored = ui.LocalStore(directory)
            records = restored.saved_downloads()
            self.assertEqual(len(records), ui.MAX_STANDARD_DOWNLOADS)
            self.assertEqual(records[0], {'path': str(path), 'bytes': 8})
            restored.forget_download(records[0])
            restored.close()
            final = ui.LocalStore(directory)
            self.assertNotIn(records[0], final.saved_downloads())
            self.assertEqual(path.read_bytes(), b'12345678')
            final.close()

    def test_downloads_unknown_records_never_become_requests(self):
        with tempfile.TemporaryDirectory() as directory:
            store = ui.LocalStore(directory)
            records = [{'path': 'https://invalid.invalid/a', 'bytes': 50},
                       {'path': '/etc/hosts', 'bytes': False}, {'file': 'unknown'}]
            store.data['downloads'] = records
            self.assertEqual(store.saved_downloads(), [])
            with self.assertRaises(ValueError):
                store.add_download('/tmp/c.csv', 1)
            self.assertEqual(store.data['downloads'], records)
            store.close()

    def test_restart_history_bookmark_and_safe_restore_record(self):
        with tempfile.TemporaryDirectory() as directory:
            store = ui.LocalStore(directory)
            store.data['tabs'] = [{'url': 'https://example.org/form', 'title': 'POST', 'safe': False}]
            store.data['bookmarks'] = [{'url': 'https://example.org/', 'title': 'Owned'}]
            store.visit('https://example.org/page', 'Page')
            store.close()
            restored = ui.LocalStore(directory)
            self.assertFalse(restored.data['tabs'][0]['safe'])
            self.assertEqual(restored.data['history'][0]['title'], 'Page')
            self.assertEqual(len(restored.data['bookmarks']), 1)
            restored.data['bookmarks'].clear()
            restored.save()
            restored.close()
            final = ui.LocalStore(directory)
            self.assertEqual(final.data['bookmarks'], [])
            final.close()

    def test_unknown_file_preserved_without_repair(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'browser.json'
            path.write_bytes(b'{broken original')
            store = ui.LocalStore(directory)
            self.assertFalse(store.writable)
            store.visit('https://example.org/', 'Owned')
            store.close()
            self.assertEqual(path.read_bytes(), b'{broken original')

    def test_shared_profile_lock_never_overwrites(self):
        with tempfile.TemporaryDirectory() as directory:
            first = ui.LocalStore(directory)
            try:
                with self.assertRaises(ValueError):
                    ui.LocalStore(directory)
            finally:
                first.close()

    def test_saved_strings_never_become_searches(self):
        for bad in ['words', 'javascript:alert(1)', 'file:///tmp/x', 'https://u:p@example.org',
                    'https://example.org:65536/', None, ['x']]:
            self.assertFalse(ui.web_address(bad), bad)
        self.assertTrue(ui.web_address('https://example.org/a%2Fb?q=中文%26value'))

    def test_filename_is_one_bounded_component(self):
        for original in ['../../x.txt', r'..\..\name.zip', '😀' * 150 + '.zip', '\x00\r\n', '..']:
            name = ui.suggested_name(original)
            self.assertNotIn('/', name)
            self.assertNotIn('\\', name)
            self.assertLessEqual(len(name.encode()), 220)
        self.assertTrue(ui.suggested_name('😀' * 150 + '.zip').endswith('.zip'))


class ControlTests(unittest.TestCase):
    def destination(self, directory):
        from unittest.mock import Mock, patch
        browser = self.browser()
        browser._available = Mock(return_value=True)
        browser._notice = Mock()
        browser.window = object()
        browser.dialogs = set()
        browser.search = Mock()
        browser.Gtk = Mock()
        browser.Gtk.ResponseType.OK = 1
        browser.Gtk.ResponseType.CANCEL = 0
        dialog = browser.Gtk.FileChooserDialog.return_value
        dialog.run.side_effect = AssertionError('nested GTK loop inside WebKit')
        dialog.get_filename.return_value = str(Path(directory) / 'test.csv')
        download = Mock()
        download.get_response.return_value.get_status_code.return_value = 200
        download.get_response.return_value.get_uri.return_value = 'https://example.org/test.csv'
        state = browser.downloads[download] = dict(stage=None, target=None, label=Widget(),
                                                    cancel=Widget(), cancelled=False, failed=False)
        with patch.object(ui, 'default_download_directory', return_value=Path(directory)):
            self.assertTrue(browser._destination(download, 'test.csv'))
        dialog.run.assert_not_called()
        self.assertIn(dialog, browser.dialogs)
        handlers = {call.args[0]:call.args[1] for call in dialog.connect.call_args_list}
        download.set_destination.assert_not_called()
        return browser, state, download, dialog, handlers

    def test_async_download_rechecks_before_setting_one_destination(self):
        with tempfile.TemporaryDirectory() as directory:
            b, state, d, dialog, handlers = self.destination(directory)
            handlers['response'](dialog, 1)
            handlers['response'](dialog, 1)
            handlers['destroy'](dialog)
            self.assertFalse(b.dialogs)
            self.assertEqual(state['target'], Path(directory) / 'test.csv')
            d.set_destination.assert_called_once_with(state['stage'].as_uri())
            d.cancel.assert_not_called()
            self.assertFalse(state['target'].exists())

    def test_chooser_retired_on_cancel_loss_or_completion(self):
        for event in ('cancel', 'destroy', 'loss', 'failed', 'finished', 'stop', 'forbidden'):
            with self.subTest(event=event), tempfile.TemporaryDirectory() as directory:
                b, state, d, dialog, handlers = self.destination(directory)
                if event == 'cancel':
                    handlers['response'](dialog, 0)
                if event == 'destroy':
                    handlers['destroy'](dialog)
                if event == 'loss':
                    b._available.return_value = False
                if event == 'failed':
                    b._download_failed(d, types.SimpleNamespace(message='interrupted'))
                if event == 'finished':
                    b._download_finished(d)
                if event == 'stop':
                    b._cancel_download(d)
                if event == 'forbidden':
                    b.search.allows.return_value = False
                handlers['response'](dialog, 1)
                self.assertFalse(b.dialogs)
                if event not in ('failed', 'finished'):
                    d.cancel.assert_called_once_with()
                d.set_destination.assert_not_called()
                self.assertFalse(list(Path(directory).iterdir()))

    def browser(self):
        browser = ui.Browser.__new__(ui.Browser)
        browser.destroying = False
        browser.revoking = False
        browser.private = True
        browser.context = object()
        browser.controller = types.SimpleNamespace(ready=lambda: False)
        browser.status = Widget()
        browser.current = lambda: browser.tabs[0] if browser.tabs else None
        browser.route = 'tor'
        browser.mode = Widget()
        browser.Gtk = types.SimpleNamespace(Image=types.SimpleNamespace(new_from_icon_name=lambda *a: a),
                                            IconSize=types.SimpleNamespace(MENU=1))
        browser.tabs = []
        browser.closed_tabs = []
        browser.downloads = {}
        browser.download_views = {}
        return browser

    def test_previous_page_retired_by_current_paint_not_prior_redirect(self):
        from unittest.mock import Mock
        browser = self.browser()
        browser._ready = lambda: True
        view = Mock()
        tab = ui.Tab(None, Widget(), Widget(), view=view, committed=True, home=False)
        browser.tabs = [tab]
        prior = ui.PreviousPage(view, 'example.org', surface=object(), cover=Mock(), banner=Mock(), committed=True)
        tab.prior = prior
        browser._read_prior_paint(tab, prior)
        stale = view.call_async_javascript_function.call_args.args[-2]
        browser._begin_prior(tab, view)
        self.assertFalse(prior.committed)
        view.call_async_javascript_function_finish.return_value.to_string.return_value = '{"available":true,"painted":true}'
        stale(view, object())
        self.assertIs(tab.prior, prior)
        prior.committed = True
        browser._read_prior_paint(tab, prior)
        current = view.call_async_javascript_function.call_args.args[-2]
        current(view, object())
        self.assertIsNone(tab.prior)
        self.assertIsNone(prior.surface)
        view.set_sensitive.assert_called_once_with(True)

    @unittest.skipUnless(shutil.which('node'), 'requires Node for the isolated presentation script')
    def test_preview_needs_visible_layout_across_two_frames_without_fcp(self):
        # Run exactly the UI script against a local frame queue. No page data,
        # WebKit, network, or real route is involved in this test.
        subprocess.run(['node', '-e', """
            const assert = require('node:assert/strict');
            const vm = require('node:vm');
            const frames = [];
            const entries = [];
            const doc = () => ({hidden:false, readyState:'interactive',
                                body:{offsetWidth:500, offsetHeight:100}});
            const world = vm.createContext({
              document:doc(), requestAnimationFrame:fn=>frames.push(fn),
              performance:{getEntriesByType:()=>entries},
              PerformanceObserver:{supportedEntryTypes:['paint']}
            });
            const run = () => vm.runInContext('(function(){'+process.argv[1]+'})()', world);
            const frame = () => frames.shift()();
            const wait = async x => assert.deepEqual(JSON.parse(await x), {available:true,painted:false});
            (async () => {
                world.document.readyState='loading';await wait(run());
                world.document.readyState='interactive';world.document.body.offsetHeight=0;await wait(run());
                assert.equal(frames.length,0);
                world.document=doc();
                world.document.body.hasChildNodes = () => false;
                world.document.scripts = {length:1};
                assert.equal(run(), 'empty-handoff');
                assert.equal(frames.length,0);
                world.document.body.hasChildNodes = () => true;
                const a=run();assert.equal(frames.length,1);
                frame();world.document.hidden=true;frame();await wait(a);
                assert.equal(frames.length,0);
                world.document.hidden=false;
                const b=run();frame();world.document=doc();frame();await wait(b);
                const c=run();frame();assert.equal(frames.length,1);frame();
                assert.equal(await c,'layout-ready');
                entries.push({name:'first-contentful-paint'});
                assert.deepEqual(JSON.parse(run()),{available:true,painted:true});
                assert.equal(frames.length,0);
            })().catch(e=>{console.error(e);process.exitCode=1;});
        """, ui.PRIOR_DISPLAY_SCRIPT], timeout=8, check=True)

    def test_preview_layout_releases_cover_only_for_current_document(self):
        from unittest.mock import Mock
        browser = self.browser()
        browser._ready = lambda: True
        view = Mock()
        tab = ui.Tab(None, Widget(), Widget(), view=view, committed=True, home=False,
                     pending_url='https://example.org/slow')
        browser.tabs = [tab]
        prior = ui.PreviousPage(view, 'source.example', surface=object(), cover=Mock(), committed=True)
        tab.prior = prior
        browser._read_prior_paint(tab, prior)
        self.assertEqual(view.call_async_javascript_function.call_args.args[:4],
                         (ui.PRIOR_DISPLAY_SCRIPT, -1, None, ui.PAINT_WORLD))
        old = view.call_async_javascript_function.call_args.args[-2]
        browser._begin_prior(tab, view)
        view.call_async_javascript_function_finish.return_value.to_string.return_value = 'layout-ready'
        old(view, object())
        self.assertIs(tab.prior, prior)
        prior.committed = True
        browser._read_prior_paint(tab, prior)
        view.call_async_javascript_function.call_args.args[-2](view, object())
        self.assertIsNone(tab.prior)
        view.set_sensitive.assert_called_once_with(True)
        self.assertEqual(tab.pending_url, 'https://example.org/slow')
        self.assertEqual(tab.response_status, 0)
        view.load_uri.assert_not_called()
        view.stop_loading.assert_not_called()
        with self.assertRaises(ValueError):
            ui.paint_boolean_result('layout-ready')

    def test_previous_page_torn_down_on_loss_before_paint(self):
        from unittest.mock import Mock
        browser = self.browser()
        view, cancel, banner, cover = Mock(), Mock(), Mock(), Mock()
        tab = ui.Tab(None, Widget(), Widget(), view=view, committed=True, home=False)
        browser.tabs = [tab]
        old = ui.PreviousPage(view, 'example.org', cancel=cancel, surface=object(), cover=cover, banner=banner)
        tab.prior = old
        browser._commit_prior(tab, view)
        self.assertIsNone(tab.prior)
        self.assertIsNone(old.surface)
        cancel.cancel.assert_called_once()
        banner.destroy.assert_called_once()
        cover.destroy.assert_called_once()
        view.call_async_javascript_function.assert_not_called()

    def test_deferred_tab_scroll_ignores_closed_replaced_detached_or_retired_tab(self):
        browser = self.browser()
        browser.tab_strip = object()
        browser.tab_scroll = types.SimpleNamespace(get_hadjustment=lambda: self.fail('retired range'))
        header = types.SimpleNamespace(get_parent=lambda: None)
        tab = ui.Tab(None, None, None, header=header)
        self.assertFalse(browser._reveal_tab(tab))
        browser.tabs = [object(), tab]
        self.assertFalse(browser._reveal_tab(tab))
        browser.tabs = [tab]
        self.assertFalse(browser._reveal_tab(tab))
        browser.destroying = True
        tab.header = object()
        self.assertFalse(browser._reveal_tab(tab))
        self.assertIsNone(browser._switch(None, None, 0))

    def test_every_mode_refuses_before_ready(self):
        for private in [False, True]:
            browser = self.browser()
            browser.private = private
            calls = []
            browser._revoke = lambda: calls.append('revoke')
            self.assertFalse(browser._available())
            self.assertEqual(calls, ['revoke'])

    def test_does_not_resolve_search_while_unready(self):
        browser = self.browser()
        tab = ui.Tab(None, None, None)
        browser.search = types.SimpleNamespace(resolve=lambda *_: self.fail('search resolver called'))
        browser._available = lambda: False
        browser.submit('private sample', tab)
        self.assertIn('未发送请求', browser.status.text)

    def test_private_bookmark_never_touches_store(self):
        browser = self.browser()
        browser.current = lambda: None
        browser.store = types.SimpleNamespace(data=None)
        browser._bookmark()
        self.assertIn('不写入普通书签', browser.status.text)

    def test_cancel_before_late_finish_never_publishes(self):
        with tempfile.TemporaryDirectory() as directory:
            browser = self.browser()
            browser._available = lambda: True
            download = Download()
            stage_dir = Path(directory) / '.owned'
            stage_dir.mkdir()
            stage = stage_dir / 'payload.part'
            stage.write_bytes(b'partial')
            target = Path(directory) / 'final.bin'
            state = dict(stage=stage, target=target, label=Widget(), cancel=Widget(), cancelled=False, failed=False)
            browser.downloads[download] = state
            browser._cancel_download(download)
            browser._download_finished(download)
            self.assertTrue(download.cancelled)
            self.assertFalse(target.exists())
            self.assertFalse(stage_dir.exists())
            self.assertFalse(browser.downloads)

    def test_finish_without_publish_explains_failure_and_retires_cancel(self):
        from unittest.mock import Mock

        for available in (True, False):
            browser = self.browser()
            browser._available = lambda: available
            browser._add_dismiss_download = Mock()
            row, cancel, label, download = Mock(), Mock(), Mock(), Download()
            browser.downloads[download] = dict(stage=None, target=None, row=row,
                label=label, cancel=cancel, cancelled=False, failed=False)
            browser._download_finished(download)
            self.assertIn("没有可保存" if available else "连接已中断", label.set_text.call_args.args[0])
            cancel.destroy.assert_called_once()
            browser._add_dismiss_download.assert_called_once_with(row, None)
            self.assertFalse(browser.downloads)

    def test_finish_never_replaces_existing_file(self):
        with tempfile.TemporaryDirectory() as directory:
            browser = self.browser()
            browser._available = lambda: True
            stage_dir = Path(directory) / '.owned'
            stage_dir.mkdir()
            stage = stage_dir / 'payload.part'
            stage.write_bytes(b'download')
            target = Path(directory) / 'existing'
            target.write_bytes(b'original')
            download = Download()
            browser.downloads[download] = dict(stage=stage, target=target, label=Widget(), cancel=Widget(), cancelled=False, failed=False)
            browser._download_finished(download)
            self.assertEqual(target.read_bytes(), b'original')
            self.assertFalse(stage_dir.exists())

    def test_success_is_real_file_and_failed_download_is_not(self):
        for failed in [False, True]:
            with tempfile.TemporaryDirectory() as directory:
                browser = self.browser()
                browser._available = lambda: True
                stage_dir = Path(directory) / '.owned'
                stage_dir.mkdir()
                stage = stage_dir / 'payload.part'
                stage.write_bytes(b'complete')
                target = Path(directory) / 'final'
                download = Download()
                browser.downloads[download] = dict(stage=stage, target=target, label=Widget(), cancel=Widget(), cancelled=False, failed=failed)
                browser._download_finished(download)
                self.assertEqual(target.exists(), not failed)
                if target.exists():
                    self.assertEqual(target.read_bytes(), b'complete')

    def test_only_successful_standard_download_persists_on_callback(self):
        for route, cancelled in [('tor', False), ('nym', False), ('chain', False),
                                  ('standard', False), ('standard', True)]:
            with self.subTest(route=route, cancelled=cancelled), tempfile.TemporaryDirectory() as directory:
                browser = self.browser()
                browser.route = route
                browser.private = route != 'standard'
                browser.store = ui.LocalStore(directory)  # Even a misinjected store must stay untouched.
                browser._available = lambda: True
                stage_dir = Path(directory) / '.owned'
                stage_dir.mkdir()
                stage, target = stage_dir / 'payload.part', Path(directory) / '精确.csv'
                stage.write_bytes(b'complete')
                download = Download()
                browser.downloads[download] = dict(stage=stage, target=target, label=Widget(),
                    cancel=Widget(), cancelled=cancelled, failed=False)
                browser._download_finished(download)
                browser.store.close()
                final = ui.LocalStore(directory)
                expected = [] if browser.private or cancelled else [{'path': str(target), 'bytes': 8}]
                self.assertEqual(final.saved_downloads(), expected)
                self.assertEqual(target.exists(), not cancelled)
                final.close()

    def test_revocation_destroys_views_and_cancels_owned_download(self):
        browser = self.browser()
        events = []
        class View:
            def stop_loading(self):
                events.append('stop')
            def terminate_web_process(self):
                events.append('terminate')
            def destroy(self):
                events.append('destroy')
        tab = ui.Tab(None, Widget(), Widget(), view=View(), url='https://example.org/private',
                     committed=True, safe_restore=True, draft='owned private', request_methods={'url': 'GET'},
                     error_label=Widget(), retry_button=Widget())
        browser.tabs = [tab]
        browser.dialogs = set()
        browser.context = types.SimpleNamespace(disconnect=lambda signal: events.append(('disconnect', signal)))
        browser.context_signal = 4
        browser.manager = object()
        browser._sync = lambda: None
        browser.current = lambda: tab
        browser.search = types.SimpleNamespace(allows=lambda *_: True)
        tab.error_headline = Widget()
        browser._revoke()
        self.assertEqual(tab.error_headline.text, '连接已中断')
        self.assertEqual(events, ['stop', 'terminate', 'destroy', ('disconnect', 4)])
        self.assertIsNone(browser.context)
        self.assertIsNone(browser.manager)
        self.assertIsNone(tab.view)
        self.assertEqual(tab.url, '')
        self.assertEqual(tab.pending_url, 'https://example.org/private')
        self.assertEqual(tab.pending_method, 'GET')
        self.assertEqual(tab.draft, '')
        self.assertEqual(tab.request_methods, {})
        self.assertFalse(tab.safe_restore)
        self.assertEqual(tab.stack.visible, 'error')
        self.assertTrue(tab.lost_route)
        self.assertFalse(tab.retry_button.sensitive)
        self.assertFalse(tab.retry_button.is_visible)
        browser._ready = lambda: True
        browser._reconnected_tab(tab)
        self.assertFalse(tab.retry_button.sensitive)
        browser.context = object()
        loads = []
        browser._load = lambda *args: loads.append(args)
        browser._reconnected_tab(tab)
        self.assertTrue(tab.retry_button.sensitive)
        self.assertTrue(tab.retry_button.is_visible)
        self.assertFalse(tab.lost_route)
        self.assertIn('连接已恢复', tab.message)
        self.assertEqual(tab.error_headline.text, '连接已恢复')
        self.assertEqual(loads, [])
        browser.retry(tab)
        self.assertEqual(loads, [(tab, 'https://example.org/private')])

    def test_background_page_update_preserves_selected_editing_draft(self):
        browser = self.browser()
        browser.route = 'standard'
        browser.controller.ready = lambda: True
        address = Widget()
        address.text = '中文输入草稿'
        address.get_text = lambda: address.text
        address.set_text = lambda *_: self.fail('Idle polling must not reset the field editor')
        browser.address = address
        browser.back = browser.forward = browser.reload = browser.engine = Widget()
        browser.reload.set_label = lambda *_: None
        browser.engine.set_label = lambda *_: None
        browser.search = types.SimpleNamespace(engines=lambda: {'fixture': 'Fixture'}, default=lambda: 'fixture')
        tab = ui.Tab(None, None, None, editing=True, draft='中文输入草稿')
        browser.current = lambda: tab
        browser._sync()

    def test_proxy_is_explicit_and_tls_fail_for_all_modes(self):
        class Manager:
            def __init__(self, **kwargs):
                self.ephemeral = not kwargs
                self.proxy = None
            def set_network_proxy_settings(self, mode, settings):
                self.proxy = (mode, settings)
            def set_tls_errors_policy(self, policy):
                self.tls = policy
            def is_ephemeral(self):
                return self.ephemeral
            def set_persistent_credential_storage_enabled(self, value):
                self.credentials = value
        class Context:
            def __init__(self, manager):
                self.manager = manager
            @classmethod
            def new_ephemeral(cls):
                return cls(Manager())
            @classmethod
            def new_with_website_data_manager(cls, manager):
                return cls(manager)
            def get_website_data_manager(self):
                return self.manager
            def set_sandbox_enabled(self, enabled):
                self.sandbox = enabled
            def connect(self, *_):
                return 1
        for private in [False, True]:
            browser = self.browser()
            browser.private = private
            browser.controller.ready = lambda: True
            browser.store = types.SimpleNamespace(directory=Path('/owned-test-only'))
            browser.W = types.SimpleNamespace(WebContext=Context, WebsiteDataManager=Manager,
                NetworkProxyMode=types.SimpleNamespace(CUSTOM='custom'),
                NetworkProxySettings=types.SimpleNamespace(new=lambda uri, bypass: (uri, bypass)),
                TLSErrorsPolicy=types.SimpleNamespace(FAIL='fail'))
            browser._make_context()
            self.assertEqual(browser.manager.proxy, ('custom', ('socks5://127.0.0.1:19050', [])))
            self.assertEqual(browser.manager.tls, 'fail')
            self.assertEqual(browser.manager.ephemeral, private)
            self.assertTrue(browser.context.sandbox)


class InteractionCompletionTests(unittest.TestCase):
    def test_window_picker_uses_only_display_metadata_and_normalizes_search(self):
        first = ui.Tab(None, None, None, home=False, title='ＹＮＸ 搜索 \u202e项目',
                       url='https://EXAMPLE.org/a?private=yes', draft='pending draft')
        self.assertEqual(ui.tab_summary(first), ('ＹＮＸ 搜索 项目', 'example.org'))
        self.assertTrue(ui.tab_matches(ui.tab_summary(first), 'ynx 搜索 EXAMPLE'))
        self.assertFalse(ui.tab_matches(ui.tab_summary(first), 'private'))
        self.assertFalse(ui.tab_matches(ui.tab_summary(first), 'draft'))
        first.title = first.url
        self.assertEqual(ui.tab_summary(first), ('example.org', 'example.org'))
        first.internal = True
        self.assertEqual(ui.tab_summary(first), ('YNX Search', '本机文档'))
        first.home = True
        self.assertEqual(ui.tab_summary(first), ('新标签页', ''))
        self.assertEqual(ui.shortcut_action('A', control=True, shift=True), 'find-tab')
        self.assertEqual(ui.shortcut_action('k', control=True), 'engines')
        self.assertIsNone(ui.shortcut_action('k', control=True, alt=True))

    def test_engine_choice_stays_with_its_tab_and_unaccepted_text(self):
        b = ui.Browser.__new__(ui.Browser)
        b.context = object()
        first, second = [ui.Tab(None, None, None) for _ in range(2)]
        b.current = lambda: first
        b.private, b.route = True, 'nym'
        b.address = types.SimpleNamespace(grab_focus=lambda: None)
        b._sync = lambda: None
        b._notice = lambda text: None
        b._available = lambda: True
        log = []
        b.search = types.SimpleNamespace(
            engines=lambda: {'google': 'Google', 'bing': 'Bing'},
            set_default=lambda key: log.append(('default', key)),
            resolve=lambda text, key: (log.append((text, key)) or ('onion', '未发送')))
        b._temporary('google')
        b.current = lambda: second
        b.submit('private.onion')
        b.current = lambda: first
        b.submit('private.onion')
        self.assertEqual(log, [('private.onion', None), ('private.onion', 'google')])
        self.assertEqual(first.temporary_engine, 'google')
        self.assertIsNone(second.temporary_engine)
        b._default_engine('bing')
        self.assertEqual(log[-1], ('default', 'bing'))
        self.assertIsNone(first.temporary_engine)

    def test_shortcuts_and_vm_reserved_combinations(self):
        cases = [
            ('l', True, False, False, 'address'), ('L', True, False, False, 'address'),
            ('t', True, False, False, 'new'), ('T', True, True, False, 'reopen'),
            ('w', True, False, False, 'close'), ('q', True, False, False, 'quit'),
            ('Left', False, False, True, 'back'), ('Right', False, False, True, 'forward'),
            ('Escape', False, False, False, 'stop'), ('r', True, False, False, 'reload'),
            ('Tab', True, False, False, 'next-tab'), ('ISO_Left_Tab', True, True, False, 'previous-tab'),
        ]
        for key, control, shift, alt, action in cases:
            self.assertEqual(ui.shortcut_action(key, control, shift, alt), action)
        for key in ['0', '1', '2', '3', 'q', 't', 'Left']:
            self.assertIsNone(ui.shortcut_action(key, control=True, alt=True))
        self.assertIsNone(ui.shortcut_action('w', control=True, shift=True))
        self.assertIsNone(ui.shortcut_action('q', control=True, super_key=True))

    def test_download_default_is_owned_writable_home_downloads(self):
        with tempfile.TemporaryDirectory() as home:
            directory = ui.default_download_directory(home)
            self.assertEqual(directory, Path(home) / 'Downloads')
            self.assertEqual(directory.stat().st_mode & 0o777, 0o700)
            self.assertFalse(list(directory.iterdir()))
            existing = directory / 'kept.csv'
            existing.write_bytes(b'original')
            self.assertEqual(ui.default_download_directory(home), directory)
            self.assertEqual(existing.read_bytes(), b'original')
        with tempfile.TemporaryDirectory() as home, tempfile.TemporaryDirectory() as other:
            (Path(home) / 'Downloads').symlink_to(other, target_is_directory=True)
            with self.assertRaises(ValueError):
                ui.default_download_directory(home)

    def test_download_size_failure_and_compressed_response(self):
        with tempfile.TemporaryDirectory() as directory:
            stage = Path(directory) / 'payload.part'
            stage.write_bytes(b'decoded-eight')
            self.assertEqual(ui.completed_download_size(stage, 13, 13), 13)
            with self.assertRaises(ValueError):
                ui.completed_download_size(stage, 12, 13)
            with self.assertRaises(ValueError):
                ui.completed_download_size(stage, 13, 20)
            self.assertEqual(ui.completed_download_size(stage, 5, 5, 'gzip'), 13)
            self.assertEqual(ui.completed_download_size(stage, 5, 5, 'br'), 13)
            link = Path(directory) / 'symlink.part'
            link.symlink_to(stage)
            with self.assertRaises(ValueError):
                ui.completed_download_size(link, 13)

    def test_unknown_record_preserves_url_not_pending_successor(self):
        tab = ui.Tab(None, None, None, url='https://example.org/form', title='POST',
                     safe_restore=False, pending_url='https://other.example/never-committed')
        record = ui.retained_record(tab)
        self.assertEqual(record['url'], 'https://example.org/form')
        self.assertFalse(record['safe'])
        tab.url = ''
        self.assertIsNone(ui.retained_record(tab))

    def _controller(self, private=False):
        browser = ui.Browser.__new__(ui.Browser)
        browser.private = private
        browser.route = 'tor' if private else 'standard'
        browser.closed_tabs = []
        browser.destroying = False
        browser.status = Widget()
        browser._persist = lambda: None
        browser._sync = lambda: None
        browser.search = types.SimpleNamespace(allows=lambda url: True)
        browser._available = lambda: True
        browser.tabs = []
        browser.selected = None
        browser.current = lambda: browser.selected
        browser.actions = []
        class Notebook:
            def remove_page(self, index):
                pass
            def set_current_page(self, index):
                browser.selected = browser.tabs[index]
            def reorder_child(self, page, index):
                pass
        browser.notebook = Notebook()
        def new_tab():
            tab = ui.Tab(object(), Widget(), Widget(), error_label=Widget(), retry_button=Widget())
            browser.tabs.append(tab)
            browser.selected = tab
            return tab
        browser.new_tab = new_tab
        browser._load = lambda tab, url: browser.actions.append(('load', tab, url))
        browser._error = lambda tab, message, retry: browser.actions.append(('error', tab, message))
        return browser

    def test_reopen_original_index_and_safe_get_only(self):
        browser = self._controller()
        a = browser.new_tab()
        a.url, a.title, a.safe_restore = 'https://example.org/a', 'A', True
        b = browser.new_tab()
        b.url, b.title = 'https://example.org/form', 'POST'
        browser.selected = a
        browser.close_tab(b)
        self.assertIs(browser.selected, a)
        browser.reopen_closed_tab()
        self.assertEqual(browser.tabs[1].url, 'https://example.org/form')
        self.assertEqual(browser.actions[-1][0], 'error')
        self.assertFalse(browser.selected.safe_restore)
        browser.close_tab(a)
        browser.reopen_closed_tab()
        self.assertEqual(browser.tabs[0].url, 'https://example.org/a')
        self.assertEqual(browser.actions[-1][0], 'load')

    def test_private_close_has_no_reopen_stack_and_bound(self):
        private = self._controller(private=True)
        tab = private.new_tab()
        tab.url, tab.safe_restore = 'https://example.org/private', True
        private.close_tab(tab)
        self.assertFalse(private.closed_tabs)
        private.reopen_closed_tab()
        self.assertFalse(private.actions)
        browser = self._controller()
        for index in range(25):
            tab = browser.new_tab()
            tab.url = 'https://example.org/' + str(index)
            browser.close_tab(tab)
        self.assertEqual(len(browser.closed_tabs), 20)

    def test_standard_revocation_keeps_static_tabs_and_manual_get(self):
        browser = ControlTests().browser()
        browser.private = False
        browser.closed_tabs = [('record', 0)]
        browser.dialogs = set()
        browser.context_signal = None
        browser.search = types.SimpleNamespace(allows=lambda _: True)
        browser._sync = lambda: None
        get = ui.Tab(None, Widget(), Widget(), url='https://example.org/get', title='GET', safe_restore=True,
                     error_label=Widget(), retry_button=Widget(), request_methods={})
        post = ui.Tab(None, Widget(), Widget(), url='https://example.org/post', title='POST', safe_restore=False,
                      error_label=Widget(), retry_button=Widget(), request_methods={})
        browser.tabs = [get, post]
        browser.current = lambda: get
        browser._revoke()
        self.assertEqual([tab.url for tab in browser.tabs], ['https://example.org/get', 'https://example.org/post'])
        self.assertEqual(get.pending_url, get.url)
        self.assertEqual(get.pending_method, 'GET')
        self.assertEqual(post.pending_url, '')
        self.assertFalse(post.retry_button.sensitive)
        self.assertEqual(browser.closed_tabs, [('record', 0)])
        self.assertIsNone(browser.context)
        browser.context = object()
        browser._ready = lambda: True
        browser._reconnected_tab(post)
        self.assertFalse(post.retry_button.sensitive)
        self.assertIn('未重发', post.message)

    def test_lost_page_offers_route_reconnect_before_a_separate_get_retry(self):
        browser = ControlTests().browser()
        browser.route = 'nym'
        browser.context = None
        browser.route_label = Widget()
        browser.cancel_button, browser.reconnect_button = Widget(), Widget()
        state = dict(ready=False, connecting=False, retry=True, ticket=17)
        calls = []
        browser.controller = types.SimpleNamespace(
            ready=lambda: state['ready'], status=lambda: '线路暂不可用',
            is_connecting=lambda: state['connecting'], can_retry=lambda: state['retry'],
            new_reply_offer=lambda: state['ticket'], reconnect=lambda **kw: calls.append(kw))
        browser.search = types.SimpleNamespace(allows=lambda _: True)
        browser._sync = lambda: None
        browser._tabs_changed = lambda: None
        browser._revoke = lambda: None
        browser._make_context = lambda: setattr(browser, 'context', object())
        browser._load = lambda *args: calls.append(args)
        page = ui.Tab(None, Widget(), Widget(), home=False, failed=True, lost_route=True,
                      pending_url='https://example.org/stop', pending_method='GET',
                      error_label=Widget(), retry_button=Widget(), reconnect=Widget())
        browser.tabs = [page]
        browser._error_actions(page, True)
        browser._poll()
        self.assertTrue(page.reconnect.is_visible)
        self.assertFalse(page.retry_button.is_visible)
        self.assertEqual(page.reconnect.text, '新会话重连')
        browser.reply_offer = 18
        browser._reconnect_from_error(page)
        self.assertEqual(calls, [])
        browser.reply_offer = 17
        browser._reconnect_from_error(page)
        browser._reconnect_from_error(page)
        self.assertEqual(calls, [{'new_reply':17}])
        self.assertFalse(page.reconnect.is_visible)
        state.update(retry=False, connecting=True, ticket=None)
        browser._poll()
        self.assertIsNone(browser.route_label.tooltip)
        self.assertFalse(page.reconnect.is_visible)
        state.update(ready=True, connecting=False)
        browser._poll()
        self.assertFalse(page.lost_route)
        self.assertFalse(page.reconnect.is_visible)
        self.assertTrue(page.retry_button.is_visible)
        browser._reconnect_from_error(page)
        self.assertEqual(calls, [{'new_reply':17}])
        browser.retry(page)
        self.assertEqual(calls[-1], (page, page.pending_url))

    def test_poll_shows_only_actionable_connection_controls_without_replay(self):
        browser = ControlTests().browser()
        state = {'ready': True, 'connecting': False, 'retry': False}
        browser.controller = types.SimpleNamespace(ready=lambda: state['ready'], status=lambda: '真实控制器状态fixture',
            is_connecting=lambda: state['connecting'], can_retry=lambda: state['retry'])
        browser.route_label = Widget()
        browser.cancel_button, browser.reconnect_button = Widget(), Widget()
        browser._sync = lambda: None
        browser._poll()
        self.assertFalse(browser.cancel_button.is_visible)
        self.assertFalse(browser.reconnect_button.is_visible)
        browser.context = None
        state.update(ready=False, connecting=True, retry=False)
        browser._poll()
        self.assertTrue(browser.cancel_button.is_visible)
        self.assertFalse(browser.reconnect_button.is_visible)
        state.update(connecting=False, retry=True)
        browser._poll()
        self.assertFalse(browser.cancel_button.is_visible)
        self.assertTrue(browser.reconnect_button.is_visible)
        tab = ui.Tab(None, None, None, pending_url='https://example.org/known-get', pending_method='GET')
        browser.tabs = [tab]
        loads = []
        browser._load = lambda *args: loads.append(args)
        browser._make_context = lambda: setattr(browser, 'context', object())
        state.update(ready=True, retry=False)
        browser._poll()
        self.assertFalse(loads)  # Ready notification is not permission to replay.
        browser.retry(tab)
        self.assertEqual(loads, [(tab, 'https://example.org/known-get')])
        tab.pending_method = 'POST'
        browser.retry(tab)
        self.assertEqual(len(loads), 1)

    def test_registration_hold_removes_every_retry_but_keeps_the_document(self):
        from unittest.mock import Mock
        browser = ControlTests().browser()
        browser.route = 'nym'
        browser.context = None
        browser.user_disconnected = True
        browser.route_label = Widget()
        browser.cancel_button, browser.reconnect_button = Widget(), Widget()
        browser._sync = Mock()
        hold = '网关注册结果未确认。请保留现有资料。'
        browser.controller = types.SimpleNamespace(ready=lambda: False, status=lambda: hold,
            is_connecting=lambda: False, can_retry=lambda: False, retry_hold=lambda: hold,
            reconnect=Mock(), new_reply_offer=Mock())
        browser.tabs = [ui.Tab(None, Widget(), Widget(), home=False, failed=True, lost_route=True,
                              pending_url='https://example.org/', pending_method='GET',
                              error_label=Widget(), error_headline=Widget(), retry_button=Widget(),
                              reconnect=Widget()) for _ in range(2)]
        for tab in browser.tabs:
            browser._error_actions(tab, False)
        browser._poll()
        self.assertIn(hold, browser.route_label.text)
        self.assertFalse(browser.reconnect_button.is_visible)
        for tab in browser.tabs:
            self.assertEqual(tab.error_label.text, hold)
            self.assertFalse(tab.reconnect.is_visible or tab.retry_button.is_visible)
            self.assertEqual(tab.pending_url, 'https://example.org/')
            browser._reconnect_from_error(tab)
        browser.controller.reconnect.assert_not_called()
        browser.controller.new_reply_offer.assert_not_called()

    def test_reconnecting_updates_revoked_tabs_without_enabling_network_or_replaying(self):
        for route in ('tor', 'nym'):
            browser = ControlTests().browser()
            browser.route = route
            browser.search = types.SimpleNamespace(allows=lambda _: True)
            browser._sync = lambda: None
            browser.dialogs, browser.context_signal = set(), None
            browser.route_label, browser.cancel_button, browser.reconnect_button = Widget(), Widget(), Widget()
            state = dict(ready=False, connecting=False, retry=True)
            browser.controller = types.SimpleNamespace(ready=lambda: state['ready'],
                status=lambda: '正在验证 HTTPS', is_connecting=lambda: state['connecting'],
                can_retry=lambda: state['retry'])
            calls = []
            browser._load = lambda *args: calls.append(args)
            browser._make_context = lambda: setattr(browser, 'context', object())
            browser.tabs = [ui.Tab(None, Widget(), Widget(), url='https://example.org/' + kind,
                                   home=False, committed=True, safe_restore=kind == 'get',
                                   error_label=Widget(), error_headline=Widget(), retry_button=Widget(),
                                   request_methods={}) for kind in ('get', 'post')]
            get, post = browser.tabs
            browser._poll()
            self.assertIsNone(browser.context)
            self.assertTrue(get.lost_route)
            state.update(connecting=True, retry=False)
            browser._poll()
            for tab in browser.tabs:
                self.assertIn('正在重新连接', tab.error_headline.text)
                self.assertIn(ui.route_name(route), tab.error_headline.text)
                self.assertNotIn('已中断', tab.error_label.text)
                self.assertFalse(tab.retry_button.sensitive)
                self.assertNotIn('example', tab.title)
            self.assertEqual(browser._page_status(get), '此网页 · ' + get.error_label.text)
            state.update(connecting=False, retry=True)
            browser._poll()
            self.assertEqual(get.error_headline.text, '连接已中断')
            self.assertIn('重新连接', get.error_label.text)
            self.assertFalse(get.retry_button.sensitive)
            state.update(ready=True, retry=False)
            browser._poll()
            self.assertTrue(get.retry_button.sensitive)
            self.assertFalse(post.retry_button.sensitive)
            self.assertEqual(calls, [])
            browser.retry(get)
            self.assertEqual(calls, [(get, 'https://example.org/get')])

    def test_nym_retired_reply_store_requires_shown_action_no_auto_replay(self):
        browser = ControlTests().browser()
        browser.route, browser.private, browser.context = 'nym', True, None
        browser.route_label = Widget()
        browser.cancel_button, browser.reconnect_button = Widget(), Widget()
        requests = []
        state = {'ticket': 17}
        browser.controller = types.SimpleNamespace(
            ready=lambda: False, status=lambda: '连接中断', can_retry=lambda: True,
            is_connecting=lambda: False, new_reply_offer=lambda: state['ticket'],
            reconnect=lambda **kw: requests.append(kw))
        browser._revoke = lambda: None
        browser._sync = lambda: None
        browser._poll()
        self.assertEqual(requests, [])
        self.assertEqual(browser.reconnect_button.text, '新会话重连')
        self.assertIn('不会重发', browser.route_label.text)
        state['ticket'] = 18
        browser._reconnect()
        self.assertEqual(requests, [{'new_reply':17}])
        state['ticket'] = None
        browser._poll()
        self.assertEqual(browser.reconnect_button.text, '重新连接')

    def test_reconnect_cannot_destroy_connected_context(self):
        browser = self._controller()
        calls = []
        browser._ready = lambda: True
        browser._revoke = lambda: calls.append('revoke')
        browser.controller = types.SimpleNamespace(can_retry=lambda: True,
                                                    reconnect=lambda: calls.append('reconnect'))
        browser._reconnect()
        self.assertFalse(calls)
        browser._ready = lambda: False
        browser._reconnect()
        self.assertEqual(calls, ['revoke', 'reconnect'])


class StandardFirstPageTests(unittest.TestCase):
    url = 'https://example.org/results?q=owned'

    def opening(self, initial='GET', response='GET', matched=True, committed=False, private=False):
        from unittest.mock import Mock
        b = ControlTests().browser()
        b.private, b.route = private, 'tor' if private else 'standard'
        b.controller.ready = lambda: True
        b.store = None
        b.Gtk, b.W, b.search = Mock(), Mock(), Mock()
        b.search.allows.side_effect = lambda uri: uri == self.url
        b._tabs_changed, b._sync, b._notice = Mock(), Mock(), Mock()
        b._button = lambda text, action, *args: Mock(action=action)
        view = Mock()
        view.get_uri.return_value = self.url
        view.is_loading.return_value = True
        view.get_title.return_value = 'Example'
        view.get_mapped.return_value = True
        tab = ui.Tab(None, Widget(), Widget(), view=view, home=False, committed=committed,
                     spinner=Mock(), loading_label=Widget(), error_label=Widget(), retry_button=Widget(),
                     request_methods={self.url: 'GET'}, pending_method=initial, pending_url=self.url,
                     response_method=response, response_url=self.url if matched else '', response_status=200)
        tab.first_host = Mock()
        b.tabs = [tab]
        b._load_changed(view, b.W.LoadEvent.COMMITTED, tab)
        return b, tab, view

    @staticmethod
    def paint(view, reply='{"available":true,"painted":true}'):
        value = view.evaluate_javascript_finish.return_value
        value.is_string.return_value = True
        value.to_string.return_value = reply
        view.evaluate_javascript.call_args.args[-2](view, object())

    def test_first_page_second_boundary_is_anchored_to_navigation_start(self):
        import math
        b, tab, _ = self.opening()
        first = tab.first
        # On short-uptime systems the difference can be 136.99999999999997.
        first.since = 119.001
        boundary = first.since + 137
        b._update_first(tab, math.nextafter(boundary, -math.inf))
        self.assertEqual(first.seconds, 136)
        b._update_first(tab, boundary)
        self.assertEqual(first.seconds, 137)
        self.assertIn('137 秒', first.label.set_text.call_args.args[0])
        b._update_first(tab, math.nextafter(boundary, math.inf))
        self.assertEqual(first.seconds, 137)
        self.assertIs(tab.first, first)

    def test_commit_keeps_live_webview_and_progress_until_paint(self):
        b, tab, view = self.opening()
        self.assertEqual(tab.stack.visible, 'web')
        tab.first_host.pack_start.assert_called_once()
        first = tab.first
        self.assertEqual(view.evaluate_javascript.call_args.args[:3],
                         (ui.PAINT_BOOLEAN_SCRIPT, -1, ui.PAINT_WORLD))
        b._update_first(tab, first.since + 137)
        self.assertIn('137 秒', first.label.set_text.call_args.args[0])
        self.assertNotIn('owned', first.label.set_text.call_args.args[0])
        view.evaluate_javascript.assert_called_once()
        self.paint(view, '{"available":true,"painted":false}')
        self.assertIs(tab.first, first)
        b._update_first(tab, first.since + 138)
        self.paint(view)
        self.assertIsNone(tab.first)
        first.row.destroy.assert_called_once()
        self.assertTrue(view.is_loading())
        view.stop_loading.assert_not_called()
        view.load_uri.assert_not_called()

    def test_escape_race_keeps_manual_get_only_and_retry_is_single_use(self):
        b, tab, view = self.opening()
        first = tab.first
        def stopped():
            view.is_loading.return_value = False
            b._load_changed(view, b.W.LoadEvent.FINISHED, tab)
        view.stop_loading.side_effect = stopped
        b.reload_stop()
        self.paint(view)
        self.assertTrue(tab.stopped)
        self.assertIs(tab.first, first)
        self.assertFalse(tab.safe_restore)
        self.assertEqual(tab.stack.visible, 'web')
        self.assertIn('已停止', first.label.set_text.call_args.args[0])
        first.retry.set_visible.assert_called_with(True)
        view.load_uri.assert_not_called()
        first.retry.action()
        first.retry.action()
        view.load_uri.assert_called_once_with(self.url)
        self.assertIsNone(tab.first)
        view.is_loading.return_value = True
        b._load_changed(view, b.W.LoadEvent.STARTED, tab)
        tab.response_method, tab.response_url = 'GET', self.url
        b._load_changed(view, b.W.LoadEvent.COMMITTED, tab)
        self.assertIsNotNone(tab.first)
        self.assertIsNot(tab.first, first)
        view.get_snapshot.assert_not_called()

    def test_retry_has_a_loading_surface_and_can_be_stopped_before_commit(self):
        b, tab, view = self.opening()
        error = types.SimpleNamespace(matches=lambda *_: False, message='offline')
        b._load_failed(view, None, self.url, error, tab)
        self.assertTrue(tab.retry_button.is_visible)
        self.assertFalse(b._can_return(tab))
        b.retry(tab)
        b._load_changed(view, b.W.LoadEvent.STARTED, tab)
        self.assertEqual(tab.stack.visible, 'loading')
        self.assertIsNone(tab.first)
        view.get_snapshot.assert_not_called()
        b.reload_stop()
        self.assertEqual(tab.stack.visible, 'home')
        self.assertFalse(tab.safe_restore)
        view.load_uri.assert_called_once_with(self.url)
        b._load_changed(view, b.W.LoadEvent.FINISHED, tab)
        self.assertEqual(tab.stack.visible, 'home')

    def test_stale_completion_and_background_tab_cannot_retire_new_hint(self):
        b, tab, view = self.opening()
        first = tab.first
        old = view.evaluate_javascript.call_args.args[-2]
        first.stop.action()
        view.is_loading.return_value = False
        first.retry.action()
        view.is_loading.return_value = True
        b._load_changed(view, b.W.LoadEvent.STARTED, tab)
        tab.response_method, tab.response_url = 'GET', self.url
        b._load_changed(view, b.W.LoadEvent.COMMITTED, tab)
        current = tab.first
        b.tabs.insert(0, ui.Tab(None, Widget(), Widget()))
        self.paint(view)
        b._update_first(tab, current.since + 15)
        self.assertEqual(view.evaluate_javascript.call_count, 2)
        b.tabs.pop(0)
        old(view, object())
        self.assertIs(tab.first, current)
        b._update_first(tab, current.since + 16)
        self.paint(view)
        self.assertIsNone(tab.first)

    def test_stop_never_replays_a_form_unknown_or_unmatched_get(self):
        for args in [('POST', 'GET', True), ('GET', 'POST', True), ('GET', '', True), ('GET', 'GET', False)]:
            with self.subTest(args=args):
                b, tab, view = self.opening(*args)
                first = tab.first
                first.stop.action()
                view.stop_loading.assert_called_once()
                view.is_loading.return_value = False
                first.retry.set_visible.assert_called_with(False)
                first.retry.action()
                b.reload_stop()
                view.reload.assert_not_called()
                view.load_uri.assert_not_called()
                first.home.action()
                self.assertTrue(tab.home)
                self.assertEqual(tab.stack.visible, 'home')
                self.assertIsNone(tab.first)

    def test_inactive_changed_or_late_buttons_cannot_navigate(self):
        b, tab, view = self.opening()
        first = tab.first
        view.is_loading.return_value = False
        first.stop.action()
        view.reload.assert_not_called()
        view.is_loading.return_value = True
        b.reload_stop()
        view.is_loading.return_value = False
        b.tabs = []
        first.retry.action()
        b.tabs = [tab]
        tab.editing, tab.draft = True, 'keep'
        first.retry.action()
        self.assertEqual(tab.draft, 'keep')
        tab.editing = False
        view.get_uri.return_value = 'https://example.org/replaced'
        first.retry.action()
        view.load_uri.assert_not_called()
        b._uri(tab)
        self.assertIsNone(tab.first)

    def test_unsupported_timing_and_late_paint_do_not_hide_real_errors(self):
        b, tab, view = self.opening()
        first = tab.first
        self.paint(view, '{"available":false,"painted":false}')
        b._update_first(tab, first.since + 30)
        view.evaluate_javascript.assert_called_once()
        self.assertIs(tab.first, first)
        view.is_loading.return_value = False
        b._load_changed(view, b.W.LoadEvent.FINISHED, tab)
        self.assertIsNone(tab.first)
        self.assertEqual(tab.stack.visible, 'web')
        b, tab, view = self.opening()
        b._tls_failed(view, self.url, None, None, tab)
        self.paint(view)
        self.assertIsNone(tab.first)
        self.assertEqual(tab.stack.visible, 'error')
        self.assertFalse(tab.retry_button.is_visible)
        view.load_uri.assert_not_called()

    def test_frame_action_cannot_authorize_post_commit_retry(self):
        for method, allowed in [('POST', False), ('GET', True)]:
            b, tab, view = self.opening(response=method)
            error = types.SimpleNamespace(matches=lambda *_: False, message='offline')
            b._load_failed(view, None, self.url, error, tab)
            self.assertEqual(tab.stack.visible, 'error')
            self.assertEqual(tab.retry_button.is_visible, allowed)
            self.assertIsNone(tab.first)
            view.load_uri.assert_not_called()

    def test_no_first_page_bar_for_prior_page_or_private_mode(self):
        for args in [{'committed': True}, {'private': True}]:
            b, tab, view = self.opening(**args)
            tab.first_host.pack_start.assert_not_called()
            view.evaluate_javascript.assert_not_called()


class PageStatusTests(unittest.TestCase):
    def setup_browser(self):
        browser = ControlTests().browser()
        browser.notice_tab = None
        browser.notice_until = 0
        return browser

    def view(self, uri, loading=False):
        return types.SimpleNamespace(get_uri=lambda: uri, is_loading=lambda: loading)

    def test_new_tab_and_popup_never_inherit_previous_http200(self):
        browser = self.setup_browser()
        previous = ui.Tab(None, None, None, view=self.view('https://cn.bing.com/search?q=owned'),
                          home=False, url='https://cn.bing.com/search?q=owned', committed=True,
                          committed_response_url='https://cn.bing.com/search?q=owned', committed_status=200)
        blank = ui.Tab(None, None, None)
        browser.current = lambda: previous
        browser._sync_status()
        self.assertIn('cn.bing.com · HTTP 200', browser.status.text)
        browser.current = lambda: blank
        browser._sync_status()
        self.assertEqual(browser.status.text, '')
        self.assertFalse(browser.status.is_visible)
        popup = ui.Tab(None, None, None, view=self.view('https://example.org/new', True),
                       home=False, pending_url='https://example.org/new')
        browser.current = lambda: popup
        browser._sync_status()
        self.assertIn('example.org', browser.status.text)
        self.assertNotIn('HTTP 200', browser.status.text)
        self.assertNotIn('bing.com', browser.status.text)

    def test_http_status_only_for_matching_committed_response(self):
        browser = self.setup_browser()
        current = ui.Tab(None, None, None, view=self.view('https://example.org/new'), home=False,
                         url='https://example.org/new', committed=True,
                         committed_response_url='https://cn.bing.com/old', committed_status=200)
        self.assertNotIn('HTTP 200', browser._page_status(current))
        current.committed_response_url = current.url
        self.assertIn('HTTP 200', browser._page_status(current))
        current.url += '#fragment'
        current.view = self.view(current.url)
        self.assertIn('HTTP 200', browser._page_status(current))
        current.view = self.view('https://other.example/uncommitted')
        self.assertEqual(browser._page_status(current), '')

    def test_notice_and_background_finish_cannot_overwrite_selected_tab(self):
        browser = self.setup_browser()
        previous = ui.Tab(None, None, None, view=self.view('https://example.org/'), home=False,
                          url='https://example.org/', committed=True)
        selected = ui.Tab(None, None, None)
        browser.current = lambda: previous
        browser._notice('HTTP 200 · previous fixture', previous)
        browser.current = lambda: selected
        browser._sync_status()
        self.assertEqual(browser.status.text, '')
        browser.tabs = [previous, selected]
        browser.W = types.SimpleNamespace(LoadEvent=types.SimpleNamespace(STARTED=1, COMMITTED=2, FINISHED=3))
        browser._available = lambda: True
        browser._title = lambda *_: None
        browser._persist = lambda: None
        browser.store = None
        browser._load_changed(previous.view, 3, previous)
        self.assertEqual(browser.status.text, '')

    def test_component_close_does_not_quit_missing_gtk_loop(self):
        browser = self.setup_browser()
        browser.destroying = False
        browser._persist = lambda: None
        browser.timer = None
        browser.dialogs = set()
        browser.downloads = {}
        browser.download_views = {}
        browser.tabs = []
        browser.context = None
        browser.context_signal = None
        browser.closed_tabs = []
        browser.store = None
        browser.Gtk = types.SimpleNamespace(main_level=lambda: 0,
            main_quit=lambda: self.fail('gtk_main_quit must not run without a loop'))
        browser._close()
        self.assertTrue(browser.destroying)

    def test_stale_terminated_process_cannot_replace_new_page(self):
        browser = self.setup_browser()
        old, new = object(), object()
        tab = ui.Tab(None, None, None, view=new)
        browser.tabs = [tab]
        browser._error = lambda *_a, **_k: self.fail('Stale process must not replace a new page')
        browser._process_terminated(old, 'terminated', tab)


class UsabilityTests(unittest.TestCase):
    def test_error_page_does_not_offer_dead_links_or_an_empty_retry(self):
        browser = ControlTests().browser()
        tab = ui.Tab(None, Widget(), Widget(), error_label=Widget(), retry_button=Widget(),
                     pending_method='GET', error_return=Widget())
        browser.tabs = [tab]
        browser._sync = lambda: None
        browser.current = lambda: tab
        called = []
        browser._load = lambda *_: self.fail('Returning from an error must not fetch')
        browser.go_back = lambda: called.append('back')
        browser.show_home = lambda: called.append('home')
        browser._error(tab, '私密网页加载失败')
        self.assertFalse(tab.retry_button.is_visible)
        self.assertFalse(tab.retry_button.sensitive)
        self.assertEqual(tab.error_return.text, '返回新标签页')
        browser._leave_error(tab)
        self.assertEqual(called, ['home'])
        tab.view = types.SimpleNamespace(can_go_back=lambda: False)
        tab.committed = True
        browser._error(tab, '网络连接中断', retry=False)
        self.assertEqual(tab.error_return.text, '返回上一页')
        browser._leave_error(tab)
        self.assertEqual(called, ['home', 'back'])
        tab.failed = False
        browser._leave_error(tab)
        tab.failed = True
        browser.current = lambda: None
        browser._leave_error(tab)
        self.assertEqual(called, ['home', 'back'])

    def test_route_panel_uses_only_the_visible_offer_and_current_tab(self):
        from unittest.mock import Mock
        browser = ControlTests().browser()
        browser.tabs = [ui.Tab(None, Widget(), Widget())]
        browser.route = 'nym'
        tab = browser.current()
        picker = browser._picker = Mock(spec=['destroy'])
        browser.reply_offer = object()
        browser.reconnect_button = Mock()
        browser.reconnect_button.get_visible.return_value = True
        browser._reconnect = Mock()
        browser._retry_from_panel(picker, tab, None)
        browser._retry_from_panel(picker, object(), browser.reply_offer)
        browser._retry_from_panel(object(), tab, browser.reply_offer)
        browser.reconnect_button.get_visible.return_value = False
        browser._retry_from_panel(picker, tab, browser.reply_offer)
        browser._reconnect.assert_not_called()
        browser.reconnect_button.get_visible.return_value = True
        browser._retry_from_panel(picker, tab, browser.reply_offer)
        browser._retry_from_panel(picker, tab, browser.reply_offer)
        browser._reconnect.assert_called_once()
        picker.destroy.assert_called_once()

    def test_connection_panel_shows_blocked_stage_without_inspecting_a_page(self):
        from unittest.mock import Mock
        browser = ControlTests().browser()
        tab = ui.Tab(None, Widget(), Widget(), view=Mock(), committed=True)
        browser.tabs = [tab]
        picker = browser._picker = Mock()
        browser.controller.connection_details = Mock()
        browser.controller.connection_stage = Mock(return_value='Nym 首次注册网关\ngateway_tls_or_wss_timeout')
        extra = Widget()
        browser._read_route_detail(picker, tab, extra, False)
        browser.controller.connection_stage.assert_not_called()
        browser._read_route_detail(picker, tab, extra, True)
        self.assertIn('gateway_tls_or_wss_timeout', extra.text)
        self.assertNotIn('再展开', extra.text)
        browser.controller.connection_details.assert_not_called()
        tab.view.evaluate_javascript.assert_not_called()

    def test_route_panel_discards_late_interface_readback(self):
        from unittest.mock import Mock
        browser = ControlTests().browser()
        view = Mock()
        tab = ui.Tab(None, Widget(), Widget(), view=view, committed=True, url='https://example.org/')
        browser.tabs = [tab]
        picker = browser._picker = Mock()
        browser.controller.connection_details = Mock(return_value=(3, True))
        extra = Widget()
        browser._read_route_detail(picker, tab, extra, True)
        self.assertIn('没有可核对', extra.text)
        browser.controller.connection_details.assert_not_called()
        browser.controller.ready = lambda: True
        browser._read_route_detail(picker, tab, extra, False)
        view.evaluate_javascript.assert_not_called()
        browser._read_route_detail(picker, tab, extra, True)
        self.assertIn('3 个 TCP', extra.text)
        done = view.evaluate_javascript.call_args.args[-2]
        browser._read_route_detail(picker, tab, extra, False)
        done(view, None)
        self.assertEqual(extra.text, '')
        browser._read_route_detail(picker, tab, extra, True)
        done = view.evaluate_javascript.call_args.args[-2]
        tab.url = 'https://example.org/another'
        done(view, None)
        picker.destroy.assert_called_once()
        self.assertIsNone(browser._picker)

    def test_connection_details_inspect_only_booleans(self):
        self.assertEqual(ui.shortcut_action('I', control=True, shift=True), 'connection')
        self.assertIsNone(ui.shortcut_action('I', control=True, shift=True, alt=True))
        self.assertIn('未暴露', ui.rtc_surface_description('[false,false,false]'))
        self.assertIn('检测到', ui.rtc_surface_description('[false,true,false]'))
        for raw in ('[false,false]', '[false,0,false]', '[]', None, '{', '["secret",false,false]'):
            self.assertIn('未知', ui.rtc_surface_description(raw))
        self.assertNotRegex(ui.RTC_SURFACE_SCRIPT, r'fetch\(|new |document\.|location|\.open\(')

    def test_retry_before_any_context_keeps_blank_tab_and_local_text(self):
        browser = ControlTests().browser()
        browser.context = browser.manager = browser.context_signal = None
        browser.dialogs = set()
        browser.tabs = [ui.Tab(None, Widget(), Widget(), error_label=Widget(),
            draft='first query', editing=True, retry_button=Widget(), request_methods={})]
        tab = browser.tabs[0]
        browser.current = lambda: tab
        browser._sync = lambda: None
        calls = []
        browser.controller = types.SimpleNamespace(ready=lambda:False, can_retry=lambda:True,
            reconnect=lambda: calls.append('reconnect'))
        browser._reconnect()
        self.assertEqual(calls, ['reconnect'])
        self.assertTrue(tab.home)
        self.assertFalse(tab.failed)
        self.assertEqual(tab.draft, 'first query')
        self.assertEqual(tab.title,'新标签页')

    def test_ready_label_includes_mode_only_once(self):
        self.assertEqual(ui.connection_status('nym',True,False,False,'Nym · 已连接'),'Nym · 已连接')
        self.assertEqual(ui.connection_status('standard',True,False,False,'普通网络'),'普通 · 已就绪')
        self.assertEqual(ui.connection_status('tor', False, True, False, 'Tor · 正在验证 HTTPS 连接 · 45 秒'),
                         'Tor · 正在连接 · 可取消 · 正在验证 HTTPS 连接 · 45 秒')
        self.assertIn('Nym · ', ui.connection_status('tor', False, False, False, 'Nym · 独立连接已停止'))

    def test_preview_alias_is_exact_and_not_a_navigation_rule(self):
        from unittest.mock import patch
        with patch.object(sys, 'path', [str(MODULE.parents[1]), *sys.path]):
            self._check_pinned_alias()

    def _check_pinned_alias(self):
        host = 'duckduckgogg42xjoc72x3sjasowoarfbgcmvfimaftt6twagswzczad.onion'
        self.assertEqual(ui.display_site_label(host), 'DuckDuckGo · onion')
        for different in ('test.' + host, host + '.example.org', 'a' + host[1:], 'example.org'):
            self.assertEqual(ui.display_site_label(different), different)

    def test_long_route_status_remains_complete_and_separate_from_page(self):
        detail = '正在等待本模式的网络连接完成，请稍候；不会切换为普通直连。' * 4
        summary = ui.connection_status('tor', False, True, False, detail)
        self.assertIn('Tor · 正在连接', summary)
        self.assertIn(detail, summary)
        ordinary = ui.connection_status('standard', True, False, False, '普通连接就绪')
        self.assertIn('已就绪', ordinary)
        self.assertNotIn('已连接', ordinary)
        self.assertIn('已连接', ui.connection_status('tor', True, False, False))
        self.assertIn('已连接', ui.connection_status('nym', True, False, False))
        self.assertIn('可重新连接', ui.connection_status('nym', False, False, True, '后端已退出'))
        self.assertIn('未连接', ui.connection_status('nym', False, False, False, '已取消'))

    def test_ready_poll_never_offers_cancel_or_reconnect_even_with_stale_flags(self):
        browser = ControlTests().browser()
        browser.controller = types.SimpleNamespace(ready=lambda: True, status=lambda: '后端真实详细状态',
            is_connecting=lambda: True, can_retry=lambda: True)
        browser.route_label = Widget()
        browser.cancel_button, browser.reconnect_button = Widget(), Widget()
        browser._sync = lambda: None
        browser._poll()
        self.assertIn('已连接', browser._route_summary)
        self.assertEqual(browser.route_label.text, '后端真实详细状态')
        self.assertIn('后端真实详细状态', browser.route_label.tooltip)
        self.assertFalse(browser.cancel_button.is_visible)
        self.assertFalse(browser.reconnect_button.is_visible)

    def test_stale_cancel_does_not_revoke_ready_context(self):
        browser = ControlTests().browser()
        browser.controller = types.SimpleNamespace(ready=lambda: True, is_connecting=lambda: False,
            cancel=lambda: self.fail('Ready context must not be cancelled'))
        browser._revoke = lambda: self.fail('Ready context must not be destroyed')
        browser._cancel()

    def test_connecting_cancel_uses_existing_order_and_reconnect_is_hidden(self):
        browser = ControlTests().browser()
        events=[]
        browser.context=None
        browser.controller=types.SimpleNamespace(ready=lambda: False, status=lambda: '等待后端',
            is_connecting=lambda: True, can_retry=lambda: True, cancel=lambda: events.append('cancel'))
        browser.route_label=Widget()
        browser.cancel_button, browser.reconnect_button=Widget(), Widget()
        browser._sync=lambda: None
        browser._revoke=lambda: events.append('revoke')
        browser._poll()
        self.assertTrue(browser.cancel_button.is_visible)
        self.assertFalse(browser.reconnect_button.is_visible)
        browser._cancel()
        self.assertEqual(events, ['revoke', 'cancel'])

    def test_menu_system_guidance_cannot_register_a_fake_callback(self):
        browser=ControlTests().browser()
        rows=[]
        class Item:
            def __init__(self, label):
                self.label, self.sensitive, self.callback=label, True, None
            def set_sensitive(self, value): self.sensitive=value
            def connect(self, name, callback): self.callback=callback
        class Menu:
            def append(self, item): rows.append(item)
            def show_all(self): pass
            def popup_at_widget(self, *args): pass
        browser.Gtk=types.SimpleNamespace(Menu=Menu, MenuItem=Item)
        browser.Gdk=types.SimpleNamespace(Gravity=types.SimpleNamespace(SOUTH_WEST=1,NORTH_WEST=2))
        callback=lambda *_: None
        browser._popup_menu(None, [('系统快捷键', None), ('真实菜单动作', callback)])
        self.assertFalse(rows[0].sensitive)
        self.assertIsNone(rows[0].callback)
        self.assertIs(rows[1].callback, callback)

    def test_failed_page_is_chinese_and_retains_original_detail(self):
        browser = ControlTests().browser()
        tab = ui.Tab(None, Widget(), Widget(), error_label=Widget(), retry_button=Widget(),
                     pending_method='POST')
        browser.tabs = [tab]
        browser._sync = lambda: None
        original = '网页加载失败：Could not resolve hostname: example.invalid'
        browser._error(tab, original, retry=True)
        self.assertIn('找不到', tab.error_label.text)
        self.assertEqual(tab.error_label.tooltip, original)
        self.assertEqual(tab.message, original)
        self.assertFalse(tab.retry_button.sensitive)
        self.assertIn('超时', ui.friendly_error('Connection timed out'))
        self.assertIn('证书', ui.friendly_error('TLS certificate validation failed'))
        safety = '已重开保存地址。未重放未知请求或表单；请在地址栏按回车明确打开地址。'
        self.assertEqual(ui.friendly_error(safety), safety)

    def test_last_download_dismissal_reclaims_the_page_without_hiding_other_rows(self):
        self.assertEqual(ui.shortcut_action('J', control=True), 'downloads')
        self.assertIsNone(ui.shortcut_action('j', control=True, alt=True))
        browser = ControlTests().browser()
        row1, row2 = Widget(), Widget()
        rows = [row1, row2]
        hidden, notices = [], []
        row1.destroy = lambda: rows.remove(row1)
        row2.destroy = lambda: rows.remove(row2)
        browser.download_box = types.SimpleNamespace(get_children=lambda: list(rows))
        browser.download_panel = types.SimpleNamespace(
            get_visible=lambda: not hidden, hide=lambda: hidden.append(True))
        browser._notice = notices.append
        browser._show_downloads = lambda: self.fail("empty download area must stay hidden")
        browser._dismiss_download_row(row1)
        self.assertEqual(rows, [row2])
        self.assertEqual(hidden, [])
        browser._dismiss_download_row(row2)
        self.assertTrue(hidden)
        browser._toggle_downloads()
        self.assertEqual(notices, ['尚无下载记录'])

    def test_proxy_failure_is_not_misreported_as_an_engine_or_certificate_error(self):
        browser = ControlTests().browser()
        tab = ui.Tab(None, Widget(), Widget(), error_label=Widget(), retry_button=Widget(),
                     pending_method='GET', pending_url='https://example.org/failure')
        browser.tabs = [tab]
        browser._sync = lambda: None
        original = '私密网页加载失败：SOCKSv5 connection not allowed by ruleset'
        browser._error(tab, original, retry=True)
        self.assertNotIn('SOCKS', tab.error_label.text)
        self.assertIn('代理', tab.error_label.text)
        self.assertEqual(tab.error_label.tooltip, original)
        self.assertTrue(tab.retry_button.sensitive)
        self.assertNotIn('证书', ui.friendly_error('TLS handshake timed out'))
        self.assertIn('超时', ui.friendly_error('TLS handshake timed out'))
        self.assertNotIn('证书', ui.friendly_error('Error performing TLS handshake'))
        self.assertIn('证书', ui.friendly_error('TLS certificate validation failed'))
        self.assertNotIn('SOCKS', ui.friendly_error('私密网页加载失败：SOCKSv5 proxy server failure'))
        self.assertIn('策略', ui.friendly_error('SOCKSv5 proxy connection not allowed by ruleset'))
        self.assertNotIn('公网地址', ui.friendly_error(original, route='nym'))
        self.assertNotIn('公网地址', ui.friendly_error(original, route='tor'))
        self.assertNotIn('公网地址', ui.friendly_error('HTTP 403', route='standard'))
        self.assertIn('公网地址', ui.friendly_error(original, route='standard'))
        self.assertNotIn('超时', ui.friendly_error('SOCKS5 connection denied by ruleset'))
        self.assertNotIn('Connection closed', ui.friendly_error('Connection closed unexpectedly'))
        self.assertNotIn('g-io-error', ui.friendly_error('私密网页加载失败：g-io-error-quark: other'))

    def test_stale_second_bookmark_dialog_delete_is_harmless(self):
        browser = ControlTests().browser()
        calls=[]
        browser.store = types.SimpleNamespace(data={'bookmarks': []}, save=lambda: calls.append('save'))
        widget = types.SimpleNamespace(destroy=lambda: calls.append('destroy'))
        browser._remove_bookmark({'url': 'https://example.org/'}, widget)
        self.assertEqual(calls, ['destroy'])

    def test_bookmark_save_failure_preserves_visible_and_memory_record(self):
        browser = ControlTests().browser()
        row={'url': 'https://example.org/', 'title': 'Owned'}
        def fail_save():
            raise OSError('read-only owned fixture')
        browser.store = types.SimpleNamespace(data={'bookmarks': [row]}, save=fail_save)
        widget = types.SimpleNamespace(destroy=lambda: self.fail('Uncommitted deletion must remain visible'))
        browser._remove_bookmark(row, widget)
        self.assertEqual(browser.store.data['bookmarks'], [row])
        self.assertIn('未删除', browser.status.text)

    def test_read_only_profile_never_claims_bookmark_add_or_delete(self):
        browser=ControlTests().browser()
        browser.private=False
        tab=ui.Tab(None,None,None,committed=True,url='https://example.org/',title='Owned')
        browser.current=lambda: tab
        row={'url':tab.url,'title':tab.title}
        browser.store=types.SimpleNamespace(writable=False,data={'bookmarks':[row]},
            save=lambda:self.fail('Read-only original must not be rewritten'))
        browser._bookmark()
        self.assertIn('未保存', browser.status.text)
        widget=types.SimpleNamespace(destroy=lambda:self.fail('Read-only deletion must remain visible'))
        browser._remove_bookmark(row,widget)
        self.assertIn('未删除', browser.status.text)
        self.assertEqual(browser.store.data['bookmarks'],[row])

    def test_failed_bookmark_add_restores_the_memory_list(self):
        browser=ControlTests().browser()
        browser.private=False
        tab=ui.Tab(None,None,None,committed=True,url='https://example.org/new',title='New')
        browser.current=lambda:tab
        old={'url':'https://example.org/old','title':'Old'}
        def fail_save():raise OSError('owned fixture cannot save')
        browser.store=types.SimpleNamespace(data={'bookmarks':[old]},save=fail_save)
        browser._bookmark()
        self.assertEqual(browser.store.data['bookmarks'],[old])
        self.assertIn('未保存',browser.status.text)

    def test_menu_explains_mode_selector_without_intercepting_system_shortcut(self):
        browser = ControlTests().browser()
        items=[]
        browser._popup_menu=lambda button, rows: items.extend(rows)
        browser._menu(None)
        target=[(name, callback) for name, callback in items if 'Ctrl+Alt+0' in name]
        self.assertEqual(len(target), 1)
        self.assertIsNone(target[0][1])
        self.assertIsNone(ui.shortcut_action('0', control=True, alt=True))
        self.assertTrue(any('Ctrl+L' in name for name, _ in items))


if __name__ == '__main__':
    unittest.main()
