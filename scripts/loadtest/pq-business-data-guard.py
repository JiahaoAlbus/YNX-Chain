#!/usr/bin/env python3
"""Fail-closed prototype for a Linux-owned business DATA operation.

The original sampled Window cannot prove every helper-reaped short-lived Go
child was observed.  The live entry is deliberately disabled until an owned,
reviewed process-birth/exit mechanism closes that gap.  No caller input or
environment variable can enable it.  This module grants no runtime authority.
"""
import argparse
import ctypes
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import signal
import stat
import subprocess
import sys

LIVE_EXECUTION_READY = False
NOT_SUPPLIED = 'GO_SUBPROCESS_IDENTITY_NOT_SUPPLIED'
FLAGS = dict(sourceOnly=True, executionAuthorized=False, authorityGranted=False,
             publicDeployment=False, nodeStarted=False, runtimeExecuted=False,
             independentFinality=False, normalRunCompletion='NOT_SUPPLIED',
             clientSecurityQualification='NOT_SUPPLIED', cleanupScope='PROCESS_ONLY', directoryCustody='NOT_SUPPLIED',
             receiptWrite='NOT_ATTEMPTED_PATH_CUSTODY_NOT_SUPPLIED')


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def canonical(path, directory):
    path = Path(path)
    require(path.is_absolute() and path.resolve(strict=True) == path, 'canonical original path required')
    info = path.lstat()
    require((stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode)) and
            info.st_uid == os.geteuid() and not (info.st_mode & 0o022), 'protected original path required')
    if not directory:
        require(info.st_nlink == 1, 'original file must have one link')
    return path


def same_device(paths, device):
    require(all(path.stat().st_dev == device for path in paths), 'all read/write paths must share monitored volume')


def exact_source(root, commit):
    require(re.fullmatch('[0-9a-f]{40}', commit) is not None, 'exact source SHA required')
    def git(*args):
        return subprocess.check_output(['git', '-C', str(root), *args], timeout=30).decode().strip()
    require(git('rev-parse', 'HEAD') == commit and
            git('status', '--porcelain', '--untracked-files=all') == '' and
            git('ls-files', '--others', '--ignored', '--exclude-standard') == '',
            'clean exact source required')
    paths = ('scripts/loadtest/pq-business-data-guard.py',
             'scripts/loadtest/pq-source-artifact-intake.py',
             'scripts/verify/pq_fresh_business_data_v2.py',
             'scripts/verify/pq_fresh_client_data_v2.py',
             'scripts/verify/pq_fresh_client_same_run.py')
    for name in paths:
        path = canonical(root / name, False)
        raw = path.read_bytes()
        original = subprocess.check_output(['git', '-C', str(root), 'show', commit + ':' + name], timeout=30)
        require(raw == original, 'original guarded source bytes differ')
    return git('rev-parse', 'HEAD^{tree}')


def fixed_invocation(args, source, operation):
    helper = source / 'scripts/verify/pq_fresh_business_data_v2.py'
    command = [sys.executable, '-B', str(helper), args.mode,
               '--protocol-root', str(source), '--signed-root', str(args.signed_root),
               '--binding', str(args.binding), '--capsule', str(args.capsule),
               '--capsule-sha256', args.capsule_sha256, '--contract', str(args.contract),
               '--scratch-parent', str(operation / '.private/scratch')]
    if args.mode == 'seal':
        command += ['--output', str(operation / '.private/supply')]
    else:
        command += ['--output', str(args.supply), '--source-sha256', args.source_sha256]
    return command


