#!/usr/bin/python3
"""Strict macOS listener DATA and completed-profile mode surface; no vendor/network."""
import importlib.util
from pathlib import Path
import time
import unittest

p=Path(__file__).with_name('normal_fresh_route.py');s=importlib.util.spec_from_file_location('completed_route_under_test',p);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)

class CompletedControls(unittest.TestCase):
 def test_actual_lsof_implicit_numeric_f_field(self):
  self.assertTrue(m.matches_listener_fields(['p73176','f3','n127.0.0.1:55104'],73176,55104))
  for fields in [['p73176','n127.0.0.1:55104'],['p73177','f3','n127.0.0.1:55104'],
                 ['p73176','ftext','n127.0.0.1:55104'],['p73176','f3','n*:55104'],
                 ['p73176','f3','n127.0.0.1:55104','n127.0.0.1:55104'],
                 ['p73176','f3','f4','n127.0.0.1:55104']]:
   self.assertFalse(m.matches_listener_fields(fields,73176,55104))
 def test_no_HTTP_000_is_data_not_TLS_or_success(self):
  import json
  value=dict(response_code='000',ssl_verify_result=0,proxy_used=1,remote_ip='127.0.0.1',time_total=60.006)
  parsed=m.parse_curl_metrics(json.dumps(value).encode());self.assertEqual(parsed['response_code'],0)
  self.assertNotEqual(parsed['response_code'],200)
  with self.assertRaises(json.JSONDecodeError):m.parse_curl_metrics(b'{"response_code":000,"ssl_verify_result":0,"proxy_used":1,"remote_ip":"127.0.0.1","time_total":60.006}')
  with self.assertRaises(ValueError):m.parse_curl_metrics(b'{"response_code":"200","response_code":"000","ssl_verify_result":0,"proxy_used":1,"remote_ip":"127.0.0.1","time_total":0.1}')
 def test_modern_stage_is_explicit_without_lease_extension(self):
  value=m.scope_data(Path('/not-executed-data'),int(time.time()),resume_completed=True,modern_stage=True)
  self.assertEqual(value['rfcClient'],'modern-stage');self.assertEqual(value['profileAction'],'run-only-completed')
  self.assertEqual(value['budgetSeconds'],360);self.assertEqual(value['cleanupReserveSeconds'],45)
 def test_run_only_is_explicit_new_scope_not_implicit_fresh_init(self):
  regular=m.scope_data(Path('/not-executed-data'),int(time.time()))
  resume=m.scope_data(Path('/not-executed-data'),int(time.time()),resume_completed=True)
  self.assertEqual(regular['profileAction'],'fresh');self.assertEqual(resume['profileAction'],'run-only-completed')
  self.assertEqual(resume['budgetSeconds'],360);self.assertEqual(resume['cleanupReserveSeconds'],45)
  self.assertEqual(resume['latestStart']-resume['notBefore'],900)
  self.assertEqual(resume['target'],'https://www.rfc-editor.org/rfc/rfc1928.txt')
  self.assertEqual(resume['ddgTarget'],'https://html.duckduckgo.com/html/?q=YNX%20browser')

if __name__=='__main__':unittest.main(verbosity=2)
