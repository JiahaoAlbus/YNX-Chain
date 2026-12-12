#!/usr/bin/python3
"""Once-only isolated backend acceptance for the non-QA bfcf normal successor.

This is a DATA/lifecycle adapter, never Browser/Root/NE admission. The original
validator directory and same binary's official init/list/run commands are used.
No CDN command, candidate sideband, existing profile, or production pin override.
"""
import argparse
import datetime as dt
import fcntl
import hashlib
import importlib.util
import ipaddress
import json
import math
import os
from pathlib import Path
import re
import signal
import socket
import sys
import threading
import time
import types
import uuid
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
NYM = HERE.parent
PR = Path('@LOCAL_WORK_VOLUME@/YNX-large-work/coordination-v5-20261031/owners/P05/privacy-routing')
COMPLETED_CASE = PR/'nym-body-recovery-20261121/bfcf-normal-health-live-20261121T142925Z-41aa7b/route'
COMPLETED_PINS = {
 'result.json':'9b4ed0270f293213fdc9e850dcf0c8d3f4c982f738d5050028254875daf78c45',
 'init-complete.json':'f18440e0543681bd0e214c9fe75810cbc1249ec96441ba528ae42275504c993a',
 'preselected-route-DATA.json':'3bd29d7f4d6bddea9af96f8648f209e0bd7458cc18c22ad68cf4656f081024e1',
 'init-policy.json':'77a9c0b4a254c6d908517587108913b383296cdd7deecfa5482f42d4a5ffb6c1',
}
WORK = PR/'nym-directory-body-idle-20261113/normal-directory-successor-offline-release-20261114'
BINARY = WORK/'build-phased-v2/artifact/nym-socks5-client'
BINARY_SHA = 'bfcf8838bf48e452917d543554c5366c750c10ccd4bd2619b5d038a10bf0a928'
VERIFY = WORK/'verify-phased-v2-original-artifact/receipt.json'
VERIFY_SHA = 'e0bfc2537a8a33e0941c9c121d426e8e2a3b8567156ac18ab93fed50aba65646'
MANIFEST = PR/'nym-directory-body-idle-20261113/normal-directory-progress-from-9cf032-20261114/source-manifest.json'
MANIFEST_SHA = '2ac15c8759b7935721a9901d969bbcc04520ba7d83d088a55c15d2a16c8145ac'
TARGET = 'https://www.rfc-editor.org/rfc/rfc1928.txt'
DDG_TARGET = 'https://html.duckduckgo.com/html/?q=YNX%20browser'
BODY_SHA = 'ddc2916419a52bedae0fc7d0c051ea513e88c2b930dda27128982fb0c1d6fe2a'
PRIOR_GATEWAY_POLICY = Path('@LOCAL_WORK_VOLUME@/YNX-large-work/coordination-v5-20261031/owners/P05/privacy-routing/nym-body-recovery-20261121/bfcf-normal-live-20261121T141100Z-1bda3f/route/init-policy.json')
PRIOR_GATEWAY_POLICY_SHA = '39b3b4a8b6b31c41f04d7ba0fbe52b687fdc4cc31ba0d2ca0b910f98473c7dcf'
GATEWAY_HEALTH_SHA = 'ef4aae147cd155e1cf90f96aa2134b7add33deef5d64c966deec61c52901d668'
DDG_TLS_INPUTS = PR.parent/'r2-20261107/security/nym-ca180-volume-rebind-20261206.22o9nt38/BFCF_QA_TLS_INPUTS_CA180_DEVICE_REBOUND_20261206.json'
DDG_TLS_INPUTS_SHA = '1bce74ca34d81665ba9de6cc42a48c3f2519374048df6e5d901cbfb73bfe6646'
RFC_STAGE_WRAPPER_SHA = 'bb8a9f80f0771198023c5a93f7ba7eeb0daf8149c9fdf075cbbc86b70b8bf3d9'
METRICS = ('{"response_code":"%{response_code}","ssl_verify_result":%{ssl_verify_result},'
           '"proxy_used":%{proxy_used},"remote_ip":"%{remote_ip}","time_total":%{time_total}}')
GIB = 1024**3
DEPENDENCIES = {
 'normal_capture': (HERE/'normal_directory_capture.py', '32f96da1b7f3741c4139584966b018ec74cc540bd9b73307a6bda8b62332e84e'),
 'qa_directory_capture': (NYM/'qa-glue/qa_directory_capture.py', '57e5a9e0542654b81faf20fa32f94840ff81186ac28e1b847c86bcd18a8659fc'),
 'owned_lifecycle': (NYM/'qa-glue/mac_cdn_exit_census_executor.py', '8a2160a545b8a4924d617a461d986e29412192bb2a3751d550d0dfbc0731bdd1'),
 'stage_observer': (NYM/'qa-glue/nym_runtime_stage_observer.py', '2aa91b26648b5465d11b52184a9e43c9fcbc12d9289049eef4c917b1e999fd7b'),
 'normal_r2': (PR.parent/'r2-20261107/nym/r2_executor.py', '330470c332d4cea28d7593c6fb787262b76342196f42c4d0e1db3ad734b0af67'),
 'ddg_tool': (NYM/'qa-glue/modern_tls_ca180_rebound_inputs.py', '6b3c820be52066abaa62fda40d0581d69ecfa3194540710fbf6f092db9db1041'),
 'normal_guard': (PR/'nym-qa-cdn-fullfeature-20261108/run_fullfeature_v4.py', 'b66d0f7e39649885d38281ad44edec5720e2105dff87f052309779653414cb05'),
 'short_exit_census': (NYM/'qa-glue/short_exit_census.py', '7ca98bcf4519efe66a5339a1abd5216bc4c865cd861be0837819813d3fc091ba'),
}


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def pinned(path, expected, limit=32*1024**2):
    require(path.resolve(strict=True) == path, 'input-symlink')
    fd = os.open(path, os.O_RDONLY|os.O_NONBLOCK|os.O_NOFOLLOW|os.O_CLOEXEC)
    try:
        import stat
        before = os.fstat(fd)
        require(stat.S_ISREG(before.st_mode) and before.st_uid == os.getuid()
                and before.st_nlink == 1 and 0 < before.st_size <= limit, 'input-file-boundary')
        data = bytearray()
        while len(data) <= limit:
            block = os.read(fd, min(1024**2, limit+1-len(data)))
            if not block:
                break
            data.extend(block)
        identity = lambda s: (s.st_dev,s.st_ino,s.st_size,s.st_mode,s.st_uid,s.st_nlink,s.st_mtime_ns,s.st_ctime_ns)
        require(identity(before) == identity(os.fstat(fd)) == identity(path.lstat())
                and len(data) == before.st_size and hashlib.sha256(data).hexdigest() == expected,
                'input-hash-or-identity-drift')
        return bytes(data)
    finally:
        os.close(fd)


