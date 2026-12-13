#!/usr/bin/env python3
"""Observe the actual client's TLS ClientHello after a loopback SOCKS handshake.

No certificate/key, trust exception, successful HTTPS, external endpoint or DNS.
The local peer captures a fresh test ClientHello and then refuses the connection.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import socket
import subprocess
import threading
import time

PROBE = r'''
import Foundation
@main enum Probe {
 @MainActor static func main()async {
  do{_=try await MeasuredHTTPS().get(port:UInt16(CommandLine.arguments[1])!,host:"measurement.invalid",scopeID:UUID(),responseSHA256:String(repeating:"a",count:64));exit(1)}
  catch{print("controlled-peer-rejected");exit(0)}
 }
}
'''

def client_hello(handshake):
    if handshake[0] != 1 or len(handshake) != int.from_bytes(handshake[1:4], 'big') + 4:
        raise ValueError('invalid ClientHello framing')
    p=4;legacy=int.from_bytes(handshake[p:p+2],'big');p+=34
    p+=1+handshake[p]
    size=int.from_bytes(handshake[p:p+2],'big');p+=2+size
    p+=1+handshake[p]
    if p==len(handshake):return dict(offeredVersions=[legacy],exactSNI=False,onlyHTTP11ALPN=False,noEarlyData=True)
    length=int.from_bytes(handshake[p:p+2],'big');p+=2
    if p+length != len(handshake):raise ValueError('invalid ClientHello extensions')
    end=p+length;versions=[];extensions={}
    while p<end:
        kind=int.from_bytes(handshake[p:p+2],'big');n=int.from_bytes(handshake[p+2:p+4],'big');p+=4
        data=handshake[p:p+n];p+=n
        if kind in extensions:raise ValueError('duplicate ClientHello extension')
        extensions[kind]=data
        if kind==43:
            if not data or data[0]+1!=len(data) or data[0]%2:raise ValueError('invalid supported_versions')
            versions=[int.from_bytes(data[i:i+2],'big') for i in range(1,len(data),2)]
    if p!=end:raise ValueError('invalid ClientHello extension boundary')
    host=b'measurement.invalid'
    expected_sni=(len(host)+3).to_bytes(2,'big')+b'\x00'+len(host).to_bytes(2,'big')+host
    return dict(offeredVersions=versions or [legacy],exactSNI=extensions.get(0)==expected_sni,
                onlyHTTP11ALPN=extensions.get(16)==b'\x00\x09\x08http/1.1',noEarlyData=42 not in extensions)


def main():
    ap=argparse.ArgumentParser(description=__doc__);ap.add_argument('output',type=Path);ap.add_argument('--source',type=Path);args=ap.parse_args();out=args.output.resolve();out.mkdir(mode=0o700,parents=True,exist_ok=False)
    root=Path(__file__).resolve().parents[3];source=args.source or root/'native/Sources/YNXBrowserNative/MeasuredHTTPS.swift';raw=source.read_bytes();(out/'MeasuredHTTPS.swift').write_bytes(raw);(out/'Probe.swift').write_text(PROBE)
    sdk=subprocess.check_output(['/usr/bin/xcrun','--show-sdk-path'],text=True).strip();compile=['/usr/bin/xcrun','swiftc','-swift-version','6','-parse-as-library','-sdk',sdk,'-target',platform.machine()+'-apple-macosx14.0','-module-cache-path',str(out/'cache'),str(out/'MeasuredHTTPS.swift'),str(out/'Probe.swift'),'-o',str(out/'probe')]
    rows=[]
    with (out/'compile.stdout').open('wb') as o,(out/'compile.stderr').open('wb') as e:
        child=subprocess.Popen(compile,stdout=o,stderr=e,env={**os.environ,'TMPDIR':'/tmp'});code=child.wait(timeout=35)
    rows.append(dict(stage='compile',argv=compile,pid=child.pid,originalWait=code,reaped=True))
    state={};error=None
    if code==0:
        listener=socket.socket(socket.AF_INET,socket.SOCK_STREAM);listener.bind(('127.0.0.1',0));listener.listen(1);listener.settimeout(5)
        port=listener.getsockname()[1]
        def peer():
            try:
                connection,address=listener.accept()
                with connection:
                    connection.settimeout(5)
                    def read(n):
                        data=b''
                        while len(data)<n:
                            block=connection.recv(n-len(data))
                            if not block:raise ValueError('unexpected EOF')
                            data+=block
                        return data
                    greeting=read(3);state['exactGreeting']=greeting==b'\x05\x01\x00';connection.sendall(b'\x05\x00')
                    request=read(5);tail=read(request[4]+2);state['exactRemoteDNSFrame']=request+tail==b'\x05\x01\x00\x03\x13measurement.invalid\x01\xbb'
                    state['sourceLoopbackAndNonzero']=address[0]=='127.0.0.1' and address[1]>0 and address[1]!=port
                    connection.sendall(b'\x05\x00\x00\x01\x7f\x00\x00\x01\x4a\x38')
                    handshake=b''
                    while len(handshake)<4 or len(handshake)<int.from_bytes(handshake[1:4],'big')+4:
                        header=read(5);n=int.from_bytes(header[3:5],'big')
                        if header[0]!=22 or not 0<n<=16384:raise ValueError('invalid TLS handshake record')
                        handshake+=read(n)
                        if len(handshake)>65536:raise ValueError('ClientHello budget')
                    state.update(client_hello(handshake));state['clientHelloSHA256']=hashlib.sha256(handshake).hexdigest()
                    connection.sendall(b'HTTP/1.1 403 Local refusal\r\n\r\n')
            except Exception as exc:state['peerError']=type(exc).__name__
            finally:listener.close()
        thread=threading.Thread(target=peer);thread.start();argv=[str(out/'probe'),str(port)];started=time.monotonic()
        with (out/'actual.stdout').open('wb') as o,(out/'actual.stderr').open('wb') as e:
            child=subprocess.Popen(argv,stdout=o,stderr=e);code=child.wait(timeout=8)
        thread.join(timeout=6);rows.append(dict(stage='actual',argv=argv,pid=child.pid,originalWait=code,reaped=True,seconds=time.monotonic()-started));state['peerJoined']=not thread.is_alive()
    versions=state.get('offeredVersions',[])
    state['noLegacyTLS']=bool(versions) and all(v in (0x303,0x304) or (v & 0x0f0f)==0x0a0a for v in versions)
    passed=code==0 and all(state.get(k) is True for k in ['exactGreeting','exactRemoteDNSFrame','sourceLoopbackAndNonzero','peerJoined','exactSNI','onlyHTTP11ALPN','noEarlyData','noLegacyTLS']) and 0x304 in versions
    result=dict(status='PASS' if passed else 'FAIL',firstCause=None if passed else 'actual ClientHello does not offer TLS1.3 or controlled boundary failed',checks=state,stages=rows,sourceSHA256=hashlib.sha256(raw).hexdigest(),sourceDrift=source.read_bytes()!=raw,realHTTPS='NOT_RUN',scope='Actual client through local SOCKS only; no target resolution, certificate/key, trust bypass, backend, issuer, GUI or external request.')
    (out/'RESULT.json').write_text(json.dumps(result,indent=2)+'\n');print(json.dumps(result,indent=2));raise SystemExit(not passed)
if __name__=='__main__':main()
