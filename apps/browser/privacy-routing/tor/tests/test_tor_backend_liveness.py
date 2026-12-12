#!/usr/bin/env python3
"""Actual Tor observer/fence methods with memory-only backend event delivery.

Uses the existing path-exit fixture. No helper, backend, socket or window runs.
"""
import argparse
import hashlib
import json
import platform
from pathlib import Path

from test_r2_path_sample import run
from test_tor_path_exit_cause import FIXTURE
from test_worker_ownership import segment


PROBE = r'''
@main struct BackendLivenessProbe {
    @MainActor static func settle(_ owner: ActualProvider) async throws {
        let deadline = ContinuousClock.now.advanced(by: .seconds(2))
        while owner.stopCalls == 0 {
            if ContinuousClock.now >= deadline {
                throw NSError(domain: "cleanup task did not run", code: 1)
            }
            try await Task.sleep(for: .milliseconds(1))
        }
    }

    @MainActor static func main() async throws {
        var checks: [String: Bool] = [:]
        let terminal: [(String, BackendProcessExit)] = [
            ("processExited", .init(pid: 123, code: 0, signal: nil, childReaped: true)),
            ("artiExitNonzero", .init(pid: 123, code: 7, signal: nil, childReaped: true)),
            ("artiTerminatedBySignal", .init(pid: 123, code: nil, signal: 9, childReaped: true)),
            ("artiHealthUnconfirmed", .init(pid: 124, code: 0, signal: nil, childReaped: true))
        ]
        for (reason, event) in terminal {
            let owner = ActualProvider()
            try owner.observe()
            owner.artiGate!.deliver(.childExited(event))
            checks["arti-synchronous-fence-" + reason] =
                owner.firstFailure?.rawValue == reason && owner.phase == .blocked &&
                owner.protection!.closed == 1 && owner.preparation!.closed == 1 && owner.stopCalls == 0
            try await settle(owner)
            checks["arti-cleanup-keeps-first-" + reason] =
                owner.firstFailure?.rawValue == reason && owner.lastFailure == .cancelled && owner.stopCalls == 1
        }

        for channel in ["arti", "pt"] {
            let owner = ActualProvider()
            try owner.observe()
            if channel == "arti" { owner.artiGate!.deliver(.controlClosed) }
            else { owner.transport.deliver(.controlClosed) }
            checks[channel + "-controlEOF-fences-before-cleanup"] =
                owner.firstFailure == .helperControlClosed && owner.protection!.closed == 1 && owner.stopCalls == 0
            try await settle(owner)
            checks[channel + "-controlEOF-first-cause-preserved"] =
                owner.firstFailure == .helperControlClosed && owner.stopCalls == 1
        }

        let pt = ActualProvider()
        try pt.observe()
        pt.transport.deliver(.childExited(terminal[0].1))
        checks["pt-exit-fences-before-cleanup"] =
            pt.firstFailure == .processExited && pt.protection!.closed == 1 && pt.stopCalls == 0
        try await settle(pt)
        checks["pt-exit-cleanup-keeps-first"] = pt.firstFailure == .processExited && pt.stopCalls == 1

        let replay = ActualProvider()
        replay.artiGate!.deliver(.childExited(terminal[1].1))
        var rejected = false
        do { try replay.observe() }
        catch { rejected = (error as? TorCoordinatorFailure) == .cancelled }
        checks["early-arti-loss-replayed-and-startup-rejected"] =
            rejected && replay.firstFailure == .artiExitNonzero && replay.protection!.closed == 1 &&
            replay.transport.subscriptions == 0 && replay.stopCalls == 0
        try await settle(replay)

        let ptReplay = ActualProvider()
        ptReplay.transport.deliver(.controlClosed)
        rejected = false
        do { try ptReplay.observe() }
        catch { rejected = (error as? TorCoordinatorFailure) == .cancelled }
        checks["early-pt-loss-replayed-and-startup-rejected"] =
            rejected && ptReplay.firstFailure == .helperControlClosed &&
            ptReplay.protection!.closed == 1 && ptReplay.stopCalls == 0
        try await settle(ptReplay)

        let stale = ActualProvider()
        try stale.observe()
        let oldGate = stale.artiGate!, oldPT = stale.transport
        stale.generation = UUID()
        stale.artiGate = OwnedBackendStartGate()
        stale.transport = ControlledTransport()
        try stale.observe()
        oldGate.deliver(.childExited(terminal[1].1))
        oldPT.deliver(.controlClosed)
        for _ in 0..<4 { await Task.yield() }
        checks["old-epoch-cannot-revoke-new-control"] =
            stale.firstFailure == nil && stale.protection!.closed == 0 && stale.stopCalls == 0
        stale.transport.deliver(.childExited(terminal[0].1))
        checks["current-epoch-still-fences"] =
            stale.firstFailure == .processExited && stale.protection!.closed == 1 && stale.stopCalls == 0
        try await settle(stale)

        let replaced = ActualProvider()
        try replaced.observe()
        let replacedGate = replaced.artiGate!
        replaced.artiGate = OwnedBackendStartGate()
        replacedGate.deliver(.controlClosed)
        for _ in 0..<4 { await Task.yield() }
        checks["replaced-gate-same-epoch-cannot-fence"] =
            replaced.firstFailure == nil && replaced.protection!.closed == 0 && replaced.stopCalls == 0

        let once = ActualProvider()
        try once.observe()
        once.artiGate!.deliver(.childExited(terminal[1].1))
        once.artiGate!.deliver(.controlClosed)
        once.transport.deliver(.controlClosed)
        checks["second-loss-cannot-reclassify-first"] =
            once.firstFailure == .artiExitNonzero && once.lastFailure == .artiExitNonzero &&
            once.protection!.closed == 1 && once.stopCalls == 0
        try await settle(once)
        checks["only-one-cleanup-scheduled"] = once.stopCalls == 1 && once.firstFailure == .artiExitNonzero

        let data = try JSONSerialization.data(withJSONObject: checks, options: [.sortedKeys])
        print(String(decoding: data, as: UTF8.self))
        exit(checks.values.allSatisfy { $0 } ? 0 : 1)
    }
}
'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    parser.add_argument('--provider-source', type=Path)
    args = parser.parse_args()
    output = args.output.resolve()
    output.mkdir(mode=0o700, parents=True, exist_ok=False)
    browser = Path(__file__).resolve().parents[3]
    source = args.provider_source or browser / 'native/Sources/YNXBrowserNative/TorProtectedRouteProvider.swift'
    core = browser / 'native/Sources/YNXBrowserCore/OwnedBackendStartGate.swift'
    dependencies = [Path(__file__), Path(__file__).with_name('test_tor_path_exit_cause.py'),
                    Path(__file__).with_name('test_r2_path_sample.py'),
                    Path(__file__).with_name('test_worker_ownership.py')]
    dependency_bytes = {path: path.read_bytes() for path in dependencies}
    raw, core_raw = source.read_bytes(), core.read_bytes()
    text, core_text = raw.decode(), core_raw.decode()
    markers = [
        'private func observeRequiredBackends(', 'private func requireGeneration(',
        'private func requireArtiHealth(', 'private func fenceObservedStatusFailure(',
        'private func fence(', 'private func recordFailure(',
        'private func recordObservedFailure(', 'private func fenceForStop('
    ]
    methods = '\n'.join(segment(text, marker) for marker in markers)
    fixture = FIXTURE.split('@main struct Probe {', 1)[0]
    fixture = fixture.replace('struct BackendProcessExit { let pid:Int32,code:Int32?,signal:Int32?,childReaped:Bool }',
                              segment(core_text, 'public struct BackendProcessExit:') + '\n' +
                              segment(core_text, 'public enum OwnedBackendLivenessLoss:') + '\n' +
                              segment(core_text, '@MainActor final class OwnedBackendLivenessObservation'))
    gate = '''@MainActor final class OwnedBackendStartGate {
    var observedExit: BackendProcessExit?
    let cleanupChildPID: Int32? = 123
    var isRunning: Bool { observedExit == nil }
    private let liveness = OwnedBackendLivenessObservation()
    func observeLivenessLoss(_ observer: @escaping @MainActor (OwnedBackendLivenessLoss) -> Void) {
        liveness.observe(observer)
    }
    func deliver(_ event: OwnedBackendLivenessLoss) { liveness.receive(event) }
}
@MainActor final class ControlledTransport {
    private let liveness = OwnedBackendLivenessObservation()
    var subscriptions = 0
    func observeLivenessLoss(_ observer: @escaping @MainActor (OwnedBackendLivenessLoss) -> Void) throws {
        subscriptions += 1
        liveness.observe(observer)
    }
    func deliver(_ event: OwnedBackendLivenessLoss) { liveness.receive(event) }
}'''
    fixture = fixture.replace(segment(fixture, '@MainActor final class OwnedBackendStartGate'), gate)
    fixture = fixture.replace('case starting,connected,blocked', 'case starting,backendReady,connected,blocked')
    fixture = fixture.replace('var deliveries=0,stopCalls=0', 'var deliveries=0,stopCalls=0\n var transport=ControlledTransport()')
    fixture = fixture.replace('func install()->NWPathMonitor { installInterruptions(expected:generation);return pathMonitor! }',
                              'func observe() throws { try observeRequiredBackends(artiGate!, expected:generation) }')
    generated = fixture.replace('__FAILURES__', segment(text, 'enum TorCoordinatorFailure:')).replace('__METHODS__', methods) + PROBE
    actual = output / 'ActualTorBackendLiveness.swift'
    actual.write_text(generated)
    (output / source.name).write_bytes(raw)
    (output / core.name).write_bytes(core_raw)
    for path, data in dependency_bytes.items():
        (output / path.name).write_bytes(data)
    binary = output / 'probe'
    stages = {'compile': run(['/usr/bin/xcrun', 'swiftc', '-swift-version', '6', '-j', '1',
               '-parse-as-library', '-target', platform.machine() + '-apple-macosx14.0',
               '-module-cache-path', str(output / 'module-cache'), str(actual), '-o', str(binary)], output, 'compile', 30)}
    checks = {}
    if stages['compile']['originalWait'] == 0:
        stages['probe'] = run([str(binary)], output, 'probe', 6)
        if (output / 'probe.stdout').read_text().strip():
            checks = json.loads((output / 'probe.stdout').read_text())
    drift = (source.read_bytes() != raw or core.read_bytes() != core_raw or
             any(path.read_bytes() != data for path, data in dependency_bytes.items()))
    passed = (not drift and len(checks) == 21 and all(checks.values()) and
              all(stage['reaped'] and not stage['timedOut'] and stage['originalWait'] == 0
                  for stage in stages.values()))
    result = dict(status='PASS' if passed else 'FAIL', checks=checks, stages=stages, sourceDrift=drift,
                  sourceSHA256=hashlib.sha256(raw).hexdigest(), coreSHA256=hashlib.sha256(core_raw).hexdigest(),
                  testSHA256=hashlib.sha256(dependency_bytes[Path(__file__)]).hexdigest(),
                  testInputs={path.name: hashlib.sha256(data).hexdigest()
                              for path, data in dependency_bytes.items()},
                  methodSHA256={marker: hashlib.sha256(segment(text, marker).encode()).hexdigest() for marker in markers},
                  scope='Actual observer/health/generation/fence methods and actual Core first-loss observation; memory-only gate/PT event sources and counted cleanup substitute',
                  backend='NOT_STARTED', helper='NOT_STARTED', network='NOT_RUN', GUI='NOT_RUN', productionQualification=False)
    (output / 'RESULT.json').write_text(json.dumps(result, indent=2) + '\n')
    print(output / 'RESULT.json')
    return 0 if passed else 1


if __name__ == '__main__':
    raise SystemExit(main())
