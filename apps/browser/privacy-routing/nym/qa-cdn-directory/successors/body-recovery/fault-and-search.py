"""Consume one live, verified directory capture in the original Nym 1.1.88 QA lifecycle."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import signal
import socket
import errno
import re
import stat
import threading
import time
import types
import uuid


def run(runner, g, r2, case, home, parsed, capture_wall, capture_monotonic, started, baseline, require_live):
    pins = {
        'mac_cdn_fresh_executor': '8a9e3955d5481efbf3a25b6b70b75ad0edb8a109b73007e83b1cd077f639c8f8',
        'qa_directory_capture': '57e5a9e0542654b81faf20fa32f94840ff81186ac28e1b847c86bcd18a8659fc',
        'diagnose_registered_capability_r9_ddg_once': '5ffe9b290c1db1392e1a93f225b38d832aa4f9b88ffb21510d7d8e91b76ac6f4',
        'nym_runtime_stage_observer': '2aa91b26648b5465d11b52184a9e43c9fcbc12d9289049eef4c917b1e999fd7b',
        'nym_ddg_stage_observer': 'e3ba4c31e60046258568213a3ebd626d5d3a27ed42fa18ef2acbf4bd86ecc760',
        'nym_reply_surb_observer': '09013886d67bc8269f164fd31e3af0da8a37c3f9ae8434775859994285a7a7f2',
        'nym_https_ddg_probe': 'cfbec78252dcad4ad27eff00c3a4e2ec9e127563b768ee961268c3e0730ca57a',
        'nym_ddg_content': '2e19e242cbd7ea13576f0880fb6b8bb8fe278823c625909e147e61a03681c486',
        'nym_https_stage_probe': 'a14cf0f3a1e1c5ffda4a0a18053890f93f1cec23535124b2109517bddca0aedc',
    }
    refs = {name: runner.GLUE / (name + '.py') for name in pins}

    def load(name):
        path = refs[name]
        runner.SHA_PINS[path] = pins[name]
        return runner.module(path)

    # Imports of pinned siblings are satisfied from the exact same source bytes.
    for name, digest in pins.items():
        runner.check_pin(refs[name], digest)
    load('qa_directory_capture')
    glue = load('mac_cdn_fresh_executor')
    r9 = load('diagnose_registered_capability_r9_ddg_once')
    r9.TLS_INPUTS = case.parent / 'TLS_TOOL_INPUTS.json'
    r9.TLS_INPUTS_SHA = '9a01dd24a2e6a95b9124f39c50b535436a9b31c68b2303d7c0c098953f49d0a1'
    observe = load('nym_runtime_stage_observer')
    search_observe = load('nym_ddg_stage_observer')
    surbs = load('nym_reply_surb_observer')
    runtime = glue.BUILD.parent / 'artifacts/qa-feature-on/nym-socks5-client'
    runner.check_pin(glue.BUILD, glue.BUILD_SHA)
    producer = json.loads(glue.BUILD.read_text())
    if (producer['firstFailure'] or producer['remainingOwned'] or producer['cleanupFailure']
            or not producer['sourceUnchanged'] or producer['preservedInputsChanged']
            or producer['originalMetadataChanged']):
        raise RuntimeError('original-runtime-provenance')
    runner.check_pin(runtime, glue.RUNTIME_SHA)
    r9.modern_component_metadata(verify_hashes=True)
    require_live()
    observer = surbs.ReplySurbObserver(uuid.uuid4().hex, 63801)
    make = glue.configure(r2, g, types.SimpleNamespace(facts=lambda: runner.capacity(g)), runtime)
    owned_child_type = r2.Child
    observe.install_observed_child(r2, observer)
    exp = make(argparse.Namespace(out=case / 'route', port=63781,
                                  budget_seconds=int(started + 360 - time.monotonic())))
    exp.end = min(exp.end, started + 315)
    exp.home = home
    exp.environment.update(NYM_HOME_DIR=str(home), PYTHONDONTWRITEBYTECODE='1')
    exp.profile = home / '.nym/socks5-clients' / exp.profileID
    monitor = None
    lock = None
    original = Path('@LOCAL_WORK_VOLUME@/YNX-large-work/coordination-v5-20261031/owners/P05/privacy-routing/nym-download-hostname-fixed-20261121.z510hwv1/once-fresh-directory/route')
    for name, digest in {'result.json': '71a8d4762e5fdb1a2c5dcedc78c924e77be1a786e0a917647b761ddca5e806ee', 'init-complete.json': '10cbe45d1b2403c8bf9756ece49b6517fc97f6a676507fa7d20fae673a3cba22', 'init-intent-UNKNOWN.json': 'a1dbabdb9ecd795f8002e9201e4be5691b89d445c6ac6266c2104761c16f1f21', 'init-policy.json': '7284e7996fd1a409e39eccfb2c87388abe7b42d83f46e183f571f7179465c29d'}.items():
        runner.check_pin(original / name, digest)
    previous_result = json.loads((original / 'result.json').read_text())
    latest_path = Path('@LOCAL_WORK_VOLUME@/YNX-large-work/coordination-v5-20261031/owners/P05/privacy-routing/nym-same-profile-search-20261121.a_l6q82h/once-fresh-directory/route/result.json')
    runner.check_pin(latest_path, 'dc33a01bb7d2ff567c6d98674f5e9c79ff27827d44dbbff9cd273a589e04b9bd')
    latest = json.loads(latest_path.read_text())
    if latest['remainingOwned'] or latest['cleanupFailures'] or any(
            not c['reaped'] or not c['cleanupConfirmed'] or not c['stdoutEOF'] or not c['stderrEOF']
            or c['actualFDClosed'] != [True, True] for c in latest['actualChildren']):
        raise r2.Failed('latest-original-profile-ownership-incomplete')
    completed = json.loads((original / 'init-complete.json').read_text())
    intent = json.loads((original / 'init-intent-UNKNOWN.json').read_text())
    if (previous_result['firstFailure'] is not None or previous_result['remainingOwned']
            or previous_result['cleanupFailures'] or completed['actualChildExit'] != 0
            or completed['originalChildReaped'] is not True or completed['bothEOF'] is not True
            or intent['state'] != 'UNKNOWN' or intent['profileID'] != completed['profileID']
            or any(child['exit'] != 0 or child['reaped'] is not True or child['cleanupConfirmed'] is not True
                   or child['stdoutEOF'] is not True or child['stderrEOF'] is not True
                   or child['actualFDClosed'] != [True, True] for child in previous_result['actualChildren'])):
        raise r2.Failed('completed-original-route-not-reconciled')
    exp.home = original.parent / 'nym-home'
    exp.profileID = glue.fresh_profile_id(completed['profileID'])
    exp.profile = exp.home / '.nym/socks5-clients' / exp.profileID
    exp.environment['NYM_HOME_DIR'] = str(exp.home)
    exp.publicAddressSHA256 = completed['publicClientAddressSHA256']
    metadata = r2.profile_metadata(exp.profile)
    if metadata != completed['metadata']:
        raise r2.Failed('completed-original-profile-metadata-changed')
    r2.verify_config_scope(exp.profile, exp.profileID)
    section = ''; providers = []
    for line in (exp.profile / 'config/config.toml').read_text().splitlines():
        line = line.strip()
        if line.startswith('['): section = line
        if section == '[core.socks5]' and line.startswith('provider_mix_address'):
            match = re.fullmatch(r"provider_mix_address\s*=\s*([\"'])([1-9A-HJ-NP-Za-km-z. @]+)\1", line)
            if not match or not r2.RECIPIENT.fullmatch(match[2]):
                raise r2.Failed('original-provider-config-shape')
            providers.append(match[2])
    if len(providers) != 1:
        raise r2.Failed('original-provider-config-count')
    initial_policy = json.loads((original / 'init-policy.json').read_text())
    previous_pair = dict(entryIdentity=initial_policy['entryIdentity'], requester=providers[0])
    cleanup_failures = []
    search_result = None
    conventional_https = None
    fault_result = None
    held = None
    before = baseline
    original_sample = exp.sample_resources
    old_check = exp.check

    def sample():
        original_sample()
        if r2.network_fingerprint()['fingerprintSHA256'] != before['fingerprintSHA256']:
            raise r2.Failed('security-network-fingerprint-changed')
        if metadata is not None and r2.profile_metadata(exp.profile) != metadata:
            raise r2.Failed('fresh-profile-metadata-changed')

    def check():
        old_check()
        if hasattr(exp, 'requester_failure'):
            failure = exp.requester_failure
            raise r2.Failed(failure['fixedReason'] + ':' + failure['classification'])

    def request_stop(*_):
        exp.stopRequested = True

    exp.sample_resources = sample
    exp.check = check
    signal.signal(signal.SIGINT, request_stop)
    signal.signal(signal.SIGTERM, request_stop)
    try:
        require_live()
        exp.check()
        exp.stage = 'verified-directory-selection'
        exp.parsed[id(parsed.value)] = parsed
        exp.capture_deadlines[id(parsed.value)] = (capture_wall, capture_monotonic)
        digests = [hashlib.sha256(json.dumps(parsed.value[key], separators=(',', ':'), ensure_ascii=False).encode()).hexdigest()
                   for key in ('basic', 'described', 'epoch')]
        exp.selection = selection = exp.select(parsed.value, digests, previous_pair)
        for port in (63781, 63801, 63802):
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as reservation:
                reservation.bind(('127.0.0.1', port))
        if exp.end - time.monotonic() < 150:
            raise r2.Failed('insufficient-remaining-init-and-route-budget')
        sample()
        lock = os.open(exp.profile / '.ynx-run.lock', os.O_RDWR | os.O_NONBLOCK | os.O_NOFOLLOW | os.O_CLOEXEC)
        st = os.fstat(lock)
        if not stat.S_ISREG(st.st_mode) or st.st_uid != os.getuid() or st.st_nlink != 1 or stat.S_IMODE(st.st_mode) != 0o600:
            raise r2.Failed('original-profile-lock-unsafe')
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        monitor = threading.Thread(target=exp.monitor, daemon=True)
        monitor.start()
        exp.stage = 'gateway-readback'
        rows = json.loads(exp.run('list-gateways', exp.policy('gateway', selection) + [
            'list-gateways', '--id', exp.profileID, '--output', 'json'], limit=1048576, seconds=30))
        active = [row for row in rows if row.get('active') is True]
        endpoint = selection['endpoints'][-1]
        if (len(active) != 1 or active[0].get('fallback_endpoint', 'missing') is not None
                or bytes(active[0].get('identity', [])) != r2.identity_bytes(selection['entryIdentity'])
                or str(active[0].get('endpoint', '')).rstrip('/') != 'wss://' + endpoint['host'] + ':' + str(endpoint['port'])):
            raise r2.Failed('fresh-gateway-official-readback')
        exp.event('gateway-confirmed', {'active': 1, 'fallback': False})
        exp.environment['RUST_LOG'] = surbs.RUST_LOG
        backend = exp.bootstrap('run-fresh')
        if (observer.provider_sha256 != hashlib.sha256(selection['requester'].encode()).hexdigest()
                or observer.counts.get('listener_protocols', 0) != 1):
            raise r2.Failed('runtime-observer-provider-or-protocol-binding-unobserved')

        exp.stage = 'retained-SOCKS-before-owned-stop'
        held = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        held.settimeout(3)
        held.connect(('127.0.0.1', 63781))
        held.sendall(b'\x05\x01\x00')
        greeting = bytearray()
        while len(greeting) < 2:
            part = held.recv(2-len(greeting))
            if not part: raise r2.Failed('pre-fault-SOCKS-EOF')
            greeting.extend(part)
        if greeting != b'\x05\x00': raise r2.Failed('pre-fault-SOCKS-method')
        first_pid = backend.pid
        first_policy = json.loads((exp.out / 'run-fresh-policy.json').read_text())
        exp.stage = 'controlled-original-runtime-stop'
        if exp.stop_child(backend) != 0 or backend.forced or not backend.cleanup_confirmed:
            raise r2.Failed('fault-stop-not-original-graceful-reap')
        if held.recv(1) != b'': raise r2.Failed('retained-SOCKS-not-closed-on-stop')
        held.close(); held = None
        exp.stage = 'post-stop-fixed-client-fails-closed'
        probe = Path('@LOCAL_HOME@/Desktop/YNX Final Worktrees/52-browser-p0/apps/browser/privacy-routing/nym/qa-glue/nym_https_head_probe.py')
        runner.check_pin(probe, '091e7ee5eb52af33cd8fba54871b6e72fb5caaf90bc3b37c3fe527870d087dac')
        reservation = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            reservation.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            reservation.bind(('127.0.0.1', 63781))
            # Hold the original port without a listener so another owner cannot
            # supply the failed probe with a replacement route during this check.
            with socket.socket() as refusal:
                refusal.settimeout(1)
                if refusal.connect_ex(('127.0.0.1',63781)) != errno.ECONNREFUSED:
                    raise r2.Failed('stopped-proxy-not-connection-refused')
            with socket.socket() as source_port_check:
                source_port_check.bind(('127.0.0.1',63801))
            blocked_output = exp.out / 'post-stop-HEAD-probe'
            try:
                exp.run('post-stop-HEAD', [r9.MODERN_PROBE, str(probe), '--port','63781','--local-port','63801',
                    '--expires-at',str(int(time.time())+20),'--output',str(blocked_output)],limit=65536,seconds=10)
            except r2.Failed:
                blocked_child = [c for c in exp.children if c.label == 'post-stop-HEAD']
                if len(blocked_child) != 1 or blocked_child[0].process.returncode != 1 or not blocked_child[0].cleanup_confirmed:
                    raise
            else:
                raise r2.Failed('post-stop-fixed-client-unexpected-success')
            blocked = json.loads((blocked_output / 'result.json').read_text())
            if (blocked['result'] is not None or blocked['firstFailure']['fixedReason'] != 'LOCAL_PROXY_CONNECT_FAILED'
                    or [e['event'] for e in blocked['events']] != ['local_proxy_tcp']):
                raise r2.Failed('post-stop-failure-was-not-before-target')
        finally:
            reservation.close()
        require_live(); sample(); exp.check()
        if time.time() >= capture_wall or time.monotonic_ns() >= capture_monotonic:
            raise r2.Failed('same-directory-capture-expired-before-explicit-reconnect')
        # Every stream from the stopped generation was joined before a new
        # observer and a new reviewed runtime policy are constructed.
        observer = surbs.ReplySurbObserver(uuid.uuid4().hex,63801)
        r2.Child = owned_child_type
        observe.install_observed_child(r2,observer)
        exp.stage = 'parent-authorized-explicit-reconnect'
        backend = exp.bootstrap('run-explicit-reconnect')
        if (observer.provider_sha256 != hashlib.sha256(selection['requester'].encode()).hexdigest()
                or observer.counts.get('listener_protocols',0) != 1):
            raise r2.Failed('reconnect-provider-or-protocol-not-bound')
        second_policy = json.loads((exp.out/'run-explicit-reconnect-policy.json').read_text())
        if first_policy['runID'] == second_policy['runID']:
            raise r2.Failed('reconnect-reused-policy-run-id')
        fault_result = dict(originalRuntimePID=first_pid, originalRuntimeReaped=True, retainedSOCKSEOF=True,
                            stoppedPortConnectionRefused=True, fixedClientBlockedBeforeTarget=True,
                            explicitReconnectRuntimePID=backend.pid, independentPolicyRunID=True,
                            samePairPreserved=True, scriptedExplicitQAAction=True, actualWebKit='NOT_RUN')
        r2.write_new(exp.out/'fault-reconnect-observation.json',fault_result)
        exp.stage = 'reconnected-one-fixed-HEAD'
        if min(exp.end-time.monotonic(),exp.runtime_expiry-time.time()) < 70:
            raise r2.Failed('insufficient-recovery-HEAD-budget')
        r9.modern_component_metadata(verify_hashes=True)
        output = exp.out/'reconnected-HEAD-probe'
        try:
            exp.run('reconnected-HEAD',[r9.MODERN_PROBE,str(probe),'--port','63781','--local-port','63801',
                '--expires-at',str(min(exp.runtime_expiry,int(time.time())+100)),'--output',str(output)],limit=65536,seconds=85)
        finally:
            path=output/'result.json'
            if path.is_file() and not path.is_symlink() and path.stat().st_size <= 65536:
                conventional_https=json.loads(path.read_text())
        if (not conventional_https or conventional_https['firstFailure'] is not None
                or conventional_https['result']['tlsHandshakeVerified'] is not True
                or conventional_https['result']['httpStatus'] != 200
                or conventional_https['result']['responseBodyRead'] is not False):
            raise r2.Failed('explicit-reconnect-HEAD-not-verified')
        # The verified RFC HEAD and its original socket are complete. A
        # distinct fixed local source port avoids TCP TIME_WAIT; same existing
        # proxy runtime, identity, pair, CA and canonical DDG protocol remain.
        search_probe=runner.GLUE/'nym_https_ddg_followup_probe.py'
        runner.check_pin(search_probe,'afe13eb21db213d8aba32ae56b4898f0e3b7d024af1226e84f5f13aaa44288f3')
        remaining=min(exp.end-time.monotonic(),exp.runtime_expiry-time.time())
        if remaining>=90:
            exp.stage='DDG-fixed-public-once-after-verified-recovery'
            r9.modern_component_metadata(verify_hashes=True)
            search_output=exp.out/'DDG-after-recovery-probe'
            try:
                exp.run('DDG-after-recovery',[r9.MODERN_PROBE,str(search_probe),'--port','63781','--local-port','63802',
                    '--expires-at',str(min(exp.runtime_expiry,int(time.time())+100)),'--output',str(search_output)],limit=65536,seconds=85)
            finally:
                search_receipt=search_output/'result.json'
                if search_receipt.is_file() and not search_receipt.is_symlink() and search_receipt.stat().st_size<=65536:
                    search_result=json.loads(search_receipt.read_text())
            if search_result is None:
                raise r2.Failed('DDG-fixed-request-missing-owned-result')
        else:
            search_result={'status':'NOT_RUN','fixedReason':'insufficient-current-route-and-whole-budget','runtimeNotRenewed':True}
        exp.stage = 'owned-runtime-stop'
        if exp.stop_child(backend) != 0 or backend.forced:
            raise r2.Failed('fresh-stop-not-graceful')
        sample()
    except BaseException as error:
        exp.first = exp.resourceFailure or dict(stage=exp.stage, type=type(error).__name__,
                                                message=r2.redact(str(error)), **r2.stamp())
    finally:
        if held is not None: held.close()
        for child in reversed(exp.children):
            if child.stopped is None:
                try:
                    exp.stop_child(child)
                except BaseException as error:
                    cleanup_failures.append({'originalPID': child.pid, 'type': type(error).__name__})
        exp.monitorDone.set()
        if monitor is not None:
            monitor.join(timeout=5)
        if lock is not None:
            fcntl.flock(lock, fcntl.LOCK_UN)
            os.close(lock)
        try:
            after = r2.network_fingerprint()
        except Exception:
            after = None
        network_stable = after is not None and after['fingerprintSHA256'] == before['fingerprintSHA256']
        if exp.first is None and (not network_stable or cleanup_failures or (monitor is not None and monitor.is_alive())):
            exp.first = {'stage': 'final-cleanup', 'message': 'network-or-owned-cleanup-unconfirmed'}
        result = dict(schema='P05_NYM_QA_FRESH_FULL_ROUTE_V1', firstFailure=exp.first, cleanupFailures=cleanup_failures,
                      directoryFetches=1, actualChildren=[child.receipt() for child in exp.children],
                      remainingOwned=[child.pid for child in exp.children if child.process.poll() is None],
                      runtimeSHA256=glue.RUNTIME_SHA, directoryPayloadSHA256=parsed.payload_sha256,
                      completedInit=(exp.out / 'init-complete.json').exists(), privateKeyContentsReadOrHashed=False,
                      priorUserProfileReadOrCopied=False, sameCompletedSyntheticProfileReused=True, samePairPreserved=True, newInitCount=0, faultRecovery=fault_result, conventionalHTTPS=conventional_https, DDG=search_result, networkStable=network_stable,
                      normalOrReleaseAuthority=False, durationSeconds=time.monotonic() - started)
        r2.write_new(exp.out / 'result.json', result)
        exp.log.close()
        print(json.dumps({'result': str(exp.out / 'result.json'), 'firstFailure': exp.first,
                          'DDG': search_result, 'remainingOwned': result['remainingOwned']}), flush=True)
    return int(bool(exp.first or cleanup_failures or result['remainingOwned']))
