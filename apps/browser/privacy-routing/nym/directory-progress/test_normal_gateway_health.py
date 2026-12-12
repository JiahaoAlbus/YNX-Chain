#!/usr/bin/python3
"""Narrow candidate DATA plus real owned-loopback transport controls; no public traffic."""
import copy
import datetime as dt
import importlib.util
import ipaddress
from pathlib import Path
import socket
import threading
import time
import types
import unittest
from unittest.mock import patch

HERE=Path(__file__).resolve().parent

def load(name,file):
 s=importlib.util.spec_from_file_location(name,HERE/file);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);return m

m=load('route_data','normal_fresh_route.py');h=load('gateway_health','normal_gateway_health.py');f=load('prior_fixture','test_normal_fresh_route.py')

class NewHealthControls(unittest.TestCase):
 def test_native443_is_filtered_before_rank_without_changing_snapshot_or_exit(self):
  value,keys=f.fixture();old=copy.deepcopy(value['basic']['nodes']['data'][0]);old.update(node_id=3,ed25519_identity_pubkey=keys[4]);old['entry']['wss_port']=9001
  detail=copy.deepcopy(value['described']['data'][0]);detail['node_id']=3;detail['description']['host_information']['keys']['ed25519']=keys[4];detail['description']['mixnet_websockets']['wss_port']=9001
  old['performance']='1';value['basic']['nodes']['data'].append(old);value['described']['data'].append(detail);original=copy.deepcopy(value)
  summary=types.SimpleNamespace(epoch=7,epoch_end_utc=dt.datetime.now(dt.timezone.utc)+dt.timedelta(hours=1))
  candidate=m.choose(value,summary,f.fixture_key_bytes,entry_port=443);control=m.choose(value,summary,f.fixture_key_bytes,entry_identity=keys[4])
  self.assertEqual(candidate['gateway']['port'],443);self.assertEqual(control['gateway']['port'],9001)
  self.assertEqual(candidate['requester'],control['requester']);self.assertEqual(value,original)
 def test_gateway_URL_default443_normalization_and_strict_rejections(self):
  for url in ['wss://gateway.example.com','wss://gateway.example.com/','wss://gateway.example.com:443','wss://gateway.example.com:443/']:
   self.assertTrue(m.matches_gateway_endpoint(url,'gateway.example.com',443),url)
  self.assertTrue(m.matches_gateway_endpoint('wss://gateway.example.com:9001/','gateway.example.com',9001))
  for url,port in [('wss://gateway.example.com/',9001),('wss://gateway.example.com:443/',9001),
                   ('wss://user@gateway.example.com:443',443),('wss://gateway.example.com:443/?',443),
                   ('wss://gateway.example.com:443/#',443),('wss://gateway.example.com/other',443),
                   ('ws://gateway.example.com:443/',443),('wss://gateway.example.com:9001/',443)]:
   self.assertFalse(m.matches_gateway_endpoint(url,'gateway.example.com',port),url)
 def test_unpublished_port_and_non_numeric_map_reject_before_socket(self):
  for change in [dict(port=9002),dict(addresses=['gateway.example.com']),dict(host='bad_host')]:
   endpoint=dict(purpose='gatewayWSS',scheme='wss',host='gateway.example.com',port=443,addresses=['8.8.8.8']);endpoint.update(change)
   with patch.object(h.socket,'socket',side_effect=AssertionError('must not create socket')):
    with self.assertRaises(ValueError):h.inspect(endpoint,time.time()+1)
 def test_actual_local_TCP_refused_classified_without_retry(self):
  listener=socket.socket();listener.bind(('127.0.0.1',0));port=listener.getsockname()[1];listener.close()
  endpoint=dict(purpose='gatewayWSS',scheme='wss',host='gateway.example.com',port=port,addresses=['127.0.0.1'])
  # Component-only lower I/O fixture; production validate still refuses loopback/custom ports.
  with patch.object(h,'validate',return_value=[ipaddress.ip_address('127.0.0.1')]):r=h.inspect(endpoint,time.time()+1)
  self.assertFalse(r['tlsVerified']);self.assertEqual(len(r['peers']),1);self.assertEqual(r['peers'][0]['reason'],'TCP_CONNECTION_REFUSED')
 def test_actual_local_TCP_open_TLS_EOF_is_not_TLS_verified(self):
  listener=socket.socket();listener.bind(('127.0.0.1',0));listener.listen(1);port=listener.getsockname()[1]
  def peer():
   c,_=listener.accept();c.close();listener.close()
  t=threading.Thread(target=peer);t.start()
  try:
   endpoint=dict(purpose='gatewayWSS',scheme='wss',host='gateway.example.com',port=port,addresses=['127.0.0.1'])
   with patch.object(h,'validate',return_value=[ipaddress.ip_address('127.0.0.1')]):r=h.inspect(endpoint,time.time()+2)
   self.assertFalse(r['tlsVerified']);self.assertTrue(r['peers'][0]['tcpConnected']);self.assertEqual(r['peers'][0]['reason'],'TLS_PROTOCOL_ERROR')
  finally:t.join(2);self.assertFalse(t.is_alive())

if __name__=='__main__':unittest.main(verbosity=2)
