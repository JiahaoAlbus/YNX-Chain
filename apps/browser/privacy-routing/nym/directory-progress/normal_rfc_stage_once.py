#!/usr/bin/python3
"""Use the frozen RFC SOCKS/TLS/HTTP callee; keep DDG's fixed source port free.

No profile, arbitrary target, proxy, CA, redirect, retry or credentials interface.
"""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import socket
import time

PROBE=Path(__file__).resolve().parents[1]/'qa-glue/nym_https_stage_probe.py'
PIN='a14cf0f3a1e1c5ffda4a0a18053890f93f1cec23535124b2109517bddca0aedc'


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--expires-at',type=int,required=True);p.add_argument('--output',type=Path,required=True);a=p.parse_args()
    if not time.time()<a.expires_at<=time.time()+110:raise ValueError('fixed-stage-expiry')
    if hashlib.sha256(PROBE.read_bytes()).hexdigest()!=PIN:raise ValueError('fixed-stage-source-pin')
    s=importlib.util.spec_from_file_location('frozen_rfc_stage',PROBE);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
    a.output.mkdir(mode=0o700,exist_ok=False);started=time.monotonic();deadline=started+min(85,a.expires_at-time.time())
    events=[];first=result=None;sock=socket.socket(socket.AF_INET,socket.SOCK_STREAM)
    def emit(event,**fields):
        if len(events)>=24:raise m.PhaseFailure('EVENT_LIMIT')
        item=dict(event=event,elapsedMilliseconds=int((time.monotonic()-started)*1000),**fields);events.append(item);print(json.dumps(item),flush=True)
    try:
        emit('local_proxy_tcp');sock.settimeout(min(8,deadline-time.monotonic()));sock.bind(('127.0.0.1',0))
        if sock.getsockname()[1]==63801:raise m.PhaseFailure('LOCAL_SOURCE_PORT_COLLISION')
        sock.connect(('127.0.0.1',63781))
        if sock.getpeername()!=('127.0.0.1',63781):raise m.PhaseFailure('LOCAL_PROXY_PEER_MISMATCH')
        result=m.over_connected_proxy(sock,emit,deadline)
    except BaseException as error:
        first=dict(type=type(error).__name__,fixedReason=str(error) if isinstance(error,m.PhaseFailure) else 'LOCAL_PROXY_CONNECT_FAILED')
    finally:
        sock.close();report=dict(schema='YNX_NYM_PUBLIC_HTTPS_STAGE_RESULT_V1',events=events,firstFailure=first,result=result,
            elapsedSeconds=time.monotonic()-started,normalProductionAuthority=False,privateKeyOrProfileAccess=False)
        with (a.output/'result.json').open('x') as out:json.dump(report,out,indent=2);out.write('\n')
    return int(first is not None)

if __name__=='__main__':raise SystemExit(main())
