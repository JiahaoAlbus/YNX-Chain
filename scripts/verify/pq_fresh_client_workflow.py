#!/usr/bin/env python3
"""Original GitHub same-run client DATA transport; never executes the client.

The command uses only the fixed GitHub API repository.  It does not grant
runtime authority: the whole workflow's terminal qualification is separate.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import selectors
import stat
import subprocess
import tempfile
import time

import pq_fresh_client_same_run as core

API = 'repos/JiahaoAlbus/YNX-Chain/actions/'
MAX_JSON = 1 << 20
MAX_STDERR = 32768
SOURCE_LEAVES = ('.github/workflows/resource-market-ci.yml',
                 'scripts/verify/pq_fresh_client_same_run.py',
                 'scripts/verify/pq_fresh_client_workflow.py',
                 'scripts/verify/pq_fresh_client_data_v2.py')


def verify_checkout(checkout, source):
    """Pin actual control bytes as well as the commit, before and after use."""
    def git(*argv, input=None):
        return subprocess.check_output(['git', *argv], cwd=checkout, input=input, timeout=30).decode().strip()
    core.need(git('rev-parse', 'HEAD') == source and
              git('status', '--porcelain', '--untracked-files=all') == '', 'same-source clean checkout required')
    tree = git('rev-parse', 'HEAD^{tree}')
    core.need(core.hex40(tree), 'same-source tree required')
    for leaf in SOURCE_LEAVES:
        original = core.bounded(Path(checkout) / leaf, MAX_JSON)
        core.need(git('rev-parse', 'HEAD:' + leaf) == git('hash-object', '--stdin', input=original),
                  'same-source control bytes differ')
    return tree


def outside_checkout(checkout, path):
    core.need(path.is_absolute() and path.resolve(strict=True) == path and path.is_dir(),
              'canonical existing original DATA parent required')
    core.need(path != checkout and checkout not in path.parents,
              'original DATA outputs must be outside source checkout')


def retain_evidence(parent, directory, parent_before, directory_before, entries):
    """Write bounded original responses under pinned private directory FDs."""
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    def ident(st): return (st.st_dev, st.st_ino, st.st_mode, st.st_uid)
    def file_ident(st): return (st.st_dev, st.st_ino, st.st_mode, st.st_uid, st.st_nlink, st.st_size, st.st_mtime_ns, st.st_ctime_ns)
    with core.owned_fd(os.open(parent, flags)) as pfd:
        with core.owned_fd(os.open(directory.name, flags, dir_fd=pfd)) as dfd:
            def check_dirs():
                core.need(ident(os.fstat(pfd)) == ident(parent.lstat()) == ident(parent_before) and
                          ident(os.fstat(dfd)) == ident(os.stat(directory.name,dir_fd=pfd,follow_symlinks=False)) == ident(directory_before) and
                          stat.S_ISDIR(directory_before.st_mode) and directory_before.st_uid == os.geteuid() and
                          stat.S_IMODE(directory_before.st_mode) == 0o700, 'original API evidence directory changed')
            check_dirs(); os.fsync(pfd)
            pins = {}
            for name, data in entries.items():
                with core.owned_fd(os.open(name,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600,dir_fd=dfd)) as fd:
                    os.fchmod(fd,0o600)
                    core.need(os.write(fd,data) == len(data), 'short API evidence write')
                    os.fsync(fd); before = os.fstat(fd)
                    core.need(stat.S_ISREG(before.st_mode) and before.st_uid == os.geteuid() and before.st_nlink == 1 and
                              stat.S_IMODE(before.st_mode) == 0o600 and before.st_size == len(data), 'API evidence file differs')
                check_dirs()
                with core.owned_fd(os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=dfd)) as fd:
                    core.need(file_ident(before) == file_ident(os.fstat(fd)) == file_ident(os.stat(name,dir_fd=dfd,follow_symlinks=False)), 'API evidence changed')
                    h=hashlib.sha256(); n=0
                    while True:
                        chunk=os.read(fd,65536)
                        if not chunk: break
                        n += len(chunk); core.need(n <= len(data), 'API evidence grew'); h.update(chunk)
                    core.need(n == len(data) and h.hexdigest() == hashlib.sha256(data).hexdigest() and
                              file_ident(before) == file_ident(os.fstat(fd)) == file_ident(os.stat(name,dir_fd=dfd,follow_symlinks=False)), 'API evidence readback differs')
                    pins[name]=file_ident(before)
            os.fsync(dfd); os.fsync(pfd); check_dirs()
            core.need(set(os.listdir(dfd)) == set(entries), 'API evidence member set differs')
            for name, expected in pins.items():
                core.need(expected == file_ident(os.stat(name,dir_fd=dfd,follow_symlinks=False)), 'API evidence final identity differs')


def fetch_once(endpoint, maximum, timeout=60):
    """One bounded GitHub API call. No shell, retry or alternate transport."""
    core.need(isinstance(endpoint, str) and re.fullmatch(
        re.escape(API) + r'(?:runs/[1-9][0-9]*(?:/jobs\?per_page=100)?|artifacts/[1-9][0-9]*(?:/zip)?)',
        endpoint) is not None, 'fixed API path required')
    core.need(type(maximum) is int and 0 < maximum <= core.MAX_ZIP, 'response bound required')
    parent = Path(os.environ.get('YNX_FRESH_CLIENT_PRIVATE_EVIDENCE', ''))
    core.need(parent.is_absolute() and parent.resolve(strict=True) == parent and parent.is_dir(),
              'private evidence parent required')
    owner = parent.stat()
    core.need(owner.st_uid == os.geteuid() and owner.st_mode & 0o077 == 0, 'private evidence parent required')
    directory = Path(tempfile.mkdtemp(prefix='github-read-', dir=parent))
    directory_before = None
    p = None
    selector = None
    outputs = {'stdout': bytearray(), 'stderr': bytearray()}
    observed = {'stdout': 0, 'stderr': 0}
    truncated = {'stdout': False, 'stderr': False}
    deadline_exceeded = False
    first = None
    first_action = None
    action = 'evidence-directory'
    cleanup = []
    try:
        directory_before = directory.lstat()
        action = 'deadline'
        deadline = time.monotonic() + timeout
        action = 'spawn'
        environment = os.environ.copy()
        for name in ('GH_HOST', 'GH_DEBUG', 'DEBUG', 'GH_REPO', 'GH_ENTERPRISE_TOKEN', 'GITHUB_TOKEN'):
            environment.pop(name, None)
        environment.update(GH_PROMPT_DISABLED='1', GH_NO_UPDATE_NOTIFIER='1', GIT_TERMINAL_PROMPT='0')
        p = subprocess.Popen(['gh', 'api', '--hostname', 'github.com', '--method', 'GET', endpoint],
                             stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                             env=environment)
        selector = selectors.DefaultSelector()
        for key, pipe in (('stdout', p.stdout), ('stderr', p.stderr)):
            os.set_blocking(pipe.fileno(), False)
            selector.register(pipe, selectors.EVENT_READ, key)
        while selector.get_map():
            action = 'select'
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                deadline_exceeded = True
                raise TimeoutError('original GitHub API deadline exceeded')
            for event, _ in selector.select(remaining):
                action = 'read-' + event.data
                chunk = os.read(event.fileobj.fileno(), 65536)
                if not chunk:
                    selector.unregister(event.fileobj)
                    continue
                out = outputs[event.data]
                limit = maximum if event.data == 'stdout' else MAX_STDERR
                observed[event.data] += len(chunk)
                available = limit - len(out)
                out.extend(chunk[:available])
                if len(chunk) > available:
                    truncated[event.data] = True
                    raise ValueError('original GitHub API response exceeds bound')
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            deadline_exceeded = True
            raise TimeoutError('original GitHub API deadline exceeded')
        try:
            action = 'wait'
            result = p.wait(timeout=remaining)
        except subprocess.TimeoutExpired:
            deadline_exceeded = True
            raise
        core.need(result == 0, 'original GitHub API request failed')
        core.need(bool(outputs['stdout']), 'empty original GitHub API response')
    except BaseException as error:
        first = error
        first_action = action
    finally:
        def describe(label, error):
            try:
                message = str(error)
            except BaseException:
                message = '<detail unavailable: UNKNOWN>'
            for name in ('GH_TOKEN','GITHUB_TOKEN','GH_ENTERPRISE_TOKEN'):
                token = os.environ.get(name, '')
                if token: message = message.replace(token, '[REDACTED]')
            try:
                number = getattr(error, 'errno', None)
            except BaseException:
                number = None
            return {'action':label,'type':type(error).__name__,
                    'errno':number if type(number) is int else None,'message':message[:512]}
        def close(label, operation):
            nonlocal first, first_action
            try:
                operation()
            except BaseException as error:
                cleanup.append(describe(label, error))
                if first is None: first = error; first_action = label
        if selector is not None: close('selector-close', selector.close)
        if p is not None:
            running = True
            try:
                running = p.poll() is None
            except BaseException as error:
                cleanup.append(describe('poll', error))
                if first is None: first = error; first_action = 'poll'
            if running:
                close('kill', p.kill)
                close('wait-cleanup', lambda: p.wait(timeout=5))
            for label, pipe in (('stdout-close',p.stdout), ('stderr-close',p.stderr)):
                if pipe is not None: close(label, pipe.close)
    # Original public responses, including the *official ZIP bytes*, remain
    # available for independent readback. Never persist an inherited token.
    evidence_retained = False
    try:
        # Environment values can contain surrogate-escaped OS bytes.  If the
        # token cannot be represented, retain no response bytes: redaction is
        # unknown, and any earlier transport error remains the first cause.
        token = os.fsencode(os.environ.get('GH_TOKEN', ''))
        if token and any(token in raw for raw in outputs.values()) and first is None:
            first = ValueError('credential appeared in API response')
            first_action = 'credential-check'
        pins = {}; entries = {}
        for name, raw in outputs.items():
            data = bytes(raw)
            redacted = bool(token and token in data)
            if redacted: data = data.replace(token, b'[REDACTED]')
            entries[name + '.bin'] = data
            pins[name] = {'bytes':len(data), 'sha256':hashlib.sha256(data).hexdigest(), 'redacted':redacted,
                          'observedBytes':observed[name], 'truncated':truncated[name]}
        result = {'version':'YNX-GITHUB-ORIGINAL-READ/v1', 'endpoint':endpoint,
                  'cause':describe(first_action, first) if first is not None else None,
                  'exitCode':p.returncode if p is not None else None,
                  'deadlineExceeded':deadline_exceeded, 'cleanupDebt':cleanup, 'files':pins}
        encoded = (json.dumps(result, sort_keys=True, separators=(',', ':'))+'\n').encode()
        entries['result.json'] = encoded
        core.need(directory_before is not None, 'original API evidence directory identity UNKNOWN')
        retain_evidence(parent, directory, owner, directory_before, entries)
        evidence_retained = True
    except BaseException as error:
        if first is None: first = error; first_action = 'evidence-write'
        else: core.note_original(first, 'private evidence write failed: ', type(error).__name__)
    if first is not None:
        if evidence_retained:
            core.note_original(first, 'original bounded API evidence retained at ', directory)
        else:
            core.note_original(first, 'original bounded API evidence retention UNKNOWN at ', directory)
        raise first
    return bytes(outputs['stdout'])


def producer_identity(jobs, *, run_id, source, attempt, runner_name):
    """Identify this already-running named producer from the complete API inventory."""
    core.reject_boolean_api_integers(jobs)
    core.need(core.integer(run_id) and core.hex40(source) and attempt == 1 and
              isinstance(runner_name, str) and runner_name, 'producer context differs')
    core.need(type(jobs) is dict and type(jobs.get('total_count')) is int and
              type(jobs.get('jobs')) is list and jobs['total_count'] == len(jobs['jobs']),
              'complete producer job inventory required')
    inventory = jobs['jobs']
    core.need(all(core.integer(j.get('id')) and type(j.get('run_id')) is int and j['run_id'] == run_id and
                  type(j.get('run_attempt')) is int and j['run_attempt'] == attempt and j.get('head_sha') == source
                  for j in inventory) and len({j['id'] for j in inventory}) == len(inventory),
              'producer inventory run, attempt, source or IDs differ')
    found = [j for j in jobs['jobs'] if j.get('name') == core.JOB_NAME]
    core.need(len(found) == 1, 'unique producer job required')
    job = found[0]
    core.need(core.integer(job.get('id')) and type(job.get('run_id')) is int and job['run_id'] == run_id and
              type(job.get('run_attempt')) is int and job['run_attempt'] == attempt and
              job.get('head_sha') == source and job.get('status') == 'in_progress' and
              job.get('runner_name') == runner_name, 'current producer job identity differs')
    numbers = []
    for name, status, conclusion in ((core.CHECKOUT, 'completed', 'success'),
                                     (core.BUILD, 'in_progress', None)):
        steps = [s for s in job.get('steps', []) if s.get('name') == name]
        core.need(len(steps) == 1 and steps[0].get('status') == status and
                  steps[0].get('conclusion') == conclusion and core.integer(steps[0].get('number')),
                  'current producer step differs')
        numbers.append(steps[0]['number'])
    core.need(numbers[0] < numbers[1] and len({s.get('number') for s in job['steps']}) == len(job['steps']),
              'producer step order differs')
    return job['id']


def read_official(binding, fetch=fetch_once):
    """Fetch each fixed original once; validate metadata before downloading ZIP."""
    core.need(type(binding) is dict and set(binding) == {'sourceCommit','sourceTree','runId','attempt',
              'producerJobId','artifactId','artifactDigest','goVersion','producerFiles'}, 'needs binding required')
    run_id, artifact_id = binding['runId'], binding['artifactId']
    core.need(core.integer(run_id) and core.integer(artifact_id), 'numeric GitHub identities required')
    run = core.parse(fetch(API + f'runs/{run_id}', MAX_JSON))
    jobs = core.parse(fetch(API + f'runs/{run_id}/jobs?per_page=100', MAX_JSON))
    artifact = core.parse(fetch(API + f'artifacts/{artifact_id}', MAX_JSON))
    core.metadata(run, jobs, artifact, binding)
    archive = fetch(API + f'artifacts/{artifact_id}/zip', core.MAX_ZIP)
    return run, jobs, artifact, archive


def main():
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest='mode', required=True)
    identify = sub.add_parser('identify')
    identify.add_argument('--checkout', required=True)
    verify = sub.add_parser('verify')
    verify.add_argument('--checkout', required=True)
    receive = sub.add_parser('receive')
    binding_parser = sub.add_parser('binding')
    for receiver in (receive, binding_parser):
        receiver.add_argument('--checkout', required=True)
        receiver.add_argument('--producer-job-id', type=int, required=True)
        receiver.add_argument('--artifact-id', type=int, required=True)
        receiver.add_argument('--artifact-digest', required=True)
        receiver.add_argument('--go-version', required=True)
        receiver.add_argument('--producer-files', required=True)
    receive.add_argument('--scratch-parent', required=True)
    receive.add_argument('--verified-output', required=True)
    args = parser.parse_args()
    source = os.environ.get('GITHUB_SHA', '')
    run_id = int(os.environ.get('GITHUB_RUN_ID', '0'))
    attempt = int(os.environ.get('GITHUB_RUN_ATTEMPT', '0'))
    core.need(os.environ.get('GITHUB_EVENT_NAME') == 'push' and
              os.environ.get('GITHUB_REPOSITORY') == core.REPO_NAME and
              os.environ.get('GITHUB_SERVER_URL') == 'https://github.com' and
              os.environ.get('GITHUB_API_URL') == 'https://api.github.com' and
              os.environ.get('GITHUB_REF') == 'refs/heads/' + core.HEAD_BRANCH and
              core.integer(run_id) and core.hex40(source) and attempt == 1,
              'same-run workflow context required')
    checkout = Path(args.checkout).resolve(strict=True)
    tree = verify_checkout(checkout, source)
    outside_checkout(checkout, Path(os.environ.get('YNX_FRESH_CLIENT_PRIVATE_EVIDENCE', '')))
    if args.mode == 'verify':
        result = {'sourceCommit':source, 'sourceTree':tree, 'runId':run_id, 'attempt':attempt}
    elif args.mode == 'identify':
        raw = fetch_once(API + f'runs/{run_id}/jobs?per_page=100', MAX_JSON)
        result = {'producerJobId': producer_identity(core.parse(raw), run_id=run_id,
                  source=source, attempt=attempt, runner_name=os.environ.get('RUNNER_NAME', '')),
                  'sourceCommit': source, 'sourceTree': tree, 'runId': run_id, 'attempt': attempt}
    else:
        digest = args.artifact_digest
        if not digest.startswith('sha256:'):
            digest = 'sha256:' + digest
        core.need(re.fullmatch('sha256:[0-9a-f]{64}', digest) is not None and digest != 'sha256:' + '0'*64,
                  'direct producer artifact digest required')
        binding = {'sourceCommit':source, 'sourceTree':tree, 'runId':run_id, 'attempt':attempt,
                   'producerJobId':args.producer_job_id, 'artifactId':args.artifact_id,
                   'artifactDigest':digest, 'goVersion':args.go_version,
                   'producerFiles':core.parse(args.producer_files)}
        core.validate_producer_files(binding['producerFiles'])
        if args.mode == 'binding':
            result = binding
        else:
            for path in (Path(args.scratch_parent), Path(args.verified_output).parent):
                outside_checkout(checkout, path)
            run, jobs, artifact, archive = read_official(binding)
            checked = core.consume(run, jobs, artifact, binding, archive, args.scratch_parent,
                                   args.verified_output)
            result = {'version':'YNX-SAME-RUN-PERF-CLIENT-RECEIVED/v2',
                      'binding':binding, 'validated':checked,
                      'sourceOnly':True, 'executionAuthorized':False,
                      'authorityGranted':False, 'publicDeployment':False}
    core.need(verify_checkout(checkout, source) == tree, 'source changed during workflow')
    print(json.dumps(result, sort_keys=True))


if __name__ == '__main__':
    main()
