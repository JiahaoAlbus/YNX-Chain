"""One isolated, locked/offline QA CLI successor with original owned-process cleanup."""
import argparse
import ctypes
import fcntl
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import signal
import stat
import tempfile
import time

HERE = Path(__file__).resolve().parent
PR = Path('@LOCAL_WORK_VOLUME@/YNX-large-work/coordination-v5-20261031/owners/P05/privacy-routing')
BASE = PR / 'nym-directory-body-idle-20261113/exact-qa-release'
WORK = PR / 'nym-hostname-candidate-20261121/release'
GUARD = PR / 'nym-qa-cdn-fullfeature-20261108/run_fullfeature_v4.py'
LOCK = Path('@LOCAL_WORK_VOLUME@/YNX-large-work/original-a-builds/.original-a-normal-heavy.lock')
GUARD_SHA = 'b66d0f7e39649885d38281ad44edec5720e2105dff87f052309779653414cb05'
BASE_SOURCE_SHA = '65838e1371153c3ac7a497bf628082115c5b1a7fbe87426effe0a9d9c0951055'
BASE_BINARY_SHA = '855806ef6f5d22ad00ca5f144f4b5fb1a06f21e5a082e44984d02642cecc5798'
LEAF = Path('clients/socks5/src/commands/qa_directory.rs')
GIB = 1024**3


def sha(path):
    value = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for part in iter(lambda: stream.read(1024**2), b''):
            value.update(part)
    return value.hexdigest()


def save(path, value):
    with Path(path).open('x') as output:
        os.fchmod(output.fileno(), 0o600)
        json.dump(value, output, indent=2)
        output.write('\n')


def pin(path, expected):
    if Path(path).is_symlink() or sha(path) != expected:
        raise RuntimeError('input-pin:' + str(path))


