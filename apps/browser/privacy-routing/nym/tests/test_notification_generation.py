#!/usr/bin/python3
"""Actual Nym environment/fence methods with owned notifications and a path-source seam.

No OS sleep, user network change, vendor, signature or qualification is exercised.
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
FIXTURE = HERE / 'NymEnvironmentLossProbe.swift'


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
    args = parser.parse_args()
    output = args.output.absolute()
    output.mkdir(mode=0o700, parents=False, exist_ok=False)
    native = args.provider_source or HERE.parents[2] / 'native/Sources/YNXBrowserNative/NymProtectedRouteProvider.swift'
    raw = native.read_bytes()
    source = raw.decode()
    if 'private func installEnvironmentObservers(' in source:
        environment = block(source, 'private func installEnvironmentObservers(')
    else:
        # Preserve the actual old observer tail; do not model its periodic poller.
        old = block(source, 'private func installWatchdog(')
        tail = old[old.index('let monitor = NWPathMonitor()'):old.rindex('}')]
        environment = 'private func installEnvironmentObservers(_ expected: UUID) {\n' + tail + '\n}'
    declarations = [environment, block(source, 'private func fence('),
                    block(source, 'private func recordFailure(')]
    fixture_raw = FIXTURE.read_bytes()
    swift = fixture_raw.decode().replace('// PRODUCT_METHODS', '\n'.join(declarations))
    failures = block(source, 'enum NymProtectedFailure:')
    # Old sources lack event-specific cases; only the old-source test fixture
    # gets these DATA values so it can report the unmet expectation, not trap.
    if 'systemWake' not in failures:
        failures = failures[:-1] + '    case systemSleep, systemWake\n}'
    swift = swift.replace('// PRODUCT_FAILURES', failures)
    (output / 'EnvironmentLoss.swift').write_text(swift)
    (output / 'Provider.swift').write_bytes(raw)
    start = block(source, 'private func performStart(')
    token = 'installEnvironmentObservers(expected)'
    wiring = {
        'staticQualificationBeforeEnvironmentObservers': token in start and
            start.index('try authorizeNormalStartup()') < start.index(token),
        'supplyCheckedBeforeObservers': token in start and
            start.index('BundledNymSupply.load(') < start.index(token),
        'observersBeforeDirectoryGatewayProofAwait': token in start and
            start.index(token) < start.index('try await prepareMode('),
        'connectedPollerRetained': 'installWatchdog(expected)' in start,
        'stopRemovesOwnedObservers': 'pathMonitor?.cancel()' in block(source, 'private func performStop()')
            and 'removeObserver(observer)' in block(source, 'private func performStop()'),
    }
    started = time.monotonic()
    steps = []
    failure = None
    probe = None
    try:
        compiler = subprocess.check_output(['/usr/bin/xcrun', '--find', 'swiftc'], text=True, timeout=3).strip()
        sdk = subprocess.check_output(['/usr/bin/xcrun', '--show-sdk-path'], text=True, timeout=3).strip()
        (output / 'tmp').mkdir()
        with tempfile.TemporaryDirectory(prefix='ynx-notification-', dir='/tmp') as alias:
            os.symlink(output / 'tmp', Path(alias) / 'tmp')
            env = dict(os.environ, TMPDIR=str(Path(alias) / 'tmp') + '/')
            commands = [
                ('compile', [compiler, '-swift-version', '6', '-sdk', sdk,
                             '-module-cache-path', str(output / 'cache'), '-parse-as-library',
                             str(output / 'EnvironmentLoss.swift'), '-o', str(output / 'probe')], 25),
                ('probe', [str(output / 'probe')], 4),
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
                    if child.returncode:
                        raise RuntimeError(name + '-failed')
        probe = json.loads((output / 'probe.stdout').read_text())
    except BaseException as error:
        failure = type(error).__name__ + ':' + str(error)
    unchanged = native.read_bytes() == raw and FIXTURE.read_bytes() == fixture_raw
    passed = failure is None and unchanged and probe is not None and probe['passed'] and all(wiring.values())
    result = dict(schema='P05_NYM_BOOTSTRAP_ENVIRONMENT_DELTA_V2', passed=passed,
                  firstFailure=failure, elapsedSeconds=time.monotonic() - started,
                  sourceSHA256=hashlib.sha256(raw).hexdigest(), testSHA256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
                  fixtureSHA256=hashlib.sha256(fixture_raw).hexdigest(), sourceUnchanged=unchanged,
                  wiringChecks=wiring, probe=probe, steps=steps,
                  network=False, vendor=False, OSPowerEvents=False, fullNativeTypecheck=False,
                  remainingOwned=[] if all(s.get('reaped') for s in steps) else 'UNKNOWN')
    (output / 'RESULT.json').write_text(json.dumps(result, indent=2) + '\n')
    print(json.dumps(dict(passed=passed, firstFailure=failure, receipt=str(output / 'RESULT.json'))))
    return 0 if passed else 1


if __name__ == '__main__':
    raise SystemExit(main())