def load_dependencies():
    result = {}
    for name, (path, digest) in DEPENDENCIES.items():
        pinned(path, digest, 1024**2)
        spec = importlib.util.spec_from_file_location(name, path)
        module = importlib.util.module_from_spec(spec)
        sys.modules[name] = module
        spec.loader.exec_module(module)
        result[name] = module
        if name == 'ddg_tool':
            # A new run binds the current mount identity after all seven original
            # executable/library/CA hashes and default verification were re-proven.
            # The old manifest and old frozen consumer are never rewritten.
            pinned(DDG_TLS_INPUTS,DDG_TLS_INPUTS_SHA,65536)
            module.TLS_INPUTS, module.TLS_INPUTS_SHA = DDG_TLS_INPUTS, DDG_TLS_INPUTS_SHA
        if name == 'owned_lifecycle':
            sys.modules['mac_cdn_fresh_executor'] = module
    return result


def verify_candidate():
    pinned(BINARY, BINARY_SHA)
    manifest = json.loads(pinned(MANIFEST, MANIFEST_SHA))
    verified = json.loads(pinned(VERIFY, VERIFY_SHA))
    result = verified['result']
    cargo = result['originalCargo']
    require(verified['firstFailure'] is None and verified['remainingOwned'] == []
            and result['newCargoInvocation'] is False and cargo['exit'] == 0 and cargo['reaped'] is True
            and cargo['terminalOutcome'] == 'ORIGINAL_POPEN_WAIT'
            and cargo['argv'][1:] == ['build','--offline','--release','--locked','-p','nym-socks5-client','--jobs','1']
            and result['artifact']['sha256'] == BINARY_SHA and result['sourceManifestSHA256'] == MANIFEST_SHA,
            'normal-candidate-build-binding')
    for name in ('clients/socks5/src/commands/reviewed.rs',
                 'clients/socks5/src/commands/directory_diagnostics.rs',
                 'common/http-api-client/src/reviewed_network.rs'):
        pinned(WORK/'source'/name, manifest[name]['sha256'], 1024**2)


def capacity(guard):
    return dict(homeFreeBytes=guard.free(guard.HOME_VOLUME_PATH), WDFreeBytes=guard.free(PR),
                memoryFreePercent=guard.memory())


def require_start(facts):
    require(facts['homeFreeBytes'] >= 2415919104 and facts['WDFreeBytes'] >= 16*GIB
            and facts['memoryFreePercent'] >= 35, 'fresh-resource-floor')


def choose(value, summary, decode_key, *, entry_port=None, entry_identity=None, requester_address=None):
    """Keep complete DATA; narrow candidates before rank; never reselect a started pair."""
    nodes, descriptions = value['basic']['nodes']['data'], value['described']['data']
    def index(rows, identity):
        ids, keys = {}, {}
        for row in rows:
            nid, key = row['node_id'], identity(row)
            require(type(nid) is int and 0 <= nid <= 0xffffffff and nid not in ids
                    and type(key) is str and 32 <= len(key) <= 44 and key not in keys and len(decode_key(key)) == 32,
                    'directory-duplicate-or-invalid-identity')
            ids[nid], keys[key] = row, nid
        return ids, keys
    basic, _ = index(nodes, lambda n:n['ed25519_identity_pubkey'])
    detail, reverse = index(descriptions, lambda n:n['description']['host_information']['keys']['ed25519'])
    entries, exits = [], []
    hostname = re.compile(r'(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z][A-Za-z0-9-]*')
    for nid, node in basic.items():
        key, ips = node['ed25519_identity_pubkey'], node['ip_addresses']
        require(isinstance(ips, list) and ips and len(set(ips)) == len(ips), 'directory-empty-or-duplicate-IP')
        addresses = [ipaddress.ip_address(ip) for ip in ips]
        require(len(set(addresses)) == len(addresses),'directory-duplicate-normalized-IP')
        require(key not in reverse or reverse[key] == nid, 'directory-cross-key-ID-conflict')
        if nid not in detail:
            continue
        desc = detail[nid]['description']; host = desc['host_information']
        require(host['keys']['ed25519'] == key and set(ips) == set(host['ip_address']),
                'directory-known-identity-or-IP-conflict')
        require(type(node['performance']) in (str,int,float)
                and len(str(node['performance'])) <= 64,'directory-performance-type')
        score = float(node['performance'])
        if not math.isfinite(score) or not 0 <= score <= 1:
            continue
        roles = node['supported_roles']
        # Official fresh config defaults ignore epoch rewarded roles=true. This
        # tests capabilities; pool membership is not evidence that a node is live.
        if roles.get('entry') is True:
            info, ws = node.get('entry'), desc.get('mixnet_websockets', {})
            if info is not None:
                domain, port = info.get('hostname'), info.get('wss_port')
                if (type(domain) is str and len(domain) <= 253 and hostname.fullmatch(domain)
                    and domain == domain.lower() and len(addresses)<=8
                    and domain == host.get('hostname') and type(port) is int and 0 < port <= 65535
                    and type(ws.get('wss_port')) is int and ws['wss_port'] == port and all(ip.is_global for ip in addresses)):
                    if (entry_port is None or port==entry_port) and (entry_identity is None or key==entry_identity):
                        entries.append((-score, nid, node))
        if roles.get('exit_nr') is True:
            requester = desc.get('network_requester')
            if not isinstance(requester, dict) or requester.get('uses_exit_policy') is not True:
                continue
            address = requester.get('address')
            if not isinstance(address, str) or not re.fullmatch(r'[1-9A-HJ-NP-Za-km-z]{32,44}\.[1-9A-HJ-NP-Za-km-z]{32,44}@[1-9A-HJ-NP-Za-km-z]{32,44}', address):
                continue
            parts = re.split(r'[.@]', address)
            try:
                valid = all(len(decode_key(part)) == 32 for part in parts)
            except Exception:
                valid = False
            if valid and parts[2] == key and all(ip.is_global for ip in addresses) and (requester_address is None or address==requester_address):
                exits.append((-score, nid, node, address))
    require(entries and exits, 'no-current-compatible-capability-pair')
    entry = min(entries, key=lambda x:x[:2])[2]; exit_row = min(exits, key=lambda x:x[:2])
    digests = [hashlib.sha256(json.dumps(value[k], separators=(',', ':'), ensure_ascii=False).encode()).hexdigest()
               for k in ('basic','described','epoch')]
    return dict(epoch=summary.epoch, expiresAt=int(summary.epoch_end_utc.timestamp())-60,
                entryID=entry['node_id'], entryIdentity=entry['ed25519_identity_pubkey'],
                requesterID=exit_row[1], requester=exit_row[3], digests=digests,
                gateway=dict(purpose='gatewayWSS', scheme='wss', host=entry['entry']['hostname'],
                             port=entry['entry']['wss_port'], addresses=entry['ip_addresses']))


