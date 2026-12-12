#!/usr/bin/env python3
"""Actual gate no-run/attempted-run boundary and Tor cleanup consumers, offline.

Only constructor trust dependencies are inert. Actual prepare/stop/FD logic runs;
Process.run is attempted solely against a nonexistent private fixture pathname.
No real helper/vendor, network, NE, qualification or platform refusal is exercised.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import subprocess
import tempfile
import time
from test_worker_ownership import segment

STUBS = r'''
import CryptoKit
public enum ProtectionLeaseFailure: Error { case cancelled, invalidConfiguration, malformedReply, replyTimeout }
public enum ProtectionLease {
    public static func hash(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }
}
public struct BackendGraphAcknowledgement {}
public struct ProtectionLeaseView {
    public enum Phase { case blocked }
    public let phase: Phase = .blocked
    public let providerGeneration: String? = nil
}
@MainActor public final class RoutedRootPreparation {
    public struct Configuration { let runID = "inert-run"; let epoch = UUID() }
    public let configuration = Configuration()
    var valid = true
    public func requireValidPreparation() throws { if !valid { throw ProtectionLeaseFailure.cancelled } }
    public func validate(_ ack: BackendGraphAcknowledgement, lease: ProtectionLeaseView, backendTokenHash: String) throws {
        throw ProtectionLeaseFailure.cancelled // Never grants resume/graph authority.
    }
}
@MainActor enum CapturedFDs { static var values: [Int32] = []; static var runAttempts = 0 }
'''
PROBE = r'''
@main struct NeverStartedProbe {
    @MainActor static func main() async throws {
        let root = URL(fileURLWithPath: CommandLine.arguments[1])
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? FileManager.default.removeItem(at: root) }
        var checks: [String: Bool] = [:]
        func spec(limit: Int = 131072) -> BackendStartSpecification {
            .init(executable: root.appendingPathComponent("nonexistent-vendor"), executableSHA256: String(repeating:"a",count:64),
                  codeRequirement:"inert-never-authorized",arguments:[],environment:[:],outputCaptureLimit:limit)
        }
        func gate(_ name: String, _ prep: RoutedRootPreparation = .init()) -> OwnedBackendStartGate {
            .init(testDirectory: root.appendingPathComponent(name), preparation: prep)
        }
        let untouched = gate("untouched")
        checks["fresh-gate-is-not-cleanup-proof"] = !untouched.confirmedNeverStarted
        await untouched.stop()
        checks["explicit-stop-closes-untouched-gate"] = untouched.confirmedNeverStarted && untouched.observedExit == nil
        let invalid = gate("invalid-manifest")
        do { _ = try await invalid.prepare(specification:spec(limit:0)) } catch {}
        checks["invalid-spec-cleans-without-child-receipt"] = invalid.confirmedNeverStarted && invalid.cleanupChildPID == nil
        do { _ = try await invalid.prepare(specification:spec()) } catch {}
        checks["closed-gate-cannot-later-prepare"] = invalid.confirmedNeverStarted && CapturedFDs.runAttempts == 0
        let existing = root.appendingPathComponent("existing-directory")
        try FileManager.default.createDirectory(at:existing,withIntermediateDirectories:false)
        try Data("preserve".utf8).write(to:existing.appendingPathComponent("start.json"))
        let collided = gate("existing-directory")
        do { _ = try await collided.prepare(specification:spec()) } catch {}
        let preserved = try Data(contentsOf:existing.appendingPathComponent("start.json"))
        checks["foreign-directory-preserved-on-pre-run-failure"] = collided.confirmedNeverStarted && preserved == Data("preserve".utf8)
        let prep = RoutedRootPreparation(); prep.valid = false
        let revoked = gate("revoked-preparation",prep)
        do { _ = try await revoked.prepare(specification:spec()) } catch {}
        checks["preparation-rejection-alone-is-not-cleanup-proof"] = !revoked.confirmedNeverStarted
        await revoked.stop()
        checks["preparation-rejection-followed-by-stop-proven"] = revoked.confirmedNeverStarted
        let cancelled = gate("cancelled-with-pipes")
        CapturedFDs.values = []
        let task = Task { @MainActor in _ = try await cancelled.prepare(specification:spec()) }
        task.cancel(); _ = await task.result
        checks["cancel-before-run-closes-owned-gate"] = cancelled.confirmedNeverStarted && CapturedFDs.runAttempts == 0
        checks["all-four-real-pipe-FDs-closed"] = CapturedFDs.values.count == 4 && CapturedFDs.values.allSatisfy { fd in
            errno = 0; return fcntl(fd,F_GETFD) == -1 && errno == EBADF
        }
        checks["cancel-removes-only-owned-manifest"] = !FileManager.default.fileExists(atPath:root.appendingPathComponent("cancelled-with-pipes/start.json").path)
        // A real Foundation run invocation throws for this new nonexistent path.
        // Even that invocation can never produce a no-run cleanup proof.
        let attempted = gate("attempted-run")
        do { _ = try await attempted.prepare(specification:spec()) } catch {}
        checks["actual-run-throw-retains-unknown"] = CapturedFDs.runAttempts == 1 && !attempted.confirmedNeverStarted &&
            !attempted.cleanupConfirmed && attempted.observedExit == nil && attempted.stopFailure?.operation == "stop-reap"
        await attempted.stop()
        checks["explicit-stop-does-not-retry-run-or-fabricate-reap"] = CapturedFDs.runAttempts == 1 && !attempted.cleanupConfirmed
        let conflicting = gate("unexpected-receipt")
        await conflicting.stop()
        conflicting.injectUnexpectedExit()
        checks["unexpected-child-evidence-invalidates-no-run-proof"] = !conflicting.confirmedNeverStarted
        let output = try JSONSerialization.data(withJSONObject:checks,options:[.sortedKeys])
        print(String(decoding:output,as:UTF8.self)); exit(checks.values.allSatisfy{$0} ? 0 : 1)
    }
}
extension OwnedBackendStartGate {
    func injectUnexpectedExit() { consume(Data("{\"kind\":\"exit\",\"pid\":999,\"childReaped\":true}\n".utf8)) }
}
'''


def run(argv, out, stage, limit, env):
    started = time.monotonic()
    with (out/(stage+'.stdout')).open('xb') as stdout, (out/(stage+'.stderr')).open('xb') as stderr:
        process = subprocess.Popen(argv, stdout=stdout, stderr=stderr, env=env)
        timeout = False
        try: process.wait(timeout=limit)
        except subprocess.TimeoutExpired:
            timeout = True; process.kill(); process.wait(timeout=3)
    return dict(argv=argv,pid=process.pid,originalWait=process.returncode,reaped=process.poll() is not None,
                timedOut=timeout,seconds=time.monotonic()-started)


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('output',type=Path)
    ap.add_argument('--core-source',type=Path,help='optional saved preimage for a negative control')
    args = ap.parse_args(); output = args.output.resolve(); output.mkdir(mode=0o700,parents=True,exist_ok=False)
    browser = Path(__file__).resolve().parents[3]
    core = args.core_source or browser/'native/Sources/YNXBrowserCore/OwnedBackendStartGate.swift'
    sources = [core,Path(__file__),Path(__file__).with_name('test_worker_ownership.py'),
               Path(__file__).with_name('test_gate_cleanup_consumers.py'),Path(__file__).with_name('GateCleanupConsumerDeltaProbe.swift')]
    raw = {p:p.read_bytes() for p in sources}; text = raw[core].decode()
    # Replace ONLY the constructor's bundle/Root trust boundary with an inert one.
    # prepare/stop/proof/FD methods and actual Foundation Process are unchanged.
    init = segment(text,'    public init(helperExecutable:')
    text = text.replace(init,'''    init(testDirectory: URL, preparation: RoutedRootPreparation) {
        helperURL = testDirectory.appendingPathComponent("nonexistent-helper")
        directory = testDirectory; self.preparation = preparation
    }''',1)
    assignment = '            helper = process; controlWriter = input.fileHandleForWriting; controlReader = output.fileHandleForReading'
    assert text.count(assignment)==1
    text = text.replace(assignment,assignment+'''
            CapturedFDs.values = [input.fileHandleForReading.fileDescriptor,input.fileHandleForWriting.fileDescriptor,
                output.fileHandleForReading.fileDescriptor,output.fileHandleForWriting.fileDescriptor]''',1)
    assert text.count('try process.run(); helperLaunched = true')==1
    text = text.replace('try process.run(); helperLaunched = true','CapturedFDs.runAttempts += 1; try process.run(); helperLaunched = true',1)
    actual = output/'ActualGateNeverStarted.swift'; actual.write_text(text+'\n'+STUBS+'\n'+PROBE)
    for p,b in raw.items(): (output/p.name).write_bytes(b)
    with tempfile.TemporaryDirectory(prefix='ynx-never-run-',dir='/private/tmp') as tmp:
        env=dict(os.environ); env['TMPDIR']=tmp
        stages={}
        stages['compile'] = run(['/usr/bin/xcrun','swiftc','-swift-version','6','-j','1','-parse-as-library',
            '-target',platform.machine()+'-apple-macosx14.0','-module-cache-path',str(output/'module-cache'),str(actual),
            '-o',str(output/'probe')],output,'compile',35,env)
        if stages['compile']['originalWait']==0:
            stages['probe']=run([str(output/'probe'),str(output/'owned-gate-files')],output,'probe',8,env)
        if len(stages)==2 and stages['probe']['originalWait']==0:
            stages['consumers']=run(['/usr/bin/python3',str(Path(__file__).with_name('test_gate_cleanup_consumers.py')),
                str(output/'consumers'),'--never-started-only'],output,'consumers',100,env)
    checks={}
    if 'probe' in stages and (output/'probe.stdout').stat().st_size:
        checks=json.loads((output/'probe.stdout').read_bytes())
    drift=[str(p)for p,b in raw.items()if p.read_bytes()!=b]
    passed=len(stages)==3 and bool(checks) and all(checks.values()) and not drift and all(
        s['originalWait']==0 and s['reaped'] and not s['timedOut']for s in stages.values())
    result=dict(status='PASS'if passed else'FAIL',checks=checks,stages=stages,sourceDrift=drift,
        inputs={str(p):hashlib.sha256(b).hexdigest()for p,b in raw.items()},
        scope='actual gate with inert constructor authority boundary; actual Tor stop methods with injected receipts and real owned flocks',
        helperOrVendorStarted=False,network='NOT_RUN',GUI='NOT_RUN',productionQualification=False)
    (output/'RESULT.json').write_text(json.dumps(result,indent=2)+'\n'); print(json.dumps(result,indent=2))
    return 0 if passed else 1


if __name__=='__main__': raise SystemExit(main())