def checked_inputs(args):
    source = canonical(args.source, True)
    workspace = canonical(os.environ['GITHUB_WORKSPACE'], True)
    temp = canonical(os.environ['RUNNER_TEMP'], True)
    signed = canonical(args.signed_root, True)
    cap = canonical(args.capsule, True)
    binding = canonical(args.binding, False)
    contract = canonical(args.contract, False)
    operation = Path(args.operation)
    require(source == workspace and operation.is_absolute() and operation.parent == temp and
            not operation.exists() and not operation.is_symlink(), 'exact source and fresh job-owned operation required')
    require(re.fullmatch('[0-9a-f]{64}', args.capsule_sha256) is not None, 'independent capsule SHA required')
    paths = [source, temp, signed, cap, binding.parent, contract.parent]
    if args.mode == 'inspect':
        require(args.supply and args.source_sha256 and re.fullmatch('[0-9a-f]{64}', args.source_sha256),
                'inspect requires original supply and independent SHA')
        paths.append(canonical(args.supply, True))
    else:
        require(args.supply is None and args.source_sha256 is None, 'seal cannot take prior supply')
    for name in ('go', 'git'):
        executable = shutil.which(name)
        require(executable is not None, 'original tool executable required')
        paths.append(Path(executable).resolve(strict=True))
    paths.append(Path(sys.executable).resolve(strict=True))
    device = temp.stat().st_dev
    same_device(paths, device)
    require(all(path != operation and operation not in path.parents for path in paths), 'original input cannot be output')
    return source, temp, paths


def receipt(window, first, cleanup_debt):
    try:
        children = window.process_receipt()
    except BaseException as error:
        children = []
        detail = 'process receipt: ' + type(error).__name__ + ': ' + str(error)
        cleanup_debt.append(detail)
        if first is None:
            first = detail
    if first is None:
        first = NOT_SUPPLIED
    return dict(version='YNX-PQ-BUSINESS-DATA-GUARD/v1', firstCause=first,
                cleanupComplete=not cleanup_debt, cleanupDebt=cleanup_debt,
                processReceipts=children, sampleCount=len(window.samples),
                sampledPeakRSSBytes=window.peak_rss, sampledStorageBytes=window.peak_bytes,
                cpuAffinity=list(window.cpus), cpuTimeComplete=False,
                goChildIdentity='NOT_SUPPLIED', samplingIsHardLimit=False,
                receiptDurability='NOT_SUPPLIED', **FLAGS)


def supervise(window, command):
    """Orchestration shared with synthetic tests; no caller-chosen live entry."""
    first, cleanup_debt = None, []
    try:
        window.sample()
        child = window.launch('business-data', command)
        rows = [r for r in window.children if r['process'] is child]
        require(len(rows) == 1 and rows[0].get('startTicks') is not None,
                'original child process birth identity not observed')
        window.wait(child)
        window.sample()
    except BaseException as error:
        first = type(error).__name__ + ': ' + str(error)
    finally:
        try:
            if not window.stop():
                cleanup_debt.append('original Window cleanup incomplete')
        except BaseException as error:
            cleanup_debt.append('original Window cleanup: ' + type(error).__name__ + ': ' + str(error))
        if first is None and cleanup_debt:
            first = cleanup_debt[0]
    return receipt(window, first, cleanup_debt)


def setup_failure(window, error):
    """Retain a post-construction setup first cause and original cleanup debt."""
    first = type(error).__name__ + ': ' + str(error)
    debt = []
    try:
        if not window.stop():
            debt.append('original Window cleanup incomplete')
    except BaseException as cleanup_error:
        debt.append('original Window cleanup: ' + type(cleanup_error).__name__ + ': ' + str(cleanup_error))
    return receipt(window, first, debt)