def capture_directory(exp,capture):
    # Original pre-launch clock anchors survive body reads and wall-time changes.
    before_wall, before_mono = time.time(), time.monotonic_ns()
    deadline = before_mono+95_000_000_000
    payload = exp.run('directory-normal',exp.policy('directory-normal')+['ynx-reviewed-directory'],
                      limit=16_777_217,seconds=95)
    child = exp.children[-1]
    summary = capture.summarize_terminal(payload,process=dict(terminalOutcome='ORIGINAL_POPEN_WAIT',
        reaped=child.cleanup_confirmed,exit=child.process.returncode,pid=child.pid,pgid=child.pgid),
        stdout_eof=child.eof[0],stderr_eof=child.eof[1],fds_closed=all(child.closed),supervisor_live=True,
        observed_utc=dt.datetime.now(dt.timezone.utc),
        expires_utc=dt.datetime.fromtimestamp(exp.policy_expiries['directory-normal'],dt.timezone.utc),
        now_monotonic_ns=time.monotonic_ns(),deadline_monotonic_ns=deadline)
    value = json.loads(payload,object_pairs_hook=capture.unique_object,parse_constant=capture.reject_constant)
    epoch_deadline = before_mono+max(0,int((summary.epoch_end_utc.timestamp()-60-before_wall)*1e9))
    return value,summary,epoch_deadline,deadline


def parse_curl_metrics(raw):
    def unique(pairs):
        out={}
        for key,value in pairs:
            require(key not in out,'HTTPS-metrics-duplicate-key');out[key]=value
        return out
    value=json.loads(raw,object_pairs_hook=unique)
    require(type(value) is dict and set(value)=={'response_code','ssl_verify_result','proxy_used','remote_ip','time_total'}
        and type(value['response_code']) is str and re.fullmatch(r'[0-9]{3}',value['response_code']) is not None,
        'HTTPS-metrics-malformed')
    value['response_code']=int(value['response_code'])
    require(value['response_code']==0 or 100<=value['response_code']<=599,'HTTPS-status-out-of-range')
    require(all(type(value[k]) is int for k in ('ssl_verify_result','proxy_used'))
        and value['proxy_used'] in (0,1) and type(value['remote_ip']) is str
        and type(value['time_total']) in (int,float) and math.isfinite(value['time_total']),
        'HTTPS-metrics-malformed')
    return value


def matches_listener_fields(lines,pid,port):
    # macOS lsof -Fpn includes an implicit numeric descriptor field.
    return (isinstance(lines,list) and len(lines)==3 and lines[0]=='p'+str(pid)
            and re.fullmatch(r'f[0-9]{1,10}',lines[1]) is not None
            and lines[2]=='n127.0.0.1:'+str(port))


def completed_profile(r2,glue):
    saved={name:json.loads(pinned(COMPLETED_CASE/name,digest,1024**2)) for name,digest in COMPLETED_PINS.items()}
    result,init=saved['result.json'],saved['init-complete.json']
    require(result['completedInit'] is True and result['firstFailure']['reason']=='original-runtime-listener-binding'
            and result['remainingOwned']==[] and result['cleanupFailures']==[]
            and init['actualChildExit']==0 and init['originalChildReaped'] is True and init['bothEOF'] is True,
            'completed-case-not-proven')
    require(all(c['reaped'] is True and c['exit']==0 and c['stdoutEOF'] is True and c['stderrEOF'] is True
                and all(c['actualFDClosed']) and c['cleanupConfirmed'] is True and not c['forcedKill']
                for c in result['children']), 'completed-case-owned-cleanup')
    profile_id=glue.fresh_profile_id(init['profileID'])
    home=COMPLETED_CASE/'home';profile=home/'.nym/socks5-clients'/profile_id
    require(profile.resolve(strict=True)==profile,'completed-profile-symlink')
    require(r2.profile_metadata(profile)==init['metadata'],'completed-profile-metadata-changed')
    r2.verify_config_scope(profile,profile_id)
    runtime=[c for c in result['children'] if c['label']=='runtime'];require(len(runtime)==1,'completed-runtime-evidence')
    hashes={event['publicAddressSHA256'] for event in runtime[0]['events'] if event.get('event')=='client-address-bound' and event.get('gatewayMatches') is True}
    require(len(hashes)==1,'completed-public-address-binding')
    policy=saved['init-policy.json'];endpoints=[x for x in policy['endpoints'] if x['purpose']=='gatewayWSS']
    require(len(endpoints)==1,'completed-gateway-binding')
    return dict(profileID=profile_id,home=home,profile=profile,metadata=init['metadata'],
        entryIdentity=policy['entryIdentity'],gateway=endpoints[0],
        requester=saved['preselected-route-DATA.json']['selection']['requester'],publicAddressSHA256=next(iter(hashes)))


