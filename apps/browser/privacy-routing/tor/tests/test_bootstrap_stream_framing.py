#!/usr/bin/env python3
"""Incremental actual bootstrap parser framing controls with a retained PUBLIC ready line."""
import argparse
import hashlib
import json
from pathlib import Path
import platform

from test_r2_path_sample import run
from test_worker_ownership import segment

PROBE = r'''
import Foundation
import CryptoKit
import Darwin
enum TorCoordinatorFailure: Error { case bootstrapOutputRejected }
__PARSER__
__MARKER__
@main struct Probe {
    static func main() {
        // Exact public log line retained from original Arti 2.7.0, 2026-10-31.
        let ready = Data("2026-10-31T12:59:51Z  INFO arti::subcommands::proxy: Sufficiently bootstrapped; proxy now functional.\n".utf8)
        let deferred = Data("2026-10-31T12:59:51Z  INFO arti::subcommands::proxy: Bootstrapping deferred.\n".utf8)
        var checks: [String: Bool] = [:]
        var forged = ArtiBootstrapSignalParser()
        _ = forged.consume(Data(repeating: 120, count: 65_536))
        _ = forged.consume(Data([120]))
        checks["overlongContinuationCannotForgeReady"] = forged.consume(ready).isEmpty
        checks["recoveryOnlyAfterRealLF"] = forged.consume(ready) == [.ready]

        var burst = ArtiBootstrapSignalParser()
        checks["coalescedOverlongThenRealReadyPreserved"] = burst.consume(Data(repeating: 120, count: 70_000) + Data([10]) + ready) == [.ready]
        var pending = ArtiBootstrapSignalParser()
        _ = pending.consume(Data("noise".utf8))
        checks["aggregateBufferOverflowCannotEraseEarlierCompleteReady"] = pending.consume(Data([10]) + ready + Data(repeating: 120, count: 70_000)) == [.ready]

        let record = Data(repeating: 32, count: 65_536 - ready.count) + ready
        var boundary = ArtiBootstrapSignalParser()
        checks["originalRecordBoundStillAccepted"] = boundary.consume(record) == [.ready]
        var tooLong = ArtiBootstrapSignalParser()
        checks["oneBytePastBoundRejectedAndNextLineDecoded"] = tooLong.consume(Data([32]) + record + deferred) == [.deferred]

        let mixed = Data("unrelated diagnostic\r\n".utf8) + deferred + ready
        var whole = ArtiBootstrapSignalParser(), split = ArtiBootstrapSignalParser()
        let expected = whole.consume(mixed)
        var observed: [ArtiBootstrapSignalParser.Signal] = []
        for byte in mixed { observed += split.consume(Data([byte])) }
        checks["bytewisePipeFragmentationEquivalent"] = expected == [.deferred, .ready] && observed == expected
        var partial = ArtiBootstrapSignalParser()
        checks["unterminatedReadyStillNotEvidence"] = partial.consume(ready.dropLast()).isEmpty && partial.consume(Data([13,10])) == [.ready]

        var marker = TorBootstrapOutputMarker()
        let raw = ready.dropLast()
        let digest = SHA256.hash(data: raw).map { String(format: "%02x", $0) }.joined()
        checks["formalOwnedMarkerStillUsesExactRawLine"] = (try? marker.consume(ready)) == digest
        var bounded = TorBootstrapOutputMarker()
        do {
            _ = try bounded.consume(Data(repeating: 120, count: 4097) + Data([10]) + ready)
            checks["formal4096LineLimitStillRejects"] = false
        } catch TorCoordinatorFailure.bootstrapOutputRejected {
            checks["formal4096LineLimitStillRejects"] = true
        } catch { checks["formal4096LineLimitStillRejects"] = false }
        for key in checks.keys.sorted() { print("\(key)=\(checks[key]!)") }
        exit(checks.values.allSatisfy { $0 } ? 0 : 1)
    }
}
'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    parser.add_argument('--baseline-platform', type=Path)
    args = parser.parse_args()
    native = Path(__file__).resolve().parents[3] / 'native/Sources/YNXBrowserNative'
    platform_file = args.baseline_platform or native/'PrivacyTorPlatform.swift'
    marker_file = native/'TorProtectedRouteProvider.swift'
    inputs = {platform_file: platform_file.read_bytes(), marker_file: marker_file.read_bytes()}
    actual = segment(inputs[platform_file].decode(), 'struct ArtiBootstrapSignalParser {')
    marker = segment(inputs[marker_file].decode(), 'struct TorBootstrapOutputMarker {')
    output = args.output.resolve(); output.mkdir(parents=True, mode=0o700, exist_ok=False)
    swift = output/'ActualBootstrapFraming.swift'
    swift.write_text(PROBE.replace('__PARSER__', actual).replace('__MARKER__', marker))
    binary = output/'bootstrap-framing'
    stages = {'compile': run(['/usr/bin/xcrun','swiftc','-swift-version','6','-j','1','-parse-as-library',
        '-target',platform.machine()+'-apple-macosx14.0','-module-cache-path',str(output/'module-cache'),str(swift),'-o',str(binary)],output,'compile',30)}
    if stages['compile']['originalWait'] == 0:
        stages['probe'] = run([str(binary)],output,'probe',8)
    drift = [str(p) for p, data in inputs.items() if p.read_bytes() != data]
    passed = 'probe' in stages and not drift and all(s['originalWait']==0 and s['reaped'] for s in stages.values())
    (output/'RESULT.json').write_text(json.dumps(dict(passed=passed,stages=stages,sourceSHA256={str(p):hashlib.sha256(b).hexdigest() for p,b in inputs.items()},
        sourceDrift=drift,baseline=bool(args.baseline_platform),network='NOT_RUN',backend='NOT_RUN',cancellationLogic='UNCHANGED',
        scope='actual parser and formal marker with injected read fragmentation and retained public literal; no live transport inference'),indent=2)+'\n')
    return 0 if passed else 1


if __name__ == '__main__':
    raise SystemExit(main())
