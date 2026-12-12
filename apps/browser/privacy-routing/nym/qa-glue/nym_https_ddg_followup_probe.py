"""One fixed DDG follow-on after RFC: distinct local source port, same canonical SOCKS/TLS/HTTP protocol."""
import argparse
import json
import os
from pathlib import Path
import socket
import time
from nym_https_ddg_probe import over_connected_proxy
from nym_https_stage_probe import PhaseFailure

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, required=True)
    parser.add_argument('--local-port', type=int, required=True)
    parser.add_argument('--expires-at', type=int, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    os.umask(0o077)
    if args.port != 63781 or args.local_port != 63802 or not time.time() < args.expires_at <= time.time() + 110:
        raise SystemExit('fixed-ddg-stage-scope-rejected')
    args.output.mkdir(mode=0o700, exist_ok=False)
    started = time.monotonic()
    deadline = started + min(85, args.expires_at - time.time())
    events = []
    failure = result = None

    def emit(event, **values):
        if len(events) >= 24:
            raise PhaseFailure('EVENT_LIMIT')
        entry = dict(event=event, elapsedMilliseconds=int((time.monotonic()-started)*1000), **values)
        events.append(entry)
        print(json.dumps(entry), flush=True)

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        try:
            emit('local_proxy_tcp')
            sock.settimeout(min(8, deadline-time.monotonic()))
            sock.bind(('127.0.0.1', 63802))
            sock.connect(('127.0.0.1', 63781))
            if sock.getpeername() != ('127.0.0.1', 63781):
                raise PhaseFailure('LOCAL_PROXY_PEER_MISMATCH')
            result = over_connected_proxy(sock, emit, deadline)
        except BaseException as error:
            failure = dict(type=type(error).__name__, fixedReason=str(error) if isinstance(error, PhaseFailure) else 'LOCAL_PROXY_CONNECT_FAILED')
    value = dict(schema='YNX_NYM_PUBLIC_DDG_RESULT_V1', events=events, firstFailure=failure,
                 result=result, elapsedSeconds=time.monotonic()-started, normalProductionAuthority=False)
    with (args.output/'result.json').open('x') as result_file:
        json.dump(value, result_file, indent=2)
        result_file.write('\n')
    return 1 if failure else 0

if __name__ == '__main__':
    raise SystemExit(main())
