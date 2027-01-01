#!/usr/bin/python3 -I
"""Foreground Linux QA Nym owner. Source pins are DATA, never privacy qualification.
The privileged browser owner supplies the approved ELF/configuration and isolates
browser traffic. This process never publishes a system proxy or a direct fallback.
"""
from __future__ import annotations
import argparse
import base64
import datetime as dt
import errno
import fcntl
import hashlib
import ipaddress
import json
import math
import os
from pathlib import Path
import pwd
import re
import select
import signal
import socket
import ssl
import stat
import struct
import subprocess
import sys
import tempfile
import threading
import time
import tomllib
import uuid

BINARY = Path('/usr/lib/ynx-browser/nym-socks5-client')
CONFIGURATION = Path('/usr/lib/ynx-browser/nym-runtime.json')
HOST, PORT = '127.0.0.1', 19052
UPSTREAM_PORT = 19053
UPSTREAM_ROOT = Path('/run/ynx-uplink')
UPSTREAM_ACCOUNT = 'ynx-net-uplink'
UPSTREAM_ENTRY = Path('/usr/lib/ynx-browser/guest/uplink.py')
UPSTREAM_CGROUP = '/system.slice/ynx-uplink.service'
SESSION_SECONDS = 110
MAX_SESSION_SECONDS = 3600
CAPTURE_FRESH_SECONDS = 120
DIRECTORY_RESERVE_SECONDS = 300
ROOTS = [
    dict(purpose='directoryHTTPS', scheme='https', host='validator.nymtech.net', port=443, addresses=['92.39.63.14']),
    dict(purpose='chainRPC', scheme='https', host='rpc.nymtech.net', port=443,
         addresses=['194.182.169.49', '91.92.200.116', '2a04:c43:e00:6f28:400:d8ff:fe00:1483', '2a04:c46:e00:6f28:4b3:68ff:fe00:460']),
]
BOOTSTRAP_SOURCE = '596d541b58fdfe26082f858437165969a3933316482c279efbd21f5494b55a7b'
PINS = dict(schema='P05_NYM_LINUX_RUNTIME_INPUTS_V3', clientVersion='1.1.88',
    sourceCommit='f92749c5f45bf1fdaacb824f9796bca2d641c6f9',
    sourceTreeSHA256='21a3fa9d79927343d2d2a68972a64db7058d76117aa0932ed68d346131ad9890',
    directoryRecoveryPatchSHA256='48435e0e6bc434c974ec03d622976c52bd745e9e985218165a8e29e8ae5278b1',
    runtimeDiagnosticsPatchSHA256='54fa64e3ea9b9c8e36464c126ccf2ed68eccd02b07ab5bd974b19e84da5eb6e4',
    sourceFiles=6615, cargoLockSHA256='29275bf9e41f6d6acad87f4737b5640e89ada39e0d7752a9211d04fec7871558',
    baseOverlaySHA256='382895ca68660776a0d92ad99e448c4289c8234e8075d24fb4c199cdbb6e69a3',
    successorPatchSHA256='bd7e793d89ad0beb0647be9de00be1e147ae462229a3a7fe9be1258502aae761',
    runtimeContract='ynx-protected-numeric-v2')
BASE58 = r'[1-9A-HJ-NP-Za-km-z]{32,44}'
RECIPIENT = re.compile(BASE58 + r'\.' + BASE58 + '@' + BASE58)
DNS = re.compile(r'(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?')
PRIVATE = re.compile(rb'PRIVATE KEY|SecretKey|private_key|secret_key', re.I)
MAX_OWNED_BYTES = 64 * 1024**2
MAX_RSS = 1024**3

# Only a local diagnostic launch may request these totals. No provider name,
# destination, payload, request or client identifier is accepted by this parser.
# Each private client emits at most 32 of these fixed, opt-in frames.
# A secure-upgrade timeout says nothing about which TLS or HTTP step stalled.
GATEWAY_STEP_LINE = re.compile(
    rb'YNX_GATEWAY_STEP phase=(tcp|secure_upgrade) event=(start|complete|timeout|policy_expired|failed) '
    rb'elapsed_ms=(0|[1-9][0-9]{0,5}) limit_ms=(0|[1-9][0-9]{0,3}) class=(none|tls|http|io|protocol|other)')


def gateway_step_record(line):
    match = GATEWAY_STEP_LINE.fullmatch(line)
    if match is None:
        return None
    phase, state, elapsed, limit, kind = (field.decode('ascii') for field in match.groups())
    if (int(elapsed) > 600000 or (state == 'failed') != (kind != 'none')
            or phase == 'tcp' and (limit != '2000' or kind not in ('none', 'io'))
            or phase == 'secure_upgrade' and int(limit) > 8000):
        return None
    return dict(event='nym_gateway_step', phase=phase, state=state, elapsed_ms=int(elapsed),
                limit_ms=int(limit), failure_class=kind)


RUNTIME_STAGES = frozenset("""
    socks_accepted connect_queued local_data_queued local_close_queued
    anonymous_prepared anonymous_pipeline_returned real_queue_accepted real_queue_closed
    real_queue_cancelled real_packet_dequeued send_backpressure topology_unavailable
    surb_requested surb_unknown_rejected surb_clamped surb_prepared surb_preparation_failed
    provider_message provider_parse_failed provider_network_data provider_connection_error
    client_channel_queued client_channel_closed local_write local_write_failed remote_error_closed
    ack_invalid ack_cover_received ack_real_received ack_timer_started ack_timer_expired ack_pending_removed ack_untracked ack_timer_already_active lane_closed lane_connection_dequeued lane_retransmission_dequeued lane_surb_dequeued lane_other_dequeued gateway_write_started gateway_write_completed gateway_write_failed gateway_write_abandoned gateway_write_stalled
    observation_limit
""".split())
RUNTIME_LINE = re.compile(rb"YNX_RUNTIME_EVENT stage=([a-z_]{3,32}) count=([1-9][0-9]{0,18}) "
                          rb"amount=(0|[1-9][0-9]{0,18}) peer=(match|other|unset|na)")

def runtime_record(line):
    match = RUNTIME_LINE.fullmatch(line)
    if match is None:
        return None
    stage, count, amount, peer = (x.decode('ascii') for x in match.groups())
    if stage not in RUNTIME_STAGES or (stage == 'ack_timer_already_active' and amount != '0'):
        return None
    return dict(event='mixnet', stage=stage, count=int(count), amount=int(amount), peer=peer)


CONTROL_HTTP_LINE = re.compile(rb'YNX_CONTROL_HTTP stage=(key_rotation|topology|gateway_transport|background) phase=(headers|body|decode|policy|consistency) '
    rb'failure=([a-z_]{4,24}) elapsed_ms=([0-9]{1,9}) status=(none|[1-5][0-9]{2})')
SDK_STAGE_LINE = re.compile(rb'YNX_SDK_STAGE stage=(key_rotation|topology|gateway_transport) event=(start|complete|failed)')
CONTROL_FAILURES = {
    'step_timeout': 'control_step_timeout', 'policy_expired': 'control_policy_expired',
    'connect_timeout': 'control_connect_timeout', 'headers_timeout': 'control_headers_timeout',
    'connect_failed': 'control_connect_failed', 'transport_failed': 'control_transport_failed',
    'body_timeout': 'control_body_timeout', 'body_read_failed': 'control_body_read_failed',
    'http_status': 'control_http_status', 'decode_failed': 'control_decode_failed',
    'epoch_mismatch': 'control_epoch_mismatch',
}

def control_record(line):
    match = SDK_STAGE_LINE.fullmatch(line)
    if match:
        stage, transition = (item.decode('ascii') for item in match.groups())
        return dict(event='sdk_stage', stage=stage, transition=transition)
    match = CONTROL_HTTP_LINE.fullmatch(line)
    if not match:
        return None
    stage, phase, failure, elapsed, status = (item.decode('ascii') for item in match.groups())
    elapsed = int(elapsed)
    status = None if status == 'none' else int(status)
    if elapsed > 86400000 or failure not in CONTROL_FAILURES.keys() | {'none'}:
        return None
    if phase == 'policy':
        valid = failure == 'policy_expired' and status is None
    elif phase == 'consistency':
        valid = failure == 'epoch_mismatch' and status is None
    elif phase == 'headers':
        valid = ((failure == 'none' and status is not None and 200 <= status <= 299)
                 or (failure == 'http_status' and status is not None and not 200 <= status <= 299)
                 or (failure in {'step_timeout', 'connect_timeout', 'headers_timeout', 'connect_failed', 'transport_failed'}
                     and status is None))
    else:
        allowed = {'body': {'none', 'body_timeout', 'body_read_failed'}, 'decode': {'none', 'decode_failed'}}
        valid = failure in allowed[phase] and status is not None and 200 <= status <= 299
    if not valid:
        return None
    return dict(event='control_http', stage=stage, phase=phase, failure=failure, elapsed_ms=elapsed, status=status)


FLOW_LINE = re.compile(rb'YNX_FLOW_STATE queue_used=(0|[1-9][0-9]{0,9}) queue_capacity=(0|[1-9][0-9]{0,9}) '
    rb'multiplier=([1-6]) pending_packets=(0|[1-9][0-9]{0,9}) connection_packets=(0|[1-9][0-9]{0,9}) '
    rb'retransmission_packets=(0|[1-9][0-9]{0,9}) surb_packets=(0|[1-9][0-9]{0,9})')

def flow_record(line):
    match = FLOW_LINE.fullmatch(line)
    if match is None:
        return None
    used, capacity, multiplier, pending, connection, retransmission, surb = map(int, match.groups())
    if (max(used, capacity, pending, connection, retransmission, surb) > 4294967295
            or not 1 <= capacity or used > capacity
            or connection + retransmission + surb > pending):
        return None
    return dict(event='mixnet_flow',queue_used=used,queue_capacity=capacity,multiplier=multiplier,
                pending_packets=pending,connection_packets=connection,retransmission_packets=retransmission,surb_packets=surb)

FRESHNESS_LINE = re.compile(rb'YNX_DIRECTORY_FRESHNESS epoch_elapsed_ms=(-?(?:0|[1-9][0-9]{0,18})) '
    rb'epoch_remaining_ms=(-?(?:0|[1-9][0-9]{0,18})) refresh_age_ms=(-?(?:0|[1-9][0-9]{0,18})) '
    rb'epoch_delta=(-?(?:0|[1-9][0-9]{0,18}))')

def freshness_record(line):
    match = FRESHNESS_LINE.fullmatch(line)
    if match is None or b'-0' in match.groups():
        return None
    elapsed, remaining, age, delta = map(int, match.groups())
    return dict(epoch_elapsed_s=elapsed/1000, epoch_remaining_s=remaining/1000,
                refresh_age_s=age/1000, epoch_delta=delta)

def directory_window(freshness):
    # Rejection-only metadata from this original child's preflight. It never
    # supplies a directory, endpoint, authority, cache acceptance or retry.
    elapsed = freshness['epoch_elapsed_s']
    remaining = freshness['epoch_remaining_s']
    span = elapsed + remaining
    if (not all(math.isfinite(x) for x in (elapsed, remaining, span))
            or not 599.998 <= span <= 86400.002 or freshness['epoch_delta'] != 0):
        return None
    if elapsed < 0 or remaining <= 0:
        # An epoch/UTC disagreement cannot identify which clock/source is wrong.
        return (0.0, 'directory_epoch_time_mismatch')
    return (max(0.0, remaining - DIRECTORY_RESERVE_SECONDS), 'directory_rollover')


class Blocked(Exception):
    """Fixed reason only; never send raw SDK error text to the UI."""
class DirectoryFreshnessFailure(Blocked):
    """Same rejection; only anonymous relative data, never a directory/identity."""
    def __init__(self, reason, freshness):
        super().__init__(reason)
        self.freshness = freshness

class Cancelled(Exception):
    pass

def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()

def encoded(value) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False, allow_nan=False).encode()

def parse_json(raw):
    def unique(pairs):
        value = {}
        for key, item in pairs:
            if key in value:
                raise Blocked('json_duplicate_field')
            value[key] = item
        return value
    try:
        return json.loads(raw, object_pairs_hook=unique, parse_constant=lambda _: (_ for _ in ()).throw(Blocked('json_nonfinite')))
    except (ValueError, UnicodeError) as exc:
        raise Blocked('json_invalid') from exc

def file_bytes(path: Path, maximum: int, uid: int, mode: int | None = None):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
    try:
        before = os.fstat(fd)
        if (not stat.S_ISREG(before.st_mode) or before.st_uid != uid or before.st_nlink != 1
                or before.st_mode & 0o022 or (mode is not None and stat.S_IMODE(before.st_mode) != mode)
                or not 0 <= before.st_size <= maximum):
            raise Blocked('unsafe_file')
        chunks = []
        size = 0
        while True:
            chunk = os.read(fd, min(65536, maximum + 1 - size))
            if not chunk:
                break
            chunks.append(chunk)
            size += len(chunk)
            if size > maximum:
                raise Blocked('file_limit')
        after = os.fstat(fd)
        fields = ('st_dev', 'st_ino', 'st_uid', 'st_mode', 'st_nlink', 'st_size', 'st_mtime_ns', 'st_ctime_ns')
        if any(getattr(before, key) != getattr(after, key) for key in fields) or size != before.st_size:
            raise Blocked('file_changed')
        return b''.join(chunks), before
    finally:
        os.close(fd)

def private_directory(path: Path) -> None:
    info = path.lstat()
    if (not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid()
            or stat.S_IMODE(info.st_mode) != 0o700 or Path(os.path.realpath(path)) != path):
        raise Blocked('runtime_owner')

def write_new(path: Path, value) -> bytes:
    raw = encoded(value)
    private_directory(path.parent)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    try:
        offset = 0
        while offset < len(raw):
            count = os.write(fd, raw[offset:])
            if count <= 0:
                raise Blocked('state_write')
            offset += count
        os.fsync(fd)
    finally:
        os.close(fd)
    parent = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        os.fsync(parent)
    finally:
        os.close(parent)
    return raw

def runtime_configuration(value):
    if (not isinstance(value, dict) or set(value) != set(PINS) | {'runtimeSHA256'}
            or any(type(value.get(key)) is not type(expected) or value[key] != expected for key, expected in PINS.items())
            or not re.fullmatch(r'[a-f0-9]{64}', value.get('runtimeSHA256', ''))
            or value['runtimeSHA256'] in {'0' * 64,
              '9cf0324880bdb8d8b8909581c81b91f750174b6ff0569e4f5270426c0dacb5a6',
              'bfcf8838bf48e452917d543554c5366c750c10ccd4bd2619b5d038a10bf0a928'}):
        raise Blocked('runtime_configuration')
    return value

