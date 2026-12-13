#!/usr/bin/env python3
"""Bounded, offline actual Nym measurement input/codec controls; no authority."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import signal
import subprocess

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]


def block(source, signature):
    start = source.index(signature)
    at = source.index('{', start) + 1
    depth = 1
    while depth:
        depth += (source[at] == '{') - (source[at] == '}')
        at += 1
    return source[start:at]


def run(argv, output, timeout, environment):
    with output.open('xb') as log:
        child = subprocess.Popen(argv, stdout=log, stderr=subprocess.STDOUT,
                                 env=environment, start_new_session=True)
        timed_out = False
        try:
            child.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            timed_out = True
            os.killpg(child.pid, signal.SIGKILL)
            child.wait(timeout=5)
    return {'argv': argv, 'pid': child.pid, 'originalWait': child.returncode,
            'reaped': child.poll() is not None, 'timedOut': timed_out}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', required=True, type=Path)
    args = parser.parse_args()
    out = args.output.resolve()
    out.mkdir(mode=0o700, parents=True, exist_ok=False)
    paths = {
        'provider': ROOT / 'native/Sources/YNXBrowserNative/NymProtectedRouteProvider.swift',
        'supply': ROOT / 'native/Sources/YNXBrowserCore/BundledNymSupply.swift',
        'adapter': ROOT / 'native/Sources/YNXBrowserCore/NymRouteAdapter.swift',
        'proofProtocol': ROOT / 'native/Sources/YNXBrowserCore/RoutedNormalProofProtocol.swift',
        'fixture': HERE / 'NymMeasurementInputsProbe.swift',
    }
    raw = {key: path.read_bytes() for key, path in paths.items()}
    source = {key: value.decode() for key, value in raw.items()}
    fixture = source['fixture']
    replacements = {
        '// PRODUCT_ERRORS': block(source['provider'], 'enum NymProtectedFailure:') + '\n'
            + block(source['supply'], 'public enum BundledNymSupplyError:'),
        '// PRODUCT_DOMAIN': block(source['adapter'], 'public static func socks5DomainConnect('),
        '// PRODUCT_RUN_ARGUMENTS': block(source['adapter'], 'public var runArguments:'),
        '// PRODUCT_CONTROLLED_PROBE': block(source['adapter'], 'public struct NymControlledProbe:'),
        '// PRODUCT_GATEWAY_ENDPOINT': block(source['adapter'], 'public struct NymDirectoryGatewayEndpoint:'),
        '// PRODUCT_MEASUREMENT_BINDING': block(source['proofProtocol'], 'public enum RoutedNormalProofFailure:') + '\n'
            + block(source['proofProtocol'], 'public struct RoutedMeasurementProofBinding:'),
        '// PRODUCT_PROOF_REQUEST': block(source['provider'], 'struct Request {'),
        '// PRODUCT_PROOF_PARSE': block(source['provider'], 'static func parse(_ args:'),
        '// PRODUCT_MEASUREMENT_CLAIMS': block(source['provider'].split('enum NymMeasurementProofHelper {', 1)[1], 'static func claims('),
        '// PRODUCT_MEASUREMENT_ARGUMENTS': block(source['provider'].split('enum NymMeasurementProofHelper {', 1)[1], 'static func arguments('),
        '// PRODUCT_MEASUREMENT_PARSE': block(source['provider'].split('enum NymMeasurementProofHelper {', 1)[1], 'static func parse('),
        '// PRODUCT_OPERATION_ARGUMENTS': block(source['provider'], 'enum NymBackendOperationArguments {'),
        '// PRODUCT_STAGE_REQUEST': block(source['provider'], 'struct NymMeasurementStageRequest:'),
        '// PRODUCT_STAGE_LEDGER': block(source['provider'], 'private final class NymMeasurementStageLedger {'),
        '// PRODUCT_COMPONENTS': block(source['supply'], 'public func measurementComponentSHA256('),
        '// PRODUCT_COMPONENT_CHECK': block(source['supply'], 'static func checkedMeasurementComponents('),
        '// PRODUCT_MEASUREMENT_TARGET': block(source['provider'], 'nonisolated static func measurementProof('),
        '// PRODUCT_REQUEST': block(source['provider'], 'struct NymMeasurementProbeRequest:'),
        '// PRODUCT_INPUTS': '@MainActor ' + block(source['provider'], 'struct NymMeasurementInputs {'),
    }
    for marker, value in replacements.items():
        fixture = fixture.replace(marker, value)
    (out / 'Probe.swift').write_text(fixture)
    prepare = block(source['provider'], 'static func prepareMeasurement(')
    wiring = {
        'scopeBeforeSupplyRead': prepare.index('protection.measurementScopeID() == explicitUserAction')
            < prepare.index('BundledNymSupply.load('),
        'opaqueOwnerBeforeSupplyRead': prepare.index('protection.requireMeasurementBackendStartup(')
            < prepare.index('BundledNymSupply.load('),
        'actualPackageAndHelperChecks': 'try reviewedIdentity(bundle)' in prepare
            and 'try NymProofHelper.pinnedExecutable(in: bundle)' in prepare,
        'signedComponentsExact': 'try protection.measurementComponents() == components' in prepare,
        'recheckBeforeReturn': 'try inputs.requireCurrent(protection: protection)' in prepare,
        'normalStageArgumentParity': all(value in source['provider'] for value in [
            'guard NymBackendOperationArguments.directory == ["ynx-reviewed-directory"]',
            'guard args == NymBackendOperationArguments.initialize(',
            'guard NymBackendOperationArguments.listGateways(',
            '? NymBackendOperationArguments.switchGateway(',
            ': NymBackendOperationArguments.addGateway(',
            'guard runArguments == NymBackendOperationArguments.runtime(plan: plan)']),
        'noExecutionOrNormalFallback': not any(value in prepare for value in
            ['.resume(', '.start(', '.make(', 'acquireCurrent(', 'beginBackendPreparation(',
             'SyntheticTrial', 'createDirectory(', 'plannedProfile(']),
    }
    sdk = subprocess.check_output(['/usr/bin/xcrun', '--show-sdk-path'], text=True, timeout=5).strip()
    compiler = subprocess.check_output(['/usr/bin/xcrun', '--find', 'swiftc'], text=True, timeout=5).strip()
    (out / 'tmp').mkdir()
    environment = dict(os.environ, TMPDIR=str(out / 'tmp') + '/', PYTHONDONTWRITEBYTECODE='1')
    command = [compiler, '-j', '1', '-sdk', sdk, '-target', platform.machine() + '-apple-macosx14.0',
               '-module-cache-path', str(out / 'module-cache'), '-swift-version', '6', '-parse-as-library',
               str(out / 'Probe.swift'), '-o', str(out / 'probe')]
    compiled = run(command, out / 'compile.log', 60, environment)
    executed = run([str(out / 'probe')], out / 'probe.log', 5, environment) if compiled['originalWait'] == 0 else None
    result = json.loads((out / 'probe.log').read_bytes()) if executed and executed['originalWait'] == 0 else None
    drift = {key: path.read_bytes() != raw[key] for key, path in paths.items()}
    receipt = {
        'schema': 'P05_NYM_MEASUREMENT_INPUT_CONTROLS_1', 'compile': compiled, 'probe': executed,
        'result': result, 'wiring': wiring, 'sourceDrift': drift,
        'sourceSHA256': {str(paths[key]): hashlib.sha256(value).hexdigest() for key, value in raw.items()},
        'boundaries': 'Actual extracted input/target/codec methods. Signature/opaque owner reads use explicit DATA doubles; no signed positive, Root, backend, network, GUI or qualification.',
    }
    (out / 'RESULT.json').write_text(json.dumps(receipt, indent=2, sort_keys=True) + '\n')
    print(out)
    if not result or any(drift.values()) or not all(wiring.values()):
        raise SystemExit(1)


if __name__ == '__main__':
    main()