def matches_gateway_endpoint(value,hostname,port):
    if (type(value) is not str or not 0<len(value)<=1024 or '?' in value or '#' in value
        or any(ord(char)<=32 or ord(char)==127 for char in value)):
        return False
    try:
        parsed=urlsplit(value)
        effective=443 if parsed.port is None else parsed.port
        return (parsed.scheme=='wss' and parsed.hostname==hostname and effective==port
                and parsed.username is None and parsed.password is None
                and parsed.path in ('','/') and not parsed.query and not parsed.fragment)
    except ValueError:
        return False


def read_body(path):
    import stat
    fd = os.open(path,os.O_RDONLY|os.O_NONBLOCK|os.O_NOFOLLOW|os.O_CLOEXEC)
    try:
        before = os.fstat(fd)
        require(stat.S_ISREG(before.st_mode) and before.st_uid == os.getuid()
                and before.st_nlink == 1 and before.st_size <= 65536, 'HTTPS-owned-body-boundary')
        data = os.read(fd,65537)
        after = os.fstat(fd)
        require(len(data) == before.st_size and (before.st_ino,before.st_mtime_ns,before.st_size)
                == (after.st_ino,after.st_mtime_ns,after.st_size), 'HTTPS-owned-body-drift')
        return data
    finally:
        os.close(fd)


def checked_scope(path, expected):
    raw = pinned(path, expected, 8192)
    def unique(pairs):
        out = {}
        for key, value in pairs:
            require(key not in out, 'scope-duplicate-key'); out[key] = value
        return out
    scope = json.loads(raw, object_pairs_hook=unique)
    require(set(scope) == {'schema','runnerSHA256','binarySHA256','verifyReceiptSHA256','sourceManifestSHA256',
                           'notBefore','latestStart','out','target','ddgTarget','budgetSeconds','cleanupReserveSeconds','gatewayPolicy','profileAction','rfcClient'}
            and scope['schema'] == 'P05_NYM_NORMAL_BFCF_FRESH_ROUTE_SCOPE_V4'
            and scope['runnerSHA256'] == hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
            and scope['binarySHA256'] == BINARY_SHA and scope['verifyReceiptSHA256'] == VERIFY_SHA
            and scope['sourceManifestSHA256'] == MANIFEST_SHA and scope['target'] == TARGET
            and scope['ddgTarget'] == DDG_TARGET and scope['gatewayPolicy']=='same9001-control-then-one-native443'
            and scope['profileAction'] in ('fresh','run-only-completed') and scope['rfcClient'] in ('curl','modern-stage')
            and type(scope['budgetSeconds']) is int and scope['budgetSeconds'] == 360
            and type(scope['cleanupReserveSeconds']) is int and scope['cleanupReserveSeconds'] == 45,
            'scope-fixed-contract')
    require(type(scope['notBefore']) is int and type(scope['latestStart']) is int
            and 0 < scope['latestStart']-scope['notBefore'] <= 900
            and scope['notBefore'] <= time.time() < scope['latestStart'], 'scope-start-window')
    out = Path(scope['out'])
    require(out.is_absolute() and out.parent.resolve(strict=True) == out.parent
            and str(out).startswith(str(PR)+'/') and not out.exists(), 'fresh-external-output-required')
    return scope


