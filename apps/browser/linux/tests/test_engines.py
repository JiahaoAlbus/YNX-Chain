"""Linux address policy and real local Search regression. Network is never needed."""
import base64
from html.parser import HTMLParser
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
from urllib.parse import urlsplit, parse_qs

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from search.engines import Search, ONION, onion_domain, is_onion_address, _assets


class EnginesTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.s, self.t, self.n = [Search(x, self.home) for x in ("standard", "tor", "nym")]

    def test_real_addresses_and_modes(self):
        self.assertEqual(self.s.resolve("iana.org/domains/reserved"), ("url", "https://iana.org/domains/reserved"))
        self.assertTrue(self.s.resolve("例子.中国/检索?q=词")[1].startswith("https://xn--fsqu00a.xn--fiqs8s/"))
        self.assertTrue(onion_domain(ONION))
        self.assertEqual(self.t.resolve(ONION)[1], "https://" + ONION)
        self.assertEqual(self.t.resolve("http://" + ONION + "/a?b=1")[1], "http://" + ONION + "/a?b=1")
        self.assertEqual(self.t.resolve("HTTPS://WWW." + ONION.upper() + "/q")[1], "https://www." + ONION + "/q")
        self.assertFalse(self.t.allows("https://" + ONION.replace("duck", "luck", 1)))
        for search in (self.s, self.n):
            for text in [ONION, "//" + ONION, "foo " + ONION, "http://x.onion/", "x.onion.:80",
                         "A.OnIoN", "x。onion", "x%252eoni%6fn", "x.ONI%6fn", "http://x.onion@host.net",
                         "https://example.org/?url=http%3A%2F%2Fx.onion", "x%EF%BC%8Eonion", "x. onion"]:
                self.assertIn(search.resolve(text)[0], ("error", "onion"), text)
                self.assertFalse(search.allows(text))
        self.assertNotEqual(self.t.resolve("look up " + ONION)[0], "url")
        self.assertTrue(self.s.allows("https://www.iana.org/"))
        for url in ("javascript:alert(1)", "file:///var/tmp", "http://user:pass@host.org",
                    "http://[::1]/", "http://2130706433/", "http://127.1", "https://169.254.169.254"):
            self.assertFalse(self.n.allows(url))
            self.assertFalse(self.s.allows(url))

    def test_offer_tor_only_for_complete_hosts_never_for_mentions_or_searches(self):
        valid = (ONION, "//www." + ONION + "/docs", "https://" + ONION + ":8443/中文?q=a+b",
                 "http://" + ONION.upper() + "./", ONION + "/?q=hello")
        invalid = ("visit " + ONION, "https://example.org/?next=" + ONION,
                   "https://user@" + ONION, "https://" + ONION + "@example.org/",
                   "ftp://" + ONION, "https://" + ONION + ":65536/", "invalid.onion",
                   ONION[:-7] + "%2eonion", "hello world", "https://example.org", ONION + "\n")
        for text in valid:
            with self.subTest(text=text):
                self.assertTrue(is_onion_address(text))
                self.assertEqual(self.t.resolve(text)[0], 'url')
                for search in self.s, self.n:
                    self.assertEqual(search.resolve(text, 'local')[0], 'onion')
        for text in invalid:
            with self.subTest(text=text):
                self.assertFalse(is_onion_address(text))
                if 'onion' in text:
                    for search in self.s, self.n:
                        self.assertEqual(search.resolve(text)[0], 'error')

    def test_pref_and_query(self):
        self.assertEqual((self.s.default(), self.t.default(), self.n.default()), ("bing", "onion-lite", "ddg-lite"))
        text = "中文   & +?#% /é=完整"
        for s, host in [(self.s, "www.bing.com"), (self.t, ONION), (self.n, "lite.duckduckgo.com")]:
            kind, target = s.resolve(text)
            self.assertEqual(kind, "url")
            self.assertEqual(urlsplit(target).hostname, host)
            self.assertEqual(parse_qs(urlsplit(target).query)["q"], [text])
        self.t.set_default("google")
        self.assertEqual(self.t.default(), "google")
        self.assertEqual(urlsplit(self.t.resolve(text, "yandex")[1]).hostname, "yandex.com")
        self.assertEqual(parse_qs(urlsplit(self.t.resolve(text, "yandex")[1]).query)["text"], [text])
        self.assertEqual(Search("tor", self.home).default(), "google")
        self.assertEqual(Search("standard", self.home).default(), "bing")
        self.assertEqual(Search("nym", self.home).default(), "ddg-lite")
        self.assertNotIn("onion", self.n.engines())
        self.assertNotIn("firefox", self.s.engines())

    def test_legacy_user_choice_stays_full_even_on_upgrade(self):
        for engine, route, mode, host in ((self.t, 'tor', 'onion', ONION),
                                           (self.n, 'nym', 'ddg', 'duckduckgo.com')):
            self.assertEqual(urlsplit(engine.resolve('查询 & text')[1]).path, '/lite/')
            engine.set_default(mode)
            loaded = Search(route, self.home)
            self.assertEqual(loaded.default(), mode)
            target = urlsplit(loaded.resolve('查询 & text')[1])
            self.assertEqual((target.hostname, target.path), (host, '/'))
            self.assertEqual(parse_qs(target.query)['q'], ['查询 & text'])
        self.assertNotIn('onion-lite', self.s.engines())
        self.assertNotIn('onion-lite', self.n.engines())

    def test_custom(self):
        for t in ("http://example.org/?q={query}", "https://evil.org/{query}?q=f",
                  "https://example.org/?q={query}&%71=a", "https://example.org/?q=a{query}",
                  "https://example.org/?q={query}#ref", "https://not.onion/?q={query}",
                  "https://user@example.org/?q={query}"):
            with self.assertRaises(ValueError, msg=t):
                self.s.set_custom("自选搜索", t)
        self.s.set_custom("我的搜索", "https://example.org/search?ref=test&text={query}")
        self.s.set_default("custom")
        self.assertEqual(Search("standard", self.home).resolve("test + ?")[1],
                         "https://example.org/search?ref=test&text=test%20%2B%20%3F")
        self.assertEqual(self.n.custom(), ("", ""))
        self.s.pref.write_text("{}")
        self.assertEqual(Search("standard", self.home).resolve("sensitive text")[0], "error")

    def test_static_metadata(self):
        engine, catalog = _assets()
        self.assertIn("YNXSearchDocs", engine)
        self.assertEqual(len(json.loads(catalog)["documents"]), 11)

    def test_local_result_links_open_separately_without_referrer_or_query_fallback(self):
        class Links(HTMLParser):
            def __init__(self):
                super().__init__()
                self.anchors = []
            def handle_starttag(self, tag, attrs):
                if tag == 'a':
                    self.anchors.append(dict(attrs))
        hit = {'url': 'https://docs.python.org/3/library/sqlite3.html', 'title': 'sqlite3 documentation'}
        answer = {'state': 'ok', 'results': [hit], 'updatedAt': '2026-12-12', 'count': 11}
        query = 'sqlite3 <a href="https://unwanted.invalid/"> & 中文'
        for search in (self.s, self.t, self.n):
            with self.subTest(mode=search.route):
                selected = search.default()
                module = sys.modules[type(search).__module__]
                with patch.object(module, '_evaluate', return_value=answer) as evaluate:
                    kind, contents = search.resolve(query, 'local')
                self.assertEqual(kind, 'local')
                parser = Links()
                parser.feed(contents)
                self.assertEqual(parser.anchors, [{'target': '_blank', 'rel': 'noopener noreferrer',
                    'referrerpolicy': 'no-referrer', 'href': hit['url']}])
                self.assertIn("default-src 'none'", contents)
                self.assertNotIn('<script', contents)
                self.assertEqual(search.default(), selected)
                evaluate.assert_called_once_with(query, None)

    def test_unavailable_local_results_do_not_make_external_links_or_choose_another_engine(self):
        for search in (self.s, self.t, self.n):
            with self.subTest(mode=search.route):
                selected = search.default()
                module = sys.modules[type(search).__module__]
                with patch.object(module, '_evaluate', return_value={'state': 'unavailable'}) as evaluate:
                    kind, text = search.resolve('sqlite3', 'local')
                self.assertEqual(kind, 'error')
                self.assertIn('查询尚未发送', text)
                self.assertNotIn('https://', text)
                self.assertEqual(search.default(), selected)
                evaluate.assert_called_once_with('sqlite3', None)

    @unittest.skipUnless(sys.platform == "linux", "requires the actual Linux JavaScriptCore runtime")
    def test_real_local_search(self):
        for q, text in (("数据库", "sqlite3.html"), ("time zone", "zoneinfo.html"),
                        ("zip archive", "zipfile.html"), ("ynx空结果zzzzxxxx", "未找到匹配结果")):
            kind, contents = self.s.resolve(q, "local")
            self.assertEqual(kind, "local", contents[:160])
            self.assertIn(text, contents)
            self.assertNotIn("<script", contents)
            self.assertNotIn("https://www.bing.com", contents)
        self.s.root.mkdir(parents=True, exist_ok=True)
        self.s.observed.touch()
        self.assertEqual(self.s.resolve("数据库", "local")[0], "error")


if __name__ == "__main__":
    unittest.main()