class Supply:
    def __init__(self):
        if os.getuid() == 0 or os.getuid() != os.geteuid():
            raise Blocked('wrong_user')
        raw, self.config_stat = file_bytes(CONFIGURATION, 16384, 0)
        self.configuration = runtime_configuration(parse_json(raw))
        if os.path.realpath(BINARY) != str(BINARY) or os.path.realpath(CONFIGURATION) != str(CONFIGURATION):
            raise Blocked('runtime_path')
        self.fd = os.open(BINARY, os.O_RDONLY | os.O_CLOEXEC | os.O_NOFOLLOW | os.O_NONBLOCK)
        try:
            self.stat = os.fstat(self.fd)
            if (not stat.S_ISREG(self.stat.st_mode) or self.stat.st_uid != 0 or self.stat.st_nlink != 1
                    or self.stat.st_mode & (0o022 | stat.S_ISUID | stat.S_ISGID)
                    or not self.stat.st_mode & 0o111 or not 64 <= self.stat.st_size <= 128 * 1024**2):
                raise Blocked('runtime_binary')
            hasher = hashlib.sha256()
            header = b''
            while True:
                chunk = os.read(self.fd, 65536)
                if not chunk:
                    break
                if not header:
                    header = chunk[:64]
                hasher.update(chunk)
            if (header[:6] != b'\x7fELF\x02\x01' or struct.unpack_from('<H', header, 18)[0] != 183
                    or hasher.hexdigest() != self.configuration['runtimeSHA256']):
                raise Blocked('runtime_binary')
            self.require_current()
        except BaseException:
            os.close(self.fd)
            raise
    def require_current(self):
        fields = ('st_dev', 'st_ino', 'st_uid', 'st_mode', 'st_nlink', 'st_size', 'st_mtime_ns', 'st_ctime_ns')
        for path, expected in [(BINARY, self.stat), (CONFIGURATION, self.config_stat)]:
            current = path.lstat()
            if any(getattr(current, key) != getattr(expected, key) for key in fields):
                raise Blocked('runtime_changed')
    def close(self):
        os.close(self.fd)

class Selection:
    def __init__(self, raw: bytes, previous=None, now=None):
        now = time.time() if now is None else now
        value = parse_json(raw)
        if not isinstance(value, dict) or set(value) != {'schema', 'basic', 'described', 'epoch'} or value['schema'] != 'YNX_NYM_DIRECTORY_V1':
            raise Blocked('directory_schema')
        try:
            b, d, e = value['basic'], value['described'], value['epoch']
            def page(p):
                if (type(p['pagination']['page']) is not int or p['pagination']['page'] != 0
                        or type(p['pagination']['total']) is not int or p['pagination']['total'] != len(p['data'])
                        or not isinstance(p['data'], list) or not 1 <= len(p['data']) <= 20000):
                    raise Blocked('directory_incomplete')
                return p['data']
            nodes, descriptions = page(b['nodes']), page(d)
            m, length = b['metadata'], e['epoch_length']
            pieces = m['refreshed_at'].split(' ')
            if len(pieces) != 3 or pieces[2] != '+00:00:00':
                raise Blocked('directory_timestamp')
            refreshed = dt.datetime.fromisoformat(pieces[0] + 'T' + pieces[1] + '+00:00').timestamp()
            epoch_start = dt.datetime.fromisoformat(e['current_epoch_start'].replace('Z', '+00:00'))
            if epoch_start.tzinfo is None or epoch_start.utcoffset() != dt.timedelta(0):
                raise Blocked('directory_timestamp')
            start = epoch_start.timestamp()
            if (m['status'] is not None or type(m['absolute_epoch_id']) is not int
                    or type(m['rotation_id']) is not int or type(e['total_elapsed_epochs']) is not int
                    or type(length['secs']) is not int or not 600 <= length['secs'] <= 86400
                    or type(length['nanos']) is not int or length['nanos'] != 0):
                raise Blocked('directory_epoch')
            publication_pending = m['absolute_epoch_id'] == e['total_elapsed_epochs'] - 1
            if m['absolute_epoch_id'] != e['total_elapsed_epochs'] and not publication_pending:
                raise Blocked('directory_epoch')
            if publication_pending and not (0 <= now - start <= 300
                    and start - length['secs'] <= refreshed < start):
                raise Blocked('directory_epoch')
            end = start + length['secs']
            freshness = dict(epoch_elapsed_s=round(now-start, 3), epoch_remaining_s=round(end-now, 3),
                             refresh_age_s=round(now-refreshed, 3),
                             epoch_delta=m['absolute_epoch_id']-e['total_elapsed_epochs'])
            if start <= now < end and now >= end - DIRECTORY_RESERVE_SECONDS:
                raise DirectoryFreshnessFailure('directory_rollover', freshness)
            if not start <= now < end or not -60 <= now - refreshed <= length['secs']:
                raise DirectoryFreshnessFailure('directory_stale', freshness)
            def bindings(rows, described):
                by_id, by_key = {}, {}
                for row in rows:
                    if not isinstance(row, dict):
                        raise Blocked('directory_invalid')
                    identifier = row.get('node_id')
                    if type(identifier) is not int:
                        continue
                    if described:
                        description = row.get('description')
                        information = description.get('host_information') if isinstance(description, dict) else None
                        keys = information.get('keys') if isinstance(information, dict) else None
                        key = keys.get('ed25519') if isinstance(keys, dict) else None
                    else:
                        key = row.get('ed25519_identity_pubkey')
                    if identifier in by_id or (isinstance(key, str) and key in by_key):
                        raise Blocked('directory_ambiguous')
                    by_id[identifier] = (key, row)
                    if isinstance(key, str):
                        by_key[key] = identifier
                return by_id, by_key
            basic_ids, basic_keys = bindings(nodes, False)
            described_ids, described_keys = bindings(descriptions, True)
            entries, exits = [], []
            for identifier, (identity, node) in basic_ids.items():
                if not isinstance(identity, str) or not re.fullmatch(BASE58, identity):
                    continue
                if (identifier in described_ids and isinstance(described_ids[identifier][0], str)
                        and described_ids[identifier][0] != identity):
                    raise Blocked('directory_ambiguous')
                if identity in described_keys and described_keys[identity] != identifier:
                    raise Blocked('directory_ambiguous')
                if identifier not in described_ids or described_ids[identifier][0] != identity:
                    continue
                description = described_ids[identifier][1]['description']
                information = description['host_information']
                if ('ip_addresses' in node and 'ip_address' in information
                        and set(node['ip_addresses']) != set(information['ip_address'])):
                    raise Blocked('directory_inconsistent')
                try:
                    if type(node['performance']) not in [str, int, float]:
                        continue
                    score = float(node['performance'])
                    if not math.isfinite(score) or not 0 <= score <= 1:
                        continue
                    if node['role'] == 'EntryGateway' and node['supported_roles']['entry'] is True:
                        entry = node['entry']
                        host, port, addresses = entry['hostname'], entry['wss_port'], node['ip_addresses']
                        described_host = information.get('hostname')
                        sockets = description.get('mixnet_websockets')
                        described_port = sockets.get('wss_port') if isinstance(sockets, dict) else None
                        if ((isinstance(host, str) and isinstance(described_host, str) and host != described_host)
                                or (type(port) is int and type(described_port) is int and port != described_port)):
                            raise Blocked('directory_inconsistent')
                        if (not isinstance(host, str) or not DNS.fullmatch(host) or host != host.lower()
                                or not isinstance(described_host, str) or type(described_port) is not int
                                or type(port) is not int or not 1 <= port <= 65535
                                or not isinstance(addresses, list) or not 1 <= len(addresses) <= 8
                                or len(set(addresses)) != len(addresses)
                                or not all(ipaddress.ip_address(address).is_global for address in addresses)):
                            continue
                        entries.append((-score, identifier, identity, dict(purpose='gatewayWSS', scheme='wss', host=host, port=port, addresses=addresses)))
                    if node['role'] == 'ExitGateway' and node['supported_roles']['exit_nr'] is True:
                        requester = description['network_requester']['address']
                        if isinstance(requester, str) and RECIPIENT.fullmatch(requester) and requester.split('@')[1] == identity:
                            exits.append((-score, identifier, requester))
                except (ValueError, KeyError, TypeError):
                    continue
            if previous is not None:
                entries = [row for row in entries if digest(row[2].encode()) == previous['entrySHA256']]
                exits = [row for row in exits if digest(row[2].encode()) == previous['requesterSHA256']]
            if not entries or not exits:
                raise Blocked('directory_no_current_pair')
            selected_entry, selected_exit = min(entries), min(exits)
            identity_bytes(selected_entry[2])
            if publication_pending:
                # All schema, row, identity, role and previous-pair checks ran;
                # this batch is still rejected, never returned as a selection.
                raise DirectoryFreshnessFailure('directory_publication_pending', freshness)
            # Only unused identities may choose among the highest-ranked
            # entries in this one validated directory. No pair rotation on
            # resume, no new lookup, no parallel contacts.
            self.initial_entries = tuple((row[2], row[3]) for row in sorted(entries)[:3]) if previous is None else ()
            self.entry = selected_entry[2]
            self.requester = selected_exit[2]
            self.endpoints = ROOTS + [selected_entry[3]]
            self.epoch = e['total_elapsed_epochs']
            self.expires = int(end - 60)
            self.parts = [digest(encoded(value[name])) for name in ['basic', 'described', 'epoch']]
            self.fingerprints = dict(entrySHA256=digest(self.entry.encode()), requesterSHA256=digest(self.requester.encode()))
            self.captured = time.monotonic()
        except (KeyError, TypeError, ValueError, OverflowError) as exc:
            raise Blocked('directory_invalid') from exc
    def require_current(self):
        if time.monotonic() - self.captured > CAPTURE_FRESH_SECONDS or time.time() >= self.expires:
            raise Blocked('directory_expired')

