#!/usr/bin/env python3
"""Actual directory-operation control flow, local spool only; no Root/Gate execution."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import subprocess

from test_measurement_inputs import block, run

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', required=True, type=Path)
    args = parser.parse_args()
    out = args.output.resolve()
    out.mkdir(mode=0o700, parents=True, exist_ok=False)
    paths = {
        'provider': ROOT / 'native/Sources/YNXBrowserNative/NymProtectedRouteProvider.swift',
        'adapter': ROOT / 'native/Sources/YNXBrowserCore/NymRouteAdapter.swift',
        'supply': ROOT / 'native/Sources/YNXBrowserCore/BundledNymSupply.swift',
        'fixture': HERE / 'NymMeasurementDirectoryProbe.swift',
    }
    raw = {key: path.read_bytes() for key, path in paths.items()}
    source = {key: value.decode() for key, value in raw.items()}
    provider, adapter = source['provider'], source['adapter']
    fixture = source['fixture']
    replacements = {
        '// PRODUCT_ERRORS': block(provider, 'enum NymProtectedFailure:'),
        '// PRODUCT_ADAPTER_ERRORS': block(adapter, 'public enum NymRouteAdapterError:'),
        '// PRODUCT_SELECTION': block(adapter, 'public struct NymActiveDirectorySelection:'),
        '// PRODUCT_GATEWAY': block(adapter, 'public struct NymDirectoryGatewayEndpoint:'),
        '// PRODUCT_SELECTOR': block(adapter, 'public enum NymActiveDirectorySelector {'),
        '// PRODUCT_LATEST_DIRECTORY': block(source['supply'], 'public struct NymLatestDirectoryInput:'),
        '// PRODUCT_DIRECTORY_SNAPSHOT': block(provider, 'struct NymMeasurementDirectorySnapshot {'),
        '// PRODUCT_OUTPUT_IDENTITY': block(provider, 'struct NymOwnedOutputIdentity {'),
        '// PRODUCT_NETWORK_POLICY': block(provider, 'struct NymReviewedNetworkPolicy:'),
        '// PRODUCT_STAGE_REQUEST': block(provider, 'struct NymMeasurementStageRequest:'),
        '// PRODUCT_RUN_ARGUMENTS': block(adapter, 'public var runArguments:'),
        '// PRODUCT_OPERATION_ARGUMENTS': block(provider, 'enum NymBackendOperationArguments {'),
        '// PRODUCT_PRIVATE_DIRECTORY': block(provider, 'static func ensurePrivateDirectory('),
        '// PRODUCT_READ': block(provider, 'static func readIfPresent('),
        '// PRODUCT_WRITE': block(provider, 'static func writeNew('),
        '// PRODUCT_HASH': block(provider, 'static func hash(_ data:'),
        '// PRODUCT_PIN': block(provider, 'struct Pin: Codable, Equatable {'),
        '// PRODUCT_CLEANUP_CHECK': block(provider, 'static func hasConfirmedGateCleanup('),
        '// PRODUCT_DIRECTORY_OPERATION': block(provider, 'private final class NymMeasurementDirectoryOperation {'),
    }
    for marker, value in replacements.items():
        fixture = fixture.replace(marker, value)
    (out / 'Probe.swift').write_text(fixture)
    sdk = subprocess.check_output(['/usr/bin/xcrun', '--show-sdk-path'], text=True, timeout=5).strip()
    compiler = subprocess.check_output(['/usr/bin/xcrun', '--find', 'swiftc'], text=True, timeout=5).strip()
    (out / 'tmp').mkdir()
    environment = dict(os.environ, TMPDIR=str(out / 'tmp') + '/', PYTHONDONTWRITEBYTECODE='1')
    command = [compiler, '-j', '1', '-sdk', sdk, '-target', platform.machine() + '-apple-macosx14.0',
               '-module-cache-path', str(out / 'module-cache'), '-swift-version', '6', '-parse-as-library',
               str(out / 'Probe.swift'), '-o', str(out / 'probe')]
    compiled = run(command, out / 'compile.log', 60, environment)
    executed = run([str(out / 'probe')], out / 'probe.log', 10, environment) if compiled['originalWait'] == 0 else None
    result = json.loads((out / 'probe.log').read_bytes()) if executed and executed['originalWait'] == 0 else None
    drift = {key: path.read_bytes() != raw[key] for key, path in paths.items()}
    operation = replacements['// PRODUCT_DIRECTORY_OPERATION']
    wiring = {
        'actualCaller': 'try await directoryOperation.run(inputs: self, stage: stages.requireFirst())' in provider,
        'onePrepareEnrollResume': all(operation.count(value) == 1 for value in ['child.prepare(', 'owner.enrollBootstrapGraph(', 'child.resume(']),
        'twoArgumentBindings': operation.count('try Self.requireArguments(') == 2,
        'noRouteOrLaterStage': not any(value in operation for value in ['updateBootstrapGraph(', 'connectReadyBackend(', 'connectMeasurementReadyBackend(', 'normalProofBinding(', 'registerNormalProof(', 'makeWebView(']),
        'originalOutputAfterStop': operation.index('try child.requireCompleteOutputCapture()') < operation.index('try drain() // Original duplicate FD'),
        'realRootClosureRequired': 'RootClosureObserver.awaitClosed(preparation: preparation)' in operation,
    }
    record = {'schema': 'P05_NYM_DIRECTORY_MEASUREMENT_CONTROLS_1', 'compile': compiled, 'probe': executed,
        'result': result, 'wiring': wiring, 'sourceDrift': drift,
        'sourceSHA256': {str(paths[key]): hashlib.sha256(value).hexdigest() for key, value in raw.items()},
        'boundary': 'Actual operation, policy/argument/selector/FD/cleanup methods with Root/Gate doubles. Real local private file and FD I/O, no child process, network, signed authority or Provider positive.'}
    (out / 'RESULT.json').write_text(json.dumps(record, indent=2, sort_keys=True) + '\n')
    print(out)
    if not result or any(drift.values()) or not all(wiring.values()):
        raise SystemExit(1)


if __name__ == '__main__':
    main()
