#!/usr/bin/env python3
"""Actual finite Nym continuation/receipt controls, synthetic SDK and no network."""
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


def replace_block(source, signature, replacement):
    return source.replace(block(source, signature), replacement, 1)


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
        'directoryFixture': HERE / 'NymMeasurementDirectoryProbe.swift',
        'fixture': HERE / 'NymMeasurementContinuationProbe.swift',
    }
    raw = {key: path.read_bytes() for key, path in paths.items()}
    source = {key: data.decode() for key, data in raw.items()}
    provider, adapter, additions = source['provider'], source['adapter'], source['fixture']
    fixture = source['directoryFixture'].split('@main struct Probe {', 1)[0]
    for signature in ['final class BrowserRouteProtection {', 'struct BundledNymSupply {',
                      'final class OwnedBackendStartGate {', 'struct NymMeasurementInputs {']:
        fixture = replace_block(fixture, signature, block(additions, signature))
    fixture = replace_block(fixture, 'enum NymProtectedRouteProvider {',
                            block(additions, 'final class NymProtectedRouteProvider {'))
    fixture = replace_block(fixture, 'enum NymModeProfileReceipt {', block(provider, 'enum NymModeProfileReceipt {'))
    fixture = replace_block(fixture, 'struct NymModeGatewayState {}', block(provider, 'struct NymModeGatewayState {'))
    for name in ['NymMeasurementStageResult', 'NymMeasurementProfileContext', 'NymMeasurementContinuation']:
        value = block(provider, 'final class ' + name + ' {')
        if name == 'NymMeasurementProfileContext':
            value = value.replace('FileManager.default.homeDirectoryForCurrentUser', 'Fixture.home')
            value = value.replace('FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first', '[Fixture.cache].first')
        fixture = replace_block(fixture, 'final class ' + name + ' {', value)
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
        '// PRODUCT_RUN_ARGUMENTS': block(adapter, 'public var runArguments:') + '\n' + block(adapter, 'public static func socks5DomainConnect('),
        '// PRODUCT_OPERATION_ARGUMENTS': block(provider, 'enum NymBackendOperationArguments {'),
        '// PRODUCT_PIN': block(provider, 'struct Pin: Codable, Equatable {'),
        '// PRODUCT_CLEANUP_CHECK': block(provider, 'static func hasConfirmedGateCleanup('),
        '// PRODUCT_DIRECTORY_OPERATION': block(provider, 'private final class NymMeasurementDirectoryOperation {'),
    }
    for marker, value in replacements.items():
        fixture = fixture.replace(marker, value)
    fixture = fixture.replace('@MainActor enum Fixture {', '@MainActor enum Fixture {\n'
        '    static var storage = URL(fileURLWithPath: "/DATA")\n'
        '    static var home = URL(fileURLWithPath: "/DATA/home")\n'
        '    static var cache = URL(fileURLWithPath: "/DATA/cache")\n'
        '    static var registered = false, active = false\n'
        '    static var lastArguments: [String] = []\n')
    fixture += '\n' + '\n'.join([
        block(source['supply'], 'public enum BundledNymSupplyError:'),
        block(source['supply'], 'public struct NymDedicatedProfile:'),
        block(adapter, 'public enum NymRouteDependency {'),
        block(adapter, 'public struct NymControlledProbe:'),
        block(adapter, 'public final class NymProfileLease:'),
        block(provider, 'enum NymProvisioningIntent {'),
        block(provider, 'struct NymGatewayActionJournal {'),
        '@MainActor ' + block(additions, 'enum NymModeRouteFactory {'),
        block(additions, 'struct NymNumericBootstrapPlan {'),
        block(additions, '@main struct ContinuationProbe {'),
    ])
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
    receipt = {'schema': 'P05_NYM_MEASUREMENT_CONTINUATION_CONTROLS_1', 'compile': compiled,
        'probe': executed, 'result': result, 'sourceDrift': drift,
        'sourceSHA256': {str(paths[key]): hashlib.sha256(data).hexdigest() for key, data in raw.items()},
        'boundary': 'Actual continuation, finite executor, selector, leases, immutable receipts and journal. DATA owner/Gate/SDK; test-only home/cache redirected to one owned private directory. No keys, backend, signature, NE or network; runtime planning only.'}
    (out / 'RESULT.json').write_text(json.dumps(receipt, indent=2, sort_keys=True) + '\n')
    print(out)
    if not result or any(drift.values()):
        raise SystemExit(1)


if __name__ == '__main__':
    main()