def execute(scope, deps):
    r2, guard, glue, capture = (deps[k] for k in ('normal_r2','normal_guard','owned_lifecycle','normal_capture'))
    guard = deps['short_exit_census'].adapt(guard)
    require_start(capacity(guard)); verify_candidate()
    network = r2.network_fingerprint()
    require(all(row['exit'] == 0 for row in network['components'].values()), 'network-fingerprint-unavailable')
    # Isolated imported module instance only: old frozen glue stays byte-identical.
    # It supplies Child/FD custody and SDK lifecycle, never its CDN or typed select.
    glue.RUNTIME_SHA = BINARY_SHA
    make = glue.configure(r2, guard, types.SimpleNamespace(facts=lambda:capacity(guard)), BINARY)
    out = Path(scope['out']); r2.write_new(out.with_name(out.name+'.claim.json'), dict(
        scopeSHA256=scope['_SHA256'], NoProductionAuthority=True, **r2.stamp()))
    exp = make(argparse.Namespace(out=out,port=63781,budget_seconds=360))
    exp.end = min(exp.end, exp.case_deadline-45)
    # The fixed Python probe may import pinned siblings, but must not mutate
    # frozen source with pyc or load a user-site customization into this cohort.
    exp.environment.update(PYTHONDONTWRITEBYTECODE='1', PYTHONNOUSERSITE='1')
    class FixedObserver(deps['stage_observer'].RuntimeStageObserver):
        target='RFC'
        def feed(self,line):
            if self.target=='DDG' and isinstance(line,str) and len(line)<=8192:
                parsed=re.fullmatch(r'(\S+\s+(?:TRACE|DEBUG|INFO|WARN|ERROR)\s+common/[a-zA-Z0-9_./-]+\.rs:\d+: )(.*)',line)
                if parsed:
                    message=parsed[2]
                    if 'www.rfc-editor.org:443' in message:self.dropped+=1;return None
                    if 'html.duckduckgo.com:443' in message:line=parsed[1]+message.replace('html.duckduckgo.com:443','www.rfc-editor.org:443')
            return super().feed(line)
    observer = FixedObserver(uuid.uuid4().hex)
    deps['stage_observer'].install_observed_child(r2,observer)
    metadata = lock = backend = monitor = resume = None
    first = summary = https = None
    ddg = {'state':'NOT_RUN','reason':'RFC_NOT_VERIFIED'}
    epoch_monotonic_deadline = None
    original_check, original_sample, original_run = exp.check, exp.sample_resources, exp.run
    failure_observations = []
    def run(label,args,*positional,**kwargs):
        if str(args[0]) == str(BINARY):
            pinned(BINARY,BINARY_SHA)
        child_count = len(exp.children)
        try:
            return original_run(label,args,*positional,**kwargs)
        except BaseException:
            if len(exp.children)>child_count:
                child = exp.children[-1]
                # Fixed vocabulary only; never preserve raw directory/payload/key errors.
                text = bytes(child.stderr).decode('utf-8','replace') if child.public_directory else '\n'.join(child.errors)
                labels = sorted(set(re.findall(r'\b(?:PolicyExpired|StepTimedOut|BodyIdleTimedOut|ClientBuild|RequestBuild|Transport|Status|BodyLimit|Json|numeric-connect-timeout|normal-tls-or-wss|tls-handshake-timeout|reviewed-policy-expired)\b',text)))
                observation = dict(operation=label,originalPID=child.pid,originalExit=child.process.returncode,
                    actualEOF=list(child.eof),actualFDClosed=list(child.closed),fixedLabels=labels)
                failure_observations.append(observation)
                try:r2.write_new(exp.out/(label+'-failure-observation.json'),observation)
                except Exception:observation['writeFailure']=True
            raise
    exp.run = run
    def check():
        original_check()
        if backend is not None and backend.process.poll() is not None:
            raise r2.Failed('original-runtime-exited')
        if epoch_monotonic_deadline is not None and time.monotonic_ns() >= epoch_monotonic_deadline:
            raise r2.Failed('snapshot-epoch-monotonic-expired')
        if hasattr(exp,'requester_failure'):
            raise r2.Failed(exp.requester_failure['fixedReason'])
        if exp.runtime_expiry is not None and time.monotonic_ns() >= exp.runtime_monotonic_deadline:
            raise r2.Failed('runtime-monotonic-policy-expired')
    def sample():
        original_sample()
        deps['ddg_tool'].modern_component_metadata()
        require(r2.network_fingerprint()['fingerprintSHA256'] == network['fingerprintSHA256'], 'network-state-changed')
        if metadata is not None:
            require(r2.profile_metadata(exp.profile) == metadata, 'fresh-profile-metadata-changed')
    exp.check, exp.sample_resources = check, sample
    previous_signals = {s:signal.getsignal(s) for s in (signal.SIGINT,signal.SIGTERM)}
    for signum in previous_signals:
        signal.signal(signum, lambda *_:setattr(exp,'stopRequested',True))
    cleanup_errors = []
    try:
        if scope['profileAction']=='run-only-completed':
            resume=completed_profile(r2,glue)
            exp.home,exp.profile,exp.profileID=resume['home'],resume['profile'],resume['profileID']
            exp.environment['NYM_HOME_DIR']=str(exp.home)
            exp.publicAddressSHA256=resume['publicAddressSHA256'];metadata=resume['metadata']
            lock=os.open(exp.profile/'.ynx-run.lock',os.O_RDWR|os.O_NOFOLLOW|os.O_CLOEXEC)
            import stat
            ls=os.fstat(lock)
            require(stat.S_ISREG(ls.st_mode) and ls.st_uid==os.getuid() and ls.st_nlink==1,'completed-profile-lock')
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            r2.write_new(exp.out/'completed-profile-adoption-DATA.json',dict(sourceCase=str(COMPLETED_CASE),
                sourceFilesSHA256=COMPLETED_PINS,noInitOrRegistration=True,privateKeyContentsReadOrHashed=False))
        exp.sample_resources()
        monitor = threading.Thread(target=exp.monitor,daemon=True); monitor.start()
        for port in (63781,):
            with socket.socket() as reservation:reservation.bind(('127.0.0.1',port))
        exp.stage = 'normal-validator-directory'
        value, summary, epoch_monotonic_deadline, deadline = capture_directory(exp,capture)
        if resume is not None:
            selection=choose(value,summary,r2.identity_bytes,entry_identity=resume['entryIdentity'],requester_address=resume['requester'])
            require(all(selection['gateway'][k]==resume['gateway'][k] for k in ('purpose','scheme','host','port'))
                    and set(selection['gateway']['addresses'])==set(resume['gateway']['addresses']),
                    'completed-pair-no-longer-confirmed-by-fresh-directory')
            r2.write_new(exp.out/'actual-selected-route-DATA.json',dict(selection=selection,
                completePayloadSHA256=summary.payload_sha256,NoProductionAuthority=True))
        else:
            # Fix NR independently once before either health measurement; full DATA is
            # retained. No candidate loop, port rewriting or registration replay.
            prior = json.loads(pinned(PRIOR_GATEWAY_POLICY,PRIOR_GATEWAY_POLICY_SHA,65536))
            old = None
            try:
                possible = choose(value,summary,r2.identity_bytes,entry_identity=prior['entryIdentity'])
                peers = [peer for peer in prior['endpoints'] if peer['purpose']=='gatewayWSS']
                if (len(peers)==1 and all(peers[0][k]==possible['gateway'][k] for k in ('purpose','scheme','host','port'))
                    and set(peers[0]['addresses'])==set(possible['gateway']['addresses'])):
                    old = possible
            except ValueError as error:
                if str(error) != 'no-current-compatible-capability-pair':raise
            selection = None
            try:
                selection = choose(value,summary,r2.identity_bytes,entry_port=443)
            except ValueError as error:
                if str(error) != 'no-current-compatible-capability-pair':raise
            native443 = selection is not None
            require(native443 or old is not None,'no-published443-and-original-binding-unconfirmed')
            if selection is None:selection=old.copy()
            r2.write_new(exp.out/'preselected-route-DATA.json',dict(selection=selection,
                originalControl=old['gateway'] if old else None,
                originalControlStatus='RECONFIRMED' if old else 'NOT_RECONFIRMED_NO_OLD_ADDRESS_PROBE',
                completePayloadSHA256=summary.payload_sha256,NoProductionAuthority=True))
            helper = HERE/'normal_gateway_health.py';pinned(helper,GATEWAY_HEALTH_SHA,65536)
            tool = deps['ddg_tool'];tool.modern_component_metadata(verify_hashes=True)
            health_expiry = min(time.time()+45,exp.end-time.monotonic()+time.time(),
                                time.time()+(deadline-time.monotonic_ns())/1e9)
            require(health_expiry>time.time()+2,'gateway-health-no-capture-budget')
            def health(label,endpoint):
                exp.stage=label;f=exp.out/(label+'-endpoint.json');r2.write_new(f,endpoint)
                report=json.loads(exp.run(label,[tool.MODERN_PROBE,str(helper),'--endpoint',str(f),
                    '--sha256',hashlib.sha256(f.read_bytes()).hexdigest(),'--expires-at',str(health_expiry)],
                    seconds=min(46,max(.1,health_expiry-time.time())),limit=65536))
                require(report.get('schema')=='P05_NYM_NUMERIC_GATEWAY_HEALTH_V1','gateway-health-report')
                r2.write_new(exp.out/(label+'-result.json'),report);return report
            if old is not None:
                original_health = health('original9001-control',old['gateway'])
            else:
                original_health = dict(tlsVerified=False,state='NOT_RUN_DIRECTORY_DID_NOT_RECONFIRM_OLD')
                r2.write_new(exp.out/'original9001-control-result.json',original_health)
            def fits_vendor_budget(report):
                return any(row.get('tlsVerified') is True and row.get('tcpSeconds',float('inf'))<=2
                           and row.get('tlsSeconds',float('inf'))<=3 for row in report.get('peers',[]))
            if original_health['tlsVerified'] is True and fits_vendor_budget(original_health):
                # A currently working original gateway wins; the independently fixed
                # requester stays unchanged. No second gateway probe is then sent.
                selection.update(entryID=old['entryID'],entryIdentity=old['entryIdentity'],gateway=old['gateway'])
            else:
                require(native443,'no-published-eligible-native443-after-original-control')
                selected_health = health('official-native443-health',selection['gateway'])
                require(selected_health['tlsVerified'] is True,'native443-TCP-TLS-unavailable')
                require(fits_vendor_budget(selected_health),'health-exceeds-unchanged-vendor-2s-3s-budget')
        exp.selection = selection
        selection['endpoints'] = r2.ENDPOINTS+[selection.pop('gateway')]
        exp.event('normal-directory-complete',summary.receipt_data())
        exp.check(); require(time.monotonic_ns() < deadline,'directory-selection-expired')
        if resume is None:
            require(exp.end-time.monotonic() >= 150,'insufficient-init-runtime-HTTPS-budget')
            require(not any(exp.home.iterdir()),'fresh-home-no-longer-empty')
            exp.profile.mkdir(mode=0o700,parents=True,exist_ok=False)
            lock = os.open(exp.profile/'.ynx-run.lock',os.O_RDWR|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW|os.O_CLOEXEC,0o600)
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            exp.stage = 'official-init-once'
            r2.write_new(exp.out/'init-intent-UNKNOWN.json',dict(state='UNKNOWN',replayForbidden=True,
                profileID=exp.profileID,operationID=str(uuid.uuid4()),**r2.stamp()))
            init = json.loads(exp.run('official-init',exp.policy('init',selection)+[
                'init','--id',exp.profileID,'--provider',selection['requester'],'--gateway',selection['entryIdentity'],
                '--host','127.0.0.1','--port','63781','--force-tls-gateway','--use-reply-surbs','true',
                '--enabled-credentials-mode','false','--output','json'],seconds=110))
            require(init.get('id') == exp.profileID and init.get('gateway_id') == selection['entryIdentity']
                    and init.get('fallback_listener','missing') is None,'official-init-binding')
            metadata = r2.profile_metadata(exp.profile)
            require(all(row['exists'] for row in metadata.values()),'fresh-init-files-missing')
            r2.verify_config_scope(exp.profile,exp.profileID)
            address = init.get('client_address')
            require(isinstance(address,str) and r2.RECIPIENT.fullmatch(address),'init-public-address')
            exp.publicAddressSHA256 = hashlib.sha256(address.encode()).hexdigest()
            r2.write_new(exp.out/'init-complete.json',dict(actualChildExit=0,originalChildReaped=True,bothEOF=True,
                privateKeyContentsReadOrHashed=False,publicFingerprintHashed=True,profileID=exp.profileID,
                metadata=metadata,**r2.stamp()))
        exp.stage = 'gateway-readback'
        rows = json.loads(exp.run('list-gateways',exp.policy('gateway',selection)+['list-gateways','--id',exp.profileID,'--output','json'],limit=1048576,seconds=30))
        active = [row for row in rows if row.get('active') is True]; gateway = selection['endpoints'][-1]
        require(len(active) == 1 and active[0].get('fallback_endpoint','missing') is None
                and bytes(active[0].get('identity',[])) == r2.identity_bytes(selection['entryIdentity'])
                and matches_gateway_endpoint(active[0].get('endpoint'),gateway['host'],gateway['port']),
                'official-active-gateway-binding')
        # Bound the inherited bootstrap by BOTH clocks before it first checks live.
        original_policy = exp.policy
        def policy(label, selection=None):
            args = original_policy(label,selection)
            exp.runtime_monotonic_deadline = time.monotonic_ns()+max(0,int((exp.policy_expiries[label]-time.time())*1e9))
            return args
        exp.policy = policy
        exp.environment['RUST_LOG']=deps['stage_observer'].RUST_LOG
        backend = exp.bootstrap('runtime')
        listeners = [e for e in getattr(backend,'stage_events',[]) if e['event'] == 'listener_protocols']
        require(observer.provider_sha256 == hashlib.sha256(selection['requester'].encode()).hexdigest()
                and len(listeners) == 1 and listeners[0]['anonymous'] is True
                and listeners[0]['bindPort'] == 63781 and listeners[0]['initialSURBs'] == 20
                and listeners[0]['perRequestSURBs'] == 3 and listeners[0]['packet'] == 'Mix'
                and listeners[0]['providerInterface'] == {'type':'Versioned','version':3}
                and listeners[0]['socksProtocol'] == {'type':'Versioned','version':3},
                'final-listener-provider-protocol-config-unobserved')
        exp.check()
        listening = exp.run('original-listener-readback',['/usr/sbin/lsof','-nP','-a','-p',str(backend.pid),
            '-iTCP:63781','-sTCP:LISTEN','-Fpn'],seconds=3,limit=4096).decode('ascii').splitlines()
        r2.write_new(exp.out/'listener-readback-fields.json',dict(originalRuntimePID=backend.pid,fields=listening))
        require(matches_listener_fields(listening,backend.pid,63781),'original-runtime-listener-binding')
        if scope['rfcClient']=='modern-stage':
            exp.stage='RFC-modern-TLS-HTTP-once'
            tool=deps['ddg_tool'];tool.modern_component_metadata(verify_hashes=True)
            tool.require_owned_capability(exp)
            helper=HERE/'normal_rfc_stage_once.py';pinned(helper,RFC_STAGE_WRAPPER_SHA,65536)
            require(min(exp.end-time.monotonic(),exp.runtime_expiry-time.time())>=15,'insufficient-modern-RFC-budget')
            output=exp.out/'RFC-stage';request_error=None
            expiry=min(exp.runtime_expiry-3,int(time.time()+exp.end-time.monotonic()-1))
            try:
                exp.run('RFC-stage',[tool.MODERN_PROBE,str(helper),'--expires-at',str(expiry),'--output',str(output)],
                    seconds=min(86,max(.1,expiry-time.time()+1)),limit=65536)
            except BaseException as error:request_error=error
            finally:
                try:
                    stage=json.loads(read_body(output/'result.json'))
                    require(stage.get('schema')=='YNX_NYM_PUBLIC_HTTPS_STAGE_RESULT_V1','RFC-stage-schema')
                    https=dict(client='modern-stage',report=stage,proof='NO_COMPLETE_HTTPS_BODY_PROOF')
                except BaseException as error:
                    https=dict(client='modern-stage',observationFailure=type(error).__name__,proof='NO_TLS_SUCCESS_PROOF')
            if request_error is not None:raise request_error
            result=stage.get('result')
            require(stage['firstFailure'] is None and isinstance(result,dict) and result.get('tlsHandshakeVerified') is True
                and result.get('httpStatus')==200 and result.get('bodyBytes')==19741 and result.get('bodySHA256')==BODY_SHA,
                'modern-RFC-full-TLS-body-unverified')
            https['proof']='VERIFIED_DEFAULT_TLS_AND_FULL_RFC_BODY'
        else:
            exp.stage = 'RFC-HTTPS-once'
            require(min(exp.end-time.monotonic(),exp.runtime_expiry-time.time()) >= 65,'insufficient-HTTPS-budget')
            body = exp.out/'rfc1928.body'
            probe_failure = observation_failure = None
            metrics = None
            try:
                exp.run('RFC-HTTPS',['/usr/bin/curl','--disable','--proxy','socks5h://127.0.0.1:63781','--noproxy','',
                    '--proto','=https','--proto-redir','=https','--max-redirs','0','--retry','0','--connect-timeout','45',
                    '--max-time','60','--max-filesize','65536','--output',str(body),'--write-out',METRICS,TARGET],seconds=65)
            except BaseException as error:
                probe_failure = error
            finally:
                last = exp.children[-1]
                try:
                    require(last.label == 'RFC-HTTPS','HTTPS-original-child-unavailable')
                    metrics = parse_curl_metrics(bytes(last.data))
                    require(type(metrics) is dict and set(metrics) == {'response_code','ssl_verify_result','proxy_used','remote_ip','time_total'}
                            and all(type(metrics[k]) is int for k in ('response_code','ssl_verify_result','proxy_used'))
                            and type(metrics['remote_ip']) is str and type(metrics['time_total']) in (int,float)
                            and math.isfinite(metrics['time_total']), 'HTTPS-metrics-malformed')
                    received = read_body(body) if body.exists() else b''
                    https = dict(originalExit=last.process.returncode,metrics=metrics,bodyBytes=len(received),
                        bodySHA256=hashlib.sha256(received).hexdigest(),proof='NO_TLS_SUCCESS_PROOF_UNTIL_FULL_BODY_AND_TLS_CHECKS')
                    r2.write_new(exp.out/'https-observation.json',https)
                except BaseException as error:
                    observation_failure = type(error).__name__
                    https = dict(originalExit=last.process.returncode,observationFailure=observation_failure,
                                 proof='NO_TLS_SUCCESS_PROOF')
            if probe_failure is not None:
                raise probe_failure
            require(observation_failure is None,'HTTPS-observation-unavailable')
            require(metrics is not None and metrics['response_code'] == 200 and metrics['ssl_verify_result'] == 0
                    and metrics['proxy_used'] == 1 and metrics['remote_ip'] == '127.0.0.1'
                    and https['bodyBytes'] == 19741 and https['bodySHA256'] == BODY_SHA,'HTTPS-full-body-TLS-proxy-verification')
            exp.check()
            https['proof'] = 'VERIFIED_DEFAULT_TLS_AND_FULL_RFC_BODY'
        # Same runtime and same selected pair. No policy refresh/new identity or
        # RFC replay; search classification cannot overwrite the verified RFC.
        exp.stage = 'DDG-once';observer.target='DDG';observer.current_id=None
        remaining = min(exp.end-time.monotonic(),exp.runtime_expiry-time.time(),
                        (exp.runtime_monotonic_deadline-time.monotonic_ns())/1e9)-3
        if remaining < 10:
            ddg = dict(state='NOT_RUN',reason='INSUFFICIENT_EXISTING_LEASE_BUDGET')
        else:
            tool = deps['ddg_tool']
            probes = {
                'nym_https_ddg_probe.py':'cfbec78252dcad4ad27eff00c3a4e2ec9e127563b768ee961268c3e0730ca57a',
                'nym_https_stage_probe.py':'a14cf0f3a1e1c5ffda4a0a18053890f93f1cec23535124b2109517bddca0aedc',
                'nym_ddg_content.py':'2e19e242cbd7ea13576f0880fb6b8bb8fe278823c625909e147e61a03681c486',
            }
            for name,digest in probes.items():pinned(NYM/'qa-glue'/name,digest,1024**2)
            tool.modern_component_metadata(verify_hashes=True)
            search_output = exp.out/'DDG'
            search_failure = None
            try:
                exp.run('DDG-once',[tool.MODERN_PROBE,str(NYM/'qa-glue/nym_https_ddg_probe.py'),
                    '--port','63781','--local-port','63801','--expires-at',str(min(exp.runtime_expiry-3,int(time.time()+remaining))),
                    '--output',str(search_output)],seconds=min(85,remaining+1))
            except BaseException as error:
                search_failure = error
            finally:
                ddg = dict(state='OBSERVATION_UNAVAILABLE')
                try:
                    file = search_output/'result.json'
                    report = json.loads(read_body(file))
                    require(report.get('schema') == 'YNX_NYM_PUBLIC_DDG_RESULT_V1','DDG-result-schema')
                    ddg = dict(state='REPORTED',report=report)
                except BaseException as error:
                    ddg['observationFailure'] = type(error).__name__
            if search_failure is not None:
                raise search_failure
        exp.stage = 'owned-runtime-stop'
        require(exp.stop_child(backend) == 0 and not backend.forced,'runtime-stop-not-graceful')
        backend = None
        exp.sample_resources()
    except BaseException as error:
        first = exp.resourceFailure or dict(stage=exp.stage,type=type(error).__name__,
            reason=str(error) if re.fullmatch(r'[A-Za-z0-9-]{1,120}',str(error)) else 'fixed-stage-failure')
        if failure_observations and 'numeric-connect-timeout' in failure_observations[-1]['fixedLabels']:
            first['reason']='gateway-numeric-connect-timeout'
    finally:
        for child in reversed(exp.children):
            if child.stopped is None:
                try:exp.stop_child(child)
                except BaseException as error:cleanup_errors.append(dict(originalPID=child.pid,type=type(error).__name__))
        exp.monitorDone.set()
        if monitor is not None:monitor.join(timeout=5)
        if lock is not None:fcntl.flock(lock,fcntl.LOCK_UN);os.close(lock)
        for signum,handler in previous_signals.items():signal.signal(signum,handler)
        remaining = [c.pid for c in exp.children if c.process.poll() is None]
        report=ddg.get('report',{}) if isinstance(ddg,dict) else {}
        search=report.get('result') if isinstance(report,dict) else None
        search_available=(isinstance(search,dict) and report.get('firstFailure') is None
            and search.get('siteClassification')=='COMPLETE_SEARCH_RESULTS'
            and type(search.get('searchResultLinks')) is int and search['searchResultLinks']>0
            and search.get('tlsHandshakeVerified') is True)
        result = dict(schema='P05_NYM_NORMAL_BFCF_FRESH_ROUTE_RESULT_V1',firstFailure=first,cleanupFailures=cleanup_errors,
            remainingOwned=remaining,binarySHA256=BINARY_SHA,sourceManifestSHA256=MANIFEST_SHA,
            directory=summary.receipt_data() if summary else None,completedInit=resume is not None or (exp.out/'init-complete.json').exists(),
            profileAction=scope['profileAction'],performedInit=any(c.label=='official-init' for c in exp.children),
            HTTPS=https,DDG=ddg,DDGSearchAvailable=search_available,failureObservations=failure_observations,
            homepage='NOT_RUN_HEADLESS_BACKEND',normalWindow='NOT_RUN',productionEligibility=False,
            privateKeyContentsReadOrHashed=False,children=[c.receipt() for c in exp.children])
        r2.write_new(exp.out/'result.json',result);exp.log.close()
    return int(bool(first or cleanup_errors or remaining))


