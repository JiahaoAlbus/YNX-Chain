import unittest
from https_backend_flow import classification


class ClassifierTests(unittest.TestCase):
    def test_titled_js_shell_or_captcha_library_does_not_prove_results(self):
        self.assertEqual(classification('<title>query at DDG</title><script>const captcha=1;</script>')['pageState'],'no_results_observed')
    def test_challenge_form_dominates_result_links(self):
        r=classification('<title>DuckDuckGo</title><form action="//duckduckgo.com/anomaly.js"></form><a class="result__a">fixture</a>')
        self.assertTrue(r['captcha']);self.assertEqual(r['pageState'],'captcha')
    def test_real_result_link_selector(self):
        r=classification('<a class="result__a" href="https://example.test">public fixture</a>')
        self.assertEqual(r['resultLinks'],1);self.assertEqual(r['pageState'],'results_visible')


if __name__=='__main__':unittest.main()
