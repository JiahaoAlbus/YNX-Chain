"""Offline controller/storage tests. These do not claim GTK or VM acceptance."""
import importlib.util
import json
from pathlib import Path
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
        return browser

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
        tab = object()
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
        browser._revoke()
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
        browser.temporary_engine = None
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


if __name__ == '__main__':
    unittest.main()
