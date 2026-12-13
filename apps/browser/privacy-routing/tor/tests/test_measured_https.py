#!/usr/bin/env python3
"""MeasuredHTTPS actual framing and loopback-only SOCKS/cancel/timeout controls.

No external server, DNS, platform authorization, vendor or certificate exception.
TLS success/real HTTPS remains NOT_RUN; malformed plaintext must not bypass TLS.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import subprocess
import time

PROBE = r'''
import Foundation
import CryptoKit
import Darwin

final class Server: @unchecked Sendable {
 let port:UInt16,listener:Int32
 private let lock=NSLock()
 private var recorded:[String:Data]=[:]
 private var hasGreeting=false
 var greetingReady:Bool {lock.withLock{hasGreeting}}
 func row(_ key:String)->Data? {lock.withLock{recorded[key]}}
 init()throws {
  let fd=socket(AF_INET,SOCK_STREAM,0);guard fd>=0 else{throw MeasuredHTTPSFailure.socketFailed}
  listener=fd
  var addr=sockaddr_in();addr.sin_len=UInt8(MemoryLayout<sockaddr_in>.size);addr.sin_family=sa_family_t(AF_INET);addr.sin_addr=in_addr(s_addr:UInt32(0x7f000001).bigEndian)
  let result=withUnsafePointer(to:&addr){$0.withMemoryRebound(to:sockaddr.self,capacity:1){Darwin.bind(fd,$0,socklen_t(MemoryLayout<sockaddr_in>.size))}}
  guard result==0,listen(fd,1)==0 else{_ = Darwin.close(fd);throw MeasuredHTTPSFailure.socketFailed}
  var size=socklen_t(MemoryLayout<sockaddr_in>.size)
  let found=withUnsafeMutablePointer(to:&addr){$0.withMemoryRebound(to:sockaddr.self,capacity:1){getsockname(fd,$0,&size)}}
  guard found==0 else{_ = Darwin.close(fd);throw MeasuredHTTPSFailure.socketFailed}
  port=UInt16(bigEndian:addr.sin_port)
 }
 func serve(_ mode:String)throws {
  defer{_ = Darwin.close(listener)}
  var p=pollfd(fd:listener,events:Int16(POLLIN),revents:0)
  guard Darwin.poll(&p,1,3000)>0 else{throw MeasuredHTTPSFailure.timedOut}
  var remote=sockaddr_in(),size=socklen_t(MemoryLayout<sockaddr_in>.size)
  let fd=withUnsafeMutablePointer(to:&remote){$0.withMemoryRebound(to:sockaddr.self,capacity:1){accept(listener,$0,&size)}}
  guard fd>=0 else{throw MeasuredHTTPSFailure.socketFailed};defer{_ = Darwin.close(fd)}
  var timeout=timeval(tv_sec:25,tv_usec:0),one:Int32=1
  _=setsockopt(fd,SOL_SOCKET,SO_RCVTIMEO,&timeout,socklen_t(MemoryLayout<timeval>.size));_=setsockopt(fd,SOL_SOCKET,SO_NOSIGPIPE,&one,4)
  func read(_ n:Int)throws->Data {
   var d=Data();while d.count<n {var b=[UInt8](repeating:0,count:n-d.count);let c=recv(fd,&b,b.count,0);guard c>0 else{throw MeasuredHTTPSFailure.socketFailed};d.append(contentsOf:b.prefix(c))};return d
  }
  func write(_ d:Data)throws {let n=d.withUnsafeBytes{send(fd,$0.baseAddress,d.count,0)};guard n==d.count else{throw MeasuredHTTPSFailure.socketFailed}}
  let greeting=try read(3)
  lock.withLock{recorded["greeting"]=greeting;recorded["sourcePort"]=Data(String(UInt16(bigEndian:remote.sin_port)).utf8);hasGreeting = mode=="cancel" || mode=="timeout"}
  func awaitClosed(_ permitsRemainingHello:Bool=false)throws {
   var total=0
   while true {
    var b=[UInt8](repeating:0,count:4096);let n=recv(fd,&b,b.count,0)
    if n==0 {lock.withLock{recorded["closed"]=Data("EOF".utf8)};break}
    if n<0 && errno==ECONNRESET {lock.withLock{recorded["closed"]=Data("ECONNRESET".utf8)};break}
    guard n>0,permitsRemainingHello,total+n<=65536 else {throw MeasuredHTTPSFailure.socketFailed}
    total+=n
   }
  }
  if mode=="cancel" || mode=="timeout" {
   try awaitClosed();return
  }
  if mode=="auth" {try write(Data([5,2]));return}
  try write(Data([5,0]))
  let prefix=try read(5),rest=try read(Int(prefix[4])+2)
  lock.withLock{recorded["connect"]=prefix+rest}
  if mode=="cancelConnect" || mode=="cancelBound" {
   try write(mode=="cancelConnect" ? Data([5,0]):Data([5,0,0,4,0]))
   lock.withLock{hasGreeting=true};try awaitClosed();return
  }
  if mode=="reject" {try write(Data([5,5,0,1]));return}
  if mode=="badBound" {try write(Data([5,0,0,3,0]));return}
  try write(Data([5,0,0,1,127,0,0,1,0x4a,0x38]))
  let hello=try read(1);lock.withLock{recorded["TLS"]=hello}
  if mode=="cancelTLS" || mode=="cancelTaskTLS" {
   lock.withLock{hasGreeting=true};try awaitClosed(true);return
  }
  try write(Data("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n".utf8))
 }
}
@main enum Probe {
 @MainActor static func main()async throws {
  var checks:[String:Bool]=[:]
  let scope=UUID(uuidString:"12345678-1234-4234-8234-123456789ABC")!,body=Data("proof DATA".utf8)
  let sha=SHA256.hash(data:body).map{String(format:"%02x",$0)}.joined()
  func rejects(_ op:()throws->Void)->Bool {do{try op();return false}catch{return true}}
  let q=try MeasuredHTTPSRequest(port:19150,host:"measurement.invalid",scopeID:scope,responseSHA256:sha)
  checks["exact-socks-remote-domain-frame"]=q.socksConnect==Data([5,1,0,3,19])+Data("measurement.invalid".utf8)+Data([1,187])
  checks["scope-only-fixed-path"]=String(data:q.http,encoding:.utf8)!.hasPrefix("GET /ynx-route-probe/12345678-1234-4234-8234-123456789abc/proof HTTP/1.1\r\nHost: measurement.invalid\r\n")
  for host in ["1.2.3.4","::1","UPPER.invalid","user@site.invalid","site.invalid:443","site.invalid/abc","a..invalid","-a.invalid","a-.invalid","single","site.invalid.","é.invalid"] {
   checks["reject-host-"+host]=rejects{_=try MeasuredHTTPSRequest(port:19150,host:host,scopeID:scope,responseSHA256:sha)}
  }
  checks["reject-reserved-entry"]=rejects{_=try MeasuredHTTPSRequest(port:80,host:q.host,scopeID:scope,responseSHA256:sha)}
  checks["reject-bad-response-pin"]=rejects{_=try MeasuredHTTPSRequest(port:19150,host:q.host,scopeID:scope,responseSHA256:"bad")}
  func response(_ header:String,_ payload:Data=body)->Data {Data(header.utf8)+payload}
  let good=response("HTTP/1.1 200 OK\r\nContent-Length: 10\r\nContent-Type: application/octet-stream\r\n\r\n")
  var parsed=MeasuredHTTPSResponse(expectedSHA256:sha),answer:Data?
  for byte in good {answer=try parsed.append(Data([byte])) ?? answer}
  checks["actual-fragmented-http-frame"]=answer==body
  checks["completed-parser-never-accepts-second-response"]=rejects{_=try parsed.append(Data())}
  var wrongHash=MeasuredHTTPSResponse(expectedSHA256:String(repeating:"0",count:64))
  checks["wrong-proof-body-hash"]=rejects{_=try wrongHash.append(good)}
  let invalid:[String:String]=[
   "redirect":"HTTP/1.1 302 Found\r\nContent-Length: 10\r\nLocation: https://other.invalid/\r\n\r\n",
   "forbidden":"HTTP/1.1 403 Forbidden\r\nContent-Length: 10\r\n\r\n",
   "interim":"HTTP/1.1 100 Continue\r\nContent-Length: 10\r\n\r\n",
   "http10":"HTTP/1.0 200 OK\r\nContent-Length: 10\r\n\r\n",
   "http2":"HTTP/2 200\r\nContent-Length: 10\r\n\r\n",
   "duplicate-length":"HTTP/1.1 200 OK\r\nContent-Length: 10\r\ncontent-length: 10\r\n\r\n",
   "chunked":"HTTP/1.1 200 OK\r\nContent-Length: 10\r\nTransfer-Encoding: chunked\r\n\r\n",
   "compression":"HTTP/1.1 200 OK\r\nContent-Length: 10\r\nContent-Encoding: gzip\r\n\r\n",
   "missing-length":"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n\r\n",
   "folded":"HTTP/1.1 200 OK\r\nContent-Length: 10\r\n X-Folded: yes\r\n\r\n",
   "length-alias":"HTTP/1.1 200 OK\r\nContent-Length: 010\r\n\r\n",
   "status-line-injection":"HTTP/1.1 200 OK\nInjected\r\nContent-Length: 10\r\n\r\n",
   "oversize":"HTTP/1.1 200 OK\r\nContent-Length: 4097\r\n\r\n"]
  for (key,h) in invalid {var p=MeasuredHTTPSResponse(expectedSHA256:sha);checks["reject-http-"+key]=rejects{_=try p.append(response(h))}}
  var truncated=MeasuredHTTPSResponse(expectedSHA256:sha)
  checks["short-body-never-success"]=try truncated.append(Data(good.dropLast()))==nil
  var excess=MeasuredHTTPSResponse(expectedSHA256:sha)
  checks["excess-body-rejected"]=rejects{_=try excess.append(good+Data([0]))}
  var huge=MeasuredHTTPSResponse(expectedSHA256:sha)
  checks["header-budget-bounded"]=rejects{_=try huge.append(Data(repeating:65,count:8193))}
  let protocolOnly=CommandLine.arguments.contains("--protocol-errors-only")
  for mode in protocolOnly ? ["auth","reject","badBound","plaintext"] : ["auth","reject","badBound","plaintext","cancel","cancelConnect","cancelBound","cancelTLS","cancelTaskTLS","timeout"] {
   let server=try Server(),service=Task.detached{try server.serve(mode)},client=MeasuredHTTPS()
   let started=ContinuousClock.now
   let work=Task{@MainActor in try await client.get(port:server.port,host:q.host,scopeID:scope,responseSHA256:sha)}
   let cancelling=mode.hasPrefix("cancel")
   if cancelling {
    let deadline=ContinuousClock.now.advanced(by:.seconds(3))
    while !server.greetingReady {guard ContinuousClock.now<deadline else{throw MeasuredHTTPSFailure.timedOut};try await Task.sleep(for:.milliseconds(2))}
    if mode=="cancelTaskTLS" {work.cancel()} else {client.cancel();client.cancel()}
   }
   let expected:MeasuredHTTPSFailure = cancelling ? .cancelled : mode=="timeout" ? .timedOut : mode=="plaintext" ? .tlsFailed:.socksRejected
   do{_=try await work.value;checks[mode+"-failure"]=false}catch let f as MeasuredHTTPSFailure {
    checks[mode+"-failure"]=f==expected
    if f != expected {FileHandle.standardError.write(Data((mode+" actual="+f.rawValue+" expected="+expected.rawValue+"\n").utf8))}
   }
   try await service.value
   checks[mode+"-only-noauth-socks-greeting"]=server.row("greeting")==Data([5,1,0])
   if let portData=server.row("sourcePort"),let p=UInt16(String(decoding:portData,as:UTF8.self)) {checks[mode+"-bound-source-port"]=p>0 && p != server.port}
   if mode=="reject" || mode=="badBound" || mode=="plaintext" || (cancelling && mode != "cancel") {checks[mode+"-exact-atyp3-domain"]=server.row("connect")==q.socksConnect}
   if mode=="plaintext" {checks["plaintext-cannot-bypass-tls"]=server.row("TLS")==Data([0x16])}
   if cancelling || mode=="timeout" {checks[mode+"-actual-original-socket-closed"]=[Data("EOF".utf8),Data("ECONNRESET".utf8)].contains(server.row("closed") ?? Data())}
   if mode=="timeout" {let elapsed=started.duration(to:.now);checks["actual-whole-deadline-20s"]=elapsed >= .seconds(19) && elapsed < .seconds(22)}
   do{_=try await client.get(port:server.port,host:q.host,scopeID:scope,responseSHA256:sha);checks[mode+"-no-retry"]=false}catch MeasuredHTTPSFailure.alreadyUsed{checks[mode+"-no-retry"]=true}
  }
  let pre=MeasuredHTTPS();pre.cancel()
  do{_=try await pre.get(port:19150,host:q.host,scopeID:scope,responseSHA256:sha);checks["cancel-before-start"]=false}catch MeasuredHTTPSFailure.alreadyUsed{checks["cancel-before-start"]=true}
  print(String(data:try JSONSerialization.data(withJSONObject:checks,options:[.sortedKeys]),encoding:.utf8)!)
  exit(checks.values.allSatisfy{$0} ? 0:1)
 }
}
'''

def main():
    ap=argparse.ArgumentParser(description=__doc__);ap.add_argument('output',type=Path);ap.add_argument('--protocol-errors-only',action='store_true');args=ap.parse_args();out=args.output.resolve();out.mkdir(parents=True,exist_ok=False,mode=0o700)
    browser=Path(__file__).resolve().parents[3];source=browser/'native/Sources/YNXBrowserNative/MeasuredHTTPS.swift';raw=source.read_bytes();probe=out/'MeasuredHTTPSProbe.swift';probe.write_text(PROBE);actual=out/source.name;actual.write_bytes(raw)
    sdk=subprocess.check_output(['/usr/bin/xcrun','--show-sdk-path'],text=True).strip();binary=out/'probe';rows=[]
    stages=[('compile',['/usr/bin/xcrun','swiftc','-swift-version','6','-parse-as-library','-sdk',sdk,'-target',platform.machine()+'-apple-macosx14.0','-module-cache-path',str(out/'module-cache'),str(actual),str(probe),'-o',str(binary)],35),('actual',[str(binary)]+(['--protocol-errors-only'] if args.protocol_errors_only else []),29)]
    for name,argv,budget in stages:
        with (out/(name+'.stdout')).open('wb') as stdout,(out/(name+'.stderr')).open('wb') as stderr:
            start=time.monotonic();child=subprocess.Popen(argv,stdout=stdout,stderr=stderr,env={**os.environ,'TMPDIR':'/tmp'});print(name,'pid',child.pid,flush=True)
            try:code=child.wait(timeout=budget);expired=False
            except subprocess.TimeoutExpired:child.kill();code=child.wait(timeout=3);expired=True
        rows.append(dict(stage=name,argv=argv,pid=child.pid,originalWait=code,reaped=True,timeout=expired,seconds=time.monotonic()-start))
        if code or expired:break
    checks=json.loads((out/'actual.stdout').read_text()) if (out/'actual.stdout').exists() and (out/'actual.stdout').stat().st_size else {}
    result=dict(status='PASS' if len(rows)==2 and checks and all(checks.values()) and source.read_bytes()==raw and all(r['originalWait']==0 and not r['timeout'] for r in rows) else 'FAIL',stages=rows,checks=checks,sourceSHA256=hashlib.sha256(raw).hexdigest(),testSHA256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),sourceDrift=source.read_bytes()!=raw,scope='Whole actual MeasuredHTTPS source; actual loopback SOCKS rejection, framing, TLS plaintext rejection, cancellation across SOCKS/TLS states (original peer EOF or ECONNRESET, never timeout/EAGAIN) and original20s timeout. Pure DATA strict HTTP parser controls. No public network/DNS/system proxy/real TLS proof/production authorization.')
    (out/'RESULT.json').write_text(json.dumps(result,indent=2)+'\n');print(json.dumps(result,indent=2));raise SystemExit(result['status']!='PASS')
if __name__=='__main__':main()
