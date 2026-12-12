"""Run the exact previous and current preEnroll bodies through a controlled closure interleave."""
import hashlib,json,os,subprocess,tempfile
from pathlib import Path
root=Path.cwd()
source_dir=Path('apps/browser/privacy-routing/leak-tests/platform-probe/macos-filter')
def decl(s,key):
    a=s.index(key); b=s.index('{',a); depth=1; i=b+1
    while depth:
        depth+=(s[i]=='{')-(s[i]=='}');i+=1
    return s[a:i]
fixture=(root/'fixed-callback/ActualProviderOwnerLease.swift').read_text()
protocol=(root/'filter-reference/normal-source/RootPreparationClient.swift').read_text()
types='\n'.join(decl(protocol,k) for k in ('struct RootPreparationRequest:', 'struct RootPreparationClaim:', 'public struct RootDenyReceipt:'))
case=r"""
enum Replay {
    static func run() throws {
        let p = ProviderOwnerLeaseFixture(), c = p.current
        p.caller.controlEpoch = p.currentControlEpoch!
        let a=NEFilterSocketFlow(token:c.root.token), b=NEFilterSocketFlow(token:c.root.token)
        precondition(p.handleNewFlow(a).filtersBothDirections && p.handleNewFlow(b).filtersBothDirections)
        TestClock.value += 750_000_001
        precondition(!p.handleOutboundData(from:a, readBytesStartOffset:0, readBytes:Data([1])).passes)
        c.ownerSession=nil; c.preparationSession=nil
        let q=RootPreparationRequest(schema:"fixture",runID:"next",epoch:UUID().uuidString,mode:.nym,requestNonce:"n",requestSequence:1,providerGeneration:nil,browser:.init(auditTokenHex:"fixture",path:"fixture",sha256:"fixture"))
        let wire=try JSONEncoder().encode(q)
        func enroll() -> Bool {
            var result=false
            p.preEnroll(wire,caller:p.caller) { data,error in result = data != nil && error == nil }
            return result
        }
        let before=enroll(), kept=p.contexts[c.root.token] === c
        p.flowVerdictQueue.drain()
        let after=enroll()
        print("admittedWhilePending=\(before) keptOriginal=\(kept) submittedDrops=\(p.dropUpdates) admittedAfterDrain=\(after)")
        if before || !kept || !after || p.dropUpdates != 1 { exit(1) }
    }
}
extension RootPreparationRequest {
    func materialize(caller:PerConnectionControl) throws -> ProcessPin { .init(pid:caller.pid,token:Data(repeating:1,count:32)) }
}
extension FilterRunContext {
    convenience init(root:ProcessPin,request:RootPreparationRequest,controlEpoch:UUID) throws {
        self.init(rootToken:root.token);self.controlEpoch=controlEpoch
    }
}
"""
# Only platform identity/IPC and transport boundaries are simulated.
gate=(root/'before'/source_dir/'Provider.swift',root/'after'/source_dir/'Provider.swift')
sdk=subprocess.check_output(['/usr/bin/xcrun','--sdk','macosx','--show-sdk-path'],text=True).strip()
out=root/'reenrollment';out.mkdir(mode=0o700);results=[]
with tempfile.TemporaryDirectory(prefix='ynx-close-drain-') as temp:
    r=Path(temp);(r/'out').symlink_to(out); cache=r/'cache'
    for name,path,expected in [('before',gate[0],1),('after',gate[1],0)]:
        body=decl(path.read_text(),'    func preEnroll(_ data:')
        text=fixture.replace('final class PerConnectionControl {','final class PerConnectionControl {\n var controlEpoch=UUID()')
        text=text.replace('final class ProviderOwnerLeaseFixture {','final class ProviderOwnerLeaseFixture {\n func rebuildBackendIndex() {}\n'+body)
        text=text.replace('static func main() throws {','static func main() throws {\n if CommandLine.arguments.contains("--reenroll") { try Replay.run(); return }')
        (out/(name+'.swift')).write_text(text+'\n'+types+'\n'+case)
        binary=r/'out'/name
        c=subprocess.run(['/usr/bin/xcrun','swiftc','-j','1','-parse-as-library','-swift-version','5','-sdk',sdk,'-target','arm64-apple-macos15.0','-module-cache-path',str(cache),str(r/'out'/(name+'.swift')),'-o',str(binary)],capture_output=True,timeout=55)
        (out/(name+'-compile.err')).write_bytes(c.stderr)
        c.check_returncode()
        result=subprocess.run([str(binary),'--reenroll'],capture_output=True,text=True,timeout=7)
        print(name,result.returncode,result.stdout.strip(),flush=True)
        assert result.returncode==expected
        results.append({'version':name,'actualPreEnrollSHA256':hashlib.sha256(body.encode()).hexdigest(),'exit':result.returncode,'observed':result.stdout.strip()})
(out/'RESULT.json').write_text(json.dumps({'results':results,'systemExtensionActivated':False,'networkTested':False},indent=2)+'\n')
