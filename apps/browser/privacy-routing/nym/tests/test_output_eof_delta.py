#!/usr/bin/python3
"""Real Swift readBounded/owned-pipe EOF delta; no backend or authority.

The before method is reconstructed by removing only the exact EOF fix, then
matched to the archived original method hash. No old six-case suite is rerun.
"""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import platform
import signal
import subprocess
import tempfile
import time

BEFORE_METHOD_SHA = 'eed6cff7bf0118220ac9325575cc4c53f0a364c547d4fb9484ca688325fa3407'
FIX = """            // EOF permanently closes this output channel; it does not prove process exit.
            // Partial output cannot become a future startup marker or complete proof.
            else if n == 0 { throw NymProtectedFailure.backendOutputClosed }
"""
OLD_GUARD = """            guard try protection?.bootstrapControlLease.phase == .blocked, try await gate.poll() == nil,
                  let vendor, try await vendor.poll() == nil else { throw NymProtectedFailure.backendExited }
"""
NEW_GUARD = """            guard try protection?.bootstrapControlLease.phase == .blocked else { throw NymProtectedFailure.controlLeaseLost }
            if try await gate.poll() != nil { throw NymProtectedFailure.backendExited }
            guard let vendor else { throw NymProtectedFailure.cancelled }
            if try await vendor.poll() != nil { throw NymProtectedFailure.backendExited }
"""

GUARD = Path('@LOCAL_WORK_VOLUME@/YNX-large-work/coordination-v5-20261031/owners/P05/privacy-routing/nym-qa-cdn-fullfeature-20261108/run_fullfeature_v4.py')
GUARD_SHA = 'b66d0f7e39649885d38281ad44edec5720e2105dff87f052309779653414cb05'


def sha(data):return hashlib.sha256(data).hexdigest()


def block(source,signature):
    start=source.index(signature);opening=source.index('{',start);depth=1;end=opening+1
    while depth:
        depth+=(source[end]=='{')-(source[end]=='}');end+=1
    return source[start:end]


SWIFT=r'''
enum LeasePhase { case blocked }
struct MockLease { let phase: LeasePhase }
@MainActor final class MockProtection {
    var bootstrapControlLease: MockLease { get throws { .init(phase: .blocked) } }
}
@MainActor final class OwnedBackendStartGate {
    let backendOutput: FileHandle
    init(fd: Int32) { backendOutput = FileHandle(fileDescriptor: fd, closeOnDealloc: false) }
    var originalProcess: Process?
    var pollExitObserved = false
    func poll() async throws -> Int? {
        guard let process = originalProcess, !process.isRunning else { return nil }
        process.waitUntilExit();pollExitObserved=true;return Int(process.terminationStatus)
    }
    // With no originalProcess the fake Gate deliberately reports nil; real pipe EOF
    // must not be relabelled as observed process exit.

}
@MainActor final class Subject {
    let protection: MockProtection? = MockProtection()
    var vendor: OwnedBackendStartGate?
    let operationStage = NymProtectedStage.proof
    let generation = UUID()
    func require(_ expected: UUID) throws { try Task.checkCancellation();precondition(expected == generation) }
    // The legacy fixture has integer exits and never models a normal proof helper identity.
    func requiredBackendFailure(_ gate: OwnedBackendStartGate, exit: Int) -> NymProtectedFailure { .backendExited }
    METHOD
    var received = Data()
    func run(_ gate: OwnedBackendStartGate) async -> String {
        vendor=gate
        do {
            try await readBounded(gate,limit:64,seconds:1,expected:generation) { bytes in
                self.received.append(bytes);return self.received == Data("complete\n".utf8)
            }
            return "completed"
        } catch let error as NymProtectedFailure { return error.rawValue }
        catch is CancellationError { return "cancelled" }
        catch { return "unexpected" }
    }
}
@main struct Main {
    @MainActor static func main() async throws {
        var rows: [[String:Any]]=[]
        for scenario in ["emptyEOF","partialEOF","completeEOF","lateWrite","cancelOpen","readError","reapedVendor"] {
            var fds: [Int32]=[0,0];precondition(pipe(&fds)==0)
            let readFD=fds[0],writeFD=fds[1],subject=Subject()
            let gate=OwnedBackendStartGate(fd:scenario == "readError" ? writeFD : readFD)
            if scenario == "reapedVendor" {
                let process=Process();process.executableURL=URL(fileURLWithPath:"/usr/bin/true")
                process.standardOutput=FileHandle(fileDescriptor:writeFD,closeOnDealloc:false)
                try process.run();process.waitUntilExit();gate.originalProcess=process
                precondition(close(writeFD)==0)
            }
            let started=DispatchTime.now().uptimeNanoseconds
            var delayed: Task<Void,Never>?
            if scenario == "partialEOF" || scenario == "completeEOF" {
                let bytes=Array((scenario == "completeEOF" ? "complete\n" : "partial").utf8)
                precondition(write(writeFD,bytes,bytes.count)==bytes.count)
            }
            if scenario.hasSuffix("EOF") { precondition(close(writeFD)==0) }
            if scenario == "lateWrite" {
                delayed=Task { @MainActor in
                    try? await Task.sleep(for:.milliseconds(150))
                    let bytes=Array("complete\n".utf8);precondition(write(writeFD,bytes,bytes.count)==bytes.count)
                    precondition(close(writeFD)==0)
                }
            }
            let task=Task { @MainActor in await subject.run(gate) }
            if scenario == "cancelOpen" {
                try await Task.sleep(for:.milliseconds(150));task.cancel()
            }
            let outcome=await task.value
            if let delayed { await delayed.value }
            if scenario == "cancelOpen" || scenario == "readError" { precondition(close(writeFD)==0) }
            precondition(close(readFD)==0)
            rows.append(["scenario":scenario,"outcome":outcome,"consumed":subject.received.count,
                "elapsedSeconds":Double(DispatchTime.now().uptimeNanoseconds-started)/1e9,"ownedFDsClosed":true,"pollExitObserved":gate.pollExitObserved,
                "actualReapedChildPID":gate.originalProcess?.processIdentifier ?? 0])
        }
        let bytes=try JSONSerialization.data(withJSONObject:rows,options:.sortedKeys)
        print(String(decoding:bytes,as:UTF8.self))
    }
}
'''