def scope_data(out,now,*,resume_completed=False,modern_stage=False):
    return dict(schema='P05_NYM_NORMAL_BFCF_FRESH_ROUTE_SCOPE_V4',
        runnerSHA256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        binarySHA256=BINARY_SHA,verifyReceiptSHA256=VERIFY_SHA,sourceManifestSHA256=MANIFEST_SHA,
        notBefore=now,latestStart=now+900,out=str(out),target=TARGET,ddgTarget=DDG_TARGET,
        budgetSeconds=360,cleanupReserveSeconds=45,gatewayPolicy='same9001-control-then-one-native443',
        profileAction='run-only-completed' if resume_completed else 'fresh',rfcClient='modern-stage' if modern_stage else 'curl')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--scope',type=Path); parser.add_argument('--scope-sha256')
    parser.add_argument('--prepare-scope',type=Path); parser.add_argument('--out',type=Path)
    parser.add_argument('--execute',action='store_true');parser.add_argument('--resume-completed',action='store_true'); args = parser.parse_args()
    os.umask(0o077)
    if args.prepare_scope:
        require(args.out is not None and not args.execute and args.scope is None and args.scope_sha256 is None,
                'scope-preparation-arguments')
        require(args.out.is_absolute() and args.out.parent.resolve(strict=True) == args.out.parent
                and str(args.out).startswith(str(PR)+'/') and not args.out.exists(), 'fresh-external-output-required')
        data = scope_data(args.out,int(time.time()),resume_completed=args.resume_completed)
        fd = os.open(args.prepare_scope,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW|os.O_CLOEXEC,0o600)
        with os.fdopen(fd,'wb') as stream:
            raw=(json.dumps(data,sort_keys=True,indent=2)+'\n').encode();stream.write(raw);stream.flush();os.fsync(stream.fileno())
        print(json.dumps(dict(scope=str(args.prepare_scope),SHA256=hashlib.sha256(raw).hexdigest(),
                             network=False,normalProductionAuthority=False)))
        return 0
    require(args.scope is not None and args.scope_sha256 is not None and args.out is None and not args.resume_completed,'scope-inputs-required')
    scope = checked_scope(args.scope,args.scope_sha256);scope['_SHA256'] = args.scope_sha256
    deps = load_dependencies();verify_candidate(); facts = capacity(deps['normal_guard'])
    try:
        require_start(facts)
    except ValueError:
        print(json.dumps(dict(state='PRE_RESOURCE_FLOOR_REJECTED',capacity=facts,
            binarySHA256=BINARY_SHA,scopeClaimConsumed=False,network=False,children=[])))
        return 78
    if not args.execute:
        print(json.dumps(dict(state='PREFLIGHT_ONLY',capacity=facts,binarySHA256=BINARY_SHA,network=False)))
        return 0
    return execute(scope,deps)


if __name__ == '__main__':
    raise SystemExit(main())
