"""Page hints are transfer observations only, never authorization or replay."""
import unittest
from unittest.mock import Mock, patch
import test_browser as fixture

ui = fixture.ui


class Resource:
    def __init__(self):
        self.events = {}
        self.response = None

    def connect(self, event, callback):
        self.events[event] = callback

    def get_response(self):
        return self.response

    def fire(self, event):
        self.events[event](self)


class PageTransferTests(unittest.TestCase):
    def setUp(self):
        self.b = b = fixture.ControlTests().browser()
        self.v = view = Mock()
        b.W = Mock()
        self.t = tab = ui.Tab(Mock(), Mock(), Mock(), home=False, view=view)
        b.tabs = [tab]
        self.first = Resource()
        view.get_main_resource.return_value = self.first
        self.start()

    def start(self):
        with patch.object(ui.time, 'monotonic', return_value=100):
            self.b._observe_page_load(self.v, self.b.W.LoadEvent.STARTED, self.t)

    def observe(self, resource):
        request = Mock()
        self.b._observe_resource(self.v, resource, request, self.t)
        self.assertEqual(request.mock_calls, [])

    def test_header_completion_and_render_blockers_are_distinct(self):
        b, tab = self.b, self.t
        p = tab.transfers
        self.observe(self.first)
        self.assertIn('等待响应', p.detail())
        self.first.response = object()
        self.first.fire('notify::response')
        self.assertIn('接收尚未结束', p.detail())
        self.assertEqual(b._page_transfer_note(tab), '')
        with patch.object(ui.time, 'monotonic', return_value=101.75):
            b._observe_page_load(self.v, b.W.LoadEvent.COMMITTED, tab)
        self.assertIn('1.8 秒', p.detail())
        self.assertIn('等待主文档', b._page_transfer_note(tab))
        style = Resource()
        self.observe(style)
        self.first.fire('finished')
        self.assertIn('等待 1 项资源', b._page_transfer_note(tab))
        self.assertEqual((p.total, p.ended), (2, 1))
        style.fire('failed')
        style.fire('finished')
        style.fire('finished')
        self.assertEqual((p.total, p.ended, p.errors), (2, 2, 1))
        self.assertIn('失败或取消 1', p.detail())
        self.assertFalse(tab.committed)
        self.assertFalse(tab.safe_restore)
        self.v.load_uri.assert_not_called()

    def test_old_doc_and_view_do_not_touch_new_navigation(self):
        self.observe(self.first)
        previous = self.t.transfers
        self.start()
        self.first.fire('failed')
        self.first.fire('finished')
        self.b._observe_resource(Mock(), Resource(), Mock(), self.t)
        self.assertTrue(previous.terminal)
        self.assertEqual((self.t.transfers.total, previous.errors, previous.ended), (0, 0, 0))
        self.b._observe_page_load(self.v, self.b.W.LoadEvent.REDIRECTED, self.t)
        self.observe(self.first)
        self.b._forget_page_transfers(self.t)
        self.first.fire('failed')
        self.first.fire('finished')
        self.assertIsNone(self.t.transfers)
        self.assertEqual(self.b._page_transfer_note(self.t), '')

    def test_failure_never_becomes_success_or_replay(self):
        self.t.transfers.committed_at = 102.0
        self.observe(self.first)
        self.first.fire('failed')
        self.first.fire('finished')
        self.assertIn('未完成', self.b._page_transfer_note(self.t))
        self.assertNotIn('已接收', self.t.transfers.summary())
        self.assertEqual(self.t.pending_method, '')
        self.t.stopped = True
        self.assertEqual(self.b._page_transfer_note(self.t), '')
        self.observe(Resource())
        self.assertEqual(self.t.transfers.total, 1)

    def test_private_details_allow_only_error_identifiers_never_gerror_text(self):
        self.observe(self.first)
        redact = 'https://person.example/private'
        fail = Mock(domain='WebKitNetworkError', code=302, message=redact)
        self.first.events['failed'](self.first, fail)
        for domain, code in [(redact, 1), ('g-io-error-quark', True),
                             ('g-io-error-quark', 90000), ('g-io-error-quark', 24)]:
            r = Resource()
            self.observe(r)
            r.events['failed'](r, Mock(domain=domain, code=code, message=redact))
        detail = self.t.transfers.detail()
        self.assertNotIn(redact, detail)
        self.assertIn('WebKit 302', detail)
        self.assertIn('GIO 24', detail)
        self.assertNotIn('302', self.t.transfers.summary())

    def test_blank_handoff_and_resource_cap(self):
        self.t.opening = Mock(admitted=False)
        self.start()
        self.assertIsNone(self.t.transfers)
        self.t.opening.admitted = True
        self.start()
        self.observe(self.first)
        for _ in range(255):
            self.observe(Resource())
        extra = Resource()
        self.observe(extra)
        self.assertFalse(extra.events)
        self.first.fire('finished')
        self.assertIn('仅前 256', self.t.transfers.detail())
        self.assertEqual(self.t.transfers.summary(), '')


if __name__ == '__main__':
    unittest.main()
