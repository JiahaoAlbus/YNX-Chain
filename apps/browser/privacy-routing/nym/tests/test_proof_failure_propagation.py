#!/usr/bin/python3
"""Actual proof response/catch/exit reducers, no request or authority activation."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import signal
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
FIXTURE = HERE / 'ProofFailurePropagationProbe.swift'


def block(text, signature):
    start = text.index(signature)
    end = text.index('{', start) + 1
    depth = 1
    while depth:
        depth += (text[end] == '{') - (text[end] == '}')
        end += 1
    return text[start:end]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--provider-source', type=Path)
    args = parser.parse_args()
    machine = platform.machine()
    if platform.system() != 'Darwin' or machine not in ('arm64', 'x86_64'):
        parser.error('Native macOS arm64 or x86_64 required')
    out = args.output.resolve()
    out.mkdir(mode=0o700, exist_ok=False)
    native = HERE.parents[2] / 'native/Sources'
    provider = args.provider_source or native / 'YNXBrowserNative/NymProtectedRouteProvider.swift'
    core = native / 'YNXBrowserCore'
    raw = provider.read_bytes()
    source = raw.decode()
    dependencies = {
        core / 'NymRouteAdapter.swift': ['public enum NymRouteAdapterError:', 'public struct NymControlledProbe:'],
        core / 'OwnedBackendStartGate.swift': ['public struct BackendProcessExit:'],
        core / 'RoutedNormalProofProtocol.swift': ['public enum RoutedNormalProofFailure:'],
        core / 'RoutedProductionQualification.swift': ['public enum RoutedQualificationFailure:'],
        core / 'ProtectionLease.swift': ['public enum ProtectionLeaseFailure:'],
    }
    snapshots = {path: path.read_bytes() for path in dependencies}
    declarations = [block(source, 'enum NymProtectedFailure:')]
    for path, signatures in dependencies.items():
        declarations.extend(block(snapshots[path].decode(), signature) for signature in signatures)
    domain = block(snapshots[core / 'NymRouteAdapter.swift'].decode(), 'public static func socks5DomainConnect(')
    declarations.append('enum NymRouteLaunchPlan {\n' + domain + '\n}')
    declarations.append('enum NymProofHelper { struct Request { let port: UInt16; let proof: NymControlledProbe } }')
    new_codec = 'enum NymProofFailureExit {' in source
    if new_codec:
        declarations.append(block(source, 'enum NymProofFailureExit {'))
        decoder = 'func decodeReason(_ exit: BackendProcessExit, expectedPID: Int32?) -> String? { NymProofFailureExit.failure(for: exit, expectedPID: expectedPID)?.rawValue }'
    else:
        decoder = 'func decodeReason(_ exit: BackendProcessExit, expectedPID: Int32?) -> String? { nil }'
    normal = block(source, 'enum NymNormalProofHelper {')
    run = block(normal, 'static func run(')
    catch = run[run.rindex('} catch {'):]
    opening = catch.index('{') + 1
    terminal = catch[opening:catch.index('}', opening)].strip()
    assert terminal.startswith('return ')
    transfer = block(source, 'private final class NymProofTransfer:')
    if 'private func completedResponse()' in transfer:
        response_tail = 'return try completedResponse()'
    else:
        response_tail = 'guard accepted && !failed else { throw NymProtectedFailure.proofFailed }; return bytes'
        assert response_tail in transfer
    if 'do { try request.proof.validateResponse(body) }' in run:
        start = run.index('do { try request.proof.validateResponse(body) }')
        validation = run[start:run.index('\n            let receipt', start)].strip()
    else:
        validation = 'try request.proof.validateResponse(body)'
        assert validation in run
    fixture_raw = FIXTURE.read_bytes()
    swift = fixture_raw.decode().replace('// PRODUCT_DECLARATIONS', '\n'.join(declarations))
    swift = swift.replace('// PRODUCT_TRANSFER', transfer).replace('// PRODUCT_RESPONSE_TAIL', response_tail)
    swift = swift.replace('// PRODUCT_TERMINAL_CATCH', terminal).replace('// PRODUCT_BODY_VALIDATION', validation)
    swift = swift.replace('// PRODUCT_DECODER', decoder)
    (out / 'ActualProof.swift').write_text(swift)
    (out / 'Provider.swift').write_bytes(raw)
    steps = []
    failure = None
    result = None
    try:
        compiler = subprocess.check_output(['/usr/bin/xcrun', '--find', 'swiftc'], text=True, timeout=3).strip()
        sdk = subprocess.check_output(['/usr/bin/xcrun', '--show-sdk-path'], text=True, timeout=3).strip()
        (out / 'tmp').mkdir()
        with tempfile.TemporaryDirectory(prefix='ynx-proof-failure-', dir='/tmp') as alias:
            os.symlink(out / 'tmp', Path(alias) / 'tmp')
            env = dict(os.environ, TMPDIR=str(Path(alias) / 'tmp') + '/', PYTHONDONTWRITEBYTECODE='1')
            commands = [('compile', [compiler, '-swift-version', '6', '-sdk', sdk, '-target', machine + '-apple-macosx14.0', '-parse-as-library', '-module-cache-path', str(out / 'cache'), str(out / 'ActualProof.swift'), '-o', str(out / 'probe')], 30), ('probe', [str(out / 'probe')], 5)]
            for name, argv, limit in commands:
                with (out / (name + '.stdout')).open('xb') as stdout, (out / (name + '.stderr')).open('xb') as stderr:
                    child = subprocess.Popen(argv, env=env, stdin=subprocess.DEVNULL, stdout=stdout, stderr=stderr, start_new_session=True)
                    step = dict(name=name, argv=argv, PID=child.pid, PGID=child.pid)
                    steps.append(step)
                    try:
                        child.wait(timeout=limit)
                    finally:
                        if child.poll() is None and os.getpgid(child.pid) == child.pid:
                            os.killpg(child.pid, signal.SIGKILL)
                        child.wait(timeout=3)
                        step.update(originalWait=child.returncode, reaped=True)
                    if name == 'probe' and (out / 'probe.stdout').stat().st_size:
                        result = json.loads((out / 'probe.stdout').read_text())
                    if child.returncode:
                        raise RuntimeError(name + '-failed')
    except BaseException as error:
        failure = f'{type(error).__name__}:{error}'
    stable = provider.read_bytes() == raw and FIXTURE.read_bytes() == fixture_raw
    stable = stable and all(path.read_bytes() == value for path, value in snapshots.items())
    receipt = dict(provider=str(provider), providerSHA256=hashlib.sha256(raw).hexdigest(), runnerSHA256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(), fixtureSHA256=hashlib.sha256(fixture_raw).hexdigest(), dependencies={str(path): hashlib.sha256(value).hexdigest() for path, value in snapshots.items()}, newCodec=new_codec, firstFailure=failure, steps=steps, probe=result, sourceStable=stable, remainingOwned=[] if all(step.get('reaped') for step in steps) else 'UNKNOWN')
    (out / 'RESULT.json').write_text(json.dumps(receipt, indent=2) + '\n')
    passed = bool(result and result['passed'] and failure is None and stable)
    print(json.dumps(dict(passed=passed, result=str(out / 'RESULT.json'), firstFailure=failure)))
    return 0 if passed else 1


if __name__ == '__main__':
    raise SystemExit(main())
