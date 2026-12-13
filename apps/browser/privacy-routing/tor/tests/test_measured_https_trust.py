#!/usr/bin/env python3
"""Actual TLS1.3 peer with an ephemeral UNTRUSTED local certificate must be refused.

No CA is installed or passed to the client. The throwaway private key is deleted
immediately after loading the loopback fixture; no user/private signing key is read.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import socket
import ssl
import subprocess
import threading
import time

PROBE = r'''
import Foundation
@main enum Probe {
 @MainActor static func main()async {
  do{_=try await MeasuredHTTPS().get(port:UInt16(CommandLine.arguments[1])!,host:"measurement.invalid",scopeID:UUID(),responseSHA256:"a4ec2cd2aa0c8ff6c989f0fcab2314143607ec25b037d9af2f59998d2df8156d");print("untrusted-peer-accepted");exit(1)}
  catch let error as MeasuredHTTPSFailure {print(error.rawValue);exit(error == .tlsTrustRejected ? 0:1)}
  catch {print("unexpected-error-type");exit(1)}
 }
}
'''

def main():
    ap=argparse.ArgumentParser(description=__doc__);ap.add_argument('output',type=Path);args=ap.parse_args();out=args.output.resolve();out.mkdir(mode=0o700,parents=True,exist_ok=False)
    root=Path(__file__).resolve().parents[3];source=root/'native/Sources/YNXBrowserNative/MeasuredHTTPS.swift';raw=source.read_bytes();(out/'MeasuredHTTPS.swift').write_bytes(raw);(out/'Probe.swift').write_text(PROBE)
    config=out/'fixture.conf';key=out/'throwaway.key';cert=out/'public-fixture.pem'
    config.write_text('RANDFILE = '+str(out/'fixture-random')+'\n[req]\ndistinguished_name = dn\nx509_extensions = ext\nprompt = no\n[dn]\nCN = measurement.invalid\n[ext]\nsubjectAltName = DNS:measurement.invalid\nbasicConstraints = critical,CA:FALSE\nkeyUsage = critical,digitalSignature,keyEncipherment\nextendedKeyUsage = serverAuth\n')
    old_umask=os.umask(0o077);rows=[]
    def run(name,argv,budget):
        started=time.monotonic()
        with (out/(name+'.stdout')).open('wb') as o,(out/(name+'.stderr')).open('wb') as e:
            child=subprocess.Popen(argv,stdout=o,stderr=e,env={**os.environ,'TMPDIR':'/tmp'});code=child.wait(timeout=budget)
        rows.append(dict(stage=name,argv=argv,pid=child.pid,originalWait=code,reaped=True,seconds=time.monotonic()-started));return code
    try:
        code=run('create-untrusted-fixture',['/usr/bin/openssl','req','-x509','-newkey','rsa:2048','-nodes','-days','1','-config',str(config),'-keyout',str(key),'-out',str(cert)],8)
        if code:raise RuntimeError('untrusted local fixture creation failed')
        context=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER);context.minimum_version=ssl.TLSVersion.TLSv1_3;context.maximum_version=ssl.TLSVersion.TLSv1_3;context.set_alpn_protocols(['http/1.1']);context.load_cert_chain(cert,key);key.unlink()
    finally:os.umask(old_umask)
    sdk=subprocess.check_output(['/usr/bin/xcrun','--show-sdk-path'],text=True).strip();compile=['/usr/bin/xcrun','swiftc','-swift-version','6','-parse-as-library','-sdk',sdk,'-target',platform.machine()+'-apple-macosx14.0','-module-cache-path',str(out/'cache'),str(out/'MeasuredHTTPS.swift'),str(out/'Probe.swift'),'-o',str(out/'probe')]
    code=run('compile',compile,35);state={'privateKeyRemoved':not key.exists(),'clientTrustUnmodified':True,'externalNetwork':False}
    if code==0:
        listener=socket.socket(socket.AF_INET,socket.SOCK_STREAM);listener.bind(('127.0.0.1',0));listener.listen(1);listener.settimeout(5);port=listener.getsockname()[1]
        def peer():
            try:
                connection,address=listener.accept()
                with connection:
                    connection.settimeout(5)
                    def read(n):
                        value=b''
                        while len(value)<n:
                            chunk=connection.recv(n-len(value))
                            if not chunk:raise ValueError('unexpected EOF')
                            value+=chunk
                        return value
                    state['exactGreeting']=read(3)==b'\x05\x01\x00';connection.sendall(b'\x05\x00')
                    prefix=read(5);state['exactRemoteDomain']=prefix+read(prefix[4]+2)==b'\x05\x01\x00\x03\x13measurement.invalid\x01\xbb'
                    state['sourceLoopbackAndNonzero']=address[0]=='127.0.0.1' and address[1]>=1024 and address[1]!=port
                    connection.sendall(b'\x05\x00\x00\x01\x7f\x00\x00\x01\x4a\x38')
                    state['TLS13ServerEntered']=True
                    try:
                        secured=context.wrap_socket(connection,server_side=True)
                        with secured:
                            state['unexpectedTrustedHandshake']=True
                            state['HTTPBytes']=len(secured.recv(4096))
                    except ssl.SSLError as error:state['TLSRejectedBeforeHTTP']=True;state['peerTLSReason']=error.reason
            except Exception as error:state['fixtureError']=type(error).__name__
            finally:listener.close()
        thread=threading.Thread(target=peer);thread.start();code=run('actual',[str(out/'probe'),str(port)],8);thread.join(timeout=6);state['peerJoined']=not thread.is_alive()
    passed=code==0 and all(state.get(k) is True for k in ['privateKeyRemoved','exactGreeting','exactRemoteDomain','sourceLoopbackAndNonzero','TLS13ServerEntered','TLSRejectedBeforeHTTP','peerJoined']) and not state.get('unexpectedTrustedHandshake') and not state.get('HTTPBytes') and source.read_bytes()==raw
    result=dict(status='PASS' if passed else 'FAIL',checks=state,stages=rows,sourceSHA256=hashlib.sha256(raw).hexdigest(),testSHA256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),publicFixtureCertificateSHA256=hashlib.sha256(cert.read_bytes()).hexdigest(),sourceDrift=source.read_bytes()!=raw,realHTTPS='NOT_RUN',scope='Whole actual client, actual local SOCKS + TLS1.3 server with self-signed certificate; no client trust exception/CA/keychain mutation, no user key, no public endpoint or accepted TLS proof.')
    (out/'RESULT.json').write_text(json.dumps(result,indent=2)+'\n');print(json.dumps(result,indent=2));raise SystemExit(not passed)
if __name__=='__main__':main()
