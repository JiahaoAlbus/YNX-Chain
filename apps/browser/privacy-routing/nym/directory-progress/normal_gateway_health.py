#!/usr/bin/python3
"""Bounded read-only numeric TCP/default-TLS health of an already reviewed WSS peer.

No HTTP/WebSocket/authentication payload, DNS, profile, key, fallback or retries.
The enclosing normal-directory owner supplies and pins the public endpoint DATA.
"""
import argparse
import errno
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import socket
import ssl
import stat
import time


def validate(value):
    if (not isinstance(value,dict) or set(value)!={'purpose','scheme','host','port','addresses'}
        or value['purpose']!='gatewayWSS' or value['scheme']!='wss'
        or type(value['host']) is not str or len(value['host'])>253
        or not re.fullmatch(r'(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}',value['host'])
        or type(value['port']) is not int or value['port'] not in (443,9001)
        or not isinstance(value['addresses'],list) or not 1<=len(value['addresses'])<=8):
        raise ValueError('health-endpoint-boundary')
    ips=[ipaddress.ip_address(x) for x in value['addresses']]
    if len(set(ips))!=len(ips) or not all(ip.is_global for ip in ips):raise ValueError('health-numeric-map')
    return ips


def inspect(value,expires):
    ips=validate(value);start=time.monotonic();deadline=start+min(45,max(0,expires-time.time()))
    if not 0<expires-time.time()<=45:raise ValueError('health-expiry')
    context=ssl.create_default_context()
    if not context.check_hostname or context.verify_mode!=ssl.CERT_REQUIRED:raise ValueError('health-default-TLS-verification')
    rows=[]
    def remaining(cap):
        r=min(deadline-time.monotonic(),expires-time.time())
        if r<=0:raise TimeoutError('health-absolute-deadline')
        return min(cap,r)
    for ordinal,ip in enumerate(ips):
        sock=None;tls=None;phase='TCP';began=time.monotonic();record=dict(peerOrdinal=ordinal,family=ip.version)
        try:
            sock=socket.socket(socket.AF_INET if ip.version==4 else socket.AF_INET6,socket.SOCK_STREAM)
            sock.settimeout(remaining(8));sock.connect((str(ip),value['port']))
            record.update(tcpConnected=True,tcpSeconds=time.monotonic()-began)
            phase='TLS';tls_begin=time.monotonic();sock.settimeout(remaining(8))
            tls=context.wrap_socket(sock,server_hostname=value['host']);sock=None
            record.update(tlsVerified=True,tlsSeconds=time.monotonic()-tls_begin,tlsProtocol=tls.version(),reason='TLS_VERIFIED_NO_HTTP_OR_AUTH')
            rows.append(record);break
        except ssl.SSLCertVerificationError:
            record['reason']='TLS_CERTIFICATE_REJECTED'
        except (socket.timeout,TimeoutError):
            record['reason']=phase+'_TIMEOUT'
        except ssl.SSLError:
            record['reason']='TLS_PROTOCOL_ERROR'
        except OSError as error:
            names={errno.ENETUNREACH:'NETWORK_UNREACHABLE',errno.EHOSTUNREACH:'HOST_UNREACHABLE',
                   errno.ECONNREFUSED:'CONNECTION_REFUSED',errno.ECONNRESET:'CONNECTION_RESET',errno.ETIMEDOUT:'TIMEOUT'}
            record['reason']=phase+'_'+names.get(error.errno,'IO_ERROR')
        finally:
            record['elapsedSeconds']=time.monotonic()-began
            if tls is not None:tls.close()
            if sock is not None:sock.close()
        if not rows or rows[-1] is not record:rows.append(record)
        record['elapsedSeconds']=time.monotonic()-began
        # Match the original SDK's conservative no TLS/Host fallback contract.
        if phase=='TLS':break
    return dict(schema='P05_NYM_NUMERIC_GATEWAY_HEALTH_V1',peers=rows,
        tlsVerified=any(row.get('tlsVerified') is True for row in rows),elapsedSeconds=time.monotonic()-start,
        tcpCapSeconds=8,tlsCapSeconds=8,noHTTPOrAuthentication=True,OpenSSL=ssl.OPENSSL_VERSION,
        noProductionAuthority=True)


def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--endpoint',type=Path,required=True)
    parser.add_argument('--sha256',required=True);parser.add_argument('--expires-at',type=float,required=True);args=parser.parse_args()
    fd=os.open(args.endpoint,os.O_RDONLY|os.O_NONBLOCK|os.O_NOFOLLOW|os.O_CLOEXEC)
    try:
        s=os.fstat(fd)
        if not stat.S_ISREG(s.st_mode) or s.st_uid!=os.getuid() or s.st_nlink!=1 or not 0<s.st_size<=4096:raise ValueError('health-input-file')
        raw=os.read(fd,4097)
        if len(raw)!=s.st_size or hashlib.sha256(raw).hexdigest()!=args.sha256:raise ValueError('health-input-pin')
    finally:os.close(fd)
    print(json.dumps(inspect(json.loads(raw),args.expires_at)),flush=True)

if __name__=='__main__':main()