def load_intake(source):
    path = source / 'scripts/loadtest/pq-source-artifact-intake.py'
    spec = importlib.util.spec_from_file_location('original_pq_intake', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def run(args):
    require(sys.platform == 'linux', 'Linux /proc and subreaper required')
    require(os.environ.get('GITHUB_ACTIONS') == 'true' and os.environ.get('RUNNER_ENVIRONMENT') == 'github-hosted' and
            os.environ.get('GITHUB_RUN_ATTEMPT') == '1' and os.environ.get('GITHUB_EVENT_NAME') == 'push' and
            os.environ.get('GITHUB_SHA') == args.source_commit, 'original hosted source push attempt required')
    # Hard gate, not an environment/config flag: sampled Window alone cannot
    # establish all Go subprocess identities or complete CPU/RSS observations.
    require(LIVE_EXECUTION_READY, NOT_SUPPLIED)
    source, temp, paths = checked_inputs(args)
    tree = exact_source(source, args.source_commit)
    intake = load_intake(source)
    lab = intake.original_lab(source, args.source_commit)
    require(lab.check_source(source, args.source_commit)['tree'] == tree, 'original source tree differs')
    require(len(os.sched_getaffinity(0)) >= lab.CAPS['cpus'], 'original CPU affinity admission failed')
    rows, _ = lab.guard.proc_inventory()
    lab.admit(lab.guard.memory_available(), shutil.disk_usage(temp).free, lab.heavy_processes(rows))
    libc = ctypes.CDLL(None, use_errno=True)
    require(libc.prctl(36, 1, 0, 0, 0) == 0, 'original Linux subreaper required')
    subreaper = ctypes.c_int(0)
    require(libc.prctl(37, ctypes.byref(subreaper), 0, 0, 0) == 0 and subreaper.value == 1,
            'original Linux subreaper readback required')
    operation = Path(args.operation)
    window = None
    operation_created = False
    operation_attempted = False
    window_construction_started = False
    try:
        operation_attempted = True
        operation.mkdir(mode=0o700)
        operation_created = True
        (operation / '.private').mkdir(mode=0o700)
        (operation / 'public').mkdir(mode=0o700)
        window_construction_started = True
        window = lab.Window(source, operation, additional_storage=(temp, source))
        # The original sampler counts complete covered roots (including existing
        # content), not just a guessed delta. Do not remove or reduce original caps.
        window.storage_roots = intake.nonoverlapping_roots([operation, temp, source] + [p for p in paths if p.is_dir()])
        window.env.pop('GH_TOKEN', None); window.env.pop('GITHUB_TOKEN', None)
        window.env['RUNNER_TEMP'] = str(operation)
        (operation / '.private/scratch').mkdir(mode=0o700)
        record = supervise(window, fixed_invocation(args, source, operation))
    except BaseException as error:
        if window is None:
            record = dict(version='YNX-PQ-BUSINESS-DATA-GUARD/v1', firstCause=type(error).__name__ + ': ' + str(error),
                          cleanupComplete=not window_construction_started,
                          cleanupDebt=['Window construction status NOT_SUPPLIED'] if window_construction_started else [],
                          operationStatus='PARTIAL' if operation_created else 'UNKNOWN' if operation_attempted else 'NOT_CREATED',
                          goChildIdentity='NOT_SUPPLIED',
                          receiptDurability='NOT_SUPPLIED', **FLAGS)
        else:
            record = setup_failure(window, error)
    record.update(sourceCommit=args.source_commit, sourceTree=tree, sourceRunId=os.environ.get('GITHUB_RUN_ID'),
                  sourceRunAttempt=os.environ.get('GITHUB_RUN_ATTEMPT'),
                  operationPath=str(operation), operationCreated=True if operation_created else None if operation_attempted else False,
                  storageRoots=[str(p) for p in getattr(window, 'storage_roots', [])], caps=lab.CAPS)
    # Neither a successful mkdir return nor a path lstat proves the original
    # directory is still present. Never write a receipt under this path until
    # the original parent/child FD custody contract is implemented. The caller
    # receives this result on stdout; original partials remain untouched.
    return record


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('mode', choices=('seal', 'inspect'))
    for name in ('source', 'source-commit', 'operation', 'signed-root', 'binding', 'capsule', 'capsule-sha256', 'contract'):
        parser.add_argument('--' + name, required=True)
    parser.add_argument('--supply'); parser.add_argument('--source-sha256')
    args = parser.parse_args()
    def interrupted(signum, _frame):
        raise InterruptedError('original signal ' + str(signum))
    for signum in (signal.SIGINT, signal.SIGTERM):
        signal.signal(signum, interrupted)
    try:
        result = run(args)
    except BaseException as error:
        result = dict(version='YNX-PQ-BUSINESS-DATA-GUARD/v1', firstCause=type(error).__name__ + ': ' + str(error),
                      cleanupComplete=False, cleanupDebt=['operation start and cleanup state NOT_SUPPLIED'],
                      operationStatus='UNKNOWN', goChildIdentity='NOT_SUPPLIED', **FLAGS)
    print(json.dumps(result, sort_keys=True))
    return 0 if result['firstCause'] is None else 1


if __name__ == '__main__':
    sys.exit(main())
