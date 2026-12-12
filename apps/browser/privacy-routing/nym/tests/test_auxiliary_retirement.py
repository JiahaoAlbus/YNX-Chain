#!/usr/bin/python3
"""Compile actual normal auxiliary callback/success tail with private close controls.

No real Provider, qualification issuer, child registration, vendor or network.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import signal
import subprocess
import tempfile
import time

HERE = Path(__file__).resolve().parent
FIXTURE = HERE / 'NymAuxiliaryRetirementProbe.swift'


def block(source, signature):
    start = source.index(signature)
    end = source.index('{', start) + 1
    depth = 1
    while depth:
        depth += (source[end] == '{') - (source[end] == '}')
        end += 1
    return source[start:end]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--provider-source', type=Path)
    parser.add_argument('--readonly-failure-only', action='store_true',
                        help='Only confirmed read-only exit classification and UNKNOWN boundaries')
    args = parser.parse_args()
    output = args.output.absolute()
    output.mkdir(mode=0o700, exist_ok=False)
    native = args.provider_source or HERE.parents[2] / 'native/Sources/YNXBrowserNative/NymProtectedRouteProvider.swift'
    core = HERE.parents[2] / 'native/Sources/YNXBrowserCore/ProtectionLease.swift'
    raw = native.read_bytes()
    core_raw = core.read_bytes()
    fixture_raw = FIXTURE.read_bytes()
    source = raw.decode()
    auxiliary = block(source, 'func auxiliaryOperation(')
    callback = ''
    if '@MainActor final class AuxiliaryCloseState' in auxiliary:
        callback = auxiliary[auxiliary.index('@MainActor final class AuxiliaryCloseState'):auxiliary.index('let owner: BrowserRouteProtection')]
    normal = auxiliary.split('#else')[-1].split('#endif')[0]
    constructor = normal[:normal.index('prep = try await owner.beginBackendPreparation')].strip()
    constructor = constructor.replace('owner = try', 'let owner = try', 1)
    tail = block(auxiliary, 'if let exit = try await gate.poll()')
    errors = '\n'.join([block(source, 'enum NymProtectedFailure:'), block(source, 'enum NymProtectedStage:'),
                        block(core_raw.decode(), 'public enum ProtectionLeaseFailure:')])
    methods = '\n'.join(block(source, signature) for signature in [
        'func requireAuxiliary(', 'private func fence(', 'private func recordFailure(',
        'static func hasConfirmedGateCleanup('])
    if 'static func auxiliaryTimeout(' in source:
        methods += '\n' + block(source, 'static func auxiliaryTimeout(')
    swift = (fixture_raw.decode().replace('// PRODUCT_ERRORS', errors)
             .replace('// PRODUCT_CALLBACK_SETUP', callback).replace('// PRODUCT_OWNER', constructor)
             .replace('// PRODUCT_SUCCESS_BRANCH', tail).replace('// PRODUCT_METHODS', methods))
    (output / 'AuxiliaryRetirement.swift').write_text(swift)
    (output / 'Provider.swift').write_bytes(raw)
    flag = 'closeState.closingCompletedOwner = true'
    wiring = {
        'bothNormalConstructorsUseExactLocalCallback': auxiliary.count('onLeaseLost: onAuxiliaryLeaseLost') == 2,
        'bothNormalAcquisitionsRetainedBeforePreparation': auxiliary.count(
            'try await BrowserRouteProtection.acquire(mode: .nym, onLeaseLost: onAuxiliaryLeaseLost)') == 2
            and auxiliary.count('try retainAcquiredOwner(owner)') == 2,
        'postStopLeaseRecheckedBeforeLocalClose': flag in tail and
            tail.index('owner.bootstrapControlLease', tail.index('await gate.stop()')) < tail.index(flag),
        'completeCaptureBeforeLocalClose': flag in tail and tail.index('try gate.requireCompleteOutputCapture()') < tail.index(flag),
        'rootConfirmationAndPostChecksRetained': 'RootClosureObserver.awaitClosed(preparation: prep)' in tail
            and 'observedRootClosures.insert(prep.configuration.epoch)' in tail
            and tail.rindex('try requireAuxiliary(expected)') > tail.index('RootClosureObserver.awaitClosed'),
        'suppressionResetWithoutAwait': flag in tail and 'defer { closeState.closingCompletedOwner = false }' in tail
            and 'await' not in tail[tail.index(flag):tail.index('owner.close(); prep.close()')],
    }
    started = time.monotonic()
    steps = []
    failure = None
    probe = None
    try:
        compiler = subprocess.check_output(['/usr/bin/xcrun', '--find', 'swiftc'], text=True, timeout=3).strip()
        sdk = subprocess.check_output(['/usr/bin/xcrun', '--show-sdk-path'], text=True, timeout=3).strip()
        (output / 'tmp').mkdir()
        with tempfile.TemporaryDirectory(prefix='ynx-auxiliary-', dir='/tmp') as alias:
            os.symlink(output / 'tmp', Path(alias) / 'tmp')
            env = dict(os.environ, TMPDIR=str(Path(alias) / 'tmp') + '/')
            commands = [
                ('compile', [compiler, '-swift-version', '6', '-sdk', sdk,
                             '-module-cache-path', str(output / 'cache'), '-parse-as-library',
                             str(output / 'AuxiliaryRetirement.swift'), '-o', str(output / 'probe')], 25),
                ('probe', [str(output / 'probe')] + (['--readonly-failure-only'] if args.readonly_failure_only else []), 4),
            ]
            for name, argv, timeout in commands:
                with (output / (name + '.stdout')).open('xb') as stdout, (output / (name + '.stderr')).open('xb') as stderr:
                    child = subprocess.Popen(argv, env=env, stdin=subprocess.DEVNULL,
                                             stdout=stdout, stderr=stderr, start_new_session=True)
                    step = dict(name=name, PID=child.pid, PGID=child.pid, argv=argv)
                    steps.append(step)
                    try:
                        child.wait(timeout=timeout)
                    finally:
                        if child.poll() is None:
                            try:
                                os.killpg(child.pid, signal.SIGKILL)
                            except ProcessLookupError:
                                pass
                        child.wait(timeout=3)
                        step.update(originalWait=child.returncode, reaped=True)
                    if name == 'probe' and (output / 'probe.stdout').stat().st_size:
                        probe = json.loads((output / 'probe.stdout').read_text())
                    if child.returncode:
                        raise RuntimeError(name + '-failed')
        probe = json.loads((output / 'probe.stdout').read_text())
    except BaseException as error:
        failure = type(error).__name__ + ':' + str(error)
    unchanged = native.read_bytes() == raw and core.read_bytes() == core_raw and FIXTURE.read_bytes() == fixture_raw
    passed = failure is None and unchanged and probe is not None and probe['passed'] and all(wiring.values())
    result = dict(schema='P05_NYM_AUXILIARY_RETIREMENT_DELTA_V1', passed=passed, firstFailure=failure,
                  elapsedSeconds=time.monotonic() - started, sourceSHA256=hashlib.sha256(raw).hexdigest(),
                  testSHA256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
                  fixtureSHA256=hashlib.sha256(fixture_raw).hexdigest(), coreErrorSHA256=hashlib.sha256(core_raw).hexdigest(),
                  sourceUnchanged=unchanged, wiringChecks=wiring, probe=probe, steps=steps,
                  realSignedProviderOrVendorOrNetwork=False, fullNativeTypecheck=False,
                  remainingOwned=[] if all(s.get('reaped') for s in steps) else 'UNKNOWN')
    (output / 'RESULT.json').write_text(json.dumps(result, indent=2) + '\n')
    print(json.dumps(dict(passed=passed, firstFailure=failure, receipt=str(output / 'RESULT.json'))))
    return 0 if passed else 1


if __name__ == '__main__':
    raise SystemExit(main())
