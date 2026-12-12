#!/usr/bin/env python3
"""One real owned zero-exit child: early notification before final output receipt.

No network, vendor, NE, GUI, signing command, system settings or user profile.
Reuses the existing capture fixture and exact stop/reap cleanup contract.
"""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time

HERE = Path(__file__).resolve().parent
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output', type=Path, required=True)
args = parser.parse_args()
if not args.output.is_absolute() or args.output.exists():
    parser.error('Fresh absolute output required')
output = args.output
output.mkdir(mode=0o700, parents=True)
snapshot = output / 'source'
snapshot.mkdir(mode=0o700)
names = ['BackendStartGate.m', 'IdentityBridge.c', 'IdentityBridge.h', 'GateCaptureFixture.c',
         'test_capture_contract.py', 'test_child_exit_order.py']
pins = {}
for name in names:
    data = (HERE / name).read_bytes()
    (snapshot / name).write_bytes(data)
    pins[name] = hashlib.sha256(data).hexdigest()
spec = importlib.util.spec_from_file_location('owned_capture_contract', snapshot / 'test_capture_contract.py')
contract = importlib.util.module_from_spec(spec)
spec.loader.exec_module(contract)
receipt = {'status': 'RUNNING', 'sourcePins': pins, 'commands': [], 'ownedRuns': [],
           'scope': 'One exact helper and synthetic stdout child; no old capture matrix rerun.',
           'network': False, 'actualNE': False, 'GUI': False, 'codesignInvoked': False}


def save():
    (output / 'RESULT.json').write_text(json.dumps(receipt, indent=2) + '\n')


def command(argv, name, environment):
    run = subprocess.run(argv, env=environment, capture_output=True, timeout=45)
    (output / (name + '.stdout')).write_bytes(run.stdout)
    (output / (name + '.stderr')).write_bytes(run.stderr)
    receipt['commands'].append({'name': name, 'argv': argv, 'exit': run.returncode})
    save()
    run.check_returncode()


save()
try:
    with tempfile.TemporaryDirectory(prefix='ynx-exit-order-', dir='/tmp') as temporary:
        alias = Path(temporary) / 'work'
        alias.symlink_to(output)
        (output / 'tmp').mkdir(mode=0o700)
        environment = dict(os.environ, TMPDIR=str(alias / 'tmp'))
        sdk = subprocess.check_output(['/usr/bin/xcrun', '--show-sdk-path'], text=True).strip()
        command(['/usr/bin/xcrun', 'clang', '-isysroot', sdk, str(alias / 'source/GateCaptureFixture.c'),
                 '-o', str(alias / 'GateCaptureFixture')], 'compile-fixture', environment)
        command(['/usr/bin/xcrun', 'clang', '-isysroot', sdk, '-mmacosx-version-min=14.0',
                 '-Wno-deprecated-declarations', '-c', str(alias / 'source/IdentityBridge.c'),
                 '-o', str(alias / 'IdentityBridge.o')], 'compile-identity', environment)
        command(['/usr/bin/xcrun', 'clang', '-fobjc-arc', '-isysroot', sdk,
                 '-mmacosx-version-min=14.0', '-Wno-deprecated-declarations',
                 str(alias / 'source/BackendStartGate.m'), str(alias / 'IdentityBridge.o'),
                 '-framework', 'Foundation', '-framework', 'Security', '-lbsm',
                 '-o', str(alias / 'YNXBackendStartGate')], 'compile-helper', environment)
        length, cap = 2_721_227, 4_194_304
        owned = contract.Run(alias / 'YNXBackendStartGate', (alias / 'GateCaptureFixture').resolve(),
                             output / 'zero-exit', length, cap)
        owned.fixture_sha = contract.sha(output / 'GateCaptureFixture')
        owned.record = {'case': 'zero-exit', 'helperPID': owned.process.pid,
                        'helperReaped': False, 'cleanupUnknown': True}
        receipt['ownedRuns'].append(owned.record)
        owned.flush = save
        save()
        try:
            owned.resume(cap)
            early = owned.frame('child-exit')
            early_observed = time.monotonic_ns()
            final_buffered_at_early = any(f.get('kind') == 'exit' for f in owned.frames)
            assert early['pid'] == owned.child and early['childReaped'] is True and early['code'] == 0
            assert 'outputCaptureComplete' not in early
            body, final = owned.finish()
            final_observed = time.monotonic_ns()
            frames = owned.receivedFrames
            kinds = [frame['kind'] for frame in frames]
            assert kinds.count('child-exit') == 1 and kinds.count('exit') == 1
            assert kinds.index('child-exit') < kinds.index('exit')
            assert final['pid'] == owned.child and final['childReaped'] is True and final['code'] == 0
            assert final['outputCaptureComplete'] is True and final['capturedBytes'] == length
            assert final['outputCaptureLimit'] == cap and owned.process.returncode == 0
            assert body == contract.expected(length) and json.loads(body)['tail'] == 'YNX_CAPTURE_TAIL'
            receipt.update(status='PASS', wireFrames=frames, early=early, final=final,
                           bytes=len(body), outputSHA256=hashlib.sha256(body).hexdigest(),
                           earlyObservedNS=early_observed, finalObservedNS=final_observed,
                           finalAlreadyBufferedAtEarlyRead=final_buffered_at_early,
                           timingMeaning='Protocol line order is asserted; no minimum drain delay or clock gap is claimed.')
        finally:
            owned.cleanup()
    assert all(row['helperReaped'] and not row['cleanupUnknown'] for row in receipt['ownedRuns'])
    assert all(hashlib.sha256((HERE / name).read_bytes()).hexdigest() == pin for name, pin in pins.items())
except BaseException as error:
    receipt.update(status='FAIL', firstFailure=repr(error))
    raise
finally:
    save()
print(json.dumps({'status': receipt['status'], 'receipt': str(output / 'RESULT.json')}))
