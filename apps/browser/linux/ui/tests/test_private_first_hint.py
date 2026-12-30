"""Offline first-private-page transitions using the existing WebKit/GTK stand-ins."""
import importlib.util
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    'ynx_first_page_fixture', Path(__file__).with_name('test_private_presentation.py'))
fixture = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = fixture
spec.loader.exec_module(fixture)
ui = fixture.ui


class FirstPageHintTests(unittest.TestCase):
    def setUp(self):
        self.browser, self.tab, self.view, _ = fixture.PresentationTests().browser(previous=False)
        self.panel = self.tab.opening.presentation
        self.view.uri = 'https://next.example/path?q=private#fragment'
        self.tab.pending_url = self.tab.response_url = self.view.uri
        self.tab.transfers = ui.PageTransfers(began=100, total=3, main_known=True,
                                              main_headers=True, committed_at=103)
        clock = patch.object(ui.time, 'monotonic', return_value=104)
        self.clock = clock.start()
        self.addCleanup(clock.stop)
        self.browser._load_changed(self.view, 2, self.tab)

    def test_wait_is_inline_until_real_paint_and_only_shows_host_and_observed_progress(self):
        align = self.browser.Gtk.Align
        self.assertEqual((self.panel.hint.halign, self.panel.hint.valign), (align.FILL, align.START))
        self.assertIn('first-page-hint', self.panel.hint.styles)
        self.assertIn('next.example', self.panel.first_site.text)
        self.assertIn('等待主文档', self.panel.message.text)
        self.assertTrue(self.panel.reveal.visible and self.panel.reveal.sensitive)
        self.assertFalse(self.view.sensitive)
        self.tab.transfers.main_ended = True
        self.tab.transfers.ended = 1
        self.clock.return_value = 340
        self.view.respond(False)
        self.assertIn('等待 2 项资源', self.panel.message.text)
        self.assertIn('240 秒', self.panel.message.text)
        self.assertNotIn('private', self.panel.first_site.text + self.panel.message.text)
        self.assertEqual((self.panel.hint.halign, self.panel.hint.valign), (align.FILL, align.START))
        self.assertFalse(self.panel.retired)
        self.browser._request_private_paint(self.tab, self.view, self.tab.opening, now=340)
        self.view.respond(True, index=1)
        self.assertTrue(self.panel.retired)
        self.assertEqual(self.panel.hint.destroyed, 1)
        self.assertEqual(self.panel.stage.destroyed, 0)
        self.assertIs(self.panel.stage.parent, self.tab.stack)
        self.assertEqual(self.panel.stage.children, [self.view])
        self.assertTrue(self.view.sensitive)
        self.assertIsNone(self.tab.opening)

    def test_failed_document_never_looks_in_progress_and_stop_does_not_retry(self):
        self.tab.transfers.main_failed = True
        self.view.respond(False)
        self.assertIn('未完成', self.panel.message.text)
        self.assertFalse(self.panel.spinner.visible)
        self.assertTrue(self.panel.reveal.visible)
        stop = next(child for child in self.panel.reveal.parent.children if child.text == '停止')
        stop.callback(None)
        self.assertTrue(self.tab.home)
        self.assertEqual(self.view.destroyed, 1)
        self.assertIsNone(self.tab.view)
        self.panel.reveal.callback(None)
        self.assertIsNone(self.tab.view)

    def test_no_paint_signal_keeps_explicit_show_and_never_claims_success(self):
        self.view.respond(False, available=False)
        self.assertFalse(self.panel.spinner.visible)
        self.assertIn('手动显示', self.panel.message.text)
        self.assertFalse(self.view.sensitive)
        self.panel.reveal.callback(None)
        self.assertTrue(self.view.sensitive)
        self.assertIn('按你的选择', self.browser.status.text)

    def test_uri_before_next_start_cannot_attach_a_stale_transfer_to_the_new_host(self):
        self.view.uri = 'https://replacement.example/new?q=draft'
        self.browser._uri(self.tab)
        self.assertEqual(self.panel.first_site.text, 'replacement.example')
        self.assertNotIn('等待主文档', self.panel.message.text)
        self.assertFalse(self.panel.reveal.visible or self.panel.reveal.sensitive)
        self.browser._load_changed(self.view, 1, self.tab)
        self.view.respond(True)
        self.assertIsNotNone(self.tab.opening)
        self.assertFalse(self.panel.reveal.visible)
        self.assertFalse(self.view.sensitive)


if __name__ == '__main__':
    unittest.main()
