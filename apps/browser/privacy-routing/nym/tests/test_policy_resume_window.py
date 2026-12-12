#!/usr/bin/env python3
"""Compile the Nym pre-resume section against controlled clocks, without starting a backend."""
import argparse
from pathlib import Path
import subprocess
import tempfile

from test_auxiliary_retirement import block


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--provider-source', type=Path)
    args = parser.parse_args()
    source = args.provider_source or (Path(__file__).resolve().parents[3] /
                                      'native/Sources/YNXBrowserNative/NymProtectedRouteProvider.swift')
    text = source.read_text()
    auxiliary = block(text, 'func auxiliaryOperation(')
    before = auxiliary.index('if let selection { guard Date() < selection.validUntil')
    resume = auxiliary.index('try await gate.resume(', before)
    section = auxiliary[before:auxiliary.index('; try requireAuxiliary(expected)', resume)]
    runtime = block(text, 'private func performStart(')
    before = runtime.index('try plan.validateDirectory()\n', runtime.index('let ack = try await protection.enrollBootstrapGraph('))
    before = runtime.index('\n', before)
    resume = runtime.index('try await vendor.resume(', before)
    runtime_section = runtime[before:runtime.index('; try require(expected)', resume)]
    checker = block(text, 'func requireInstallable(') if 'func requireInstallable(' in text else ''
    code = r"""
import Foundation
enum NymProtectedFailure: Error { case staleNumericPlan, deniedLease }
struct Policy { let issuedAt: UInt64, expiresAt: UInt64
CHECKER
}
struct Selection { let validUntil: Date }
struct Owner {
    let read: () throws -> Int
    var bootstrapControlLease: Int { get throws { try read() } }
}
@MainActor struct Gate {
    let send: (Int) -> Void
    func resume(after: Int, lease: Int) async throws { send(lease) }
}
struct Effect { let journal: Int, operation: Int, gate: Gate, preparation: Int }
@MainActor
func check(_ expires: UInt64, _ pre: Double, _ after: Double, _ beforeMonotonic: Double,
           _ afterMonotonic: Double, leaseDelay: Double = 0, denyLease: Bool = false,
           runtime: Bool = false, claims: Int, resumes: Int) async -> Bool {
    let policy = Policy(issuedAt: 1000, expiresAt: expires)
    let issuedClock = ContinuousClock.now, issuedWall = Date(timeIntervalSince1970: 1000.75)
    var wall = Date(timeIntervalSince1970: pre), clock = issuedClock.advanced(by: .seconds(beforeMonotonic))
    let selection: Selection? = nil
    let gatewayAction: (journal: Int, operation: Int)? = (1, 2)
    let prep = 4, ack = 5
    var pendingGatewayEffects: [Effect] = []
    var actualClaims = 0, actualResumes = 0, reads = 0
    let owner = Owner {
        reads += 1
        wall.addTimeInterval(leaseDelay)
        clock = clock.advanced(by: .seconds(leaseDelay))
        if denyLease { throw NymProtectedFailure.deniedLease }
        return 71
    }
    let gate = Gate { lease in
        precondition(lease == 71 && reads == 1)
        actualResumes += 1
    }
    func beforeResume() throws {
        actualClaims += 1
        wall = Date(timeIntervalSince1970: after)
        clock = issuedClock.advanced(by: .seconds(afterMonotonic))
    }
    do {
        if runtime {
            let protection = owner, vendor = gate
            MAIN_SECTION
        } else {
            AUX_SECTION
        }
    } catch NymProtectedFailure.staleNumericPlan {
    } catch NymProtectedFailure.deniedLease {
        guard denyLease else { return false }
    } catch { return false }
    return actualClaims == claims && pendingGatewayEffects.count == claims && actualResumes == resumes
        && reads <= 1 && (!denyLease || reads == 1)
}
let results = await [
    check(5000, 1120.9, 1120.99, 120, 120.15, claims: 1, resumes: 1),
    check(5000, 1121, 1121, 120.25, 120.25, claims: 0, resumes: 0),
    check(1120, 1120, 1120, 10, 10, claims: 0, resumes: 0),
    check(1120, 1119.8, 1120, 119, 119.25, claims: 1, resumes: 0),
    check(1120, 1119, 1119, 119.25, 119.25, claims: 0, resumes: 0),
    check(5000, 995, 995, 1, 1, claims: 1, resumes: 1),
    check(5000, 994.9, 994.9, 1, 1, claims: 0, resumes: 0),
    check(1120, 1119, 1119, 118.25, 118.25, leaseDelay: 1, claims: 1, resumes: 0),
    check(1120, 1119, 1119, 118.25, 118.25, leaseDelay: 1, runtime: true, claims: 0, resumes: 0),
    check(1120, 1119, 1119, 118.25, 118.25, runtime: true, claims: 0, resumes: 1),
    check(1120, 1119, 1119, 118.25, 118.25, denyLease: true, claims: 1, resumes: 0),
    check(1120, 1119, 1119, 118.25, 118.25, denyLease: true, runtime: true, claims: 0, resumes: 0),
]
print("pre-resume clock and intent ordering checks", results.filter { $0 }.count, "/", results.count)
exit(results.allSatisfy { $0 } ? 0 : 1)
""".replace('CHECKER', checker).replace('MAIN_SECTION', runtime_section).replace('AUX_SECTION', section)
    # The acquired lease and both resume calls remain part of each actual source
    # excerpt. Substitute only the clock readings to exercise a delayed lookup.
    code = code.replace('issuedClock: issuedClock)', 'issuedClock: issuedClock, wall: wall, clock: clock)')
    with tempfile.TemporaryDirectory(prefix='nym-resume-clock-') as tmp:
        path = Path(tmp) / 'main.swift'
        path.write_text(code)
        executable = Path(tmp) / 'probe'
        subprocess.run(['/usr/bin/xcrun', 'swiftc', '-swift-version', '6', str(path), '-o', str(executable)], check=True)
        return subprocess.run([str(executable)]).returncode


if __name__ == '__main__':
    raise SystemExit(main())