def identity_bytes(value: str) -> list[int]:
    if not re.fullmatch(BASE58, value):
        raise Blocked('gateway_identity')
    alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
    number = 0
    for character in value:
        number = number * 58 + alphabet.index(character)
    raw = b'\0' * (len(value) - len(value.lstrip('1'))) + (number.to_bytes((number.bit_length() + 7) // 8, 'big') if number else b'')
    if len(raw) != 32:
        raise Blocked('gateway_identity')
    return list(raw)


GATEWAY_TCP_SECONDS = 2.0
GATEWAY_SECURE_SECONDS = 8.0
GATEWAY_CONTACT_SECONDS = GATEWAY_TCP_SECONDS + GATEWAY_SECURE_SECONDS
GATEWAY_PREFLIGHT_SECONDS = 18.0
_PREFLIGHT_DIAGNOSTIC_LOCK = threading.Lock()
_PREFLIGHT_DIAGNOSTIC_FRAMES = 0


def _gateway_preflight_report(phase, event, started, limit, failure_class='none'):
    """Best-effort closed-schema metadata only, never a current/permission check."""
    global _PREFLIGHT_DIAGNOSTIC_FRAMES
    if os.environ.get('YNX_RUNTIME_DIAGNOSTICS') != '1':
        return
    with _PREFLIGHT_DIAGNOSTIC_LOCK:
        if _PREFLIGHT_DIAGNOSTIC_FRAMES >= 32:
            return
        _PREFLIGHT_DIAGNOSTIC_FRAMES += 1
    try:
        elapsed = min(600000, max(0, round((time.monotonic() - started) * 1000)))
        cap = min(8000, max(0, round(limit * 1000)))
        raw = (f'YNX_GATEWAY_STEP phase={phase} event={event} elapsed_ms={elapsed} '
               f'limit_ms={cap} class={failure_class}').encode('ascii')
        value = gateway_step_record(raw)
        if value is not None:
            value['boottime'] = round(time.clock_gettime(time.CLOCK_BOOTTIME), 3)
            value['operation'] = 'preflight'
            # Reuse the existing bounded nonblocking diagnostic writer. No
            # new destination, raw SDK logging, readiness or deadline action.
            write_runtime_summary(encoded(value) + b'\n')
    except (Cancelled, Blocked):
        raise
    except Exception:
        # This helper calls no authority/identity/cancellation function. An
        # observation failure cannot replace the actual handshake outcome.
        return


def _gateway_websocket_upgrade(tls, host, port, until, check):
    """One unauthenticated HTTP upgrade; never send or consume Nym frames."""
    key = base64.b64encode(os.urandom(16))
    authority = host if port == 443 else f'{host}:{port}'
    request = (f'GET / HTTP/1.1\r\nHost: {authority}\r\nConnection: Upgrade\r\n'
               'Upgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ').encode('ascii') + key + b'\r\n\r\n'
    def wait(read):
        while True:
            check()
            delay = min(.1, until - time.monotonic())
            if delay <= 0:
                raise TimeoutError()
            ready = select.select([tls] if read else [], [] if read else [tls], [tls], delay)
            if any(ready):
                return
    def operation(call):
        while True:
            check()
            if time.monotonic() >= until:
                raise TimeoutError()
            try:
                return call()
            except ssl.SSLWantReadError:
                wait(True)
            except ssl.SSLWantWriteError:
                wait(False)
    pending = memoryview(request)
    while pending:
        sent = operation(lambda: tls.send(pending))
        if not 0 < sent <= len(pending):
            raise OSError('gateway upgrade write failed')
        pending = pending[sent:]
    response = bytearray()
    # Read just the headers. An immediately following gateway frame must
    # remain unread; this connection never starts Nym authentication.
    while len(response) < 16384 and not response.endswith(b'\r\n\r\n'):
        byte = operation(lambda: tls.recv(1))
        if not byte:
            raise OSError('gateway upgrade closed')
        response.extend(byte)
    if not response.endswith(b'\r\n\r\n'):
        return False
    lines = bytes(response[:-4]).split(b'\r\n')
    status = lines[0].split(b' ', 2)
    if len(status) < 2 or status[:2] != [b'HTTP/1.1', b'101']:
        return False
    if len(lines) - 1 > 124:  # tungstenite's MAX_HEADERS
        return False
    headers = {}
    for line in lines[1:]:
        name, separator, value = line.partition(b':')
        if (not separator or not re.fullmatch(rb"[!#$%&'*+.^_`|~0-9A-Za-z-]+", name)
                or any(byte < 32 and byte != 9 or byte == 127 for byte in value)):
            return False
        headers.setdefault(name.lower(), []).append(value.strip(b' \t'))
    expected = base64.b64encode(hashlib.sha1(key + b'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest())
    if (len(headers.get(b'upgrade', [])) != 1 or headers[b'upgrade'][0].lower() != b'websocket'
            or len(headers.get(b'connection', [])) != 1
            or headers[b'connection'][0].lower() != b'upgrade'
            or headers.get(b'sec-websocket-accept') != [expected]
            or b'sec-websocket-protocol' in headers or b'sec-websocket-extensions' in headers):
        return False
    check()
    return time.monotonic() < until


def gateway_handshake(endpoint, until, check):
    """Numeric TCP + verified TLS + one WSS upgrade, without profile/auth data."""
    host, port = endpoint['host'], endpoint['port']
    if (endpoint.get('purpose') != 'gatewayWSS' or endpoint.get('scheme') != 'wss'
            or not DNS.fullmatch(host) or host != host.lower()
            or type(port) is not int or not 1 <= port <= 65535):
        raise Blocked('gateway_binding')
    # One contact window across numeric addresses; never recreate it per peer.
    end = min(until, time.monotonic() + GATEWAY_CONTACT_SECONDS)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.load_verify_locations(cafile='/etc/ssl/certs/ca-certificates.crt')
    for literal in endpoint['addresses']:
        check()
        if time.monotonic() >= end:
            break
        ip = ipaddress.ip_address(literal)
        if (not ip.is_global or ip.is_multicast or '%' in literal
                or getattr(ip, 'ipv4_mapped', None) is not None):
            raise Blocked('gateway_binding')
        connect_end = min(end, time.monotonic() + GATEWAY_TCP_SECONDS)
        def wait(sock, read, deadline):
            while True:
                check()
                delay = min(.1, deadline - time.monotonic())
                if delay <= 0:
                    raise TimeoutError()
                r, w, x = select.select([sock] if read else [], [] if read else [sock], [sock], delay)
                if r or w or x:
                    return
        connected = False
        phase, started, cap = 'tcp', time.monotonic(), GATEWAY_TCP_SECONDS
        try:
            with socket.socket(socket.AF_INET if ip.version == 4 else socket.AF_INET6, socket.SOCK_STREAM) as sock:
                sock.setblocking(False)
                _gateway_preflight_report(phase, 'start', started, cap)
                check()
                if time.monotonic() >= connect_end:
                    continue
                error = sock.connect_ex((str(ip), port))
                if error in (errno.EINPROGRESS, errno.EWOULDBLOCK, errno.EINTR):
                    wait(sock, False, connect_end)
                    error = sock.getsockopt(socket.SOL_SOCKET, socket.SO_ERROR)
                if error or time.monotonic() >= connect_end:
                    event = 'timeout' if time.monotonic() >= connect_end else 'failed'
                    _gateway_preflight_report(phase, event, started, cap, 'none' if event == 'timeout' else 'io')
                    continue
                connected = True
                _gateway_preflight_report(phase, 'complete', started, cap)
                check()
                phase, started = 'secure_upgrade', time.monotonic()
                secure_end = min(end, started + GATEWAY_SECURE_SECONDS)
                cap = max(0., secure_end - started)
                _gateway_preflight_report(phase, 'start', started, cap)
                check()
                if time.monotonic() >= secure_end:
                    return False
                with ctx.wrap_socket(sock, server_hostname=host, do_handshake_on_connect=False) as tls:
                    while time.monotonic() < secure_end:
                        check()
                        try:
                            tls.do_handshake()
                        except ssl.SSLWantReadError:
                            wait(tls, True, secure_end)
                        except ssl.SSLWantWriteError:
                            wait(tls, False, secure_end)
                        else:
                            if time.monotonic() >= secure_end:
                                _gateway_preflight_report(phase, 'timeout', started, cap)
                                return False
                            valid = _gateway_websocket_upgrade(tls, host, port, secure_end, check)
                            _gateway_preflight_report(phase, 'complete' if valid else 'failed', started, cap,
                                                      'none' if valid else 'http')
                            check()
                            return valid and time.monotonic() < secure_end
                    _gateway_preflight_report(phase, 'timeout', started, cap)
                    return False
        except OSError as error:
            timeout = isinstance(error, TimeoutError)
            failure_class = 'none' if timeout else ('tls' if isinstance(error, ssl.SSLError) else 'io')
            _gateway_preflight_report(phase, 'timeout' if timeout else 'failed', started, cap, failure_class)
            # Once TCP connected, reject TLS/HTTP failure without repeating an
            # Upgrade on another address. Cancellation/policy errors propagate.
            if connected:
                return False
    return False


def gateway_state(raw: bytes, selection: Selection):
    rows = parse_json(raw)
    if not isinstance(rows, list) or len(rows) > 4096:
        raise Blocked('gateway_readback')
    expected = identity_bytes(selection.entry)
    matches = []
    seen = set()
    for row in rows:
        identity = row.get('identity') if isinstance(row, dict) else None
        if (not isinstance(identity, list) or len(identity) != 32
                or not all(type(v) is int and 0 <= v <= 255 for v in identity)
                or tuple(identity) in seen):
            raise Blocked('gateway_readback')
        seen.add(tuple(identity))
        if identity == expected:
            matches.append(row)
    if not matches:
        return dict(registered=False, active=False)
    row = matches[0]
    gateway = selection.endpoints[-1]
    host, port = gateway['host'], gateway['port']
    authorities = [f'wss://{host}:{port}'] + ([f'wss://{host}'] if port == 443 else [])
    if (row.get('typ') != 'remote' or type(row.get('active')) is not bool
            or row.get('fallback_endpoint', 'missing') is not None
            or row.get('endpoint') not in [p + suffix for p in authorities for suffix in ['', '/']]):
        raise Blocked('gateway_binding')
    return dict(registered=True, active=row['active'])

class Startup:
    def __init__(self, selection, address_sha256, port=PORT):
        require_port(port)
        self.port = port
        self.selection = selection
        self.address_sha256 = address_sha256
        self.marker = self.address = self.consumed = self.listener = self.provider = False
        self.failure = None
    def line(self, raw):
        try:
            text = raw.decode('utf-8', 'strict').strip()
        except UnicodeError:
            self.failure = 'backend_output_invalid'
            return
        if PRIVATE.search(raw):
            self.failure = 'backend_output_invalid'
            return
        if text.endswith('Client startup finished!'):
            self.marker = True
        token = 'The address of this client is: '
        if token in text:
            value = text.split(token, 1)[1].strip()
            if not RECIPIENT.fullmatch(value) or value.split('@')[1] != self.selection.entry or digest(value.encode()) != self.address_sha256:
                self.failure = 'profile_identity_changed'
            else:
                self.address = True
        token = 'YNX runtime contract ynx-mixnet-v1 applied; provider='
        if token in text:
            if text.split(token, 1)[1].strip() != self.selection.requester:
                self.failure = 'requester_changed'
            else:
                self.provider = True
        token = 'YNX_LISTENER_CONFIG '
        if token in text:
            expected = (f'anon=true bind={HOST}:{self.port} connection_start_surbs=20 per_request_surbs=3 packet=Mix '
                'provider_interface={"type":"Versioned","version":3} socks_protocol={"type":"Versioned","version":3}')
            if text.split(token, 1)[1] != expected:
                self.failure = 'listener_configuration'
            else:
                self.listener = True
        token = 'YNX_CONSUMED_CONFIG '
        if token in text:
            fields = text.split(token, 1)[1].split()
            parsed = dict(part.split('=', 1) for part in fields if '=' in part)
            expected = dict(anon='true', credentials_enabled='false', dkg_client_created='false', bind=f'{HOST}:{self.port}',
                            packet='Mix', poisson_disabled='false', loop_cover_disabled='false')
            if (len(fields) != len(parsed) or set(parsed) != set(expected) | {'per_hop_ms', 'send_ms', 'cover_ms'}
                    or any(parsed.get(key) != value for key, value in expected.items())
                    or not all(parsed[key].isdigit() for key in ['per_hop_ms', 'send_ms', 'cover_ms'])):
                self.failure = 'runtime_configuration'
            else:
                self.consumed = True
    @property
    def ready(self):
        return not self.failure and all((self.marker, self.address, self.consumed, self.listener, self.provider))

def process_birth(pid):
    text = (Path('/proc') / str(pid) / 'stat').read_text('ascii')
    fields = text.rsplit(')', 1)[1].split()
    return int(fields[1]), int(fields[2]), fields[19]

def gateway_write_pending_record(raw):
    match = re.fullmatch(rb'YNX_GATEWAY_WRITE_PENDING elapsed_ms=([1-9][0-9]{0,9})', raw)
    if match is None:
        return None
    elapsed = int(match[1])
    if not 5000 <= elapsed <= 4294967295:
        return None
    # Waiting is neither a failed write, transport delivery nor route readiness.
    return dict(event='gateway_write_pending', elapsed_ms=elapsed)

def directory_http_record(raw):
    # Fixed metadata only, after reqwest's automatic decoding. This never
    # supplies readiness, a directory, a retry or an HTTP-cache permission.
    if len(raw) > 512:
        return None
    match = re.fullmatch(
        rb'YNX_DIRECTORY_HTTP endpoint=(basic|described|epoch) page=(None|Some\(([0-9]{1,3})\)) '
        rb'length_hint=(unavailable|[0-9]{1,8}) encoding_view=(unavailable|identity|gzip|br|deflate|zstd|other) '
        rb'age=(unavailable|[0-9]{1,8}) cache=(unavailable|no_store|no_cache|private|public|other) '
        rb'validator=(unavailable|weak|strong|other) wire_bytes=unavailable', raw)
    if match is None:
        return None
    endpoint, page, number, length, encoding, age, cache, validator = match.groups()
    endpoint = endpoint.decode('ascii')
    page = None if page == b'None' else int(number)
    length = None if length == b'unavailable' else int(length)
    age = None if age == b'unavailable' else int(age)
    if ((endpoint == 'epoch') != (page is None)
            or (page is not None and page >= (400 if endpoint == 'described' else 80))
            or (length is not None and length > 67108864)
            or (age is not None and age > 31536000)):
        return None
    return dict(event='directory_http', endpoint=endpoint, page=page,
                length_hint=length, encoding_view=encoding.decode('ascii'), age=age,
                cache=cache.decode('ascii'), validator=validator.decode('ascii'), wire_bytes=None)

class Diagnostics:
    """Only the exact upstream fixed vocabulary; never retain an SDK line."""
    record = re.compile(
        r'directory endpoint=(basic|described|epoch) page=(None|Some\(([0-9]{1,3})\)) '
        r'phase=(Policy|ClientBuild|RequestBuild|AwaitHeaders|Body|Json|Complete) '
        r'elapsed_ms=([0-9]{1,9}) status=(None|Some\(([0-9]{3})\)) body_bytes=([0-9]{1,7})'
        r'(?: failure=(PolicyExpired|StepTimedOut|BodyIdleTimedOut|ClientBuild|RequestBuild|Status|BodyLimit|Json|'
        r'Transport \{ timeout: (?:true|false), connect: (?:true|false), body: (?:true|false), decode: (?:true|false) \}))?'
        r'(?=$|[\s\x1b])')
    gateway_codes = ('missing-reviewed-gateway-map', 'no-reviewed-peer', 'reviewed-policy-expired',
                     'tls-handshake-timeout', 'tls-or-wss-step-timeout', 'normal-tls-or-wss:', 'numeric-connect-timeout', 'numeric-connect:')
    selection_codes = {
        'Directory freshness stale': 'directory_stale',
        'Directory epoch rollover': 'directory_rollover',
        'Directory epoch metadata invalid': 'directory_epoch',
        'Directory timestamp invalid': 'directory_timestamp',
        'Protected directory policy expired': 'directory_policy_expired',
        'Missing directory total': 'directory_total_missing',
        'Invalid directory pagination': 'directory_pagination_invalid',
        'Missing directory rows': 'directory_rows_missing',
        'Directory count overflow': 'directory_count_overflow',
        'Directory changed during pagination': 'directory_changed_during_pagination',
        'Directory page mismatch': 'directory_page_mismatch',
        'Missing directory page rows': 'directory_page_rows_missing',
        'Incomplete directory': 'directory_incomplete',
        'Incomplete bounded directory': 'directory_bounded_incomplete',
        'Oversized directory snapshot': 'directory_snapshot_limit',
    }
    def __init__(self):
        self.pending = []
        self.last = None
        self.first_failure = None
        self.reason = None
        self.emitted = 0
        self.terminal_reason = None
        self.freshness_pending = None
        self.freshness_anchor = None
        self.sdk_stage = None
        self.control_failure = None
    def control(self, item):
        if item['event'] == 'sdk_stage':
            if item['transition'] == 'start':
                self.sdk_stage = item['stage']
                self.control_failure = None
            elif item['stage'] == self.sdk_stage:
                if item['transition'] == 'failed':
                    self.reason = self.reason or self.control_failure
                self.sdk_stage = None
                self.control_failure = None
        elif self.sdk_stage is not None and item['stage'] == self.sdk_stage and item['failure'] != 'none':
            self.control_failure = self.control_failure or CONTROL_FAILURES[item['failure']]
    # These are exact Display prefixes from the pinned official error enums,
    # accepted only in main's terminal stdout frame. Dynamic suffixes are dropped.
    terminal_exact = {
        'Failed to validate the loaded config': 'config_invalid',
        'Fail to bind address': 'listener_bind_failed',
        'SOCKS proxy error': 'socks_proxy_failed',
        'failed to resolve a query to nym API: Protected network rejected: request step timed out': 'control_step_timeout',
        'failed to resolve a query to nym API: Protected network rejected: policy deadline expired': 'control_policy_expired',
        'no gateways on network': 'gateway_none_available',
        'list of nym apis is empty': 'directory_apis_empty',
        'gateway connection was abruptly closed': 'gateway_connection_closed',
        'timed out while trying to establish gateway connection': 'gateway_connection_timeout',
        'failed to forward mix messages to gateway': 'gateway_forward_failed',
        'unexpected exit': 'backend_unexpected_exit',
        "the client doesn't have any gateway set as active": 'gateway_not_active',
        'gateway shared key is unavailable whilst we have full node information': 'gateway_key_unavailable',
        "the provided gateway details don't much the stored data": 'gateway_details_mismatch',
        'this client has performed gateway initialisation in another session': 'gateway_initialization_state',
        'there are no gateways supporting the wss protocol available': 'gateway_wss_unavailable',
        'Installed protected policy requires numeric-v2 final-config contract': 'runtime_policy_invalid',
        'Protected numeric contract requires installed runtime policy': 'runtime_policy_invalid',
        'YNX runtime contract rejects non-anonymous/paid/non-loopback/fast traffic config': 'runtime_configuration',
    }
    terminal_prefixes = {
        'I/O error: ': 'backend_io_failed',
        'resolution failed: ': 'resolution_failed',
        'failed to establish connection to gateway: ': 'gateway_connect_failed',
        'gateway client error (': 'gateway_client_error',
        'custom gateway client error: ': 'gateway_client_error',
        'failed to resolve a query to nym API: ': 'directory_query_failed',
        'validator client error: ': 'directory_query_failed',
        'experienced a failure with our reply surb persistent storage: ': 'reply_storage_failed',
        'experienced a failure with our cryptographic keys persistent storage: ': 'key_storage_failed',
        'experienced a failure with our gateways details storage: ': 'gateway_storage_failed',
        'experienced a failure with our credentials storage: ': 'credential_storage_failed',
        'Failed to load config for: ': 'config_load_failed',
    }
    def terminal_line(self, raw):
        if not raw.startswith(b'An error occurred: ') or len(raw) > 8192:
            return
        # UTF-8 details (if any) never leave this stack frame or enter storage.
        try:
            text = raw[len(b'An error occurred: '):].decode('utf-8')
        except UnicodeDecodeError:
            return
        if text.startswith('client-core error: '):
            text = text[len('client-core error: '):]
        reason = self.terminal_exact.get(text)
        if text == 'the current network topology seem to be insufficient to route any packets through:':
            reason = 'topology_insufficient'
        if reason is None:
            for prefix, code in self.terminal_prefixes.items():
                if text.startswith(prefix) and len(text) > len(prefix):
                    reason = code
                    break
        self.terminal_reason = self.terminal_reason or reason
    @staticmethod
    def directory_transport_reason(phase, bits):
        # These are reqwest's fixed error predicates, not a TCP reset, TLS or
        # certificate diagnosis. Ambiguous combinations keep the generic cause.
        if bits == (True, True, False, False):
            return 'directory_connect_timeout'
        if bits == (False, True, False, False):
            return 'directory_connect_failed'
        return {
            ('AwaitHeaders', (True, False, False, False)): 'directory_request_timeout',
            ('Body', (True, False, True, False)): 'directory_body_read_timeout',
            ('Body', (True, False, False, False)): 'directory_body_read_timeout',
            ('Body', (False, False, True, False)): 'directory_body_read_failed',
            ('Body', (False, False, False, True)): 'directory_decode_failed',
        }.get((phase, bits), 'directory_transport')

    def take_freshness(self):
        result, self.freshness_pending = self.freshness_pending, None
        return result
    def line(self, raw):
        freshness = freshness_record(raw)
        if freshness is not None:
            self.freshness_pending = freshness
            if self.freshness_anchor is None:
                self.freshness_anchor = (dict(freshness), time.monotonic(), time.time())
            return
        if len(raw) > 8192:
            return
        try:
            text = raw.decode('ascii')
        except UnicodeDecodeError:
            return
        match = self.record.search(text)
        if match:
            endpoint, page, number, phase, elapsed, status, code, size, failure = match.groups()
            item = dict(endpoint=endpoint, page=None if page == 'None' else int(number), phase=phase,
                        elapsed_ms=int(elapsed), status=None if status == 'None' else int(code),
                        body_bytes=int(size), failure=failure)
            if ((item['page'] is not None and item['page'] >= (400 if endpoint == 'described' else 80))
                    or item['body_bytes'] > 4194304
                    or (item['status'] is not None and not 100 <= item['status'] <= 599)
                    or (endpoint == 'epoch' and page != 'None')
                    or (endpoint != 'epoch' and page == 'None')):
                return
            retry = text[match.end():].strip() == 'event=retry'
            if retry:
                item['retry'] = True
            if failure and failure.startswith('Transport '):
                # A finite exact bit vocabulary, not an upstream error string.
                flags = re.findall(r'(timeout|connect|body|decode): (true|false)', failure)
                item['failure'] = 'Transport:' + ','.join(k + '=' + v for k, v in flags)
            if item != self.last:
                self.last = item
                if len(self.pending) < 32 and self.emitted < 512:
                    self.pending.append(item)
                    self.emitted += 1
            if failure and not retry and self.first_failure is None:
                self.first_failure = item
                reason = {
                    'BodyIdleTimedOut': 'directory_body_idle_timeout',
                    'StepTimedOut': 'directory_step_timeout', 'PolicyExpired': 'directory_policy_expired',
                    'Status': 'directory_http_status', 'BodyLimit': 'directory_body_limit',
                    'Json': 'directory_json_invalid', 'ClientBuild': 'directory_client_build',
                    'RequestBuild': 'directory_request_build',
                }.get(failure, 'directory_transport')
                if failure.startswith('Transport '):
                    reason = self.directory_transport_reason(phase, tuple(v == 'true' for _, v in flags))
                self.reason = self.reason or reason
            return
        # These are fixed upstream errors. Only their static codes leave this class.
        for literal, reason in self.selection_codes.items():
            if text.strip() in (literal, 'Error: ' + literal, 'An error occurred: ' + literal):
                if reason == 'directory_stale' and self.freshness_anchor is not None:
                    window = directory_window(self.freshness_anchor[0])
                    if window is not None and window[1] == 'directory_epoch_time_mismatch':
                        reason = window[1]
                self.reason = self.reason or reason
                return
        for literal in self.gateway_codes:
            if literal in text:
                self.reason = self.reason or {
                    'reviewed-policy-expired': 'gateway_policy_expired',
                    'tls-handshake-timeout': 'gateway_tls_timeout',
                    'tls-or-wss-step-timeout': 'gateway_tls_or_wss_timeout',
                    'normal-tls-or-wss:': 'gateway_tls_or_wss_failed',
                    'numeric-connect-timeout': 'gateway_tcp_timeout',
                    'numeric-connect:': 'gateway_tcp_failed',
                }.get(literal, 'gateway_policy_invalid')
                return
    def take(self):
        result, self.pending = self.pending, []
        return result


RUNTIME_SUMMARY_STAGES = frozenset("""
    socks_accepted connect_queued local_data_queued local_close_queued
    anonymous_prepared surb_requested surb_prepared provider_message
    provider_network_data client_channel_queued local_write lane_closed
    send_backpressure gateway_write_started gateway_write_completed
    gateway_write_stalled gateway_write_failed gateway_write_abandoned
    real_queue_accepted real_packet_dequeued ack_real_received ack_pending_removed
    ack_timer_started ack_timer_expired ack_timer_already_active ack_untracked
    ack_cover_received ack_invalid observation_limit
""".split())


class RuntimeSummary:
    """Latest existing anonymous samples, not totals inferred from their amount."""
    def __init__(self):
        self.started = time.monotonic()
        self.rows = {}
        self.samples = 0
        self.reported = False

    def observe(self, item):
        stage = item['stage']
        if stage not in RUNTIME_SUMMARY_STAGES:
            return
        relative = min(2**31 - 1, max(0, int(1000 * (time.monotonic() - self.started))))
        first = self.rows[stage][2] if stage in self.rows else relative
        self.rows[stage] = [item['count'], item['amount'], first, relative, item['peer']]
        self.samples = min(2**31 - 1, self.samples + 1)

    def encoded(self):
        return encoded(dict(event='nym_runtime_summary', samples=self.samples,
            columns=['stage', 'count', 'amount', 'first_ms', 'last_ms', 'peer'],
            rows=[[stage, *self.rows[stage]] for stage in sorted(self.rows)])) + b'\n'


def write_runtime_summary(raw, fd=2):
    """Best effort to an existing journal socket/pipe; never block shutdown.

    No log destination is opened or created. Socket DONTWAIT is per-call; pipe
    reopening gives this write its own flags without changing the owner's fd.
    """
    if not 0 < len(raw) <= 4096:
        return False
    owned = None
    try:
        info = os.fstat(fd)
        if stat.S_ISSOCK(info.st_mode):
            if not select.select([], [fd], [], 0)[1]:
                return False
            owned = os.dup(fd)
            with socket.socket(fileno=owned) as stream:
                owned = None
                return stream.send(raw, socket.MSG_DONTWAIT | socket.MSG_NOSIGNAL) == len(raw)
        if stat.S_ISFIFO(info.st_mode):
            owned = os.open('/proc/self/fd/' + str(fd), os.O_WRONLY | os.O_NONBLOCK | os.O_CLOEXEC)
            actual = os.fstat(owned)
            if (actual.st_dev, actual.st_ino) != (info.st_dev, info.st_ino):
                return False
            return os.write(owned, raw) == len(raw)
        return False
    except (OSError, ValueError):
        return False
    finally:
        if owned is not None:
            os.close(owned)


EXEC_STAGES = frozenset(('directory', 'initializing', 'gateway_list', 'gateway_add',
                         'gateway_switch', 'runtime', 'unknown'))
EXEC_IDENTITY_BOOL_FIELDS = frozenset(('sameDevice', 'sameInode', 'sourceFDMatches',
    'procFDMatches', 'observedIsController', 'procSelfPIDMatches', 'childBirthMatches'))


def exec_stage(argv, startup):
    if startup is not None:
        return 'runtime'
    names = {'ynx-reviewed-directory': 'directory', 'init': 'initializing',
             'list-gateways': 'gateway_list', 'add-gateway': 'gateway_add',
             'switch-gateway': 'gateway_switch'}
    return next((names[arg] for arg in argv[1:] if type(arg) is str and arg in names), 'unknown')


def exec_identity_observation(process, expected, source_fd, observed, birth, started, stage):
    """Diagnostic equality only. Never re-read child exe or authorize a process."""
    fields = ('st_dev', 'st_ino', 'st_uid', 'st_mode', 'st_nlink', 'st_size', 'st_mtime_ns', 'st_ctime_ns')
    def same_file(read):
        try:
            actual = read()
            return all(getattr(actual, key) == getattr(expected, key) for key in fields)
        except (OSError, ValueError, AttributeError):
            return None
    try:
        parent = Path('/proc/self/exe').stat()
        is_parent = (observed.st_dev, observed.st_ino) == (parent.st_dev, parent.st_ino)
    except (OSError, ValueError):
        is_parent = None
    try:
        self_pid = int(Path('/proc/self/stat').read_text('ascii').split(' ', 1)[0]) == os.getpid()
    except (OSError, ValueError, UnicodeError):
        self_pid = None
    try:
        same_birth = process_birth(process.pid) == birth
    except (OSError, ValueError, Blocked, IndexError):
        same_birth = None
    try:
        state = 'not_reaped' if process.poll() is None else 'reaped'
    except (OSError, ValueError):
        state = 'unknown'
    return dict(stage=stage, sameDevice=observed.st_dev == expected.st_dev,
        sameInode=observed.st_ino == expected.st_ino,
        sourceFDMatches=same_file(lambda: os.fstat(source_fd)),
        procFDMatches=same_file(lambda: Path('/proc/self/fd/' + str(source_fd)).stat()),
        observedIsController=is_parent, procSelfPIDMatches=self_pid, childBirthMatches=same_birth,
        childState=state, launchElapsedMs=min(2**31-1, max(0, int(1000*(time.monotonic()-started)))))


EXEC_HANDOFF_SECONDS = 0.25


def confirm_exec_handoff(process, expected, source_fd, birth, first, observation,
                         check, cancelled, started):
    """Confirm only a bound controller-to-approved-image transition, never another image."""
    required = {'sameDevice': True, 'sameInode': False, 'sourceFDMatches': True,
                'procFDMatches': True, 'observedIsController': True,
                'procSelfPIDMatches': True, 'childBirthMatches': True,
                'childState': 'not_reaped'}
    failure = 'backend_executable_mismatch'
    if (not callable(check) or cancelled is None or type(observation) is not dict
            or first.st_dev != expected.st_dev or first.st_ino == expected.st_ino
            or any(type(observation.get(key)) is not type(value) or observation[key] != value
                   for key, value in required.items())):
        raise Blocked(failure)
    end = started + EXEC_HANDOFF_SECONDS
    fields = ('st_dev', 'st_ino', 'st_uid', 'st_mode', 'st_nlink', 'st_size', 'st_mtime_ns', 'st_ctime_ns')
    controller = (first.st_dev, first.st_ino)
    approved = (expected.st_dev, expected.st_ino)
    def bound():
        check()  # Original caller's cancellation, owner, source, resource and policy deadline.
        if cancelled.is_set():
            raise Cancelled
        if time.monotonic() >= end or process.poll() is not None:
            raise Blocked(failure)
        if (birth[:2] != (os.getpid(), os.getpgrp()) or process_birth(process.pid) != birth
                or int(Path('/proc/self/stat').read_text('ascii').split(' ', 1)[0]) != os.getpid()):
            raise Blocked(failure)
        for current in (os.fstat(source_fd), Path('/proc/self/fd/' + str(source_fd)).stat()):
            if any(getattr(current, key) != getattr(expected, key) for key in fields):
                raise Blocked(failure)
        current = Path('/proc/self/exe').stat()
        if (current.st_dev, current.st_ino) != controller:
            raise Blocked(failure)
        if process_birth(process.pid) != birth or process.poll() is not None:
            raise Blocked(failure)
        if cancelled.is_set():
            raise Cancelled
        if time.monotonic() >= end:
            raise Blocked(failure)
    try:
        while True:
            bound()
            current = (Path('/proc') / str(process.pid) / 'exe').stat()
            image = (current.st_dev, current.st_ino)
            if image == approved:
                bound()  # No late, cancelled or rebound success, even after a matching snapshot.
                return
            if image != controller:
                raise Blocked(failure)
            if cancelled.wait(min(.005, max(0, end - time.monotonic()))):
                raise Cancelled
    except (OSError, ValueError, IndexError, AttributeError):
        raise Blocked(failure) from None

class Child:
    """One original Popen, independent bounded streams, no exported SDK log."""
    def __init__(self, owner, argv, limit, startup=None, identity_check=None):
        self.owner = owner
        self.limit = limit
        self.startup = startup
        self.gateway_step_operation = exec_stage(argv, startup)
        self.diagnostics = Diagnostics()
        self.diagnostic_budget = (512 if owner.environment.get('YNX_RUNTIME_DIAGNOSTICS') == '1' else 0)
        self.gateway_step_budget = 32 if self.diagnostic_budget else 0
        self.runtime_summary = RuntimeSummary() if self.diagnostic_budget and startup is not None else None
        self.data = bytearray()
        self.failure = None
        self.eof = [False, False]
        self.counts = [0, 0]
        self.lock = threading.Lock()
        self.threads = []
        self.exec_identity = None
        # Metadata preparation can cross the caller's original stop/deadline.
        # Reuse that guard immediately before the one owned launch.
        if identity_check is not None:
            identity_check()
        launch_started = time.monotonic()
        self.process = subprocess.Popen(argv, executable='/proc/self/fd/' + str(owner.supply.fd),
            pass_fds=(owner.supply.fd,), env=owner.environment, cwd=owner.root,
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            close_fds=True, umask=0o077, start_new_session=False, bufsize=0)
        # Adopt before identity checks or reader creation can fail. No shell,
        # grandchild, separate session or detached process is ever introduced.
        owner.child = self
        try:
            self.birth = process_birth(self.process.pid)
            if owner.chain_upstream:
                owner.upstream_owner.require_child(self.process.pid)
            if self.birth[:2] != (os.getpid(), os.getpgrp()):
                raise Blocked('backend_parent_identity')
            try:
                actual = (Path('/proc') / str(self.process.pid) / 'exe').stat()
            except FileNotFoundError:
                # Linux tears down mm (and hence /proc/PID/exe) before it
                # publishes the wait status. Popen has already exec'd our
                # verified fd. Only an original, reaped, finite command may
                # return data in this case. Never adopt a live unverified PID.
                try:
                    self.process.wait(timeout=.12)
                except subprocess.TimeoutExpired:
                    raise Blocked('backend_executable_unconfirmed') from None
                if startup is not None:
                    raise Blocked('runtime_exited_before_identity')
            else:
                if (actual.st_dev, actual.st_ino) != (owner.supply.stat.st_dev, owner.supply.stat.st_ino):
                    try:
                        self.exec_identity = exec_identity_observation(self.process, owner.supply.stat,
                            owner.supply.fd, actual, self.birth, launch_started, exec_stage(argv, startup))
                    except Exception:
                        pass  # Optional diagnostics can never replace this original refusal.
                    if self.exec_identity is None:
                        raise Blocked('backend_executable_mismatch')
                    confirm_exec_handoff(self.process, owner.supply.stat, owner.supply.fd, self.birth,
                        actual, self.exec_identity, identity_check, getattr(owner, 'cancelled', None), launch_started)
            # Popen/identity reads can also outlive the guard. This applies to
            # the ordinary matched image, not only an exec-handoff mismatch.
            # The child is already adopted; rejection still drains both pipes.
            if identity_check is not None:
                identity_check()
        finally:
            # A rejected launch also needs both streams drained and joined.
            # Otherwise normal exit is misreported as uncertain cleanup.
            for index, stream in enumerate([self.process.stdout, self.process.stderr]):
                worker = threading.Thread(target=self.drain, args=(index, stream), daemon=True)
                worker.start()
                self.threads.append(worker)
    def drain(self, index, stream):
        partial = bytearray()
        cap = self.limit if index == 0 and self.startup is None else 1024**2
        try:
            while True:
                chunk = stream.read(65536)
                if not chunk:
                    break
                with self.lock:
                    self.counts[index] += len(chunk)
                    if self.counts[index] > cap:
                        self.failure = self.failure or 'backend_output_limit'
                partial.extend(chunk)
                while b'\n' in partial:
                    position = partial.index(10)
                    line = bytes(partial[:position])
                    del partial[:position + 1]
                    self.line(index, line, True)
                line_limit = self.limit if self.startup is None and index == 0 else 8192
                if len(partial) > line_limit:
                    with self.lock:
                        self.failure = self.failure or 'backend_output_limit'
                    partial.clear()
            if partial:
                self.line(index, bytes(partial), False)
        except (OSError, ValueError):
            with self.lock:
                self.failure = self.failure or 'backend_output_read_failed'
        finally:
            stream.close()
            with self.lock:
                self.eof[index] = True
    def line(self, index, line, terminated):
        with self.lock:
            if self.failure:
                return
            if PRIVATE.search(line):
                self.failure = 'backend_output_invalid'
                self.data.clear()
                return
            if terminated:
                if index == 1 and line.startswith(b'YNX_GATEWAY_STEP '):
                    if getattr(self, 'diagnostic_budget', 0) and self.gateway_step_budget:
                        item = gateway_step_record(line)
                        if item is not None:
                            self.diagnostic_budget -= 1
                            self.gateway_step_budget -= 1
                            item['boottime'] = round(time.clock_gettime(time.CLOCK_BOOTTIME), 3)
                            item['operation'] = getattr(self, 'gateway_step_operation', 'unknown')
                            # Never block the reader or change route status on a full journal.
                            try:
                                write_runtime_summary(encoded(item) + b'\n')
                            except OSError:
                                pass
                    return
                if index == 1 and line.startswith(b'YNX_GATEWAY_WRITE_PENDING '):
                    item = gateway_write_pending_record(line)
                    if item is not None and getattr(self, 'diagnostic_budget', 0):
                        self.diagnostic_budget -= 1
                        item['boottime'] = round(time.clock_gettime(time.CLOCK_BOOTTIME), 3)
                        try:
                            os.write(2, encoded(item) + b'\n')
                        except OSError:
                            pass
                    return
                if index == 1 and line.startswith(b'YNX_DIRECTORY_HTTP '):
                    item = directory_http_record(line)
                    if item is not None and getattr(self, 'diagnostic_budget', 0):
                        self.diagnostic_budget -= 1
                        item['boottime'] = round(time.clock_gettime(time.CLOCK_BOOTTIME), 3)
                        try:
                            os.write(2, encoded(item) + b'\n')
                        except OSError:
                            pass
                    return
                if index == 1 and line.startswith(b'YNX_FLOW_STATE '):
                    item = flow_record(line)
                    if item is not None and getattr(self, 'diagnostic_budget', 0):
                        self.diagnostic_budget -= 1
                        item['boottime'] = round(time.clock_gettime(time.CLOCK_BOOTTIME), 3)
                        try:
                            os.write(2, encoded(item) + b'\n')
                        except OSError:
                            pass
                    return
                if index == 1 and line.startswith((b'YNX_CONTROL_HTTP ', b'YNX_SDK_STAGE ')):
                    item = control_record(line)
                    if item is not None:
                        self.diagnostics.control(item)
                        if getattr(self, 'diagnostic_budget', 0):
                            self.diagnostic_budget -= 1
                            item['boottime'] = round(time.clock_gettime(time.CLOCK_BOOTTIME), 3)
                            try:
                                os.write(2, encoded(item) + b'\n')
                            except OSError:
                                pass
                    return
                if index == 1 and line.startswith(b'YNX_RUNTIME_EVENT '):
                    summary = getattr(self, 'runtime_summary', None)
                    if summary is not None or getattr(self, 'diagnostic_budget', 0):
                        item = runtime_record(line)
                        if item and summary is not None:
                            summary.observe(item)
                        if getattr(self, 'diagnostic_budget', 0):
                            self.diagnostic_budget -= 1
                            if item:
                                item['boottime'] = round(time.clock_gettime(time.CLOCK_BOOTTIME), 3)
                                try:
                                    os.write(2, encoded(item) + b'\n')
                                except OSError:
                                    pass
                    return
                # Upstream main logs stderr AND prints its terminal error to stdout.
                # Parse each complete stream line independently, never concatenate.
                self.diagnostics.line(line)
                if index == 0:
                    self.diagnostics.terminal_line(line)
            if self.startup is not None:
                if not terminated:
                    return  # Partial EOF cannot become official readiness.
                self.startup.line(line)
            elif index == 0:
                value = line + (b'\n' if terminated else b'')
                if len(self.data) + len(value) > self.limit:
                    self.failure = 'backend_output_limit'
                else:
                    self.data.extend(value)
    def require_output(self):
        with self.lock:
            if self.failure:
                raise Blocked(self.failure)
            if self.startup and self.startup.failure:
                raise Blocked(self.startup.failure)
    def terminal(self, phase):
        # A poll/wait result is process evidence, never output EOF or success.
        code = self.process.returncode
        with self.lock:
            return dict(phase=phase, exit_code=code if code is not None and code >= 0 else None,
                        signal=-code if code is not None and code < 0 else None,
                        reaped=code is not None, stdout_eof=self.eof[0], stderr_eof=self.eof[1])
    def reaped_output(self, check=None):
        if self.process.poll() is None:
            raise Blocked('backend_not_reaped')
        # One total drain budget for both independent streams; owner cancellation,
        # original lease and resource checks remain live while waiting for EOF.
        deadline = time.monotonic() + 2
        while any(worker.is_alive() for worker in self.threads):
            if check is not None:
                check()
            left = deadline - time.monotonic()
            if left <= 0:
                raise Blocked('backend_output_unknown')
            for worker in self.threads:
                worker.join(timeout=min(.02, max(0, deadline - time.monotonic())))
        if check is not None:
            check()
        self.require_output()
        with self.lock:
            if not all(self.eof):
                raise Blocked('backend_output_unknown')
            result = bytes(self.data)
            self.data.clear()
            return result
    def emit_runtime_summary(self):
        # Session calls only after stop confirmed both drain threads finished.
        summary = getattr(self, 'runtime_summary', None)
        if (summary is None or summary.reported or not summary.samples
                or self.process.returncode is None or not all(self.eof)
                or any(worker.is_alive() for worker in self.threads)):
            return False
        summary.reported = True
        return write_runtime_summary(summary.encoded())
    def stop(self):
        forced = False
        for number, seconds in [(signal.SIGINT, 2), (signal.SIGTERM, 1), (signal.SIGKILL, 1)]:
            if self.process.poll() is not None:
                break
            try:
                self.process.send_signal(number)
            except ProcessLookupError:
                pass
            try:
                self.process.wait(timeout=seconds)
            except subprocess.TimeoutExpired:
                continue
            if number == signal.SIGKILL:
                forced = True
        if self.process.poll() is None:
            return False
        # A final poll can reap SIGKILL after its wait timed out, or observe
        # an external kill. Dual EOF confirms retirement, not graceful cleanup.
        forced = forced or self.process.returncode == -signal.SIGKILL
        for worker in self.threads:
            worker.join(timeout=.5)
        with self.lock:
            return not forced and all(self.eof) and not any(worker.is_alive() for worker in self.threads)

def listener_inode(rows, uid, port=PORT):
    require_port(port)
    found = None
    expected = f'0100007F:{port:04X}'
    for row in rows:
        fields = row.split()
        if not fields or fields[0] == 'sl':
            continue
        if len(fields) < 10:
            raise Blocked('listener_unconfirmed')
        if fields[3] != '0A' or fields[1].rsplit(':', 1)[1] != f'{port:04X}':
            continue
        if (found is not None or fields[1] != expected or fields[7] != str(uid)
                or not fields[9].isdigit() or int(fields[9]) == 0):
            raise Blocked('listener_conflict')
        found = int(fields[9])
    return found

def kernel_listener(child=None, port=PORT):
    require_port(port)
    try:
        with open('/proc/net/tcp', encoding='ascii') as rows:
            inode = listener_inode(rows, os.geteuid(), port)
        with open('/proc/net/tcp6', encoding='ascii') as rows:
            for row in rows:
                fields = row.split()
                if not fields or fields[0] == 'sl':
                    continue
                if len(fields) < 10:
                    raise Blocked('listener_unconfirmed')
                if fields[3] == '0A' and fields[1].rsplit(':', 1)[1] == f'{port:04X}':
                    raise Blocked('listener_conflict')
        if child is not None and inode is not None:
            pid = child.process.pid
            if child.process.poll() is not None or process_birth(pid) != child.birth:
                raise Blocked('backend_exited')
            target = f'socket:[{inode}]'
            matched = False
            for path in (Path('/proc') / str(pid) / 'fd').iterdir():
                try:
                    matched |= os.readlink(path) == target
                except FileNotFoundError:
                    continue
            if not matched or process_birth(pid) != child.birth or child.process.poll() is not None:
                raise Blocked('listener_identity')
        return inode
    except (OSError, ValueError, IndexError) as exc:
        raise Blocked('listener_unconfirmed') from exc

def lock_runtime(root):
    if os.geteuid() == 0 or os.getuid() != os.geteuid():
        raise Blocked('wrong_user')
    private_directory(root)
    fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise Blocked('session_in_use') from exc
        return fd
    except BaseException:
        os.close(fd)
        raise

class RuntimeLease:
    """Informational countdown for one existing policy; never a renewal token."""
    def __init__(self, monotonic_deadline, wall_deadline, limiter):
        self.monotonic_deadline = monotonic_deadline
        self.wall_deadline = wall_deadline
        self.limiter = limiter
        self.remaining = MAX_SESSION_SECONDS

    def notice(self):
        # Match the original two expiry checks. A wall-clock rollback or repeated
        # frame cannot make the already announced lifetime increase.
        remaining = min(self.monotonic_deadline - time.monotonic(),
                        self.wall_deadline - time.time(), self.remaining)
        self.remaining = max(0, math.floor(remaining))
        return dict(remainingSeconds=self.remaining, limiter=self.limiter, renewable=False)


def emit(state, pid, progress, reason='', phase='', directory=None, port=PORT, terminal=None, freshness=None, lease=None, directory_retry=None, exec_identity=None, before_write=None):
    require_port(port)
    value = dict(state=state, pid=pid, progress=progress, reason=reason)
    if phase:
        value['phase'] = phase
    if directory is not None:
        value['directory'] = directory
    if terminal is not None:
        value['terminal'] = terminal
    if freshness is not None:
        value['freshness'] = freshness
    if lease is not None:
        if (state not in ('ready', 'heartbeat') or type(lease) is not dict
                or set(lease) != {'remainingSeconds', 'limiter', 'renewable'}
                or type(lease['remainingSeconds']) is not int
                or not 0 <= lease['remainingSeconds'] <= MAX_SESSION_SECONDS
                or type(lease['limiter']) is not str
                or lease['limiter'] not in ('directory_epoch', 'session_duration')
                or lease['renewable'] is not False):
            raise Blocked('runtime_lease_metadata')
        value['lease'] = lease
    if directory_retry is not None:
        if (state != 'bootstrapping' or phase != 'directory' or reason != 'directory_rollover_waiting'
                or type(directory_retry) is not dict
                or set(directory_retry) != {'attempt', 'afterSeconds', 'remainingSeconds', 'previousReason'}
                or type(directory_retry['attempt']) is not int or directory_retry['attempt'] != 2
                or type(directory_retry['afterSeconds']) is not int
                or type(directory_retry['remainingSeconds']) is not int
                or not 0 <= directory_retry['afterSeconds'] < directory_retry['remainingSeconds'] <= SESSION_SECONDS
                or type(directory_retry['previousReason']) is not str
                or directory_retry['previousReason'] not in ('directory_rollover', 'directory_epoch_time_mismatch', 'directory_stale')):
            raise Blocked('directory_retry_metadata')
        value['directoryRetry'] = directory_retry
    if exec_identity is not None:
        if (state != 'blocked' or reason != 'backend_executable_mismatch'
                or type(exec_identity) is not dict
                or set(exec_identity) != EXEC_IDENTITY_BOOL_FIELDS | {'stage', 'childState', 'launchElapsedMs'}
                or type(exec_identity['sameDevice']) is not bool or type(exec_identity['sameInode']) is not bool
                or any(exec_identity[key] is not None and type(exec_identity[key]) is not bool
                       for key in EXEC_IDENTITY_BOOL_FIELDS)
                or type(exec_identity['stage']) is not str or exec_identity['stage'] not in EXEC_STAGES
                or type(exec_identity['childState']) is not str
                or exec_identity['childState'] not in ('not_reaped', 'reaped', 'unknown')
                or type(exec_identity['launchElapsedMs']) is not int
                or not 0 <= exec_identity['launchElapsedMs'] <= 2**31-1):
            raise Blocked('exec_identity_metadata')
        value['execIdentity'] = exec_identity
    if state in ['ready', 'heartbeat']:
        value.update(host=HOST, port=port, remoteDNS=True)
    raw = encoded(value) + b'\n'
    if len(raw) > 4096:
        raise Blocked('owner_closed')
    if before_write is not None:
        if state not in ('ready', 'heartbeat') or not callable(before_write):
            raise Blocked('runtime_notice_guard')
        before_write()  # Last synchronous gate after encoding, before the nonblocking pipe write.
    try:
        if os.write(1, raw) != len(raw):
            raise Blocked('owner_closed')
    except OSError as exc:
        raise Blocked('owner_closed') from exc

def profile_config(root, profile_id, port=PORT):
    require_port(port)
    profile = root / '.nym/socks5-clients' / profile_id
    for directory in [root, root / '.nym', root / '.nym/socks5-clients', profile, profile / 'config', profile / 'data']:
        private_directory(directory)
    raw, _ = file_bytes(profile / 'config/config.toml', 131072, os.geteuid(), 0o600)
    try:
        value = tomllib.loads(raw.decode())
        client, socks, paths = value['core']['client'], value['core']['socks5'], value['storage_paths']
        if (client['id'] != profile_id or client['disabled_credentials_mode'] is not True
                or socks['bind_address'] != f'{HOST}:{port}' or socks['send_anonymously'] is not True):
            raise Blocked('profile_configuration')
        names = dict(private_identity_key_file='private_identity.pem', public_identity_key_file='public_identity.pem',
                     private_encryption_key_file='private_encryption.pem', public_encryption_key_file='public_encryption.pem', ack_key_file='ack_key.pem')
        for key, name in names.items():
            if paths['keys'][key] != str(profile / 'data' / name):
                raise Blocked('profile_path')
            # Attribute metadata only. Never open, read or hash private key files.
            info = (profile / 'data' / name).lstat()
            if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_nlink != 1
                    or stat.S_IMODE(info.st_mode) != 0o600):
                raise Blocked('profile_metadata')
        for key, name in dict(credentials_database='credentials_database.db', credential_requests_database='credential_requests.db',
                              reply_surb_database='persistent_reply_store.sqlite', gateway_registrations='gateways_registrations.sqlite').items():
            if paths[key] != str(profile / 'data' / name):
                raise Blocked('profile_path')
        return digest(raw)
    except (KeyError, TypeError, ValueError, UnicodeError) as exc:
        raise Blocked('profile_configuration') from exc

def require_port(port):
    if type(port) is not int or port not in (PORT, UPSTREAM_PORT):
        raise Blocked('listener_configuration')


def proc_bytes(pid, leaf, maximum=65536):
    # Kernel metadata only. No environment, file content from an fd, user profile or key is read.
    with (Path('/proc') / str(pid) / leaf).open('rb') as stream:
        value = stream.read(maximum + 1)
    if len(value) > maximum:
        raise Blocked('upstream_parent_unconfirmed')
    return value


def process_uids(pid):
    status = proc_bytes(pid, 'status').decode('ascii')
    rows = [line.split()[1:] for line in status.splitlines() if line.startswith('Uid:')]
    if len(rows) != 1 or len(rows[0]) != 4 or not all(part.isdecimal() for part in rows[0]):
        raise Blocked('upstream_parent_unconfirmed')
    return tuple(int(part) for part in rows[0])


class UpstreamOwner:
    """Bind the already installed foreground service; no service activation or permission issuance."""
    attributes = ('st_dev', 'st_ino', 'st_uid', 'st_mode', 'st_nlink', 'st_size', 'st_mtime_ns', 'st_ctime_ns')
    argv = b'/usr/bin/python3\0-I\0-B\0/usr/lib/ynx-browser/guest/uplink.py\0'

    def __init__(self, root, parent_pid):
        if root != UPSTREAM_ROOT:
            raise Blocked('upstream_runtime_directory')
        try:
            account = pwd.getpwnam(UPSTREAM_ACCOUNT)
        except KeyError as exc:
            raise Blocked('upstream_account_unavailable') from exc
        self.uid = account.pw_uid
        if self.uid == 0 or (os.getuid(), os.geteuid()) != (self.uid, self.uid):
            raise Blocked('upstream_wrong_user')
        if os.getpgrp() != os.getpid() or os.getsid(0) != os.getpid():
            raise Blocked('upstream_session_identity')
        private_directory(root)
        self.parent_pid = parent_pid
        self.parent_birth = None
        self.reader_fd = None
        try:
            self.python = Path('/usr/bin/python3').stat()
            self.script = UPSTREAM_ENTRY.lstat()
            self.directories = {path: path.lstat() for path in (UPSTREAM_ENTRY.parent.parent, UPSTREAM_ENTRY.parent)}
            if any(not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022
                   for info in self.directories.values()):
                raise Blocked('upstream_launcher_unavailable')
            for info in (self.python, self.script):
                if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_nlink != 1 or info.st_mode & 0o022:
                    raise Blocked('upstream_launcher_unavailable')
            self.pipe = os.fstat(1)
            if not stat.S_ISFIFO(self.pipe.st_mode) or self.pipe.st_uid != self.uid:
                raise Blocked('upstream_parent_pipe_unconfirmed')
            self.require_current()
        except PermissionError as exc:
            raise Blocked('upstream_parent_metadata_denied') from exc
        except FileNotFoundError as exc:
            raise Blocked('upstream_launcher_or_parent_missing') from exc
        except (OSError, ValueError, IndexError, UnicodeError) as exc:
            raise Blocked('upstream_parent_unconfirmed') from exc

    @staticmethod
    def same_file(actual, expected):
        return all(getattr(actual, key) == getattr(expected, key) for key in UpstreamOwner.attributes)

    def pipe_reader(self):
        expected = f'pipe:[{self.pipe.st_ino}]'
        directory = Path('/proc') / str(self.parent_pid) / 'fd'
        if self.reader_fd is None:
            try:
                descriptors = list(directory.iterdir())
            except PermissionError as exc:
                raise Blocked('upstream_parent_pipe_metadata_denied') from exc
            if len(descriptors) > 1024:
                raise Blocked('upstream_parent_pipe_unconfirmed')
        else:
            descriptors = [directory / self.reader_fd]
        for descriptor in descriptors:
            if not descriptor.name.isdecimal():
                continue
            try:
                if os.readlink(descriptor) != expected:
                    continue
                flags = proc_bytes(self.parent_pid, 'fdinfo/' + descriptor.name, 4096).decode('ascii')
            except FileNotFoundError:
                continue
            except PermissionError as exc:
                raise Blocked('upstream_parent_pipe_metadata_denied') from exc
            rows = [line.split()[1:] for line in flags.splitlines() if line.startswith('flags:')]
            if (len(rows) == 1 and len(rows[0]) == 1 and re.fullmatch(r'[0-7]+', rows[0][0])
                    and int(rows[0][0], 8) & os.O_ACCMODE == os.O_RDONLY):
                self.reader_fd = descriptor.name
                return
        raise Blocked('upstream_parent_pipe_unconfirmed')

    def require_current(self):
        try:
            if (os.getuid(), os.geteuid()) != (self.uid, self.uid) or os.getppid() != self.parent_pid:
                raise Blocked('upstream_parent_changed')
            if os.getpgrp() != os.getpid() or os.getsid(0) != os.getpid():
                raise Blocked('upstream_session_identity')
            current = process_birth(self.parent_pid)
            if current[0] != 1 or (self.parent_birth is not None and current != self.parent_birth):
                raise Blocked('upstream_parent_changed')
            if process_uids(self.parent_pid) != (self.uid,) * 4 or process_uids(os.getpid()) != (self.uid,) * 4:
                raise Blocked('upstream_parent_identity')
            if proc_bytes(self.parent_pid, 'cmdline', 4096) != self.argv:
                raise Blocked('upstream_parent_identity')
            if (not self.same_file(Path('/proc').joinpath(str(self.parent_pid), 'exe').stat(), self.python)
                    or not self.same_file(Path('/usr/bin/python3').stat(), self.python)
                    or not self.same_file(UPSTREAM_ENTRY.lstat(), self.script)
                    or any(not self.same_file(path.lstat(), info) for path, info in self.directories.items())):
                raise Blocked('upstream_parent_changed')
            expected = ('0::' + UPSTREAM_CGROUP + '\n').encode()
            if proc_bytes(self.parent_pid, 'cgroup', 4096) != expected or proc_bytes(os.getpid(), 'cgroup', 4096) != expected:
                raise Blocked('upstream_service_unconfirmed')
            group = Path('/sys/fs/cgroup' + UPSTREAM_CGROUP)
            for path, directory in [(group, True), (group/'cgroup.procs', False)]:
                info = path.lstat()
                if (not (stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode))
                        or info.st_uid != 0 or info.st_mode & 0o022):
                    raise Blocked('upstream_service_unconfirmed')
            pipe = os.fstat(1)
            if not stat.S_ISFIFO(pipe.st_mode) or (pipe.st_dev, pipe.st_ino, pipe.st_uid) != (self.pipe.st_dev, self.pipe.st_ino, self.uid):
                raise Blocked('upstream_parent_pipe_unconfirmed')
            self.pipe_reader()
            if process_birth(self.parent_pid) != current:
                raise Blocked('upstream_parent_changed')
            self.parent_birth = current
        except PermissionError as exc:
            # Yama/proc restrictions are a real boundary, never disabled or retried through another channel.
            raise Blocked('upstream_parent_metadata_denied') from exc
        except FileNotFoundError as exc:
            raise Blocked('upstream_parent_lost') from exc
        except (OSError, ValueError, IndexError, UnicodeError) as exc:
            raise Blocked('upstream_parent_unconfirmed') from exc

    def require_child(self, pid):
        try:
            if (process_uids(pid) != (self.uid,) * 4
                    or process_birth(pid)[:2] != (os.getpid(), os.getpgrp())):
                raise Blocked('upstream_backend_identity')
        except PermissionError as exc:
            raise Blocked('upstream_backend_metadata_denied') from exc
        except (OSError, ValueError, UnicodeError) as exc:
            raise Blocked('upstream_backend_unconfirmed') from exc


class Session:
    def __init__(self, root, timeout, session_seconds=SESSION_SECONDS, chain_upstream=False, new_reply_session=False, directory_format="json"):
        if type(chain_upstream) is not bool:
            raise Blocked('upstream_configuration')
        if type(new_reply_session) is not bool:
            raise Blocked('reply_session_action')
        if type(directory_format) is not str or directory_format not in ('json', 'bincode'):
            raise Blocked('directory_representation')
        self.directory_format = directory_format
        self.new_reply_session = new_reply_session
        self.reused_complete = False
        self.runtime_view = None
        self.chain_upstream = chain_upstream
        self.port = UPSTREAM_PORT if chain_upstream else PORT
        self.upstream_owner = None
        if type(session_seconds) is not int or not 1 <= session_seconds <= MAX_SESSION_SECONDS:
            raise Blocked('session_duration')
        self.session_seconds = session_seconds
        self.last_directory = None
        self.last_freshness = None
        self.terminal_result = None
        self.mutation_attempted = False
        self.root = root
        self.timeout = timeout
        self.cancelled = threading.Event()
        self.parent_pid = os.getppid()
        self.child = None
        self.supply = None
        self.lock = None
        self.scratch = None
        self.selection = None
        self.profile_id = None
        self.complete = None
        self.ready = False
        self.refreshes = 0
        self._directory_cleanup_unknown = False
        self._last_directory_terminal = None
        self._directory_freshness_reported = False
        self.last_heartbeat = 0.0
        self.runtime_lease = None
        self.last_resource = 0.0
        self.owner = select.poll()
        self.owner.register(1, select.POLLHUP | select.POLLERR | select.POLLNVAL)
        self.environment = None
    def notify(self, state, reason='', phase='', *, before_write=None):
        lease = (self.runtime_lease.notice() if (self.ready or state == 'ready') and state in ('ready', 'heartbeat')
                 and self.runtime_lease is not None else None)
        extra = {'lease': lease} if lease is not None else {}
        if before_write is not None:
            extra['before_write'] = before_write
        if state == 'blocked' and reason == 'backend_executable_mismatch' and self.child is not None:
            observed = getattr(self.child, 'exec_identity', None)
            if observed is not None:
                extra['exec_identity'] = observed
        emit(state, self.child.process.pid if self.child else None, 100 if state in ('ready', 'heartbeat') else 0, reason, phase,
             self.last_directory if state == 'blocked' else None, self.port,
             self.terminal_result if state == 'blocked' else None,
             self.last_freshness if state == 'blocked' else None, **extra)
    def notify_runtime(self, state, child, listener, deadline, wall_end):
        if state not in ('ready', 'heartbeat'):
            raise ValueError('runtime notice')
        self.check(deadline)
        if child.process.poll() is not None or kernel_listener(child, self.port) != listener:
            raise Blocked('listener_changed')
        self.check(deadline)  # Source/control/resource validity may change during the kernel read.
        def current():
            # No filesystem walk or listener query after this point. The kernel
            # read above and JSON encoding may both have consumed the deadline.
            if self.cancelled.is_set():
                raise Cancelled
            if self.child is not child:
                raise Blocked('listener_changed')
            if self.parent_pid != os.getppid() or self.owner.poll(0):
                raise Blocked('owner_closed')
            child.require_output()
            with child.lock:
                if all(child.eof):
                    raise Blocked('backend_output_closed')
            if child.process.poll() is not None:
                raise Blocked('listener_changed')
            if self.cancelled.is_set():
                raise Cancelled
            if time.monotonic() >= deadline:
                raise Blocked('policy_expired' if self.ready else 'bootstrap_timeout')
            if time.time() >= wall_end:
                raise Blocked('policy_expired')
        current()
        self.notify(state, 'bootstrap_complete' if state == 'ready' else 'process_listener_live',
                    before_write=current)

    def _check_owner_deadline(self, deadline, timeout_reason):
        if self.parent_pid != os.getppid() or self.owner.poll(0):
            raise Blocked('owner_closed')
        if time.monotonic() >= deadline:
            if timeout_reason == 'directory_total_timeout':
                raise Blocked(self.directory_deadline_reason(timeout_reason))
            raise Blocked('policy_expired' if self.ready else 'bootstrap_timeout')

    def check(self, deadline, *, timeout_reason=None, directory_wall_end=None):
        if self.cancelled.is_set():
            raise Cancelled
        if self.upstream_owner is not None:
            self.upstream_owner.require_current()
            if self.child is not None and self.child.process.poll() is None:
                self.upstream_owner.require_child(self.child.process.pid)
        self._check_owner_deadline(deadline, timeout_reason)
        if self.supply:
            self.supply.require_current()
        if self.runtime_view is not None:
            self.require_runtime_view()
        if self.child:
            self.child.require_output()
            if timeout_reason == 'directory_total_timeout':
                if directory_wall_end is not None and time.time() >= directory_wall_end:
                    raise Blocked(self.directory_deadline_reason('directory_policy_expired'))
                with self.child.lock:
                    anchor = self.child.diagnostics.freshness_anchor
                    first_reason = self.child.diagnostics.reason
                if anchor is not None:
                    window = directory_window(anchor[0])
                    if (window is not None and
                            (time.monotonic() >= anchor[1] + window[0]
                             or time.time() >= anchor[2] + window[0])):
                        self.last_freshness = anchor[0]
                        raise Blocked(first_reason if first_reason is not None else window[1])
        if time.monotonic() - self.last_resource >= 1:
            self.last_resource = time.monotonic()
            if shutil_free(self.root) < 128 * 1024**2:
                raise Blocked('runtime_space')
            owned = 0
            for directory, names, files in os.walk(self.root, followlinks=False):
                for name in names + files:
                    path = Path(directory) / name
                    try:
                        info = path.lstat()
                    except FileNotFoundError:
                        continue
                    if stat.S_ISLNK(info.st_mode):
                        raise Blocked('runtime_path')
                    if stat.S_ISREG(info.st_mode):
                        owned += info.st_blocks * 512
                if owned > MAX_OWNED_BYTES:
                    raise Blocked('runtime_disk_limit')
            if self.child and self.child.process.poll() is None:
                status = (Path('/proc') / str(self.child.process.pid) / 'status').read_text('ascii')
                match = re.search(r'^VmRSS:\s+([0-9]+) kB$', status, re.M)
                if match and int(match[1]) * 1024 > MAX_RSS:
                    raise Blocked('backend_rss_limit')
        # Source/config/resource reads above may consume the caller's remaining
        # window. They cannot carry a new launch or handshake across cancellation,
        # owner loss or that same absolute deadline. Do not repeat the reads or
        # create a replacement budget here.
        if self.cancelled.is_set():
            raise Cancelled
        self._check_owner_deadline(deadline, timeout_reason)
        if directory_wall_end is not None and time.time() >= directory_wall_end:
            raise Blocked(self.directory_deadline_reason('directory_policy_expired'))
    def directory_deadline_reason(self, fallback):
        if self.child is not None:
            self.child.require_output()
            with self.child.lock:
                # Only a decoded error from this child's directory operation
                # can precede the controller deadline. Retry notices cannot.
                reason = self.child.diagnostics.reason
            if reason is not None and reason.startswith('directory_'):
                return reason
        # The absolute budget is not evidence of idle transport or failure
        # at the last observed HTTP phase. Keep that frame unchanged.
        return fallback
    def policy(self, directory=False):
        run_id = str(uuid.uuid4())
        issued = int(time.time())
        expires = issued + (SESSION_SECONDS if directory else self.session_seconds)
        value = dict(schema='YNX_NYM_REVIEWED_NETWORK_V1', runID=run_id,
                     stage='directory-bootstrap' if directory else 'route-runtime',
                     issuedAt=issued, expiresAt=expires, endpoints=ROOTS if directory else self.selection.endpoints)
        if directory:
            value['networkDefaultsSHA256'] = BOOTSTRAP_SOURCE
        else:
            self.selection.require_current()
            expires = min(expires, self.selection.expires)
            value.update(expiresAt=expires, directoryEpoch=self.selection.epoch,
                         directorySHA256=self.selection.parts, entryIdentity=self.selection.entry)
        path = self.scratch / ('policy-' + run_id + '.json')
        raw = write_new(path, value)
        end = time.monotonic() + max(0, expires - time.time())
        return ['--no-banner', '--ynx-reviewed-network', str(path), '--ynx-reviewed-network-sha256', digest(raw), '--ynx-reviewed-run-id', run_id], end, expires
    def observations(self, child):
        with child.lock:
            records = child.diagnostics.take()
            failure = child.diagnostics.first_failure
            freshness = child.diagnostics.take_freshness()
        if freshness is not None:
            self.last_freshness = freshness
            emit('bootstrapping', child.process.pid, 0, 'directory_freshness', 'directory', freshness=freshness)
            self._directory_freshness_reported = True
        for record in records:
            self.last_directory = record
            emit('bootstrapping', child.process.pid, 0, 'directory_observation', 'directory', record)
        if failure is not None:
            self.last_directory = failure
    def command(self, arguments, until, limit, phase, directory=False, local=False):
        timeout_reason = 'directory_total_timeout' if directory else None
        self.check(until, timeout_reason=timeout_reason)
        if local:
            prefix, deadline, wall_end = ['--no-banner'], until, None
        else:
            prefix, policy_end, wall_end = self.policy(directory)
            deadline = min(until, policy_end)
        self.supply.require_current()
        self.terminal_result = None
        def identity_check():
            self.check(deadline, timeout_reason=timeout_reason,
                       directory_wall_end=wall_end if phase == 'directory' else None)
            if wall_end is not None and time.time() >= wall_end:
                raise Blocked(self.directory_deadline_reason('directory_policy_expired')
                              if phase == 'directory' else 'policy_expired')
        identity_check()  # Revoke before Popen as well as during a bound exec handoff.
        child = Child(self, [str(BINARY), *prefix, *arguments], limit, None, identity_check)
        self.notify('bootstrapping', phase=phase)
        while child.process.poll() is None:
            self.observations(child)
            self.check(deadline, timeout_reason=timeout_reason,
                       directory_wall_end=wall_end if phase == 'directory' else None)
            if wall_end is not None and time.time() >= wall_end:
                raise Blocked(self.directory_deadline_reason('directory_policy_expired')
                              if phase == 'directory' else 'policy_expired')
            self.cancelled.wait(.05)
        code, raw = self.finish_child(child, phase, deadline, wall_end)
        if code != 0:
            raise Blocked(self.exit_reason(child, phase, code))
        if directory:
            self._last_directory_terminal = child.terminal('directory')
        self.child = None
        return raw, child.process.pid
    def finish_child(self, child, phase, deadline, wall_end=None):
        code = child.process.wait()
        timeout_reason = 'directory_total_timeout' if phase == 'directory' else None
        def current():
            self.check(deadline, timeout_reason=timeout_reason,
                       directory_wall_end=wall_end if phase == 'directory' else None)
            if wall_end is not None and time.time() >= wall_end:
                raise Blocked(self.directory_deadline_reason('directory_policy_expired')
                              if phase == 'directory' else 'policy_expired')
        finished = False
        try:
            raw = child.reaped_output(current)
            self.observations(child)
            current()
            finished = True
            return code, raw
        finally:
            self.terminal_result = child.terminal(phase) if not finished or code != 0 or phase == 'runtime' else None
    @staticmethod
    def exit_reason(child, phase, code):
        if code == 0:
            return 'backend_exited' if phase == 'runtime' else 'backend_failed'
        return (child.diagnostics.reason or child.diagnostics.terminal_reason
                or ('backend_signalled' if code < 0 else None)
                or {'directory': 'directory_transport', 'initializing': 'initialization_failed',
                    'gateway': 'gateway_failed', 'runtime': 'backend_exited'}.get(phase, 'backend_failed'))
    def _rollover_pause(self, anchor, deadline, reason):
        """Rejection-only scheduling; no old snapshot or endpoint is accepted."""
        if reason not in ('directory_rollover', 'directory_epoch_time_mismatch', 'directory_stale'):
            return None
        fresh, mono, wall = anchor
        if (type(fresh) is not dict or set(fresh) != {'epoch_elapsed_s', 'epoch_remaining_s', 'refresh_age_s', 'epoch_delta'}
                or type(fresh['epoch_delta']) is not int or fresh['epoch_delta'] != 0
                or any(type(fresh[k]) not in (int, float) or not math.isfinite(fresh[k])
                       for k in ('epoch_elapsed_s', 'epoch_remaining_s', 'refresh_age_s'))):
            return None
        elapsed, remaining = fresh['epoch_elapsed_s'], fresh['epoch_remaining_s']
        span = elapsed + remaining
        if (elapsed < 0 or not -300 <= remaining <= DIRECTORY_RESERVE_SECONDS
                or not 599.998 <= span <= 86400.002 or not -60 <= fresh['refresh_age_s'] <= span + 300
                or (reason == 'directory_stale' and remaining > 0)):
            return None
        now_mono, now_wall = time.monotonic(), time.time()
        pause = (max(now_mono + 5, mono + max(0, remaining) + 5),
                 max(now_wall + 5, wall + max(0, remaining) + 5))
        delay = max(pause[0] - now_mono, pause[1] - now_wall)
        # Do not wait for a boundary we cannot reach, or knowingly launch with
        # no remaining GET budget. The original absolute deadline never moves.
        return pause if delay + 1 < deadline - now_mono else None

    def _retire_directory(self, child, reason):
        if self.child is not child or child.owner is not self or child.startup is not None:
            raise Blocked(reason)
        clean = child.stop()
        self.terminal_result = child.terminal('directory')
        if (not clean or child.process.poll() is None or not all(child.eof)
                or any(worker.is_alive() for worker in child.threads)):
            self._directory_cleanup_unknown = True
            raise Blocked(reason)
        child.require_output()
        with child.lock:
            consumed = child.counts[0]
            child.data.clear()  # Discard every partial byte; never combine batches.
        self.child = None
        return consumed, self.terminal_result

    def _wait_directory_rollover(self, anchor, deadline, reason, terminal):
        if self.child is not None or self.mutation_attempted:
            raise Blocked(reason)
        pause = self._rollover_pause(anchor, deadline, reason)
        if pause is None:
            raise Blocked(reason)
        if (terminal is None or terminal.get('phase') != 'directory'
                or terminal.get('reaped') is not True or terminal.get('stdout_eof') is not True
                or terminal.get('stderr_eof') is not True):
            raise Blocked(reason)
        now = time.monotonic()
        hint = dict(attempt=2, afterSeconds=math.ceil(max(pause[0] - now, pause[1] - time.time())),
                    remainingSeconds=math.ceil(deadline - now), previousReason=reason)
        emit('bootstrapping', None, 0, 'directory_rollover_waiting', 'directory',
             port=self.port, terminal=terminal, directory_retry=hint)
        while True:
            try:
                self.check(deadline, timeout_reason='directory_total_timeout')
            except Blocked as exc:
                if str(exc) == 'directory_total_timeout':
                    raise Blocked('directory_rollover_wait_timeout') from exc
                raise
            now = time.monotonic()
            delay = max(0, pause[0] - now, pause[1] - time.time())
            if delay == 0:
                return
            if delay + 1 >= deadline - now:
                raise Blocked('directory_rollover_wait_timeout')
            self.cancelled.wait(min(.05, delay))

    def directory(self, until, previous=None):
        self.selection = None
        self.last_directory = None
        # Both controller recoveries share this original two-attempt, byte and
        # absolute time budget. Rust still owns its existing transport retries.
        deadline = min(until, time.monotonic() + SESSION_SECONDS)
        remaining = 16 * 1024**2
        for attempt in range(2):
            self.last_freshness = None
            self._last_directory_terminal = None
            self._directory_freshness_reported = False
            original_environment = self.environment
            previous_child = self.child
            failure = None
            try:
                self.environment = dict(original_environment, YNX_DIRECTORY_OUTPUT=self.directory_format)
                raw, directory_pid = self.command(['ynx-reviewed-directory'], deadline, remaining, 'directory', directory=True)
            except Blocked as exc:
                failure = exc
            finally:
                self.environment = original_environment
            if failure is not None:
                child = self.child
                anchor = None
                if child is not None and child is not previous_child:
                    with child.lock:
                        anchor = child.diagnostics.freshness_anchor
                if (attempt != 0 or self.mutation_attempted or anchor is None
                        or self._rollover_pause(anchor, deadline, str(failure)) is None):
                    raise failure
                self.last_freshness = anchor[0]
                if not self._directory_freshness_reported:
                    emit('bootstrapping', child.process.pid, 0, 'directory_freshness', 'directory', freshness=anchor[0])
                    self._directory_freshness_reported = True
                consumed, terminal = self._retire_directory(child, str(failure))
                remaining -= consumed
                if remaining <= 0:
                    raise failure
                self._wait_directory_rollover(anchor, deadline, str(failure), terminal)
                continue
            remaining -= len(raw)
            try:
                candidate = Selection(raw, previous)
            except Blocked as exc:
                if isinstance(exc, DirectoryFreshnessFailure):
                    self.last_freshness = exc.freshness
                    anchor = (dict(exc.freshness), time.monotonic(), time.time())
                    if (attempt == 0 and not self.mutation_attempted and remaining > 0
                            and self._rollover_pause(anchor, deadline, str(exc)) is not None):
                        del raw
                        if not self._directory_freshness_reported:
                            emit('bootstrapping', directory_pid, 0, 'directory_freshness', 'directory', freshness=exc.freshness)
                            self._directory_freshness_reported = True
                        self._wait_directory_rollover(anchor, deadline, str(exc), self._last_directory_terminal)
                        continue
                if (str(exc) != 'directory_publication_pending' or attempt != 0
                        or self.mutation_attempted or remaining <= 0):
                    raise
                del raw
                self.notify('bootstrapping', 'directory_publication_pending', 'directory')
                pause = min(deadline, time.monotonic() + 5)
                while time.monotonic() < pause:
                    self.check(deadline, timeout_reason='directory_total_timeout')
                    self.cancelled.wait(min(.05, max(0, pause - time.monotonic())))
                self.check(deadline, timeout_reason='directory_total_timeout')
                continue
            self.selection = candidate
            self.last_directory = None
            self.last_freshness = None
            return candidate
        raise Blocked('directory_publication_pending')
    def refresh_if_needed(self, until):
        self.selection.require_current()
        if time.monotonic() - self.selection.captured >= 75:
            if self.refreshes >= 1:
                raise Blocked('directory_expired')
            previous = self.selection.fingerprints
            self.refreshes += 1
            self.directory(until, previous)
    def planned(self):
        path = self.root / 'profile-planned.json'
        if path.exists():
            raw, _ = file_bytes(path, 4096, os.geteuid(), 0o600)
            plan = parse_json(raw)
            if (set(plan) != {'schema', 'profileID', 'operation'} or plan['schema'] != 'YNX_NYM_LINUX_PROFILE_PLANNED_1'
                    or not re.fullmatch(r'ynx-route-bundled-[a-f0-9-]{36}', plan['profileID'])
                    or str(uuid.UUID(plan['profileID'][18:])) != plan['profileID'][18:]
                    or str(uuid.UUID(plan['operation'])) != plan['operation']):
                raise Blocked('profile_state')
            return plan, raw
        plan = dict(schema='YNX_NYM_LINUX_PROFILE_PLANNED_1', profileID='ynx-route-bundled-' + str(uuid.uuid4()), operation=str(uuid.uuid4()))
        return plan, write_new(path, plan)
    def initial_gateway(self, until):
        """Establish reachability before writing intent. Never retry a mutation."""
        selected = self.selection
        if self.mutation_attempted or self.reused_complete or self.new_reply_session:
            raise Blocked('provisioning_unknown')
        def current():
            self.check(until)
            selected.require_current()
        current()
        self.notify('bootstrapping', 'gateway_preflight', 'checking_gateway')
        end = min(until, time.monotonic() + GATEWAY_PREFLIGHT_SECONDS)
        for entry, endpoint in selected.initial_entries:
            current()
            if time.monotonic() >= end:
                break
            identity_bytes(entry)
            if gateway_handshake(endpoint, min(end, time.monotonic() + GATEWAY_CONTACT_SECONDS), current):
                current()
                if time.monotonic() >= end:
                    break
                selected.entry = entry
                selected.fingerprints['entrySHA256'] = digest(entry.encode())
                selected.endpoints = ROOTS + [endpoint]
                selected.initial_entries = ()
                return
        current()
        raise Blocked('gateway_preflight_unreachable')
    def prepare_profile(self, plan, plan_raw, until):
        profile = self.root / '.nym/socks5-clients' / self.profile_id
        complete_path = self.root / 'profile-complete.json'
        unknown_path = self.root / 'profile-init-unknown.json'
        if complete_path.exists():
            raw, _ = file_bytes(complete_path, 8192, os.geteuid(), 0o600)
            value = parse_json(raw)
            expected = {'schema', 'profileID', 'planSHA256', 'intentSHA256', 'configSHA256', 'addressSHA256',
                        'sourceTreeSHA256', 'entrySHA256', 'requesterSHA256', 'initPID', 'initExitCode', 'childReaped'}
            if (not isinstance(value, dict) or set(value) != expected or value['schema'] != 'YNX_NYM_LINUX_PROFILE_COMPLETE_1'
                    or value['profileID'] != self.profile_id or value['planSHA256'] != digest(plan_raw)
                    or value['sourceTreeSHA256'] != PINS['sourceTreeSHA256'] or value['childReaped'] is not True
                    or type(value['initExitCode']) is not int or value['initExitCode'] != 0
                    or type(value['initPID']) is not int or value['initPID'] < 2
                    or not all(isinstance(value[name], str) and re.fullmatch(r'[a-f0-9]{64}', value[name])
                               for name in ['planSHA256', 'intentSHA256', 'configSHA256', 'addressSHA256', 'entrySHA256', 'requesterSHA256'])):
                raise Blocked('profile_state')
            intent, _ = file_bytes(unknown_path, 8192, os.geteuid(), 0o600)
            if digest(intent) != value['intentSHA256'] or profile_config(self.root, self.profile_id, self.port) != value['configSHA256']:
                raise Blocked('profile_changed')
            self.complete = value
            self.reused_complete = True
            self.directory(until, dict(entrySHA256=value['entrySHA256'], requesterSHA256=value['requesterSHA256']))
            return
        if self.new_reply_session:
            raise Blocked('reply_session_requires_completed_profile')
        if unknown_path.exists() or profile.exists():
            raise Blocked('provisioning_unknown')
        self.directory(until)
        self.initial_gateway(until)
        self.selection.require_current()
        self.check(until)
        if unknown_path.exists() or profile.exists():
            raise Blocked('provisioning_unknown')
        self.mutation_attempted = True
        intent = write_new(unknown_path, dict(schema='YNX_NYM_PROFILE_INIT_UNKNOWN_1', profileID=self.profile_id,
            operation=plan['operation'], planSHA256=digest(plan_raw)))
        arguments = ['init', '--id', self.profile_id, '--provider', self.selection.requester,
            '--gateway', self.selection.entry, '--host', HOST, '--port', str(self.port), '--force-tls-gateway',
            '--enabled-credentials-mode', 'false', '--use-reply-surbs', 'true', '--output', 'json']
        raw, pid = self.command(arguments, until, 65536, 'initializing')
        value = parse_json(raw)
        address = value.get('client_address') if isinstance(value, dict) else None
        if (not isinstance(value, dict) or value.get('id') != self.profile_id or value.get('gateway_id') != self.selection.entry
                or value.get('version') != '1.1.88' or value.get('fallback_listener', 'missing') is not None
                or value.get('socks5_listening_address') != f'{HOST}:{self.port}'
                or not isinstance(address, str) or not RECIPIENT.fullmatch(address) or address.split('@')[1] != self.selection.entry):
            raise Blocked('initialization_binding')
        config_sha = profile_config(self.root, self.profile_id, self.port)
        complete = dict(schema='YNX_NYM_LINUX_PROFILE_COMPLETE_1', profileID=self.profile_id,
            planSHA256=digest(plan_raw), intentSHA256=digest(intent), configSHA256=config_sha,
            addressSHA256=digest(address.encode()), sourceTreeSHA256=PINS['sourceTreeSHA256'],
            initPID=pid, initExitCode=0, childReaped=True, **self.selection.fingerprints)
        write_new(complete_path, complete)
        self.complete = complete
    def list_gateways(self, until):
        self.selection.require_current()
        raw, pid = self.command(['list-gateways', '--id', self.profile_id, '--output', 'json'], until, 1024**2, 'gateway', local=True)
        return gateway_state(raw, self.selection), raw, pid
    def reconcile_gateways(self, state, raw, pid):
        pending = []
        names = list(self.root.glob('gateway-*-intent.json'))
        if len(names) > 128:
            raise Blocked('gateway_state_limit')
        for path in names:
            intent_raw, _ = file_bytes(path, 8192, os.geteuid(), 0o600)
            intent = parse_json(intent_raw)
            if (set(intent) != {'schema', 'profileID', 'entrySHA256', 'operation', 'kind'}
                    or intent['schema'] != 'YNX_NYM_GATEWAY_UNKNOWN_1' or intent['profileID'] != self.profile_id
                    or intent['entrySHA256'] != self.selection.fingerprints['entrySHA256']
                    or str(uuid.UUID(intent['operation'])) != intent['operation']
                    or intent['kind'] not in ['add-gateway', 'switch-gateway']
                    or path.name != 'gateway-' + intent['operation'] + '-intent.json'):
                raise Blocked('gateway_state')
            stem = self.root / ('gateway-' + intent['operation'])
            effect_path = Path(str(stem) + '-effect.json')
            reconciled_path = Path(str(stem) + '-reconciled.json')
            if not effect_path.exists():
                raise Blocked('provisioning_unknown')
            effect_raw, _ = file_bytes(effect_path, 8192, os.geteuid(), 0o600)
            effect = parse_json(effect_raw)
            if (set(effect) != {'schema', 'intentSHA256', 'pid', 'exitCode', 'childReaped'}
                    or effect['schema'] != 'YNX_NYM_GATEWAY_EFFECT_EXIT_1'
                    or effect['intentSHA256'] != digest(intent_raw) or effect['childReaped'] is not True
                    or type(effect['pid']) is not int or effect['pid'] < 2
                    or type(effect['exitCode']) is not int or effect['exitCode'] != 0):
                raise Blocked('gateway_state')
            if reconciled_path.exists():
                saved_raw, _ = file_bytes(reconciled_path, 8192, os.geteuid(), 0o600)
                saved = parse_json(saved_raw)
                if (set(saved) != {'schema', 'intentSHA256', 'effectSHA256', 'readbackSHA256', 'pid'}
                        or saved['schema'] != 'YNX_NYM_GATEWAY_RECONCILED_1'
                        or saved['intentSHA256'] != digest(intent_raw) or saved['effectSHA256'] != digest(effect_raw)
                        or not re.fullmatch(r'[a-f0-9]{64}', saved['readbackSHA256'])
                        or type(saved['pid']) is not int or saved['pid'] < 2):
                    raise Blocked('gateway_state')
            elif state['registered'] and state['active']:
                write_new(reconciled_path, dict(schema='YNX_NYM_GATEWAY_RECONCILED_1', intentSHA256=digest(intent_raw),
                    effectSHA256=digest(effect_raw), readbackSHA256=digest(raw), pid=pid))
            else:
                pending.append(path)
        if pending:
            raise Blocked('provisioning_unknown')
    def ensure_gateway(self, until):
        self.refresh_if_needed(until)
        state, raw, pid = self.list_gateways(until)
        self.reconcile_gateways(state, raw, pid)
        if state['registered'] and state['active']:
            return
        if self.new_reply_session:
            raise Blocked('reply_session_requires_active_gateway')
        operation = str(uuid.uuid4())
        kind = 'switch-gateway' if state['registered'] else 'add-gateway'
        intent = dict(schema='YNX_NYM_GATEWAY_UNKNOWN_1', profileID=self.profile_id,
            entrySHA256=self.selection.fingerprints['entrySHA256'], operation=operation, kind=kind)
        path = self.root / ('gateway-' + operation + '-intent.json')
        self.selection.require_current()
        self.check(until)
        self.mutation_attempted = True
        intent_raw = write_new(path, intent)
        args = [kind, '--id', self.profile_id, '--gateway-id', self.selection.entry]
        if kind == 'add-gateway':
            args += ['--force-tls-gateway', '--output', 'json']
        _, pid = self.command(args, until, 65536, 'gateway')
        write_new(self.root / ('gateway-' + operation + '-effect.json'), dict(schema='YNX_NYM_GATEWAY_EFFECT_EXIT_1',
            intentSHA256=digest(intent_raw), pid=pid, exitCode=0, childReaped=True))
        state, raw, pid = self.list_gateways(until)
        self.reconcile_gateways(state, raw, pid)
        if not state['registered'] or not state['active']:
            raise Blocked('gateway_not_active')
    def prepare_runtime_view(self):
        # An explicit new online session, never an error-triggered recovery or
        # permission to inspect/purge/restore the old reply store. Caller must
        # already have reaped the previous backend and confirmed its cleanup.
        if not self.new_reply_session:
            return
        if self.runtime_view is not None:
            raise Blocked('reply_session_already_prepared')
        if not self.reused_complete or self.complete is None:
            raise Blocked('reply_session_requires_completed_profile')
        if self.mutation_attempted:
            raise Blocked('reply_session_requires_no_mutation')
        if profile_config(self.root, self.profile_id, self.port) != self.complete['configSHA256']:
            raise Blocked('profile_changed')
        original_path = self.root/'.nym/socks5-clients'/self.profile_id/'config/config.toml'
        raw, _ = file_bytes(original_path, 131072, os.geteuid(), 0o600)
        if digest(raw) != self.complete['configSHA256']:
            raise Blocked('profile_changed')
        original = tomllib.loads(raw.decode())
        home = Path(tempfile.mkdtemp(prefix='reply-session-', dir=self.scratch))
        directories = [home]
        for relative in ['.nym', '.nym/socks5-clients', '.nym/socks5-clients/'+self.profile_id,
                         '.nym/socks5-clients/'+self.profile_id+'/config', 'reply-data']:
            directory = home/relative
            directory.mkdir(mode=0o700)
            directories.append(directory)
        reply = home/'reply-data/persistent_reply_store.sqlite'
        lines = raw.decode().splitlines(keepends=True)
        active = False
        matches = 0
        for index, line in enumerate(lines):
            if line.lstrip().startswith('['):
                active = bool(re.fullmatch(r'\s*\[storage_paths\]\s*(?:#.*)?', line.strip()))
            if active and re.match(r"\s*(?:reply_surb_database|\"reply_surb_database\"|'reply_surb_database')\s*=", line):
                matches += 1
                lines[index] = 'reply_surb_database = '+json.dumps(str(reply), ensure_ascii=False)+'\n'
        modified = ''.join(lines).encode()
        if len(modified) > 131072:
            raise Blocked('reply_session_configuration')
        try:
            candidate = tomllib.loads(modified.decode())
            if matches != 1 or candidate['storage_paths']['reply_surb_database'] != str(reply):
                raise Blocked('reply_session_configuration')
            candidate['storage_paths']['reply_surb_database'] = original['storage_paths']['reply_surb_database']
            if candidate != original:
                raise Blocked('reply_session_configuration')
        except (KeyError, TypeError, ValueError, UnicodeError) as exc:
            raise Blocked('reply_session_configuration') from exc
        config = home/'.nym/socks5-clients'/self.profile_id/'config/config.toml'
        fd = os.open(config, os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW|os.O_CLOEXEC, 0o600)
        with os.fdopen(fd, 'wb') as stream:
            stream.write(modified)
        # Keep only integrity metadata, not config contents, in the supervisor.
        self.runtime_view = (config, digest(modified), directories)
        self.require_runtime_view()
        self.environment = dict(self.environment, NYM_HOME_DIR=str(home))

    def require_runtime_view(self):
        if self.runtime_view is None:
            return
        config, expected, directories = self.runtime_view
        for directory in directories:
            private_directory(directory)
        raw, _ = file_bytes(config, 131072, os.geteuid(), 0o600)
        if digest(raw) != expected:
            raise Blocked('reply_session_changed')

    def run(self):
        until = time.monotonic() + self.timeout
        if self.chain_upstream:
            self.upstream_owner = UpstreamOwner(self.root, self.parent_pid)
        elif self.root == UPSTREAM_ROOT:
            raise Blocked('upstream_mode_required')
        self.lock = lock_runtime(self.root)
        if (self.root / 'cleanup-unknown.json').exists():
            raise Blocked('cleanup_unconfirmed')
        self.supply = Supply()
        self.check(until)
        if kernel_listener(port=self.port) is not None:
            raise Blocked('listener_conflict')
        self.scratch = Path(tempfile.mkdtemp(prefix='session-', dir=self.root))
        self.environment = dict(PATH='/usr/bin:/bin', HOME=str(self.root), NYM_HOME_DIR=str(self.root),
            TMPDIR=str(self.scratch), RUST_LOG='info', NO_COLOR='1', LANG='C.UTF-8')
        if os.environ.get('YNX_RUNTIME_DIAGNOSTICS') == '1':
            self.environment['YNX_RUNTIME_DIAGNOSTICS'] = '1'
        self.notify('starting', 'preparing', 'directory')
        plan, plan_raw = self.planned()
        self.profile_id = plan['profileID']
        self.prepare_profile(plan, plan_raw, until)
        self.ensure_gateway(until)
        self.refresh_if_needed(until)
        if profile_config(self.root, self.profile_id, self.port) != self.complete['configSHA256']:
            raise Blocked('profile_changed')
        self.prepare_runtime_view()
        self.check(until)
        prefix, policy_end, wall_end = self.policy()
        self.runtime_lease = RuntimeLease(policy_end, wall_end,
            'directory_epoch' if wall_end == self.selection.expires else 'session_duration')
        startup = Startup(self.selection, self.complete['addressSHA256'], self.port)
        args = ['run', '--ynx-runtime-contract', 'ynx-protected-numeric-v2', '--id', self.profile_id,
            '--provider', self.selection.requester, '--host', HOST, '--port', str(self.port),
            '--enabled-credentials-mode', 'false', '--use-anonymous-replies', 'true']
        if os.environ.get('YNX_RUNTIME_DIAGNOSTICS') == '1':
            self.environment['YNX_RUNTIME_DIAGNOSTICS'] = '1'
        self.terminal_result = None
        def identity_check():
            self.check(min(until, policy_end))
            if time.time() >= wall_end:
                raise Blocked('policy_expired')
        identity_check()  # Revoke before Popen as well as during a bound exec handoff.
        child = Child(self, [str(BINARY), *prefix, *args], 1024**2, startup, identity_check)
        self.notify('bootstrapping', 'connecting', 'gateway')
        listener = None
        while True:
            self.check(policy_end if self.ready else min(until, policy_end))
            if time.time() >= wall_end:
                raise Blocked('policy_expired')
            if child.process.poll() is not None:
                code, _ = self.finish_child(child, 'runtime', policy_end if self.ready else min(until, policy_end), wall_end)
                raise Blocked(self.exit_reason(child, 'runtime', code))
            with child.lock:
                observed = startup.ready
                if all(child.eof):
                    raise Blocked('backend_output_closed')
            if observed:
                inode = kernel_listener(child, self.port)
                if inode is None:
                    if self.ready:
                        raise Blocked('listener_lost')
                elif listener is not None and inode != listener:
                    raise Blocked('listener_changed')
                elif not self.ready:
                    # Protocol greeting only. No remote CONNECT/hostname/website request.
                    with socket.create_connection((HOST, self.port), timeout=.5) as proxy:
                        proxy.settimeout(.5)
                        proxy.sendall(b'\x05\x01\x00')
                        response = b''
                        while len(response) < 2:
                            block = proxy.recv(2 - len(response))
                            if not block:
                                raise Blocked('socks_handshake')
                            response += block
                        if response != b'\x05\x00':
                            raise Blocked('socks_handshake')
                    self.notify_runtime('ready', child, inode, min(until, policy_end), wall_end)
                    listener = inode
                    self.ready = True
                    self.last_heartbeat = time.monotonic()
                if self.ready and time.monotonic() - self.last_heartbeat >= 1:
                    # This is a lease on the same original process/listener only.
                    # The SDK has no authenticated current-gateway status API.
                    self.notify_runtime('heartbeat', child, listener, policy_end, wall_end)
                    self.last_heartbeat = time.monotonic()
            self.cancelled.wait(.1)
    def cleanup(self):
        clean = False
        try:
            clean = (self.child is None or self.child.stop()) and not self._directory_cleanup_unknown
        except (OSError, ValueError, Blocked):
            clean = False
        finally:
            if self.supply:
                try:
                    self.supply.close()
                except OSError:
                    clean = False
                self.supply = None
            # Exceptions from stop/drain must fence a later explicit reconnect
            # just like an ordinary False result. Persist under our original lock.
            if not clean and self.lock is not None:
                try:
                    if not (self.root / 'cleanup-unknown.json').exists():
                        write_new(self.root / 'cleanup-unknown.json', dict(schema='YNX_NYM_CLEANUP_UNKNOWN_1',
                            pid=self.child.process.pid if self.child else None))
                except (OSError, ValueError, Blocked):
                    pass  # Still unconfirmed; never turn a failed write into clean.
            if self.lock is not None:
                os.close(self.lock)
                self.lock = None
        # The optional diagnostic cannot delay or change confirmed cleanup.
        if clean and self.child is not None:
            try:
                report = getattr(self.child, 'emit_runtime_summary', None)
                if report is not None:
                    report()
            except (OSError, ValueError, TypeError, OverflowError):
                pass
        # Keep profile, policies and immutable UNKNOWN/effect records for explicit
        # reconnect and failure reconciliation. Never delete an identity on stop.
        return clean
    def supervise(self):
        failure = None
        try:
            self.run()
            failure = 'unexpected_stop'
        except Cancelled:
            pass
        except Blocked as exc:
            failure = str(exc)
        except (OSError, ValueError, TypeError):
            failure = 'system_error'
        except Exception:
            failure = 'internal_error'
        if failure:
            try:
                self.notify('blocked', failure)
            except Blocked:
                pass
        clean = self.cleanup()
        if not clean:
            try:
                self.notify('blocked', failure or 'cleanup_unconfirmed')
            except Blocked:
                pass
            return 2
        if failure:
            return 1
        try:
            self.notify('stopped', 'cancelled')
        except Blocked:
            return 1
        return 0

def shutil_free(path):
    value = os.statvfs(path)
    return value.f_bavail * value.f_frsize

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--runtime-dir', type=Path, required=True)
    parser.add_argument('--bootstrap-timeout', type=int, default=180)
    parser.add_argument('--new-reply-session', action='store_true',
                        help='Explicit new online session after confirmed previous cleanup; retains completed profile/gateway and original reply store, replays no old request.')
    parser.add_argument('--chain-upstream', action='store_true',
                        help='Dedicated uplink service only; /run/ynx-uplink and127.0.0.1:19053; never the ordinary Nym profile.')
    parser.add_argument('--session-seconds', type=int, default=SESSION_SECONDS,
                        help='Explicit new runtime lease, 1..3600 seconds; always clamped to the verified epoch. No live renewal.')
    parser.add_argument('--directory-format', choices=('json', 'bincode'), default='json',
                        help='Explicit official Described representation; unchanged source, bounds and full validation. Requires the matching runtime cohort.')
    args = parser.parse_args()
    if (not sys.platform.startswith('linux') or not args.runtime_dir.is_absolute()
            or not 1 <= args.bootstrap_timeout <= 600
            or not 1 <= args.session_seconds <= MAX_SESSION_SECONDS):
        emit('blocked', None, 0, 'unsupported_runtime')
        return 1
    os.umask(0o077)
    if stat.S_ISFIFO(os.fstat(1).st_mode):
        os.set_blocking(1, False)
    session = Session(args.runtime_dir, args.bootstrap_timeout, args.session_seconds, args.chain_upstream, args.new_reply_session, args.directory_format)
    for number in (signal.SIGINT, signal.SIGTERM):
        signal.signal(number, lambda *_: session.cancelled.set())
    return session.supervise()

if __name__ == '__main__':
    raise SystemExit(main())