def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--output',type=Path,required=True)
    parser.add_argument('--current-only',action='store_true',help='Only the new cause delta; original EOF RED receipt remains untouched')
    args=parser.parse_args();assert args.output.is_absolute() and not args.output.exists()
    args.output.mkdir(mode=0o700);start=time.monotonic();records=[];owner=None;first=None
    native=Path(__file__).resolve().parents[3]/'native/Sources/YNXBrowserNative/NymProtectedRouteProvider.swift'
    source=native.read_text();method=block(source,'private func readBounded(')
    assert method.count(FIX)==1
    # Restore only the later typed-proof poll expression for the exact historical
    # EOF counterexample pin. The current production method is exercised unchanged.
    legacy=method.replace('if let exit = try await gate.poll() { throw requiredBackendFailure(gate, exit: exit) }',
                          'if try await gate.poll() != nil { throw NymProtectedFailure.backendExited }')
    before=legacy.replace(FIX,'').replace(NEW_GUARD,OLD_GUARD).replace('NymProtectedFailure.backendOutputReadFailed','NymProtectedFailure.backendExited')
    assert sha(before.encode())==BEFORE_METHOD_SHA
    assert sha(GUARD.read_bytes())==GUARD_SHA
    spec=importlib.util.spec_from_file_location('eof_owned_custodian',GUARD);g=importlib.util.module_from_spec(spec);spec.loader.exec_module(g)
    owner=g.Build({'requestedLimitsNotYetGranted':{'aggregateSeconds':1800,'cleanupReserveSeconds':15}},args.output,start)
    old_signals={s:signal.getsignal(s) for s in (signal.SIGINT,signal.SIGTERM)}
    def cancel(*_):raise RuntimeError('caller-cancelled')
    for s in old_signals:signal.signal(s,cancel)
    initial_free=os.statvfs(args.output).f_bavail*os.statvfs(args.output).f_frsize
    peak=0;reports={};remaining=[];cleanup=None
    try:
        sdk=subprocess.check_output(['/usr/bin/xcrun','--show-sdk-path'],text=True,timeout=3).strip()
        swiftc=subprocess.check_output(['/usr/bin/xcrun','--find','swiftc'],text=True,timeout=3).strip()
        with tempfile.TemporaryDirectory(prefix='ynx-eof-',dir='/tmp') as alias:
            tmp=args.output/'tmp';tmp.mkdir();os.symlink(tmp,Path(alias)/'tmp')
            env=dict(os.environ,TMPDIR=str(Path(alias)/'tmp')+'/',CLANG_MODULE_CACHE_PATH=str(args.output/'module-cache'))
            def run(label,argv,seconds):
                nonlocal peak
                began=time.monotonic();limit=min(seconds,40-(began-start));assert limit>0
                with (args.output/(label+'.stdout')).open('xb') as out,(args.output/(label+'.stderr')).open('xb') as err:
                    child=subprocess.Popen(argv,stdin=subprocess.DEVNULL,stdout=out,stderr=err,env=env,start_new_session=True)
                    owner.children.append(child);owner.groups.add(child.pid)
                    record=dict(name=label,pid=child.pid,pgid=child.pid,argv=argv)
                    owner.child_records[child]=record;owner.steps.append(record);records.append(record)
                    print(json.dumps(dict(actualChild=record)),flush=True)
                    while child.poll() is None:
                        if time.monotonic()-began>=limit:raise RuntimeError('component-deadline')
                        try: rows=owner.owned()
                        except RuntimeError:
                            if child.poll() is None:raise
                            rows=[]
                        rss=sum(row['rss'] for row in rows);peak=max(peak,rss)
                        if rss>768*1024**2:raise RuntimeError('component-RSS-limit')
                        allocated=0
                        for path in args.output.rglob('*'):
                            try:
                                if path.is_file():allocated+=path.stat().st_blocks*512
                            except FileNotFoundError:pass # Compiler-owned transient cache leaves only.
                        free=os.statvfs(args.output).f_bavail*os.statvfs(args.output).f_frsize
                        if allocated>256*1024**2 or free<16*1024**3:raise RuntimeError('component-WD-limit')
                        child.wait(timeout=.2) if child.poll() is not None else time.sleep(.05)
                    record.update(exit=child.wait(),reaped=True,elapsedSeconds=time.monotonic()-began,terminalOutcome='ORIGINAL_POPEN_WAIT')
                    assert record['exit']==0,record
                    assert not owner.owned()
                    owner.groups.clear();owner.identities.clear()
            declarations='\n'.join(block(source,s) for s in ['enum NymProtectedFailure:','enum NymProtectedStage:','struct NymOwnedOutputIdentity {'])
            variants=[('after',method)] if args.current_only else [('before',before),('after',method)]
            for label,actual_method in variants:
                f=args.output/(label+'.swift');f.write_text('import Foundation\nimport Darwin\n'+declarations+'\n'+SWIFT.replace('METHOD',actual_method))
                exe=args.output/label
                run(label+'-compile',[swiftc,'-j','1','-sdk',sdk,'-target',platform.machine()+'-apple-macosx14.0',
                    '-module-cache-path',str(args.output/'module-cache'),'-swift-version','6','-parse-as-library',str(f),'-o',str(exe)],15)
                run(label+'-pipes',[str(exe)],5)
                reports[label]=json.loads((args.output/(label+'-pipes.stdout')).read_text())
            after_rows={r['scenario']:r for r in reports['after']}
            for name in ('emptyEOF','partialEOF'):
                assert after_rows[name]['outcome']=='backendOutputClosed' and after_rows[name]['elapsedSeconds']<.3
                assert after_rows[name]['pollExitObserved'] is False
            assert after_rows['readError']['outcome']=='backendOutputReadFailed' and after_rows['readError']['pollExitObserved'] is False
            assert after_rows['reapedVendor']['outcome']=='backendExited' and after_rows['reapedVendor']['pollExitObserved'] is True
            assert after_rows['reapedVendor']['actualReapedChildPID']>1
            for name,outcome in [('completeEOF','completed'),('lateWrite','completed'),('cancelOpen','cancelled')]:
                assert after_rows[name]['outcome']==outcome
            if 'before' in reports:
                old={r['scenario']:r for r in reports['before']}
                assert all(old[name]['outcome']=='proofTimedOut' for name in ('emptyEOF','partialEOF'))
                assert old['readError']['outcome']=='backendExited'
            assert all(row['ownedFDsClosed'] is True for row in after_rows.values())
            assert 'case .bootstrap: return .bootstrapFailed' in block(source,'static func classify(')
            status=block(source,'func status() async')
            assert status.count('NymProtectedFailure.backendExited')==2
            assert all('poll() != nil' in line for line in status.splitlines() if 'NymProtectedFailure.backendExited' in line)
            assert source==native.read_text()
    except BaseException as error:first={'type':type(error).__name__,'reason':str(error)[:512]}
    finally:
        try:
            remaining=owner.cleanup();owner.record_child_outcomes()
        except BaseException as error:remaining=[{'state':'UNKNOWN'}];cleanup={'type':type(error).__name__}
        for s,handler in old_signals.items():signal.signal(s,handler)
        receipt=dict(schema='P05_NYM_OUTPUT_EOF_ACTUAL_SWIFT_DELTA_V1',firstFailure=first,cleanupFailure=cleanup,
            elapsedSeconds=time.monotonic()-start,sourceSHA256=sha(source.encode()),beforeMethodSHA256=BEFORE_METHOD_SHA,
            afterMethodSHA256=sha(method.encode()),steps=records,reports=reports,remainingOwned=remaining,
            RSSPeakBytes=peak,network=False,vendor=False,productionAuthority=False,
            kind='Isolated exact production method with DATA-only mock poll/lease and actual POSIX pipes, not signed Native/NE runtime')
        f=args.output/'receipt.json';f.write_text(json.dumps(receipt,indent=2)+'\n')
        print(json.dumps(dict(receipt=str(f),SHA256=sha(f.read_bytes()),firstFailure=first,remainingOwned=remaining)),flush=True)
        if remaining:owner.custody(f,[])
    return int(bool(first or cleanup or remaining))

if __name__=='__main__':raise SystemExit(main())