def allocated_bytes(root):
    def traversal_error(error):
        if not isinstance(error, FileNotFoundError):
            raise error

    total = 0
    for folder, _, files in os.walk(root, followlinks=False, onerror=traversal_error):
        for name in files:
            try:
                current = (Path(folder) / name).lstat()
            except FileNotFoundError:
                continue
            if stat.S_ISREG(current.st_mode):
                total += current.st_blocks * 512
    return total


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--execute', action='store_true', required=True)
    parser.add_argument('--plan-sha256', required=True)
    args = parser.parse_args()
    os.umask(0o077)
    planfile = WORK.parent / 'BUILD_PLAN.json'
    pin(planfile, args.plan_sha256)
    plan = json.loads(planfile.read_text())
    pin(__file__, plan['controllerSHA256'])
    pin(GUARD, GUARD_SHA)
    for path, digest in plan['inputPins'].items():
        pin(path, digest)
    spec = importlib.util.spec_from_file_location('original_build_owner', GUARD)
    g = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(g)
    WORK.mkdir(mode=0o700, exist_ok=True)
    if plan.get('resumeReceipt'):
        previous_path = WORK / plan.get('resumeReceiptName', 'receipt.json')
        pin(previous_path, plan['resumeReceipt'])
        previous = json.loads(previous_path.read_text())
        if previous['remainingOwned'] or previous['cleanupFailure']:
            raise RuntimeError('staging-only-resume-not-eligible')
        if plan.get('resumeKind') == 'compile-cache':
            steps = previous['steps']
            if (previous['firstFailure']['type'] != 'FileNotFoundError' or len(steps) != 1
                    or steps[0]['exit'] != -2 or steps[0]['reaped'] is not True):
                raise RuntimeError('compile-cache-resume-not-eligible')
        elif previous['steps']:
            raise RuntimeError('staging-only-resume-has-children')
    started = time.monotonic()
    cancelled = False

    def cancel(*_):
        nonlocal cancelled
        cancelled = True

    signal.signal(signal.SIGTERM, cancel)
    signal.signal(signal.SIGINT, cancel)
    owner = None
    lock = None
    alias = None
    first = cleanup_failure = artifact = source_record = None
    remaining = []
    copied = []
    stats = None
    original_source = json.loads((BASE / 'source-manifest.json').read_text())
    expected_source = dict(original_source)
    replacement = HERE / 'overlay' / LEAF
    source_pin = json.loads((HERE / 'source-pin.json').read_text())
    expected_source[str(LEAF)] = dict(original_source[str(LEAF)], sha256=sha(replacement), bytes=replacement.stat().st_size)
    initial_wd_free = g.free(WORK)

    def floors(start=False):
        nonlocal stats
        if cancelled:
            raise g.CallerCancelled('caller-cancelled')
        stats = dict(utc=g.utc(), memoryFreePercent=g.memory(), homeFreeBytes=g.free(g.HOME_VOLUME_PATH), WDFreeBytes=g.free(WORK))
        if (stats['memoryFreePercent'] < (35 if start else 20)
                or stats['homeFreeBytes'] < (2415919104 if start else 2 * GIB)
                or stats['WDFreeBytes'] < 16 * GIB):
            raise RuntimeError('build-resource-floor')
        if initial_wd_free - stats['WDFreeBytes'] > 4 * GIB:
            raise RuntimeError('build-global-free-drop-other-writers-possible')
        if time.monotonic() - started > 885:
            raise RuntimeError('whole-900s-reserving15cleanup')

    def source_inventory(root, expected):
        result = {}
        for folder, dirs, files in os.walk(root):
            for name in dirs:
                if (Path(folder) / name).is_symlink():
                    raise RuntimeError('source-symlink-directory')
            for name in files:
                path = Path(folder) / name
                record = path.lstat()
                relative = str(path.relative_to(root))
                if not stat.S_ISREG(record.st_mode) or record.st_uid != os.getuid() or record.st_nlink != 1:
                    raise RuntimeError('source-file-type-owner')
                row = expected.get(relative)
                if (row is None or record.st_size != row['bytes'] or oct(stat.S_IMODE(record.st_mode)) != row['mode']
                        or sha(path) != row['sha256']):
                    raise RuntimeError('source-content-changed:' + relative)
                result[relative] = dict(row, inode=record.st_ino, device=record.st_dev)
        if result.keys() != expected.keys():
            raise RuntimeError('source-inventory-changed')
        return result

    libc = ctypes.CDLL(None, use_errno=True)
    clonefile = libc.clonefile
    clonefile.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int]
    clonefile.restype = ctypes.c_int

    def clone_tree(name):
        src, dst = BASE / name, WORK / name
        if name == 'source' and (WORK / 'source-copy.json').exists():
            source_inventory(dst, original_source)
            copied.append(json.loads((WORK / 'source-copy.json').read_text()))
            return
        dst.mkdir(mode=0o700, exist_ok=True)
        count = 0
        for folder, dirs, files in os.walk(src):
            target = dst / Path(folder).relative_to(src)
            for directory in dirs:
                if (Path(folder) / directory).is_symlink():
                    raise RuntimeError('clone-symlink-directory')
                (target / directory).mkdir(mode=0o700, exist_ok=True)
            for filename in files:
                source, dest = Path(folder) / filename, target / filename
                before = source.lstat()
                if not stat.S_ISREG(before.st_mode) or before.st_uid != os.getuid() or before.st_nlink != 1:
                    raise RuntimeError('clone-file-type-owner')
                if not dest.exists():
                    if clonefile(os.fsencode(source), os.fsencode(dest), 0) != 0:
                        raise OSError(ctypes.get_errno(), 'clonefile failed')
                after, copied_stat = source.lstat(), dest.lstat()
                if not stat.S_ISREG(copied_stat.st_mode) or copied_stat.st_uid != os.getuid() or copied_stat.st_nlink != 1:
                    raise RuntimeError('clone-destination-type-owner')
                if (before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns) != (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns):
                    raise RuntimeError('clone-source-changed')
                if before.st_ino == copied_stat.st_ino and before.st_dev == copied_stat.st_dev:
                    raise RuntimeError('clone-created-shared-inode')
                count += 1
                if count % 256 == 0:
                    floors()
        copied.append(dict(name=name, files=count, completedUTC=g.utc(), copy='APFS clonefile; independent inodes'))
        save(WORK / (name + '-copy.json'), copied[-1])

    try:
        floors(start=True)
        lock = os.open(LOCK, os.O_RDWR | os.O_CREAT | os.O_CLOEXEC, 0o600)
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        save(WORK / plan.get('startName', 'START.json'), dict(pid=os.getpid(), utc=g.utc(), capacity=stats, sharedLock=str(LOCK), planSHA256=args.plan_sha256))
        print(json.dumps({'ownerPID':os.getpid(), 'stage':'locked-source-and-cache-staging'}), flush=True)
        g.verify_manifest(Path(plan['environment']['RUSTC']).parent.parent, plan['toolchainManifest']['path'])
        if plan.get('resumeKind') != 'compile-cache':
            source_inventory(BASE / 'source', original_source)
            for name in ('source', 'cargo-home', 'target'):
                clone_tree(name)
            shutil.copyfile(replacement, WORK / 'source' / LEAF)
        source_record = WORK / 'source-manifest.json'
        current_source = source_inventory(WORK / 'source', expected_source)
        if plan.get('resumeKind') == 'compile-cache':
            pin(source_record, plan['resumedSourceManifestSHA256'])
        else:
            save(source_record, current_source)
        pin(WORK / 'source/Cargo.lock', source_pin['CargoLockSHA256'])
        g.ROOT = WORK

        g.allocation = lambda: allocated_bytes(WORK)

        def verify_source(_):
            source_inventory(WORK / 'source', expected_source)

        g.immutable_source = verify_source
        owner = g.Build({'requestedLimitsNotYetGranted':{'aggregateSeconds':1800,'cleanupReserveSeconds':15}}, WORK, started)
        owner.work_seconds = 885
        owner.baseline = dict(stats, WDFreeBytes=initial_wd_free, ownAllocatedSumNotUniquePhysical=g.allocation())
        inherited_monitor = owner.monitor

        def monitor():
            if cancelled:
                raise g.CallerCancelled('caller-cancelled')
            inherited_monitor()

        owner.monitor = monitor
        alias = Path(tempfile.mkdtemp(prefix='ynx-hostname-build.', dir='/private/tmp'))
        (WORK / 'tmp').mkdir(mode=0o700, exist_ok=True)
        (alias / 'tmp').symlink_to(WORK / 'tmp')
        env = dict(plan['environment'], CARGO_HOME=str(WORK / 'cargo-home'), CARGO_TARGET_DIR=str(WORK / 'target'), TMPDIR=str(alias / 'tmp') + '/')
        if 'HOME' in os.environ:
            env['HOME'] = os.environ['HOME']
        owner.run(plan.get('cargoStepName', 'QA-hostname-successor'), plan['cargoArgv'], 855, env)
        dest = WORK / 'artifacts/nym-socks5-client'
        dest.parent.mkdir(mode=0o700)
        shutil.copyfile(WORK / 'target/release/nym-socks5-client', dest)
        dest.chmod(0o500)
        owner.run('signature', ['/usr/bin/codesign','--verify','--strict','--all-architectures',str(dest)], 5, env)
        owner.run('version', [str(dest),'--no-banner','--version'], 5, env)
        owner.run('QA-handler-help', [str(dest),'--no-banner','ynx-qa-cdn-directory','--help'], 5, env)
        if b'--plan-sha256' not in (WORK / 'QA-handler-help.stdout.log').read_bytes():
            raise RuntimeError('new-QA-handler-not-in-binary')
        if sha(dest) == BASE_BINARY_SHA:
            raise RuntimeError('successor-identical-to-parent')
        artifact = dict(path=str(dest), SHA256=sha(dest), bytes=dest.stat().st_size, sourceManifestSHA256=sha(source_record))
    except BaseException as error:
        first = dict(type=type(error).__name__, cause=str(error))
    finally:
        if owner is not None:
            try:
                remaining = owner.cleanup()
            except BaseException as error:
                cleanup_failure = dict(type=type(error).__name__, cause=str(error))
                remaining = [{'state':'UNKNOWN','pid':p.pid} for p in owner.children] or [{'state':'UNKNOWN'}]
        if alias is not None and not remaining:
            try:
                (alias / 'tmp').unlink()
                alias.rmdir()
            except OSError as error:
                cleanup_failure = cleanup_failure or dict(type=type(error).__name__, cause='owned-tmp-cleanup')
        if source_record is not None:
            try:
                source_inventory(WORK / 'source', expected_source)
            except BaseException as error:
                first = first or dict(type=type(error).__name__, cause=str(error))
        result = dict(schema='P05_NYM_HOSTNAME_CANDIDATE_RELEASE_V1', firstFailure=first, cleanupFailure=cleanup_failure,
                      remainingOwned=remaining, steps=owner.steps if owner else [], artifact=artifact,
                      copied=copied, wholeElapsedSeconds=time.monotonic()-started, sourceManifest=str(source_record) if source_record else None,
                      planSHA256=args.plan_sha256, runtime331Unchanged=True, networkOrProfileAccess=False, productionRelease=False)
        receipt = WORK / plan.get('receiptName', 'receipt.json')
        save(receipt, result)
        if lock is not None:
            os.close(lock)
        print(json.dumps({'result':str(receipt),'firstFailure':first,'artifact':artifact,'remainingOwned':remaining}), flush=True)
        if remaining and owner is not None:
            owner.custody(receipt, [])
    return int(bool(first or cleanup_failure or remaining))


if __name__ == '__main__':
    raise SystemExit(main())
