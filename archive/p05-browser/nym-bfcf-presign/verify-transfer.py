#!/usr/bin/python3
"""Bounded local relocation and input-integrity checks; never signs/executes vendor."""
import hashlib
import json
import os
from pathlib import Path
import signal
import subprocess
import time

HERE = Path(__file__).absolute().parent
ROOT = HERE / 'Nym-bfcf-original-signer-inputs'
STEPS = []


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def run(name, argv, expected=0):
    started = time.monotonic()
    with (HERE / (name + '.stdout')).open('xb') as stdout, (HERE / (name + '.stderr')).open('xb') as stderr:
        child = subprocess.Popen(argv, cwd='/private/tmp', stdin=subprocess.DEVNULL, stdout=stdout,
                                 stderr=stderr, start_new_session=True,
                                 env={'PATH': '/usr/bin:/bin', 'PYTHONDONTWRITEBYTECODE': '1'})
        row = {'name': name, 'pid': child.pid, 'pgid': child.pid, 'argv': argv, 'cwd': '/private/tmp'}
        STEPS.append(row)
        try:
            child.wait(timeout=15)
        finally:
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait(timeout=2)
            row.update(originalWait=child.returncode, reaped=True, elapsed=time.monotonic() - started)
            try:
                os.killpg(child.pid, 0)
            except ProcessLookupError:
                row['groupEmpty'] = True
            else:
                row['groupEmpty'] = False
        if child.returncode != expected or not row['groupEmpty']:
            raise RuntimeError(name + '-terminal-mismatch')


def inventory(root):
    manifest = json.loads((root / 'MANIFEST.json').read_bytes())
    paths = {p.relative_to(root).as_posix() for p in root.rglob('*') if p.is_file()}
    assert paths == set(manifest['files']) | {'MANIFEST.json'}
    assert not any(p.is_symlink() for p in root.rglob('*'))
    for name, row in manifest['files'].items():
        path = root / name
        assert digest(path) == row['sha256'] and path.stat().st_size == row['bytes']
        assert oct(path.stat().st_mode & 0o777) == row['mode']
    return manifest


def main():
    failure = None
    archive = HERE / 'Nym-bfcf-original-signer-inputs.zip'
    result = {'schema': 'P05_NYM_BFCF_PORTABLE_TRANSFER_LOCAL_VALIDATION_V1', 'steps': STEPS}
    try:
        inventory(ROOT)
        run('archive', ['/usr/bin/ditto', '-c', '-k', '--keepParent', '--norsrc', str(ROOT), str(archive)])
        unpack = HERE / 'independent-unpack'
        unpack.mkdir(mode=0o700)
        run('unpack', ['/usr/bin/ditto', '-x', '-k', str(archive), str(unpack)])
        relocated = unpack / ROOT.name
        inventory(relocated)
        entry = relocated / 'receive-signed.py'
        run('relocated-original-inputs', ['/usr/bin/python3', '-I', '-B', str(entry), 'verify-inputs'])
        original = json.loads((HERE / 'relocated-original-inputs.stdout').read_bytes())
        assert original['status'] == 'EXACT_PRESIGN_INPUTS_VERIFIED_NOT_SIGNED_OR_ADMITTED'
        assert original['payloadFiles'] == 8 and original['toolFiles'] == 3
        result['relocatedOriginalInputs'] = original
        tool = relocated / 'apps/browser/scripts/nym_build_pins.py'
        raw = tool.read_bytes()
        try:
            tool.chmod(0o600)
            tool.write_bytes(raw + b'\n')
            tool.chmod(0o400)
            run('changed-tool-refused', ['/usr/bin/python3', '-I', '-B', str(entry), 'verify-inputs'], expected=2)
            value = json.loads((HERE / 'changed-tool-refused.stdout').read_bytes())
            assert value['reason'] == 'tool-source-pin-mismatch'
        finally:
            tool.chmod(0o600)
            tool.write_bytes(raw)
            tool.chmod(0o400)
        payload = relocated / 'PRESIGN/candidate-inputs.json'
        moved = payload.with_suffix('.held')
        try:
            payload.rename(moved)
            run('missing-payload-refused', ['/usr/bin/python3', '-I', '-B', str(entry), 'verify-inputs'], expected=2)
            value = json.loads((HERE / 'missing-payload-refused.stdout').read_bytes())
            assert value['status'] == 'REJECTED'
        finally:
            moved.rename(payload)
        run('missing-real-return-args-refused', ['/usr/bin/python3', '-I', '-B', str(entry), 'receive-signed'], expected=2)
        assert not (relocated / 'resources').exists() and not (relocated / 'source-review').exists()
        inventory(relocated)
        inventory(ROOT)
        result.update(status='PASS', archiveSHA256=digest(archive), archiveBytes=archive.stat().st_size,
                      manifestSHA256=digest(ROOT / 'MANIFEST.json'), originalAndRelocatedInventoryMatch=True)
    except BaseException as error:
        failure = type(error).__name__ + ':' + str(error)
        raise
    finally:
        result.update(firstFailure=failure, originalIntakeUsed=True, signing=False, clientExecution=False,
                      network=False, qualification=False, productChanges=False,
                      remainingOwned=[] if all(p.get('reaped') and p.get('groupEmpty') for p in STEPS) else 'UNKNOWN')
        (HERE / 'RESULT.json').write_text(json.dumps(result, indent=2) + '\n')
    print(json.dumps({'status': 'PASS', 'receipt': str(HERE / 'RESULT.json'),
                      'receiptSHA256': digest(HERE / 'RESULT.json'), 'archiveSHA256': result['archiveSHA256']}))


if __name__ == '__main__':
    main()
