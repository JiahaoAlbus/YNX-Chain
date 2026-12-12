#!/usr/bin/python3
"""Actual Nym pending-enrollment callsites and lifecycle checks, no authority or traffic."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import signal
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
NATIVE = HERE.parents[2] / 'native/Sources'
FIXTURE = HERE / 'PendingEnrollmentProbe.swift'


def block(text, signature):
    start = text.index(signature)
    opening = start
    parameters = 0
    while True:
        parameters += (text[opening] == '(') - (text[opening] == ')')
        if text[opening] == '{' and parameters == 0:
            break
        opening += 1
    end = opening + 1
    depth = 1
    while depth:
        depth += (text[end] == '{') - (text[end] == '}')
        end += 1
    return text[start:end]


def normal_begin_call(text, owner):
    marker = 'prep = try await ' + owner + '.beginBackendPreparation('
    calls = []
    offset = 0
    while marker in text[offset:]:
        start = text.index(marker, offset)
        opening = start + len(marker) - 1
        end = opening + 1
        depth = 1
        while depth:
            depth += (text[end] == '(') - (text[end] == ')')
            end += 1
        value = text[start:end]
        if 'qualifiedTrial:' not in value:
            calls.append(value)
        offset = end
    if len(calls) != 2 or len({' '.join(value.split()) for value in calls}) != 1:
        raise ValueError('Normal/acceptance normal preparation calls differ')
    return calls[-1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--provider-source', type=Path)
    parser.add_argument('--owner-source', type=Path)
    parser.add_argument('--acknowledged-only', action='store_true',
                        help='Only ACK-before-return custody races, using the existing compilation')
    parser.add_argument('--legacy-noop-acknowledgement', action='store_true',
                        help='RED fixture only: model the former no-op default when the current API requires its callback')
    args = parser.parse_args()
    out = args.output.resolve()
    out.mkdir(mode=0o700, exist_ok=False)
    provider = args.provider_source or NATIVE / 'YNXBrowserNative/NymProtectedRouteProvider.swift'
    paths = {
        'provider': provider,
        'owner': args.owner_source or NATIVE / 'YNXBrowserNative/BrowserRouteProtection.swift',
        'root': NATIVE / 'YNXBrowserCore/RootPreparationClient.swift',
        'client': NATIVE / 'YNXBrowserCore/RoutedIsolationClient.swift',
        'lease': NATIVE / 'YNXBrowserCore/ProtectionLease.swift',
        'proof': NATIVE / 'YNXBrowserCore/RoutedNormalProofAuthority.swift',
        'fixture': FIXTURE,
    }
    raw = {name: path.read_bytes() for name, path in paths.items()}
    source = {name: data.decode() for name, data in raw.items()}
    start = block(source['provider'], 'private func performStart(')
    lines = start.splitlines()
    root_line = next(line.strip() for line in lines if line.strip().startswith('preparation = prep;'))
    root_check = root_line.split(';', 1)[1].strip()
    vendor_index = next(i for i, line in enumerate(lines) if 'let vi = try await vendor.prepare(' in line)
    proof_index = next(i for i, line in enumerate(lines) if 'let pi = try await pg.prepare(' in line)
    checks = [root_check, lines[vendor_index + 1].strip(), lines[proof_index + 1].strip()]
    provider_checks = block(source['provider'], 'private func require(_ expected:')
    if 'private func requirePendingEnrollment(' in source['provider']:
        provider_checks += '\n' + block(source['provider'], 'private func requirePendingEnrollment(')
    provider_checks += '\n' + block(source['provider'], 'func requireAuxiliary(')
    provider_checks += '\n' + block(source['provider'], 'private func recordFailure(')
    auxiliary = block(source['provider'], 'func auxiliaryOperation(')
    runtime_begin = normal_begin_call(start, 'protection')
    auxiliary_begin = normal_begin_call(auxiliary, 'owner')
    if args.legacy_noop_acknowledgement and any('onAcknowledged:' in call for call in [runtime_begin, auxiliary_begin]):
        parser.error('The old no-op default bridge is only applicable to original callers without callbacks')
    auxiliary_return = next(line.strip() for line in auxiliary.splitlines()
                            if line.strip().startswith('if !auxiliaryPreparations.contains'))
    stopping = block(source['provider'], 'private func performStop()')
    roots = stopping[stopping.index('var allPreparations = auxiliaryPreparations'):
                     stopping.index('// A mutation can have exited successfully')]
    swift = source['fixture']
    replacements = {
        '// PRODUCT_ERRORS': block(source['provider'], 'enum NymProtectedFailure:') + '\n'
            + block(source['lease'], 'public enum ProtectionLeaseFailure:') + '\n'
            + block(source['provider'], 'enum NymProtectedStage:'),
        '// PRODUCT_VALID_PREPARATION': block(source['root'], 'public func requireValidPreparation('),
        '// PRODUCT_LIVE_LEASE': block(source['client'], 'public func requireLiveControlLease('),
        '// PRODUCT_BOOTSTRAP_QUALIFICATION': block(source['owner'], 'private func requireBootstrapQualification('),
        '// PRODUCT_PENDING_OWNER': block(source['owner'], 'func requirePendingBackendEnrollment('),
        '// PRODUCT_CONTROL_LEASE': block(source['owner'], 'var bootstrapControlLease:'),
        '// PRODUCT_PROVIDER_CHECKS': provider_checks,
        '// PRODUCT_AFTER_ROOT': root_check,
        '// PRODUCT_AFTER_VENDOR': checks[1],
        '// PRODUCT_AFTER_PROOF': checks[2],
        '// PRODUCT_BEGIN_PREPARATION': block(source['owner'], 'func beginBackendPreparation(onAcknowledged:'),
        '// PRODUCT_RUNTIME_BEGIN': runtime_begin,
        '// PRODUCT_RUNTIME_RETURN': root_line,
        '// PRODUCT_AUXILIARY_BEGIN': auxiliary_begin,
        '// PRODUCT_AUXILIARY_RETURN': auxiliary_return,
        '// PRODUCT_AWAIT_ROOT_CLOSURES': roots,
        '// PRODUCT_LEGACY_BEGIN': ('func beginBackendPreparation() async throws -> RoutedRootPreparation {\n'
                                   '    try await beginBackendPreparation(onAcknowledged: { _ in })\n}'
                                   if args.legacy_noop_acknowledgement else ''),
    }
    for key, value in replacements.items():
        swift = swift.replace(key, value)
    (out / 'Probe.swift').write_text(swift)
    (out / 'Provider.swift').write_bytes(raw['provider'])
    make_binding = block(source['proof'], 'public static func makeBinding(')
    register = block(source['proof'], 'public static func register(')
    wiring = {
        'exactThreePendingCallsites': all('try requirePendingEnrollment(expected, owner: protection, preparation: prep)' == line for line in checks),
        'postEnrollStillRequiresLiveLease': 'let ack = try await protection.enrollBootstrapGraph(review: graph.encoded(listenerVerified: false)); try require(expected)' in start,
        'pendingOnlyBeforeFirstEnrollment': start.count('try requirePendingEnrollment(') == 3
            and start.rindex('try requirePendingEnrollment(') < start.index('let ack = try await protection.enrollBootstrapGraph'),
        'normalBindingAcceptsIdleRealPreparation': '[.idle, .blocked].contains(client.current.phase)' in make_binding
            and 'try preparation.requireValidPreparation()' in make_binding
            and 'try qualification.requireCurrent(' in make_binding,
        'normalRegistrationStillBlockedLive': 'let live = try client.requireLiveControlLease()' in register
            and 'live.phase == .blocked' in register,
        'normalRuntimeAcknowledgedBeforeReturn': 'onAcknowledged:' in runtime_begin,
        'normalAuxiliaryAcknowledgedBeforeReturn': 'onAcknowledged:' in auxiliary_begin,
        'acknowledgementRetiredByOriginalCleanup': 'RootClosureObserver.awaitClosed(preparation: context)' in roots,
    }
    steps = []
    failure = None
    result = None
    alias = None
    try:
        compiler = subprocess.check_output(['/usr/bin/xcrun', '--find', 'swiftc'], text=True, timeout=3).strip()
        sdk = subprocess.check_output(['/usr/bin/xcrun', '--show-sdk-path'], text=True, timeout=3).strip()
        (out / 'tmp').mkdir()
        alias = tempfile.TemporaryDirectory(prefix='ynx-pending-enrollment-', dir='/tmp')
        os.symlink(out / 'tmp', Path(alias.name) / 'tmp')
        env = dict(os.environ, TMPDIR=str(Path(alias.name) / 'tmp') + '/', PYTHONDONTWRITEBYTECODE='1')
        commands = [
            ('compile', [compiler, '-swift-version', '6', '-D', 'YNX_PRIVACY_ACCEPTANCE', '-sdk', sdk,
                         '-parse-as-library', '-module-cache-path', str(out / 'cache'),
                         str(out / 'Probe.swift'), '-o', str(out / 'probe')], 30),
            ('probe', [str(out / 'probe')] + (['--acknowledged-only'] if args.acknowledged_only else []), 4),
        ]
        for name, argv, timeout in commands:
            with (out / (name + '.stdout')).open('xb') as stdout, (out / (name + '.stderr')).open('xb') as stderr:
                child = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=stdout, stderr=stderr,
                                         env=env, start_new_session=True)
                step = dict(name=name, argv=argv, PID=child.pid, PGID=child.pid)
                steps.append(step)
                try:
                    child.wait(timeout=timeout)
                finally:
                    if child.poll() is None:
                        os.killpg(child.pid, signal.SIGKILL)
                    child.wait(timeout=3)
                    listing = subprocess.check_output(['/bin/ps', '-axo', 'pid=,pgid='], text=True, timeout=3)
                    remaining = [int(row.split()[0]) for row in listing.splitlines()
                                 if len(row.split()) == 2 and row.split()[1] == str(child.pid)]
                    step.update(originalWait=child.returncode, reaped=True, remainingGroupPIDs=remaining)
                if name == 'probe' and (out / 'probe.stdout').stat().st_size:
                    result = json.loads((out / 'probe.stdout').read_text())
                if child.returncode or remaining:
                    raise RuntimeError(name + '-failed')
    except BaseException as error:
        failure = type(error).__name__ + ':' + str(error)
    finally:
        if alias is not None:
            alias.cleanup()
    stable = all(path.read_bytes() == raw[name] for name, path in paths.items())
    passed = failure is None and stable and bool(result and result['passed']) and all(wiring.values())
    receipt = dict(passed=passed, firstFailure=failure,
                   inputs={name: dict(path=str(paths[name]), sha256=hashlib.sha256(data).hexdigest()) for name, data in raw.items()},
                   sourceStable=stable, wiringChecks=wiring, probe=result, steps=steps,
                   acknowledgedOnly=args.acknowledged_only,
                   legacyNoopAcknowledgementFixtureOnly=args.legacy_noop_acknowledgement,
                   actualSignedQualificationRootVendorOrNetwork=False,
                   remainingOwned=[] if all(step['reaped'] and not step['remainingGroupPIDs'] for step in steps) else 'UNKNOWN')
    (out / 'RESULT.json').write_text(json.dumps(receipt, indent=2) + '\n')
    print(json.dumps(dict(passed=passed, firstFailure=failure, result=str(out / 'RESULT.json'))))
    return 0 if passed else 1


if __name__ == '__main__':
    raise SystemExit(main())
