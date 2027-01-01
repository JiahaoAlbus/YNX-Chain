#!/usr/bin/python3
"""Offline controller regression. DATA SDK responses are never route acceptance."""
import base64
import hashlib
import copy
import datetime as dt
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from types import SimpleNamespace
from unittest import mock

SOURCE = Path(__file__).resolve().parents[1] / 'nym_session.py'
spec = importlib.util.spec_from_file_location('nym_session_under_test', SOURCE)
nym = importlib.util.module_from_spec(spec)
spec.loader.exec_module(nym)
ENTRY = 'A' * 43
EXIT = 'B' * 43
REQUESTER = ENTRY + '.' + ENTRY + '@' + EXIT
ADDRESS = ENTRY + '.' + EXIT + '@' + ENTRY


def document(now=None):
    now = time.time() if now is None else now
    stamp = dt.datetime.fromtimestamp(now, dt.timezone.utc)
    refreshed = stamp.strftime('%Y-%m-%d %H:%M:%S.%f +00:00:00')
    def node(identifier, identity, role):
        return dict(node_id=identifier, ed25519_identity_pubkey=identity, role=role, performance='0.9',
                    supported_roles=dict(entry=True, exit_nr=True), ip_addresses=['1.1.1.1'],
                    entry=dict(hostname='gateway.example.org', wss_port=443))
    def described(identifier, identity):
        return dict(node_id=identifier, description=dict(host_information=dict(keys=dict(ed25519=identity),
                    hostname='gateway.example.org', ip_address=['1.1.1.1']), mixnet_websockets=dict(wss_port=443),
                    network_requester=dict(address=REQUESTER)))
    return dict(schema='YNX_NYM_DIRECTORY_V1', basic=dict(metadata=dict(status=None, absolute_epoch_id=1,
        rotation_id=1, refreshed_at=refreshed), nodes=dict(data=[node(1, ENTRY, 'EntryGateway'), node(2, EXIT, 'ExitGateway')],
        pagination=dict(page=0, total=2))), described=dict(data=[described(1, ENTRY), described(2, EXIT)],
        pagination=dict(page=0, total=2)), epoch=dict(total_elapsed_epochs=1,
        current_epoch_start=(stamp - dt.timedelta(seconds=60)).isoformat().replace('+00:00', 'Z'),
        epoch_length=dict(secs=3600, nanos=0)))


def selection():
    return nym.Selection(nym.encoded(document()))


def config_files(root, profile_id):
    profile = root / '.nym/socks5-clients' / profile_id
    for folder in [root / '.nym', root / '.nym/socks5-clients', profile, profile / 'config', profile / 'data']:
        folder.mkdir(mode=0o700)
    keys = dict(private_identity_key_file='private_identity.pem', public_identity_key_file='public_identity.pem',
                private_encryption_key_file='private_encryption.pem', public_encryption_key_file='public_encryption.pem', ack_key_file='ack_key.pem')
    # Empty DATA metadata placeholders are not keys. Production must never open them.
    for name in keys.values():
        file = profile / 'data' / name
        file.write_bytes(b'DATA metadata only')
        file.chmod(0o600)
    text = '[core.client]\nid = ' + json.dumps(profile_id) + '\ndisabled_credentials_mode = true\n'
    text += '[core.socks5]\nbind_address = "127.0.0.1:19052"\nsend_anonymously = true\n[storage_paths]\n'
    for key, name in keys.items():
        text += 'keys.' + key + ' = ' + json.dumps(str(profile / 'data' / name)) + '\n'
    for key, name in dict(credentials_database='credentials_database.db', credential_requests_database='credential_requests.db',
                          reply_surb_database='persistent_reply_store.sqlite', gateway_registrations='gateways_registrations.sqlite').items():
        text += key + ' = ' + json.dumps(str(profile / 'data' / name)) + '\n'
    file = profile / 'config/config.toml'
    file.write_text(text)
    file.chmod(0o600)
    return file


class ControllerControls(unittest.TestCase):
    def test_observations_do_not_relay_untrusted_log_bytes_or_destinations(self):
        line = b'YNX_RUNTIME_EVENT stage=provider_network_data count=3 amount=1824 peer=match'
        self.assertEqual(nym.runtime_record(line),
                         dict(event='mixnet', stage='provider_network_data', count=3, amount=1824, peer='match'))
        for other in (b' ' + line, line + b' arbitrary', line + b'\n',
                      line.replace(b'1824', b'184467440737095516161'),
                      line.replace(b'count=3', b'count=0'), line.replace(b'peer=match', b'peer=identity'),
                      line.replace(b'provider_network_data', b'resolve'),
                      b'YNX_RUNTIME_EVENT stage=provider_message count=1 amount=1 peer=\xff'):
            self.assertIsNone(nym.runtime_record(other))

    def test_guest_packer_and_controller_use_the_same_template(self):
        # A valid new controller could be released alongside a guest packer
        # still insisting on the previous revision's byte-for-byte input.
        spec = importlib.util.spec_from_file_location(
            'linux_guest_build', SOURCE.parent / 'vm' / 'build.py')
        guest = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(guest)
        template = guest.ROOT / 'nym-runtime-template.json'
        self.assertEqual(guest.digest(template), guest.NYM_TEMPLATE_HASH)
        self.assertEqual(json.loads(template.read_bytes()), nym.PINS)

    def test_new_controller_requires_complete_current_template(self):
        config = json.loads((SOURCE.parent / 'nym-runtime-template.json').read_bytes())
        config['runtimeSHA256'] = '2' * 64
        self.assertEqual(nym.runtime_configuration(config), config)
        for name in ('directoryRecoveryPatchSHA256', 'runtimeDiagnosticsPatchSHA256', 'sourceTreeSHA256'):
            with self.assertRaises(nym.Blocked):
                nym.runtime_configuration(dict(config, **{name: 'a' * 64}))

    def temporary(self):
        value = tempfile.TemporaryDirectory(prefix='nym-session-test-')
        self.addCleanup(value.cleanup)
        root = Path(value.name).resolve()
        root.chmod(0o700)
        return root

    def test_configuration_rejects_old_mac_raw_and_mismatching_source(self):
        value = dict(nym.PINS, runtimeSHA256='1' * 64)
        self.assertEqual(nym.runtime_configuration(value), value)  # DATA shape only.
        for changed in [dict(value, runtimeSHA256='0' * 64), dict(value, sourceFiles=True),
                        dict(value, runtimeSHA256='bfcf8838bf48e452917d543554c5366c750c10ccd4bd2619b5d038a10bf0a928'),
                        dict(value, runtimeContract='upstream-default'), dict(value, approved=True)]:
            with self.assertRaises(nym.Blocked):
                nym.runtime_configuration(changed)

    def test_json_duplicates_and_nonfinite_are_rejected(self):
        for raw in [b'{"a":1,"a":2}', b'{"a":NaN}', b'not-json']:
            with self.assertRaises(nym.Blocked):
                nym.parse_json(raw)

    def test_current_directory_selects_original_role_pair(self):
        value = selection()
        self.assertEqual(value.entry, ENTRY)
        self.assertEqual(value.requester, REQUESTER)
        self.assertEqual(len(value.parts), 3)
        self.assertEqual(value.endpoints[:2], nym.ROOTS)
        value.require_current()

    def test_stale_epoch_boundary_and_naive_timestamp_reject(self):
        now = 1800000000.0
        for mutate in [lambda v: v['epoch'].update(total_elapsed_epochs=2),
                       lambda v: v['epoch'].update(current_epoch_start=dt.datetime.fromtimestamp(now - 3300, dt.timezone.utc).isoformat()),
                       lambda v: v['epoch'].update(current_epoch_start='2027-01-15T08:00:00')]:
            value = document(now)
            mutate(value)
            with self.assertRaises(nym.Blocked):
                nym.Selection(nym.encoded(value), now=now)
        value = document(now)
        value['epoch']['current_epoch_start'] = dt.datetime.fromtimestamp(now, dt.timezone.utc).isoformat()
        nym.Selection(nym.encoded(value), now=now)

    def test_bad_candidate_is_excluded_and_known_duplicates_still_reject(self):
        value = document()
        bad = copy.deepcopy(value['basic']['nodes']['data'][0])
        bad.update(node_id=3, ed25519_identity_pubkey='C' * 43, performance='1.0')
        bad['entry']['hostname'] = 'bad_host'
        desc = copy.deepcopy(value['described']['data'][0])
        desc['node_id'] = 3
        desc['description']['host_information']['keys']['ed25519'] = 'C' * 43
        desc['description']['host_information']['hostname'] = 'bad_host'
        value['basic']['nodes']['data'].append(bad)
        value['described']['data'].append(desc)
        value['basic']['nodes']['pagination']['total'] = 3
        value['described']['pagination']['total'] = 3
        self.assertEqual(nym.Selection(nym.encoded(value)).entry, ENTRY)
        bad['ed25519_identity_pubkey'] = ENTRY
        with self.assertRaises(nym.Blocked):
            nym.Selection(nym.encoded(value))

    def test_previous_pair_cannot_silently_rotate(self):
        with self.assertRaises(nym.Blocked):
            nym.Selection(nym.encoded(document()), dict(entrySHA256='0' * 64, requesterSHA256='0' * 64))

    def test_gateway_readback_requires_exact_identity_active_type_and_wss(self):
        current = selection()
        row = dict(identity=nym.identity_bytes(ENTRY), typ='remote', active=True,
                   endpoint='wss://gateway.example.org/', fallback_endpoint=None)
        self.assertEqual(nym.gateway_state(nym.encoded([row]), current), dict(registered=True, active=True))
        self.assertEqual(nym.gateway_state(b'[]', current), dict(registered=False, active=False))
        for changed in [dict(row, endpoint='ws://gateway.example.org/'), dict(row, endpoint='wss://gateway.example.org:9001/'),
                        dict(row, active=1), dict(row, fallback_endpoint='wss://other.example.org')]:
            with self.assertRaises(nym.Blocked):
                nym.gateway_state(nym.encoded([changed]), current)
        with self.assertRaises(nym.Blocked):
            nym.gateway_state(nym.encoded([row, row]), current)

    def test_startup_requires_complete_source_markers_and_public_identity(self):
        current = selection()
        parsed = nym.Startup(current, nym.digest(ADDRESS.encode()))
        lines = [
            'YNX runtime contract ynx-mixnet-v1 applied; provider=' + REQUESTER,
            'YNX_CONSUMED_CONFIG anon=true credentials_enabled=false dkg_client_created=false bind=127.0.0.1:19052 packet=Mix poisson_disabled=false loop_cover_disabled=false per_hop_ms=70 send_ms=20 cover_ms=200',
            'YNX_LISTENER_CONFIG anon=true bind=127.0.0.1:19052 connection_start_surbs=20 per_request_surbs=3 packet=Mix provider_interface={"type":"Versioned","version":3} socks_protocol={"type":"Versioned","version":3}',
            'The address of this client is: ' + ADDRESS,
            'Client startup finished!',
        ]
        for line in lines[:-1]:
            parsed.line(line.encode())
            self.assertFalse(parsed.ready)
        parsed.line(lines[-1].encode())
        self.assertTrue(parsed.ready)  # Parser DATA only, no process/listener/route.
        parsed.line(lines[2].replace('per_request_surbs=3', 'per_request_surbs=4').encode())
        self.assertFalse(parsed.ready)
        self.assertEqual(parsed.failure, 'listener_configuration')

    def child_reader(self, startup=None):
        child = object.__new__(nym.Child)
        child.limit = 4096
        child.startup = startup
        child.diagnostics = nym.Diagnostics()
        child.data = bytearray()
        child.failure = None
        child.eof = [False, False]
        child.counts = [0, 0]
        child.lock = threading.Lock()
        child.threads = []
        return child

    def test_streams_cannot_splice_partial_startup_and_private_lines_are_not_retained(self):
        parsed = nym.Startup(selection(), nym.digest(ADDRESS.encode()))
        child = self.child_reader(parsed)
        child.drain(0, io.BytesIO(b'Client startup fin'))
        child.drain(1, io.BytesIO(b'ished!\n'))
        self.assertFalse(parsed.marker)
        child = self.child_reader()
        child.drain(0, io.BytesIO(b'PRIVATE KEY DATA marker\n'))
        self.assertEqual(child.data, b'')
        self.assertEqual(child.failure, 'backend_output_invalid')

    def test_listener_parser_refuses_wildcard_duplicate_wrong_owner(self):
        def row(address='0100007F', uid=1001, inode=42):
            return f'0: {address}:{nym.PORT:04X} 00000000:0000 0A 0:0 00:0 0 {uid} 0 {inode}'
        self.assertEqual(nym.listener_inode([row()], 1001), 42)
        for rows in [[row('00000000')], [row(), row()], [row(uid=1002)], ['broken row']]:
            with self.assertRaises(nym.Blocked):
                nym.listener_inode(rows, 1001)

    def test_profile_metadata_validation_never_opens_private_key_files(self):
        root = self.temporary()
        profile_id = 'ynx-route-bundled-' + str(nym.uuid.uuid4())
        config = config_files(root, profile_id)
        opened = []
        original = nym.os.open
        def capture(path, *args, **kwargs):
            opened.append(str(path))
            return original(path, *args, **kwargs)
        with mock.patch.object(nym.os, 'open', side_effect=capture):
            self.assertEqual(nym.profile_config(root, profile_id), nym.digest(config.read_bytes()))
        self.assertEqual(opened, [str(config)])

    @mock.patch.object(nym, 'gateway_handshake', return_value=True)
    def test_initialization_unknown_and_completed_explicit_reconnect_do_not_reinitialize(self, handshake):
        root = self.temporary()
        session = nym.Session(root, 60)
        plan, plan_raw = session.planned()
        session.profile_id = plan['profileID']
        calls = []
        def directory(until, previous=None):
            session.selection = nym.Selection(nym.encoded(document()), previous)
        session.directory = directory
        session.check = lambda until: None
        session.notify = mock.Mock()
        def command(arguments, *args, **kwargs):
            self.assertTrue((root / 'profile-init-unknown.json').exists())
            calls.append(arguments[0])
            config_files(root, session.profile_id)
            return nym.encoded(dict(id=session.profile_id, gateway_id=ENTRY, version='1.1.88', fallback_listener=None,
                socks5_listening_address='127.0.0.1:19052', client_address=ADDRESS)), 12345
        session.command = command
        session.prepare_profile(plan, plan_raw, time.monotonic() + 60)
        session.prepare_profile(plan, plan_raw, time.monotonic() + 60)
        self.assertEqual(calls, ['init'])
        handshake.assert_called_once()
        other = self.temporary()
        second = nym.Session(other, 60)
        plan, raw = second.planned()
        second.profile_id = plan['profileID']
        (other / 'profile-init-unknown.json').write_bytes(b'DATA unknown')
        with self.assertRaisesRegex(nym.Blocked, 'provisioning_unknown'):
            second.prepare_profile(plan, raw, time.monotonic() + 60)

    def test_original_harmless_child_is_reaped_and_both_real_pipes_join(self):
        child = self.child_reader()
        child.process = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(10)'],
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        for index, stream in enumerate([child.process.stdout, child.process.stderr]):
            worker = threading.Thread(target=child.drain, args=(index, stream), daemon=True)
            child.threads.append(worker)
            worker.start()
        self.assertTrue(child.stop())
        self.assertIsNotNone(child.process.poll())
        self.assertTrue(all(child.eof))
        print(json.dumps(dict(harmlessChildPID=child.process.pid, originalWait=child.process.returncode, reaped=True)))

    def test_cancel_and_first_failure_do_not_publish_ready_or_mask_cleanup(self):
        for error, clean, expected in [(nym.Cancelled(), True, 0), (nym.Blocked('directory_stale'), False, 2)]:
            session = nym.Session(self.temporary(), 60)
            session.run = mock.Mock(side_effect=error)
            session.cleanup = mock.Mock(return_value=clean)
            events = []
            with mock.patch.object(nym, 'emit', side_effect=lambda *args: events.append(args)):
                self.assertEqual(session.supervise(), expected)
            self.assertNotIn('ready', [event[0] for event in events])
            if not clean:
                self.assertTrue(all(event[3] == 'directory_stale' for event in events))

    def test_ready_and_heartbeat_publish_only_fixed_broker_fields(self):
        messages = []
        def write(fd, raw):
            messages.append(json.loads(raw))
            return len(raw)
        with mock.patch.object(nym.os, 'write', side_effect=write):
            nym.emit('ready', 12345, 100, 'bootstrap_complete')
            nym.emit('heartbeat', 12345, 100, 'process_listener_live')
        for value in messages:
            self.assertEqual(value['pid'], 12345)
            self.assertEqual(value['host'], '127.0.0.1')
            self.assertEqual(value['port'], 19052)
            self.assertIs(value['remoteDNS'], True)
            self.assertEqual(set(value), {'state', 'pid', 'progress', 'reason', 'host', 'port', 'remoteDNS'})


    def test_exact_directory_body_failure_keeps_only_allowlisted_metadata(self):
        value = nym.Diagnostics()
        value.line(b'2026-12-19 INFO directory endpoint=basic page=Some(0) phase=Body elapsed_ms=40000 status=Some(200) body_bytes=495720')
        value.line(b'Error: directory endpoint=basic page=Some(0) phase=Body elapsed_ms=66570 status=Some(200) body_bytes=495720 failure=BodyIdleTimedOut')
        self.assertEqual(value.reason, 'directory_body_idle_timeout')
        self.assertEqual(value.first_failure, dict(endpoint='basic', page=0, phase='Body', elapsed_ms=66570,
            status=200, body_bytes=495720, failure='BodyIdleTimedOut'))
        self.assertEqual(len(value.take()), 2)
        self.assertEqual(value.take(), [])
        value.line(b'Error: directory endpoint=epoch page=None phase=AwaitHeaders elapsed_ms=20000 status=None body_bytes=0 failure=StepTimedOut')
        self.assertEqual(value.reason, 'directory_body_idle_timeout')

    def test_transport_bits_bounds_and_unrecognized_content_are_not_exported(self):
        value = nym.Diagnostics()
        value.line(b'Error: directory endpoint=described page=Some(1) phase=Body elapsed_ms=20000 status=Some(200) body_bytes=123 failure=Transport { timeout: true, connect: false, body: true, decode: false }')
        self.assertEqual(value.last['failure'], 'Transport:timeout=true,connect=false,body=true,decode=false')
        expected = value.last.copy()
        for bad in [b'directory endpoint=other page=Some(0) phase=Body elapsed_ms=1 status=None body_bytes=0',
                    b'directory endpoint=basic page=Some(80) phase=Body elapsed_ms=1 status=None body_bytes=0',
                    b'directory endpoint=epoch page=Some(0) phase=Body elapsed_ms=1 status=None body_bytes=0',
                    b'directory endpoint=basic page=Some(0) phase=Body elapsed_ms=1 status=Some(999) body_bytes=0',
                    b'directory endpoint=basic page=Some(0) phase=Body elapsed_ms=1 status=None body_bytes=4194305',
                    b'DATA private arbitrary URL or identity', b'x' * 8193]:
            value.line(bad)
            self.assertEqual(value.last, expected)
        self.assertNotIn('URL', json.dumps(value.take()))

    def test_distinguish_connect_timeout_on_bodyless_request(self):
        diagnostics = nym.Diagnostics()
        diagnostics.line(b'Error: directory endpoint=basic page=Some(0) phase=AwaitHeaders elapsed_ms=8007 status=None body_bytes=0 failure=Transport { timeout: true, connect: true, body: false, decode: false }')
        self.assertEqual(diagnostics.reason, 'directory_connect_timeout')

    def test_rollover_does_not_accept_last_five_minutes(self):
        now = 1800000000
        value = document(now)
        start = dt.datetime.fromtimestamp(now-3300, dt.timezone.utc)
        value['epoch']['current_epoch_start'] = start.isoformat()
        with self.assertRaisesRegex(nym.Blocked, 'directory_rollover'):
            nym.Selection(nym.encoded(value), now=now)
        with self.assertRaisesRegex(nym.Blocked, 'directory_stale'):
            nym.Selection(nym.encoded(value), now=now+300)

    def test_reader_diagnostics_require_complete_lines_and_emit_nested_dictionary(self):
        child = self.child_reader()
        line = b'directory endpoint=basic page=Some(0) phase=AwaitHeaders elapsed_ms=1 status=None body_bytes=0'
        child.line(1, line, False)
        self.assertIsNone(child.diagnostics.last)
        child.line(1, line, True)
        child.line(0, b'An error occurred: ' + line, True)
        self.assertEqual(len(child.diagnostics.pending), 1)
        child.data.clear()  # Actual finite stdout stays bounded; never exported as SDK text.
        child.process = mock.Mock(pid=12345)
        session = nym.Session(self.temporary(), 60)
        events = []
        with mock.patch.object(nym.os, 'write', side_effect=lambda fd, raw: events.append(json.loads(raw)) or len(raw)):
            session.observations(child)
        self.assertEqual(events[0]['state'], 'bootstrapping')
        self.assertEqual(events[0]['directory'], child.diagnostics.last)
        self.assertEqual(set(events[0]['directory']), {'endpoint', 'page', 'phase', 'elapsed_ms', 'status', 'body_bytes', 'failure'})
        self.assertEqual(bytes(child.data), b'')

    def test_known_gateway_and_directory_shape_errors_keep_static_codes_only(self):
        for raw, reason in [(b'An error occurred: Directory changed during pagination', 'directory_changed_during_pagination'),
                            (b'Error: numeric-connect-timeout', 'gateway_tcp_timeout'),
                            (b'Error: normal-tls-or-wss: DATA detail', 'gateway_tls_or_wss_failed')]:
            value = nym.Diagnostics()
            value.line(raw)
            self.assertEqual(value.reason, reason)
            self.assertIsNone(value.last)
            self.assertEqual(value.take(), [])

    def test_explicit_runtime_duration_is_clamped_without_renewing_directory_policy(self):
        root = self.temporary()
        session = nym.Session(root, 180, 3600)
        session.scratch = root
        session.selection = selection()
        before = time.time()
        _, _, wall = session.policy()
        self.assertEqual(wall, min(int(before) + 3600, session.selection.expires))
        _, _, directory_wall = session.policy(directory=True)
        self.assertGreaterEqual(directory_wall, int(before) + 110)
        self.assertLessEqual(directory_wall, int(time.time()) + 110)
        self.assertEqual(nym.Session(root, 180).session_seconds, 110)
        for bad in [True, 0, 3601]:
            with self.assertRaisesRegex(nym.Blocked, 'session_duration'):
                nym.Session(root, 180, bad)


class ChainUpstreamControls(unittest.TestCase):
    temporary = ControllerControls.temporary
    """DATA metadata only. No systemd authority, accepted SDK or route is created by mocks."""
    def metadata(self):
        uid, parent, current = 1001, 101, 202
        def info(mode, owner=0, inode=11):
            return SimpleNamespace(st_dev=1, st_ino=inode, st_uid=owner, st_mode=mode, st_nlink=1,
                                   st_size=123, st_mtime_ns=1, st_ctime_ns=1)
        regular = info(nym.stat.S_IFREG | 0o755)
        script = info(nym.stat.S_IFREG | 0o644, inode=12)
        pipe = info(nym.stat.S_IFIFO | 0o600, owner=uid, inode=99)
        group = info(nym.stat.S_IFDIR | 0o755, inode=13)
        member = info(nym.stat.S_IFREG | 0o644, inode=14)
        def metadata(path, *args, **kwargs):
            value = str(path)
            if value in ['/usr/bin/python3', '/proc/101/exe']:
                return regular
            if value == str(nym.UPSTREAM_ENTRY):
                return script
            if value in [str(nym.UPSTREAM_ENTRY.parent), str(nym.UPSTREAM_ENTRY.parent.parent)]:
                return info(nym.stat.S_IFDIR | 0o755, inode=15)
            if value == '/sys/fs/cgroup' + nym.UPSTREAM_CGROUP:
                return group
            if value == '/sys/fs/cgroup' + nym.UPSTREAM_CGROUP + '/cgroup.procs':
                return member
            raise AssertionError('unexpected metadata access: ' + value)
        rows = {
            (parent, 'cmdline'): nym.UpstreamOwner.argv,
            (parent, 'status'): b'Uid:\t1001\t1001\t1001\t1001\n',
            (current, 'status'): b'Uid:\t1001\t1001\t1001\t1001\n',
            (303, 'status'): b'Uid:\t1001\t1001\t1001\t1001\n',
            (parent, 'cgroup'): ('0::' + nym.UPSTREAM_CGROUP + '\n').encode(),
            (current, 'cgroup'): ('0::' + nym.UPSTREAM_CGROUP + '\n').encode(),
            (parent, 'fdinfo/9'): b'flags:\t02004000\n',
        }
        patches = [
            mock.patch.object(nym.pwd, 'getpwnam', return_value=SimpleNamespace(pw_uid=uid)),
            mock.patch.object(nym.os, 'getuid', return_value=uid),
            mock.patch.object(nym.os, 'geteuid', return_value=uid),
            mock.patch.object(nym.os, 'getppid', return_value=parent),
            mock.patch.object(nym.os, 'getpid', return_value=current),
            mock.patch.object(nym.os, 'getpgrp', return_value=current),
            mock.patch.object(nym.os, 'getsid', return_value=current),
            mock.patch.object(nym, 'private_directory'),
            mock.patch.object(nym, 'process_birth', side_effect=lambda pid: (1, parent, 'birth') if pid == parent else (current, current, 'child')),
            mock.patch.object(nym, 'proc_bytes', side_effect=lambda pid, leaf, maximum=65536: rows[(pid, leaf)]),
            mock.patch.object(Path, 'stat', autospec=True, side_effect=metadata),
            mock.patch.object(Path, 'lstat', autospec=True, side_effect=metadata),
            mock.patch.object(Path, 'iterdir', return_value=iter([Path('/proc/101/fd/9')])),
            mock.patch.object(nym.os, 'fstat', return_value=pipe),
            mock.patch.object(nym.os, 'readlink', return_value='pipe:[99]'),
        ]
        for patch in patches:
            patch.start()
            self.addCleanup(patch.stop)
        return rows, regular, script, pipe, group

    def test_dedicated_parent_capture_and_live_uid_check(self):
        rows, _, _, _, _ = self.metadata()
        owner = nym.UpstreamOwner(nym.UPSTREAM_ROOT, 101)
        owner.require_current()
        owner.require_child(303)
        self.assertEqual(owner.reader_fd, '9')
        with mock.patch.object(nym, 'process_birth', return_value=(202, 999, 'child')):
            with self.assertRaisesRegex(nym.Blocked, 'upstream_backend_identity'):
                owner.require_child(303)
        rows[(303, 'status')] = b'Uid:\t1002\t1002\t1002\t1002\n'
        with self.assertRaisesRegex(nym.Blocked, 'upstream_backend_identity'):
            owner.require_child(303)

    def test_wrong_directory_never_looks_up_accounts_or_profile(self):
        with mock.patch.object(nym.pwd, 'getpwnam') as lookup, mock.patch.object(nym, 'file_bytes') as read:
            with self.assertRaisesRegex(nym.Blocked, 'upstream_runtime_directory'):
                nym.UpstreamOwner(Path('/run/ynx-nym'), 101)
            lookup.assert_not_called()
            read.assert_not_called()

    def test_wrong_uid_and_nonpipe_fail_before_any_backend(self):
        self.metadata()
        with mock.patch.object(nym.os, 'geteuid', return_value=0):
            with self.assertRaisesRegex(nym.Blocked, 'upstream_wrong_user'):
                nym.UpstreamOwner(nym.UPSTREAM_ROOT, 101)
        with mock.patch.object(nym.os, 'getpgrp', return_value=999):
            with self.assertRaisesRegex(nym.Blocked, 'upstream_session_identity'):
                nym.UpstreamOwner(nym.UPSTREAM_ROOT, 101)
        with mock.patch.object(nym.os, 'fstat', return_value=SimpleNamespace(st_mode=nym.stat.S_IFREG, st_uid=1001)):
            with self.assertRaisesRegex(nym.Blocked, 'upstream_parent_pipe_unconfirmed'):
                nym.UpstreamOwner(nym.UPSTREAM_ROOT, 101)

    def test_parent_birth_argv_uid_and_service_binding_remain_current(self):
        rows, _, _, _, _ = self.metadata()
        owner = nym.UpstreamOwner(nym.UPSTREAM_ROOT, 101)
        for key, bad, reason in [((101, 'cmdline'), nym.UpstreamOwner.argv + b'--extra\0', 'upstream_parent_identity'),
                                 ((101, 'status'), b'Uid:\t1002\t1002\t1002\t1002\n', 'upstream_parent_identity'),
                                 ((101, 'cgroup'), b'0::/system.slice/other.service\n', 'upstream_service_unconfirmed')]:
            good = rows[key]
            rows[key] = bad
            with self.assertRaisesRegex(nym.Blocked, reason):
                owner.require_current()
            rows[key] = good
        with mock.patch.object(nym, 'process_birth', return_value=(1, 101, 'reused')):
            with self.assertRaisesRegex(nym.Blocked, 'upstream_parent_changed'):
                owner.require_current()
        with mock.patch.object(nym, 'process_birth', return_value=(4, 101, 'birth')):
            with self.assertRaisesRegex(nym.Blocked, 'upstream_parent_changed'):
                owner.require_current()

    def test_proc_permissions_reader_loss_and_mutable_unit_are_precise_failures(self):
        _, _, _, _, group = self.metadata()
        owner = nym.UpstreamOwner(nym.UPSTREAM_ROOT, 101)
        with mock.patch.object(nym.os, 'readlink', side_effect=PermissionError('DATA Yama denial')):
            with self.assertRaisesRegex(nym.Blocked, 'upstream_parent_pipe_metadata_denied'):
                owner.require_current()
        with mock.patch.object(nym.os, 'readlink', return_value='pipe:[100]'):
            with self.assertRaisesRegex(nym.Blocked, 'upstream_parent_pipe_unconfirmed'):
                owner.require_current()
        group.st_mode |= 0o020
        with self.assertRaisesRegex(nym.Blocked, 'upstream_service_unconfirmed'):
            owner.require_current()

    def test_chain_port_does_not_select_the_ordinary_listener(self):
        def row(port, inode):
            return f'0: 0100007F:{port:04X} 00000000:0000 0A 0:0 00:0 0 1001 0 {inode}'
        self.assertEqual(nym.listener_inode([row(19052, 52), row(19053, 53)], 1001, 19053), 53)
        self.assertIsNone(nym.listener_inode([row(19052, 52)], 1001, 19053))
        for bad in [19054, True]:
            with self.assertRaisesRegex(nym.Blocked, 'listener_configuration'):
                nym.listener_inode([], 1001, bad)

    def test_chain_marker_and_profile_validation_require_only_19053(self):
        root = self.temporary()
        profile = 'ynx-route-bundled-' + str(nym.uuid.uuid4())
        config = config_files(root, profile)
        with self.assertRaisesRegex(nym.Blocked, 'profile_configuration'):
            nym.profile_config(root, profile, 19053)
        config.write_text(config.read_text().replace('127.0.0.1:19052', '127.0.0.1:19053'))
        self.assertEqual(nym.profile_config(root, profile, 19053), nym.digest(config.read_bytes()))
        with self.assertRaisesRegex(nym.Blocked, 'profile_configuration'):
            nym.profile_config(root, profile)
        parsed = nym.Startup(selection(), nym.digest(ADDRESS.encode()), 19053)
        parsed.line(b'YNX_CONSUMED_CONFIG anon=true credentials_enabled=false dkg_client_created=false bind=127.0.0.1:19053 packet=Mix poisson_disabled=false loop_cover_disabled=false per_hop_ms=70 send_ms=20 cover_ms=200')
        parsed.line(b'YNX_LISTENER_CONFIG anon=true bind=127.0.0.1:19053 connection_start_surbs=20 per_request_surbs=3 packet=Mix provider_interface={"type":"Versioned","version":3} socks_protocol={"type":"Versioned","version":3}')
        self.assertTrue(parsed.consumed and parsed.listener)
        parsed.line(b'YNX_CONSUMED_CONFIG anon=true credentials_enabled=false dkg_client_created=false bind=127.0.0.1:19052 packet=Mix poisson_disabled=false loop_cover_disabled=false per_hop_ms=70 send_ms=20 cover_ms=200')
        self.assertEqual(parsed.failure, 'runtime_configuration')

    def test_default_session_and_chain_output_are_disjoint(self):
        root = self.temporary()
        ordinary = nym.Session(root, 60)
        chained = nym.Session(nym.UPSTREAM_ROOT, 60, chain_upstream=True)
        self.assertEqual(ordinary.port, 19052)
        self.assertEqual(chained.port, 19053)
        self.assertEqual(nym.PORT, 19052)
        messages = []
        with mock.patch.object(nym.os, 'write', side_effect=lambda fd, raw: messages.append(json.loads(raw)) or len(raw)):
            nym.emit('ready', 303, 100, 'bootstrap_complete', port=chained.port)
            nym.emit('heartbeat', 303, 100, 'process_listener_live', port=chained.port)
        self.assertTrue(all(value['port'] == 19053 and value['host'] == '127.0.0.1' and value['remoteDNS'] is True for value in messages))
        self.assertIsNone(ordinary.upstream_owner)

    def test_invalid_chain_owner_stops_before_lock_supply_or_sdk(self):
        session = nym.Session(Path('/run/ynx-nym'), 60, chain_upstream=True)
        with mock.patch.object(nym, 'lock_runtime') as lock, mock.patch.object(nym, 'Supply') as supply, mock.patch.object(nym, 'Child') as child:
            with self.assertRaisesRegex(nym.Blocked, 'upstream_runtime_directory'):
                session.run()
            lock.assert_not_called()
            supply.assert_not_called()
            child.assert_not_called()
        session = nym.Session(nym.UPSTREAM_ROOT, 60)
        with mock.patch.object(nym, 'lock_runtime') as lock:
            with self.assertRaisesRegex(nym.Blocked, 'upstream_mode_required'):
                session.run()
            lock.assert_not_called()

    def test_actual_run_assembly_uses_chain_port_root_and_cancels_before_sdk(self):
        session = nym.Session(nym.UPSTREAM_ROOT, 60, chain_upstream=True)
        session.check = mock.Mock()
        session.planned = mock.Mock(return_value=(dict(profileID='ynx-route-bundled-DATA'), b'DATA'))
        def prepared(*args):
            session.selection = selection()
            session.complete = dict(configSHA256='DATA config', addressSHA256=nym.digest(ADDRESS.encode()))
        session.prepare_profile = mock.Mock(side_effect=prepared)
        session.ensure_gateway = mock.Mock()
        session.refresh_if_needed = mock.Mock()
        session.policy = mock.Mock(return_value=([], time.monotonic() + 60, time.time() + 60))
        with mock.patch.object(nym, 'UpstreamOwner') as parent, mock.patch.object(nym, 'lock_runtime', return_value=None), \
             mock.patch.object(nym, 'Supply'), mock.patch.object(nym, 'kernel_listener', return_value=None) as listener, \
             mock.patch.object(nym.tempfile, 'mkdtemp', return_value='/run/ynx-uplink/session-DATA'), \
             mock.patch.object(nym, 'profile_config', return_value='DATA config') as profile, \
             mock.patch.object(nym, 'Child', side_effect=nym.Cancelled) as child, mock.patch.object(nym, 'emit'):
            with self.assertRaises(nym.Cancelled):
                session.run()
        parent.assert_called_once_with(nym.UPSTREAM_ROOT, session.parent_pid)
        listener.assert_called_once_with(port=19053)
        profile.assert_called_once_with(nym.UPSTREAM_ROOT, 'ynx-route-bundled-DATA', 19053)
        arguments = child.call_args.args[1]
        self.assertEqual(arguments[arguments.index('--port') + 1], '19053')
        self.assertNotIn('19052', arguments)
        self.assertEqual(child.call_args.args[3].port, 19053)
        self.assertEqual(session.environment['HOME'], '/run/ynx-uplink')
        self.assertEqual(session.environment['NYM_HOME_DIR'], '/run/ynx-uplink')
        self.assertEqual(session.environment['TMPDIR'], '/run/ynx-uplink/session-DATA')
        self.assertFalse(session.ready)

    def test_live_parent_loss_uses_existing_cancel_and_cleanup_contract(self):
        session = nym.Session(nym.UPSTREAM_ROOT, 60, chain_upstream=True)
        session.upstream_owner = mock.Mock()
        session.upstream_owner.require_current.side_effect = nym.Blocked('upstream_parent_metadata_denied')
        with self.assertRaisesRegex(nym.Blocked, 'upstream_parent_metadata_denied'):
            session.check(time.monotonic() + 60)
        session.cancelled.set()
        with self.assertRaises(nym.Cancelled):
            session.check(time.monotonic() + 60)



class TerminalControls(unittest.TestCase):
    temporary = ControllerControls.temporary
    child_reader = ControllerControls.child_reader
    def process_reader(self, program, startup=False, delay=0):
        child = self.child_reader(nym.Startup(selection(), nym.digest(ADDRESS.encode())) if startup else None)
        child.process = subprocess.Popen([sys.executable, '-c', program], stdin=subprocess.DEVNULL,
                                         stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=0)
        def reap_and_report():
            clean = child.stop()
            print(json.dumps(dict(localChildPID=child.process.pid, originalWait=child.process.returncode,
                                  stdoutEOF=child.eof[0], stderrEOF=child.eof[1], cleanupConfirmed=clean)))
        self.addCleanup(reap_and_report)
        for index, stream in enumerate([child.process.stdout, child.process.stderr]):
            def drain(index=index, stream=stream):
                if delay:
                    time.sleep(delay)
                child.drain(index, stream)
            worker = threading.Thread(target=drain, daemon=True)
            child.threads.append(worker)
            worker.start()
        return child

    def test_terminal_waits_for_both_streams_and_maps_only_official_frame(self):
        child = self.process_reader(
            "import os; os.write(1, b'An error occurred: timed out while trying to establish gateway connection\\n'); "
            "os.write(2, b'DATA unexported detail\\n'); raise SystemExit(1)", startup=True, delay=.08)
        session = nym.Session(self.temporary(), 60)
        session.child = child
        session.check = mock.Mock()
        child.process.wait(timeout=2)
        self.assertFalse(all(child.eof))
        code, raw = session.finish_child(child, 'runtime', time.monotonic() + 2)
        self.assertEqual(code, 1)
        self.assertEqual(raw, b'')
        self.assertEqual(session.exit_reason(child, 'runtime', code), 'gateway_connection_timeout')
        self.assertEqual(session.terminal_result, dict(phase='runtime', exit_code=1, signal=None,
                         reaped=True, stdout_eof=True, stderr_eof=True))
        self.assertNotIn('detail', nym.encoded(session.terminal_result).decode())
        self.assertTrue(session.check.called)

    def test_unknown_success_and_signal_exits_never_become_ready(self):
        for program, expected, code, number in [
                ('raise SystemExit(0)', 'backend_exited', 0, None),
                ("print('An error occurred: timed out while trying to establish gateway connection')", 'backend_exited', 0, None),
                ('import os,signal; os.kill(os.getpid(), signal.SIGTERM)', 'backend_signalled', None, 15),
                ("print('An error occurred: DATA unknown failure'); raise SystemExit(2)", 'backend_exited', 2, None)]:
            with self.subTest(expected=expected, code=code):
                child = self.process_reader(program, startup=True)
                session = nym.Session(self.temporary(), 60)
                session.child = child
                session.check = mock.Mock()
                child.process.wait(timeout=2)
                actual, _ = session.finish_child(child, 'runtime', time.monotonic() + 2)
                self.assertEqual(session.exit_reason(child, 'runtime', actual), expected)
                self.assertEqual(session.terminal_result['exit_code'], code)
                self.assertEqual(session.terminal_result['signal'], number)
                self.assertFalse(session.ready)

    def test_cancel_prior_failure_and_incomplete_eof_are_not_reclassified(self):
        child = self.process_reader('raise SystemExit(1)', startup=True, delay=.08)
        child.process.wait(timeout=2)
        session = nym.Session(self.temporary(), 60)
        session.child = child
        session.check = mock.Mock(side_effect=nym.Cancelled)
        with self.assertRaises(nym.Cancelled):
            session.finish_child(child, 'runtime', time.monotonic() + 2)
        self.assertTrue(child.stop())
        child.failure = 'backend_output_invalid'
        with self.assertRaisesRegex(nym.Blocked, 'backend_output_invalid'):
            child.reaped_output()
        child.failure = None
        child.eof[1] = False  # Deterministic reader-contract control, no pipe race.
        with self.assertRaisesRegex(nym.Blocked, 'backend_output_unknown'):
            child.reaped_output()
        child.eof[1] = True
        child.diagnostics.reason = 'gateway_policy_expired'
        child.diagnostics.terminal_reason = 'gateway_connection_timeout'
        self.assertEqual(session.exit_reason(child, 'runtime', -15), 'gateway_policy_expired')

    def test_terminal_frames_do_not_accept_partial_stderr_or_dynamic_detail(self):
        child = self.child_reader(nym.Startup(selection(), nym.digest(ADDRESS.encode())))
        fixed = b'An error occurred: failed to establish connection to gateway: DATA not retained'
        child.line(1, fixed, True)
        child.line(0, fixed, False)
        self.assertIsNone(child.diagnostics.terminal_reason)
        child.line(0, fixed, True)
        self.assertEqual(child.diagnostics.terminal_reason, 'gateway_connect_failed')
        self.assertEqual(child.data, b'')
        for raw in [b'timed out while trying to establish gateway connection',
                    b'An error occurred: prefix timed out while trying to establish gateway connection',
                    b'An error occurred: timed out while trying to establish gateway connection extra',
                    b'An error occurred: DATA unknown', b'An error occurred: \xff']:
            value = nym.Diagnostics()
            value.terminal_line(raw)
            self.assertIsNone(value.terminal_reason)
        for raw, expected in [
                (b'An error occurred: Failed to validate the loaded config', 'config_invalid'),
                (b'An error occurred: client-core error: timed out while trying to establish gateway connection', 'gateway_connection_timeout'),
                (b'An error occurred: client-core error: client-core error: timed out while trying to establish gateway connection', None),
                (b'An error occurred: the client doesn\'t have any gateway set as active', 'gateway_not_active'),
                (b'An error occurred: the current network topology seem to be insufficient to route any packets through:', 'topology_insufficient'),
                (b'An error occurred: experienced a failure with our reply surb persistent storage: DATA', 'reply_storage_failed')]:
            value = nym.Diagnostics()
            value.terminal_line(raw)
            self.assertEqual(value.terminal_reason, expected)
            self.assertEqual(value.take(), [])

    def test_actual_runtime_loop_drains_then_reports_terminal_reason(self):
        session = nym.Session(self.temporary(), 60)
        current = selection()
        child = self.process_reader(
            "import os; os.write(1, b'An error occurred: client-core error: gateway connection was abruptly closed\\n'); raise SystemExit(1)",
            startup=True, delay=.08)
        def adopt(*args):
            session.child = child
            return child
        def prepare(*args):
            session.selection = current
            session.complete = dict(configSHA256='DATA', addressSHA256=nym.digest(ADDRESS.encode()))
        session.check = mock.Mock()
        session.planned = mock.Mock(return_value=(dict(profileID='DATA'), b'DATA'))
        session.prepare_profile = prepare
        session.ensure_gateway = mock.Mock()
        session.refresh_if_needed = mock.Mock()
        session.notify = mock.Mock()
        session.policy = mock.Mock(return_value=([], time.monotonic() + 5, time.time() + 5))
        child.process.wait(timeout=2)
        with mock.patch.object(nym, 'Supply', return_value=mock.Mock()), \
                mock.patch.object(nym, 'lock_runtime', return_value=None), \
                mock.patch.object(nym, 'kernel_listener', return_value=None), \
                mock.patch.object(nym, 'profile_config', return_value='DATA'), \
                mock.patch.object(nym, 'Child', side_effect=adopt):
            with self.assertRaisesRegex(nym.Blocked, 'gateway_connection_closed'):
                session.run()
        self.assertTrue(session.terminal_result['stdout_eof'])
        self.assertTrue(session.terminal_result['stderr_eof'])
        self.assertFalse(session.ready)

    @mock.patch.object(nym, 'gateway_handshake', return_value=True)
    def test_failed_initialization_drains_and_keeps_unknown_without_replay(self, handshake):
        session = nym.Session(self.temporary(), 60)
        plan, raw = session.planned()
        session.profile_id = plan['profileID']
        session.supply = mock.Mock()
        session.check = mock.Mock()
        session.notify = mock.Mock()
        session.policy = mock.Mock(return_value=([], time.monotonic() + 5, time.time() + 5))
        def directory(*args):
            session.selection = selection()
        session.directory = directory
        child = self.process_reader(
            "print('An error occurred: Failed to load config for: DATA'); raise SystemExit(1)", delay=.08)
        def adopt(*args):
            session.child = child
            return child
        with mock.patch.object(nym, 'Child', side_effect=adopt):
            with self.assertRaisesRegex(nym.Blocked, 'config_load_failed'):
                session.prepare_profile(plan, raw, time.monotonic() + 5)
        self.assertTrue(session.mutation_attempted)
        self.assertTrue((session.root / 'profile-init-unknown.json').exists())
        self.assertFalse((session.root / 'profile-complete.json').exists())
        self.assertEqual(session.terminal_result, dict(phase='initializing', exit_code=1, signal=None,
                         reaped=True, stdout_eof=True, stderr_eof=True))
        fresh = nym.Session(session.root, 60)
        fresh.profile_id = plan['profileID']
        fresh.command = mock.Mock()
        with self.assertRaisesRegex(nym.Blocked, 'provisioning_unknown'):
            fresh.prepare_profile(plan, raw, time.monotonic() + 5)
        fresh.command.assert_not_called()

    def pending(self, now):
        value = document(now)
        value['basic']['metadata']['absolute_epoch_id'] = 1
        value['epoch']['total_elapsed_epochs'] = 2
        value['epoch']['current_epoch_start'] = dt.datetime.fromtimestamp(now-10, dt.timezone.utc).isoformat()
        value['basic']['metadata']['refreshed_at'] = dt.datetime.fromtimestamp(now-20, dt.timezone.utc).strftime('%Y-%m-%d %H:%M:%S.%f +00:00:00')
        return value

    def test_only_complete_adjacent_epoch_publication_is_retryable(self):
        # Exact representable boundary: datetime formats only microseconds.
        now = 1800000000.0
        original = self.pending(now)
        with self.assertRaisesRegex(nym.Blocked, 'directory_publication_pending'):
            nym.Selection(nym.encoded(original), now=now)
        boundary = copy.deepcopy(original)
        boundary['epoch']['current_epoch_start'] = dt.datetime.fromtimestamp(now, dt.timezone.utc).isoformat()
        with self.assertRaisesRegex(nym.Blocked, 'directory_publication_pending'):
            nym.Selection(nym.encoded(boundary), now=now)
        changes = []
        value = copy.deepcopy(original)
        value['basic']['metadata']['absolute_epoch_id'] = 0
        changes.append((value, 'directory_epoch'))
        value = copy.deepcopy(original)
        value['epoch']['current_epoch_start'] = dt.datetime.fromtimestamp(now-301, dt.timezone.utc).isoformat()
        changes.append((value, 'directory_epoch'))
        value = copy.deepcopy(original)
        value['basic']['metadata']['refreshed_at'] = dt.datetime.fromtimestamp(now, dt.timezone.utc).strftime('%Y-%m-%d %H:%M:%S.%f +00:00:00')
        changes.append((value, 'directory_epoch'))
        value = copy.deepcopy(original)
        value['basic']['nodes']['pagination']['total'] += 1
        changes.append((value, 'directory_incomplete'))
        value = copy.deepcopy(original)
        value['basic']['nodes']['data'].append(copy.deepcopy(value['basic']['nodes']['data'][0]))
        value['basic']['nodes']['pagination']['total'] += 1
        changes.append((value, 'directory_ambiguous'))
        for value, reason in changes:
            with self.subTest(reason=reason), self.assertRaisesRegex(nym.Blocked, reason):
                nym.Selection(nym.encoded(value), now=now)
        with self.assertRaisesRegex(nym.Blocked, 'directory_no_current_pair'):
            nym.Selection(nym.encoded(original), dict(entrySHA256='0'*64, requesterSHA256='1'*64), now=now)

    def test_publication_one_full_retry_same_budget_and_no_mutation(self):
        session = nym.Session(self.temporary(), 60)
        session.environment = {}
        now = time.time()
        old = nym.encoded(self.pending(now))
        fresh = nym.encoded(document(now))
        calls = []
        def command(arguments, until, limit, *args, **kwargs):
            calls.append((arguments, until, limit))
            return ([old, fresh][len(calls)-1], 12345)
        session.command = command
        session.check = mock.Mock()
        session.notify = mock.Mock()
        # A deterministic clock advances the backoff without sleeping or extending
        # the original deadline. Actual child output/EOF is covered separately.
        clock = [100.0]
        session.cancelled.wait = lambda seconds: clock.__setitem__(0, clock[0] + seconds)
        with mock.patch.object(nym.time, 'monotonic', side_effect=lambda: clock[0]):
            selected = session.directory(150)
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[0][0], ['ynx-reviewed-directory'])
        self.assertEqual(calls[1][0], ['ynx-reviewed-directory'])
        self.assertEqual(calls[0][1], 150)
        self.assertEqual(calls[1][1], 150)
        self.assertEqual(calls[1][2], 16 * 1024**2 - len(old))
        self.assertEqual(selected.parts, [nym.digest(nym.encoded(json.loads(fresh)[name])) for name in ['basic','described','epoch']])
        session.notify.assert_called_once_with('bootstrapping', 'directory_publication_pending', 'directory')
        self.assertFalse(session.mutation_attempted)

    def test_publication_retry_exhaustion_mutation_cancel_and_transport_refusal(self):
        old = nym.encoded(self.pending(time.time()))
        for mutation, error, expected_calls in [(True, None, 1), (False, nym.Cancelled(), 1),
                                                (False, nym.Blocked('bootstrap_timeout'), 1)]:
            session = nym.Session(self.temporary(), 60)
            session.environment = {}
            session.mutation_attempted = mutation
            session.command = mock.Mock(return_value=(old, 12345))
            session.notify = mock.Mock()
            session.check = mock.Mock(side_effect=error)
            with self.assertRaises((nym.Blocked, nym.Cancelled)):
                session.directory(time.monotonic() + 10)
            self.assertEqual(session.command.call_count, expected_calls)
            self.assertIsNone(session.selection)
        session = nym.Session(self.temporary(), 60)
        session.environment = {}
        session.command = mock.Mock(side_effect=nym.Blocked('directory_connect_timeout'))
        with self.assertRaisesRegex(nym.Blocked, 'directory_connect_timeout'):
            session.directory(time.monotonic() + 10)
        self.assertEqual(session.command.call_count, 1)
        session.command = mock.Mock(return_value=(old, 12345))
        session.notify = mock.Mock()
        session.check = mock.Mock()
        clock = [100.0]
        session.cancelled.wait = lambda seconds: clock.__setitem__(0, clock[0] + seconds)
        with mock.patch.object(nym.time, 'monotonic', side_effect=lambda: clock[0]):
            with self.assertRaisesRegex(nym.Blocked, 'directory_publication_pending'):
                session.directory(150)
        self.assertEqual(session.command.call_count, 2)
        self.assertIsNone(session.selection)


class DirectoryDeadlineControls(unittest.TestCase):
    temporary = ControllerControls.temporary
    child_reader = ControllerControls.child_reader

    def expired_session(self, line=None):
        session = nym.Session(self.temporary(), 180)
        session.owner = mock.Mock()
        session.owner.poll.return_value = []
        session.child = self.child_reader()
        session.child.process = SimpleNamespace(pid=12345)
        if line is not None:
            session.child.diagnostics.line(line)
        return session

    def test_total_deadline_during_body_is_not_idle_or_generic_bootstrap(self):
        session = self.expired_session(b'directory endpoint=described page=Some(0) phase=Body elapsed_ms=18000 status=Some(200) body_bytes=0')
        with mock.patch.object(nym.time, 'monotonic', return_value=110):
            with self.assertRaisesRegex(nym.Blocked, '^directory_total_timeout$'):
                session.check(110, timeout_reason='directory_total_timeout')
        self.assertEqual(session.child.diagnostics.last['phase'], 'Body')
        self.assertEqual(session.child.diagnostics.last['body_bytes'], 0)
        self.assertIsNone(session.child.diagnostics.reason)
        self.assertFalse(session.ready)

    def test_actual_directory_failure_precedes_controller_deadline(self):
        session = self.expired_session(b'directory endpoint=described page=Some(0) phase=Body elapsed_ms=20000 status=Some(200) body_bytes=1024 failure=BodyIdleTimedOut')
        with mock.patch.object(nym.time, 'monotonic', return_value=110):
            with self.assertRaisesRegex(nym.Blocked, '^directory_body_idle_timeout$'):
                session.check(110, timeout_reason='directory_total_timeout')

    def test_cancel_owner_and_runtime_deadline_semantics_remain(self):
        session = self.expired_session()
        session.cancelled.set()
        with self.assertRaises(nym.Cancelled):
            session.check(0, timeout_reason='directory_total_timeout')
        session.cancelled.clear()
        session.owner.poll.return_value = [1]
        with self.assertRaisesRegex(nym.Blocked, '^owner_closed$'):
            session.check(0, timeout_reason='directory_total_timeout')
        session.owner.poll.return_value = []
        with self.assertRaisesRegex(nym.Blocked, '^bootstrap_timeout$'):
            session.check(0)
        session.ready = True
        with self.assertRaisesRegex(nym.Blocked, '^policy_expired$'):
            session.check(0)

    def test_actual_command_uses_directory_deadline_and_keeps_original_budget(self):
        session = nym.Session(self.temporary(), 180)
        session.supply = mock.Mock()
        session.check = mock.Mock(side_effect=[None, nym.Blocked('directory_total_timeout')])
        session.policy = mock.Mock(return_value=(['--no-banner'], 110, 9999999999))
        session.notify = mock.Mock()
        child = self.child_reader()
        child.process = mock.Mock(pid=12345)
        child.process.poll.return_value = None
        with mock.patch.object(nym, 'Child', return_value=child):
            with self.assertRaisesRegex(nym.Blocked, '^directory_total_timeout$'):
                session.command(['ynx-reviewed-directory'], 120, 4096, 'directory', directory=True)
        self.assertEqual(session.check.call_args_list, [mock.call(120, timeout_reason='directory_total_timeout'), mock.call(110, timeout_reason='directory_total_timeout', directory_wall_end=9999999999)])
        self.assertIsNone(session.selection)

    def test_directory_policy_expiry_is_distinct(self):
        session = nym.Session(self.temporary(), 180)
        session.supply = mock.Mock()
        session.check = mock.Mock()
        session.policy = mock.Mock(return_value=(['--no-banner'], 110, 10))
        session.notify = mock.Mock()
        child = self.child_reader()
        child.process = mock.Mock(pid=12345)
        child.process.poll.return_value = None
        with mock.patch.object(nym, 'Child', return_value=child), mock.patch.object(nym.time, 'time', return_value=10):
            with self.assertRaisesRegex(nym.Blocked, '^directory_policy_expired$'):
                session.command(['ynx-reviewed-directory'], 120, 4096, 'directory', directory=True)
        self.assertFalse(session.ready)

    def test_reaped_directory_drain_keeps_same_deadline_classification(self):
        session = self.expired_session()
        child = session.child
        child.process = mock.Mock(returncode=0)
        child.process.wait.return_value = 0
        child.terminal = mock.Mock(return_value={'phase': 'directory', 'reaped': True})
        child.reaped_output = lambda current: current()
        with self.assertRaisesRegex(nym.Blocked, '^directory_total_timeout$'):
            session.finish_child(child, 'directory', 0)
        child.process.wait.assert_called_once_with()
        self.assertEqual(session.terminal_result, {'phase': 'directory', 'reaped': True})

    def test_output_failure_and_existing_policy_failure_remain_first(self):
        session = self.expired_session()
        session.child.failure = 'backend_output_limit'
        with self.assertRaisesRegex(nym.Blocked, '^backend_output_limit$'):
            session.check(0, timeout_reason='directory_total_timeout')
        session.child.failure = None
        session.child.diagnostics.reason = 'directory_body_limit'
        self.assertEqual(session.directory_deadline_reason('directory_policy_expired'), 'directory_body_limit')

    def test_retry_notice_is_not_a_terminal_failure_at_deadline(self):
        session = self.expired_session(b'directory endpoint=described page=Some(0) phase=Body elapsed_ms=20000 status=Some(200) body_bytes=1024 failure=BodyIdleTimedOut event=retry')
        with self.assertRaisesRegex(nym.Blocked, '^directory_total_timeout$'):
            session.check(0, timeout_reason='directory_total_timeout')
        self.assertIsNone(session.child.diagnostics.first_failure)


class GatewayHandshakeControls(unittest.TestCase):
    child_reader = ControllerControls.child_reader
    sample = b'YNX_GATEWAY_STEP phase=secure_upgrade event=timeout elapsed_ms=8001 limit_ms=8000 class=none'

    def test_bounded_upgrade_including_deadline_clamped_below_one_ms(self):
        self.assertEqual(nym.gateway_step_record(self.sample), dict(
            event='nym_gateway_step', phase='secure_upgrade', state='timeout', elapsed_ms=8001,
            limit_ms=8000, failure_class='none'))
        self.assertIsNotNone(nym.gateway_step_record(self.sample.replace(b'limit_ms=8000', b'limit_ms=0')))
        tcp = self.sample.replace(b'secure_upgrade', b'tcp').replace(b'limit_ms=8000', b'limit_ms=2000')
        self.assertIsNotNone(nym.gateway_step_record(tcp))
        fail = self.sample.replace(b'timeout', b'failed').replace(b'none', b'tls')
        self.assertEqual(nym.gateway_step_record(fail)['failure_class'], 'tls')
        for raw in (self.sample + b' host=example.org', b' ' + self.sample, self.sample + b'\n',
                    self.sample.replace(b'8001', b'08001'), self.sample.replace(b'8001', b'600001'),
                    self.sample.replace(b'8000', b'8001'), self.sample.replace(b'none', b'tls'),
                    self.sample.replace(b'timeout', b'failed'), fail.replace(b'tls', b'other_wrong'),
                    tcp.replace(b'2000', b'2001'), tcp.replace(b'timeout', b'failed').replace(b'none', b'http')):
            self.assertIsNone(nym.gateway_step_record(raw))

    def test_only_complete_opted_in_stderr_and_no_admission_side_effect(self):
        child = self.child_reader(nym.Startup(selection(), nym.digest(ADDRESS.encode())))
        child.gateway_step_budget = 2
        child.diagnostic_budget = 0
        with mock.patch.object(nym, 'write_runtime_summary') as write, \
                mock.patch.object(nym.time,'clock_gettime',return_value=6.125,create=True), \
                mock.patch.object(nym.time,'CLOCK_BOOTTIME',7,create=True):
            child.line(1, self.sample, True)
            child.diagnostic_budget = 3
            child.line(1, self.sample, False)
            child.line(1, self.sample+b' extra', True)
            child.line(0, self.sample, True)
            write.assert_not_called()
            child.line(1, self.sample, True)
            self.assertEqual(json.loads(write.call_args.args[0]),
                             dict(nym.gateway_step_record(self.sample), boottime=6.125, operation='unknown'))
            write.side_effect = BlockingIOError
            child.line(1, self.sample, True)
            child.line(1, self.sample, True)
            self.assertEqual(write.call_count, 2)
            self.assertEqual((child.diagnostic_budget,child.gateway_step_budget), (1,0))
        self.assertIsNone(child.failure)
        self.assertIsNone(child.diagnostics.reason)
        self.assertIsNone(child.startup.failure)
        self.assertFalse(child.startup.ready)


class GatewayWritePendingControls(unittest.TestCase):
    child_reader = ControllerControls.child_reader

    def test_exact_bounded_fixed_frame_only(self):
        line = b'YNX_GATEWAY_WRITE_PENDING elapsed_ms=5000'
        self.assertEqual(nym.gateway_write_pending_record(line), {'event':'gateway_write_pending','elapsed_ms':5000})
        for wrong in [line+b' secret', b' '+line, line+b'\n', line.replace(b'5000',b'4999'),
                      line.replace(b'5000',b'05000'), line.replace(b'5000',b'4294967296'),
                      line.replace(b'5000',b'-5000')]:
            self.assertIsNone(nym.gateway_write_pending_record(wrong))

    def test_actual_child_forwards_observation_without_grant_or_failure(self):
        child = self.child_reader(nym.Startup(selection(), nym.digest(ADDRESS.encode())))
        child.diagnostic_budget = 1
        with mock.patch.object(nym.os,'write') as write, mock.patch.object(nym.time,'clock_gettime',return_value=10,create=True), mock.patch.object(nym.time,'CLOCK_BOOTTIME',7,create=True):
            child.line(1,b'YNX_GATEWAY_WRITE_PENDING elapsed_ms=5000',True)
            child.line(1,b'YNX_GATEWAY_WRITE_PENDING elapsed_ms=10000',True)
        self.assertEqual(write.call_count,1)
        self.assertEqual(json.loads(write.call_args.args[1]), {'event':'gateway_write_pending','elapsed_ms':5000,'boottime':10})
        self.assertEqual(child.diagnostic_budget,0)
        self.assertIsNone(child.diagnostics.reason)
        self.assertIsNone(child.failure)
        self.assertFalse(child.startup.ready)
        self.assertEqual(child.data,b'')

    def test_pending_cannot_override_original_first_error(self):
        child = self.child_reader()
        child.diagnostics.reason = 'gateway_policy_expired'
        child.diagnostic_budget = 0
        child.line(1,b'YNX_GATEWAY_WRITE_PENDING elapsed_ms=40000',True)
        self.assertEqual(child.diagnostics.reason,'gateway_policy_expired')
        self.assertEqual(nym.Session.exit_reason(child,'runtime',1),'gateway_policy_expired')

class DirectoryWindowControls(unittest.TestCase):
    process_reader = TerminalControls.process_reader
    temporary = ControllerControls.temporary
    child_reader = ControllerControls.child_reader
    frame = b'YNX_DIRECTORY_FRESHNESS epoch_elapsed_ms=3280340 epoch_remaining_ms=319660 refresh_age_ms=230000 epoch_delta=0'

    def session(self, frame=None):
        session = nym.Session(self.temporary(), 180)
        session.owner = mock.Mock()
        session.owner.poll.return_value = []
        session.last_resource = 10**9
        session.child = self.child_reader()
        session.child.process = mock.Mock(pid=12345)
        session.child.process.poll.return_value = None
        with mock.patch.object(nym.time, 'monotonic', return_value=100), mock.patch.object(nym.time, 'time', return_value=1000):
            session.child.diagnostics.line(self.frame if frame is None else frame)
        return session

    def test_8115_mid_body_stops_at_original_300s_reserve_not_after_full_download(self):
        session = self.session()
        session.child.diagnostics.line(b'directory endpoint=described page=Some(0) phase=Body elapsed_ms=19000 status=Some(200) body_bytes=600000')
        with mock.patch.object(nym.time, 'monotonic', return_value=119.65), mock.patch.object(nym.time, 'time', return_value=1019.65):
            session.check(210, timeout_reason='directory_total_timeout')
        with mock.patch.object(nym.time, 'monotonic', return_value=119.67), mock.patch.object(nym.time, 'time', return_value=1019.67):
            with self.assertRaisesRegex(nym.Blocked, '^directory_rollover$'):
                session.check(210, timeout_reason='directory_total_timeout')
        self.assertIsNone(session.selection)
        self.assertFalse(session.ready)
        self.assertEqual(session.child.diagnostics.last['body_bytes'], 600000)

    def test_original_total_cancel_and_actual_failure_remain_first(self):
        session = self.session()
        session.cancelled.set()
        with self.assertRaises(nym.Cancelled):
            session.check(0, timeout_reason='directory_total_timeout')
        session.cancelled.clear()
        with mock.patch.object(nym.time, 'monotonic', return_value=110):
            with self.assertRaisesRegex(nym.Blocked, '^directory_total_timeout$'):
                session.check(110, timeout_reason='directory_total_timeout')
        session.child.diagnostics.line(b'directory endpoint=described page=Some(0) phase=Body elapsed_ms=18000 status=Some(200) body_bytes=600000 failure=BodyIdleTimedOut')
        with mock.patch.object(nym.time, 'monotonic', return_value=120), mock.patch.object(nym.time, 'time', return_value=1020):
            with self.assertRaisesRegex(nym.Blocked, '^directory_body_idle_timeout$'):
                session.check(210, timeout_reason='directory_total_timeout')

    def test_no_clock_rollback_or_repeated_frame_extends_window(self):
        session = self.session()
        with mock.patch.object(nym.time, 'monotonic', return_value=115), mock.patch.object(nym.time, 'time', return_value=900):
            session.child.diagnostics.line(self.frame)
        with mock.patch.object(nym.time, 'monotonic', return_value=120), mock.patch.object(nym.time, 'time', return_value=901):
            with self.assertRaisesRegex(nym.Blocked, '^directory_rollover$'):
                session.check(210, timeout_reason='directory_total_timeout')
        session = self.session()
        with mock.patch.object(nym.time, 'monotonic', return_value=101), mock.patch.object(nym.time, 'time', return_value=1021):
            with self.assertRaisesRegex(nym.Blocked, '^directory_rollover$'):
                session.check(210, timeout_reason='directory_total_timeout')

    def test_expired_epoch_metadata_is_not_proof_local_clock_is_wrong(self):
        session = self.session(b'YNX_DIRECTORY_FRESHNESS epoch_elapsed_ms=3612277 epoch_remaining_ms=-12277 refresh_age_ms=393288 epoch_delta=0')
        session.child.diagnostics.line(b'An error occurred: Directory freshness stale')
        self.assertEqual(nym.Session.exit_reason(session.child, 'directory', 1), 'directory_epoch_time_mismatch')
        self.assertIsNone(session.selection)
        self.assertFalse(session.ready)

    def test_publication_pending_keeps_original_full_snapshot_retry_path(self):
        session = self.session(b'YNX_DIRECTORY_FRESHNESS epoch_elapsed_ms=100000 epoch_remaining_ms=3500000 refresh_age_ms=200000 epoch_delta=-1')
        with mock.patch.object(nym.time, 'monotonic', return_value=120), mock.patch.object(nym.time, 'time', return_value=1020):
            session.check(210, timeout_reason='directory_total_timeout')
        self.assertIsNone(session.child.diagnostics.reason)
        # Existing PublicationControls verify complete batches, one same-budget
        # GET retry, cancellation, no mutation and no mixing of table bytes.

    def test_reserve_is_shared_with_actual_final_selection(self):
        now = 1800000000
        value = document(now)
        value['epoch']['current_epoch_start'] = dt.datetime.fromtimestamp(now-3299, dt.timezone.utc).isoformat()
        nym.Selection(nym.encoded(value), now=now)
        with mock.patch.object(nym, 'DIRECTORY_RESERVE_SECONDS', 301):
            with self.assertRaisesRegex(nym.Blocked, '^directory_rollover$'):
                nym.Selection(nym.encoded(value), now=now)
            self.assertEqual(nym.directory_window(dict(epoch_elapsed_s=3299, epoch_remaining_s=301, epoch_delta=0))[0], 0)

    def test_real_short_pipe_cancellation_uses_original_child_cleanup(self):
        line = b'YNX_DIRECTORY_FRESHNESS epoch_elapsed_ms=3299990 epoch_remaining_ms=300010 refresh_age_ms=100000 epoch_delta=0\n'
        child = self.process_reader('import os,time; os.write(2, '+repr(line)+'); time.sleep(2)')
        session = nym.Session(self.temporary(), 180)
        session.owner = mock.Mock()
        session.owner.poll.return_value = []
        session.last_resource = 10**9
        session.child = child
        until = time.monotonic()+.5
        while child.diagnostics.freshness_anchor is None and time.monotonic()<until:
            time.sleep(.005)
        self.assertIsNotNone(child.diagnostics.freshness_anchor)
        time.sleep(.02)
        with self.assertRaisesRegex(nym.Blocked, '^directory_rollover$'):
            session.check(time.monotonic()+2, timeout_reason='directory_total_timeout')
        self.assertTrue(session.cleanup())
        self.assertIsNotNone(child.process.returncode)
        self.assertTrue(all(child.eof))
        self.assertFalse(session.ready)
        self.assertIsNone(session.selection)

    def test_original_wall_policy_cutoff_is_not_replaced_by_reserve_reason(self):
        session = self.session()
        with mock.patch.object(nym.time, 'monotonic', return_value=120), mock.patch.object(nym.time, 'time', return_value=1020):
            with self.assertRaisesRegex(nym.Blocked, '^directory_policy_expired$'):
                session.check(210, timeout_reason='directory_total_timeout', directory_wall_end=1010)
        session.cancelled.set()
        with self.assertRaises(nym.Cancelled):
            session.check(0, timeout_reason='directory_total_timeout', directory_wall_end=0)

    def test_rejection_fence_cannot_be_applied_to_runtime_lease(self):
        session = self.session()
        with mock.patch.object(nym.time, 'monotonic', return_value=120), mock.patch.object(nym.time, 'time', return_value=1020):
            session.check(210)
        self.assertFalse(session.ready)
        self.assertIsNone(session.selection)

    def test_metadata_without_valid_epoch_span_does_not_grant_or_replace_validator(self):
        session = self.session(b'YNX_DIRECTORY_FRESHNESS epoch_elapsed_ms=1 epoch_remaining_ms=1 refresh_age_ms=1 epoch_delta=0')
        with mock.patch.object(nym.time, 'monotonic', return_value=120), mock.patch.object(nym.time, 'time', return_value=1020):
            session.check(210, timeout_reason='directory_total_timeout')
        self.assertIsNone(session.selection)
        self.assertFalse(session.ready)


class ReplySessionControls(unittest.TestCase):
    temporary = ControllerControls.temporary

    def session(self):
        root = self.temporary()
        session = nym.Session(root, 180, new_reply_session=True)
        session.profile_id = 'ynx-route-bundled-' + '1'*8 + '-1111-4111-8111-' + '1'*12
        config = config_files(root, session.profile_id)
        session.complete = {'configSHA256': nym.profile_config(root, session.profile_id)}
        session.reused_complete = True
        session.selection = selection()
        session.scratch = root / 'session-fixture'
        session.scratch.mkdir(mode=0o700)
        session.environment = dict(HOME=str(root), NYM_HOME_DIR=str(root), TMPDIR=str(session.scratch))
        return session, config

    def test_explicit_new_view_changes_only_reply_store_and_preserves_old_files(self):
        session, config = self.session()
        before = config.read_bytes()
        old_path = config.parent.parent / 'data/persistent_reply_store.sqlite'
        old_path.write_bytes(b'DATA unknown reply state: never read or restore')
        old_path.chmod(0o600)
        session.prepare_runtime_view()
        self.assertEqual(config.read_bytes(), before)
        self.assertEqual(old_path.read_bytes(), b'DATA unknown reply state: never read or restore')
        new_home = Path(session.environment['NYM_HOME_DIR'])
        self.assertNotEqual(new_home, session.root)
        new_config = new_home / '.nym/socks5-clients' / session.profile_id / 'config/config.toml'
        original = nym.tomllib.loads(before.decode())
        changed = nym.tomllib.loads(new_config.read_text())
        new_reply = Path(changed['storage_paths']['reply_surb_database'])
        self.assertFalse(new_reply.exists())
        self.assertTrue(new_reply.is_relative_to(new_home))
        changed['storage_paths']['reply_surb_database'] = original['storage_paths']['reply_surb_database']
        self.assertEqual(changed, original)
        self.assertEqual(session.environment['HOME'], str(session.root))
        session.require_runtime_view()
        new_config.write_bytes(new_config.read_bytes()+b'\n# changed')
        with self.assertRaisesRegex(nym.Blocked, 'reply_session_changed'):
            session.require_runtime_view()

    def test_not_automatic_and_requires_completed_original_profile(self):
        session, config = self.session()
        session.new_reply_session = False
        session.prepare_runtime_view()
        self.assertEqual(session.environment['NYM_HOME_DIR'], str(session.root))
        self.assertIsNone(session.runtime_view)
        session.new_reply_session = True
        session.reused_complete = False
        with self.assertRaisesRegex(nym.Blocked, 'reply_session_requires_completed_profile'):
            session.prepare_runtime_view()
        session.reused_complete = True
        session.mutation_attempted = True
        with self.assertRaisesRegex(nym.Blocked, 'reply_session_requires_no_mutation'):
            session.prepare_runtime_view()
        self.assertFalse((session.scratch/'reply-session').exists())

    def test_same_action_cannot_allocate_twice_and_symlink_view_rejects(self):
        session, config = self.session()
        session.prepare_runtime_view()
        path = session.runtime_view[0]
        with self.assertRaisesRegex(nym.Blocked, 'reply_session_already_prepared'):
            session.prepare_runtime_view()
        target = path.with_name('DATA-copy.toml')
        path.rename(target)
        path.symlink_to(target.name)
        with self.assertRaises((nym.Blocked, OSError)):
            session.require_runtime_view()

    def test_runtime_only_callsite_and_no_reply_failure_fallback(self):
        import inspect
        run = inspect.getsource(nym.Session.run)
        self.assertLess(run.index('self.prepare_runtime_view()'), run.index('prefix, policy_end, wall_end = self.policy()'))
        self.assertLess(run.index('self.prepare_runtime_view()'), run.index('child = Child('))
        self.assertIn('self.require_runtime_view()', inspect.getsource(nym.Session.check))
        supervise = inspect.getsource(nym.Session.supervise)
        self.assertNotIn('prepare_runtime_view', supervise)
        self.assertNotIn('new_reply_session = True', supervise)
        with self.assertRaises(nym.Blocked):
            nym.Session(self.temporary(), 180, new_reply_session='true')

    def test_original_config_drift_refuses_without_rewriting_it(self):
        session, config = self.session()
        config.write_bytes(config.read_bytes()+b'\n# changed')
        changed = config.read_bytes()
        with self.assertRaisesRegex(nym.Blocked, 'profile_changed'):
            session.prepare_runtime_view()
        self.assertEqual(config.read_bytes(), changed)
        self.assertIsNone(session.runtime_view)

    def test_explicit_reconnect_never_initializes_or_changes_gateway(self):
        session, config = self.session()
        session.complete = None
        complete_file = session.root/'profile-complete.json'
        self.assertFalse(complete_file.exists())
        session.directory = mock.Mock()
        with self.assertRaisesRegex(nym.Blocked, 'reply_session_requires_completed_profile'):
            session.prepare_profile({}, b'DATA', time.monotonic()+2)
        session.directory.assert_not_called()
        session.refresh_if_needed = mock.Mock()
        session.list_gateways = mock.Mock(return_value=({'registered': False, 'active': False}, b'DATA', 2))
        session.reconcile_gateways = mock.Mock()
        with self.assertRaisesRegex(nym.Blocked, 'reply_session_requires_active_gateway'):
            session.ensure_gateway(time.monotonic()+2)
        self.assertFalse(session.mutation_attempted)
        self.assertFalse(list(session.root.glob('gateway-*-intent.json')))


class GatewayDeadlineControls(unittest.TestCase):
    def test_secure_connect_step_timeout_is_not_policy_expiry_or_confirmed_tls_failure(self):
        value = nym.Diagnostics()
        value.line(b'Error: tls-or-wss-step-timeout')
        self.assertEqual(value.reason, 'gateway_tls_or_wss_timeout')
        policy = nym.Diagnostics()
        policy.line(b'Error: reviewed-policy-expired')
        self.assertEqual(policy.reason, 'gateway_policy_expired')
        historic = nym.Diagnostics()
        historic.line(b'Error: tls-handshake-timeout')
        self.assertEqual(historic.reason, 'gateway_tls_timeout')

    def test_cancel_unknown_and_original_gateway_error_not_inferred_away(self):
        value = nym.Diagnostics()
        value.line(b'Error: reviewed-policy-expired')
        value.line(b'Error: tls-or-wss-step-timeout')
        self.assertEqual(value.reason, 'gateway_policy_expired')
        self.assertEqual(nym.Session.exit_reason(SimpleNamespace(diagnostics=value), 'initializing', -15), 'gateway_policy_expired')
        unknown = nym.Diagnostics()
        unknown.line(b'Unknown gateway issue')
        self.assertIsNone(unknown.reason)


class GatewayOperationObservationControls(unittest.TestCase):
    def test_actual_child_binds_fixed_operation_without_exporting_argv(self):
        sample = GatewayHandshakeControls.sample
        for operation in ('init', 'list-gateways', 'add-gateway', 'switch-gateway',
                          'ynx-reviewed-directory', 'run', 'unrecognised'):
            with self.subTest(operation=operation):
                startup = mock.Mock() if operation == 'run' else None
                owner = SimpleNamespace(environment={'YNX_RUNTIME_DIAGNOSTICS': '1'},
                    supply=SimpleNamespace(fd=99, stat=SimpleNamespace(st_dev=1, st_ino=2)),
                    root=Path('/DATA-unused'), child=None, chain_upstream=False)
                process = SimpleNamespace(pid=1234, stdout=io.BytesIO(), stderr=io.BytesIO())
                argv = ['DATA-client', '--no-banner', operation, '--id', 'PRIVATE-DATA-fixture']
                with (mock.patch.object(nym.subprocess, 'Popen', return_value=process),
                      mock.patch.object(nym, 'process_birth', return_value=(os.getpid(), os.getpgrp(), 1)),
                      mock.patch.object(nym.Path, 'stat', return_value=owner.supply.stat)):
                    child = nym.Child(owner, argv, 4096, startup)
                for worker in child.threads:
                    worker.join(1)
                    self.assertFalse(worker.is_alive())
                with (mock.patch.object(nym, 'write_runtime_summary') as write,
                      mock.patch.object(nym.time, 'CLOCK_BOOTTIME', 7, create=True),
                      mock.patch.object(nym.time, 'clock_gettime', return_value=100.125)):
                    child.line(1, sample, True)
                value = json.loads(write.call_args.args[0])
                self.assertEqual(value.get('operation'), nym.exec_stage(argv, startup))
                self.assertEqual(value['phase'], 'secure_upgrade')
                self.assertEqual(value['state'], 'timeout')
                self.assertEqual(value['failure_class'], 'none')
                self.assertLess(len(write.call_args.args[0]), 320)
                self.assertNotIn('PRIVATE-DATA-fixture', write.call_args.args[0].decode())
                self.assertNotIn('pid', value)
                self.assertIsNone(child.failure)

    def test_preflight_is_distinct_from_backend_operation(self):
        with (mock.patch.dict(nym.os.environ, {'YNX_RUNTIME_DIAGNOSTICS': '1'}),
              mock.patch.object(nym, '_PREFLIGHT_DIAGNOSTIC_FRAMES', 0),
              mock.patch.object(nym.time, 'CLOCK_BOOTTIME', 7, create=True),
              mock.patch.object(nym.time, 'clock_gettime', return_value=100.125),
              mock.patch.object(nym, 'write_runtime_summary') as write):
            nym._gateway_preflight_report('secure_upgrade', 'timeout', time.monotonic(), 8.)
        value = json.loads(write.call_args.args[0])
        self.assertEqual(value.get('operation'), 'preflight')
        self.assertEqual(value['failure_class'], 'none')
        self.assertEqual(value['limit_ms'], 8000)


class FiniteDiagnosticControls(unittest.TestCase):
    child_reader = ControllerControls.child_reader

    @staticmethod
    def actual_budget(environment, startup):
        # Evaluate only the actual constructor's assignment, without Process.run,
        # identity impersonation or a fake supply. The output callee below is real.
        import ast
        tree = ast.parse(SOURCE.read_text())
        cls = next(n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == 'Child')
        init = next(n for n in cls.body if isinstance(n, ast.FunctionDef) and n.name == '__init__')
        for node in ast.walk(init):
            if (isinstance(node, ast.Assign) and any(isinstance(t, ast.Attribute) and t.attr == 'diagnostic_budget' for t in node.targets)):
                value = ast.Expression(node.value)
                return eval(compile(ast.fix_missing_locations(value), str(SOURCE), 'eval'),
                            {}, dict(owner=SimpleNamespace(environment=environment), startup=startup))
        raise AssertionError('actual constructor budget assignment required')

    def test_finite_child_explicit_diagnostics_has_same_bounded_budget(self):
        for startup in [None, object()]:
            self.assertEqual(self.actual_budget({'YNX_RUNTIME_DIAGNOSTICS': '1'}, startup), 512)
            for env in [{}, {'YNX_RUNTIME_DIAGNOSTICS': '0'}, {'YNX_RUNTIME_DIAGNOSTICS': True}]:
                self.assertEqual(self.actual_budget(env, startup), 0)

    def test_actual_finite_child_metadata_forwarding_remains_bounded(self):
        child = self.child_reader()
        child.diagnostic_budget = self.actual_budget({'YNX_RUNTIME_DIAGNOSTICS': '1'}, None)
        line = DirectoryTransferControls.line
        with mock.patch.object(nym.os, 'write') as write, mock.patch.object(nym.time, 'clock_gettime', return_value=10, create=True), mock.patch.object(nym.time, 'CLOCK_BOOTTIME', 7, create=True):
            child.line(1, line, True)
            self.assertEqual(write.call_count, 1)
            self.assertEqual(child.diagnostic_budget, 511)
            child.diagnostic_budget = 0
            child.line(1, line, True)
            child.line(1, line+b' secret', True)
            self.assertEqual(write.call_count, 1)
        self.assertIsNone(child.diagnostics.reason)
        self.assertEqual(child.data, b'')


class DirectoryTransferControls(unittest.TestCase):
    child_reader = ControllerControls.child_reader
    line = b'YNX_DIRECTORY_HTTP endpoint=described page=Some(0) length_hint=unavailable encoding_view=unavailable age=3 cache=public validator=strong wire_bytes=unavailable'

    def test_post_decode_metadata_does_not_claim_encoded_size(self):
        item = nym.directory_http_record(self.line)
        self.assertEqual(item['age'], 3)
        self.assertIsNone(item['length_hint'])
        self.assertIsNone(item['wire_bytes'])
        self.assertEqual(item['validator'], 'strong')

    def test_unknown_extra_values_newlines_and_large_metadata_reject(self):
        for line in (self.line+b' secret', self.line+b'\n', self.line.replace(b'age=3', b'age=99999999'),
                     self.line.replace(b'strong', b'"opaque-tag"'), self.line.replace(b'Some(0)', b'Some(400)'),
                     self.line.replace(b'described', b'epoch'), self.line.replace(b'unavailable encoding', b'67108865 encoding')):
            self.assertIsNone(nym.directory_http_record(line))

    def test_actual_child_sends_only_allowlisted_metadata_without_readiness(self):
        child = self.child_reader()
        child.diagnostic_budget = 1
        with mock.patch.object(nym.os, 'write') as write, mock.patch.object(nym.time, 'clock_gettime', return_value=10, create=True), mock.patch.object(nym.time, 'CLOCK_BOOTTIME', 7, create=True):
            child.line(1, self.line, True)
            child.line(1, self.line, True)
        self.assertEqual(write.call_count, 1)
        item = json.loads(write.call_args.args[1])
        self.assertEqual(item['event'], 'directory_http')
        self.assertEqual(child.data, b'')
        self.assertIsNone(child.diagnostics.reason)
        self.assertIsNone(child.diagnostics.first_failure)

    def test_body_progress_frames_update_count_without_terminal_failure(self):
        diagnostics = nym.Diagnostics()
        for elapsed, amount in [(100, 1), (5100, 2048), (10100, 100000)]:
            diagnostics.line(f'directory endpoint=described page=Some(0) phase=Body elapsed_ms={elapsed} status=Some(200) body_bytes={amount}'.encode())
        self.assertEqual(diagnostics.last['body_bytes'], 100000)
        self.assertEqual(diagnostics.last['elapsed_ms'], 10100)
        self.assertIsNone(diagnostics.reason)
        self.assertIsNone(diagnostics.first_failure)


class SDKControlControls(unittest.TestCase):
    temporary = ControllerControls.temporary
    child_reader = ControllerControls.child_reader
    process_reader = TerminalControls.process_reader

    def test_exact_control_http_and_sdk_frame_vocabulary(self):
        for phase, failure, status in [('headers','none','200'),('headers','http_status','503'),
                ('headers','step_timeout','none'),('headers','connect_timeout','none'),
                ('body','body_timeout','200'),('decode','decode_failed','200'),
                ('policy','policy_expired','none'),('consistency','epoch_mismatch','none')]:
            raw = f'YNX_CONTROL_HTTP stage=topology phase={phase} failure={failure} elapsed_ms=20000 status={status}'.encode()
            self.assertEqual(nym.control_record(raw), dict(event='control_http',stage='topology',phase=phase,failure=failure,
                elapsed_ms=20000,status=None if status=='none' else int(status)))
        self.assertEqual(nym.control_record(b'YNX_SDK_STAGE stage=key_rotation event=start'),
                         dict(event='sdk_stage',stage='key_rotation',transition='start'))
        for raw in [b'YNX_SDK_STAGE stage=custom event=start',b'YNX_SDK_STAGE stage=topology event=ready',
                b'YNX_CONTROL_HTTP stage=topology phase=headers failure=none elapsed_ms=1 status=none',
                b'YNX_CONTROL_HTTP stage=topology phase=headers failure=http_status elapsed_ms=1 status=200',
                b'YNX_CONTROL_HTTP stage=topology phase=headers failure=step_timeout elapsed_ms=1 status=200',
                b'YNX_CONTROL_HTTP stage=topology phase=body failure=body_timeout elapsed_ms=1 status=503',
                b'YNX_CONTROL_HTTP stage=topology phase=policy failure=step_timeout elapsed_ms=1 status=none',
                b'YNX_CONTROL_HTTP stage=topology phase=decode failure=decode_failed elapsed_ms=86400001 status=200',
                b'YNX_CONTROL_HTTP stage=topology phase=consistency failure=epoch_mismatch elapsed_ms=1 status=200',
                b'YNX_CONTROL_HTTP stage=topology phase=headers failure=connect_failed elapsed_ms=1 status=none EXTRA',
                b'YNX_CONTROL_HTTP stage=topology phase=headers failure=transport_failed elapsed_ms=1 status=none\xff']:
            self.assertIsNone(nym.control_record(raw),raw)

    def test_phase_success_and_background_refresh_do_not_pollute_later_exit(self):
        value=nym.Diagnostics()
        def feed(raw):
            value.control(nym.control_record(raw))
        feed(b'YNX_SDK_STAGE stage=topology event=start')
        feed(b'YNX_CONTROL_HTTP stage=topology phase=body failure=body_timeout elapsed_ms=20000 status=200')
        self.assertIsNone(value.reason)
        feed(b'YNX_SDK_STAGE stage=topology event=complete')
        self.assertIsNone(value.reason)
        feed(b'YNX_CONTROL_HTTP stage=topology phase=headers failure=step_timeout elapsed_ms=20000 status=none')
        feed(b'YNX_SDK_STAGE stage=gateway_transport event=start')
        feed(b'YNX_SDK_STAGE stage=gateway_transport event=failed')
        self.assertIsNone(value.reason)
        feed(b'YNX_SDK_STAGE stage=key_rotation event=start')
        feed(b'YNX_CONTROL_HTTP stage=background phase=headers failure=step_timeout elapsed_ms=20000 status=none')
        feed(b'YNX_CONTROL_HTTP stage=key_rotation phase=headers failure=connect_timeout elapsed_ms=8007 status=none')
        feed(b'YNX_SDK_STAGE stage=topology event=failed')  # wrong-stage late frame
        self.assertIsNone(value.reason)
        feed(b'YNX_SDK_STAGE stage=key_rotation event=failed')
        self.assertEqual(value.reason,'control_connect_timeout')
        value.reason='policy_expired'
        feed(b'YNX_SDK_STAGE stage=key_rotation event=start')
        feed(b'YNX_CONTROL_HTTP stage=key_rotation phase=headers failure=step_timeout elapsed_ms=20000 status=none')
        feed(b'YNX_SDK_STAGE stage=key_rotation event=failed')
        self.assertEqual(value.reason,'policy_expired')

    def test_real_short_child_phase_failure_survives_generic_terminal_and_dual_eof(self):
        program = "import os; " + "; ".join([
            "os.write(2, b'YNX_SDK_STAGE stage=key_rotation event=start\\n')",
            "os.write(2, b'YNX_CONTROL_HTTP stage=key_rotation phase=headers failure=step_timeout elapsed_ms=20000 status=none\\n')",
            "os.write(2, b'YNX_SDK_STAGE stage=key_rotation event=failed\\n')",
            "os.write(1, b'An error occurred: client-core error: failed to resolve a query to nym API: DATA\\n')",
            "raise SystemExit(1)"])
        child=self.process_reader(program,startup=True,delay=.05)
        child.process.wait(timeout=2)
        session=nym.Session(self.temporary(),60)
        session.child=child
        session.check=mock.Mock()
        code,raw=session.finish_child(child,'runtime',time.monotonic()+2)
        self.assertEqual(session.exit_reason(child,'runtime',code),'control_step_timeout')
        self.assertEqual(raw,b'')
        self.assertTrue(session.terminal_result['stdout_eof'])
        self.assertTrue(session.terminal_result['stderr_eof'])
        self.assertIsNone(child.diagnostics.sdk_stage)
        self.assertIsNone(child.diagnostics.control_failure)

    def test_partial_wrong_stream_and_opt_in_forwarding_do_not_retain_raw_lines(self):
        child=self.child_reader(nym.Startup(selection(),nym.digest(ADDRESS.encode())))
        child.diagnostic_budget=1
        raw=b'YNX_SDK_STAGE stage=topology event=start'
        child.line(0,raw,True)
        child.line(1,raw,False)
        self.assertIsNone(child.diagnostics.sdk_stage)
        records=[]
        with mock.patch.object(nym.time,'CLOCK_BOOTTIME',7,create=True), \
                mock.patch.object(nym.time,'clock_gettime',return_value=42,create=True), \
                mock.patch.object(nym.os,'write',side_effect=lambda fd,raw: records.append((fd,json.loads(raw))) or len(raw)):
            child.line(1,raw,True)
            child.line(1,b'YNX_CONTROL_HTTP stage=topology phase=headers failure=headers_timeout elapsed_ms=20000 status=none',True)
            child.line(1,b'YNX_SDK_STAGE stage=topology event=failed',True)
        self.assertEqual(len(records),1)
        self.assertEqual(records[0],(2,dict(event='sdk_stage',stage='topology',transition='start',boottime=42)))
        self.assertEqual(child.diagnostics.reason,'control_headers_timeout')
        self.assertEqual(child.data,b'')

    def test_no_diagnostics_flag_terminal_timeout_still_differs_from_policy_expiry(self):
        for suffix,expected in [('request step timed out','control_step_timeout'),
                                ('policy deadline expired','control_policy_expired')]:
            value=nym.Diagnostics()
            value.terminal_line(('An error occurred: client-core error: failed to resolve a query to nym API: Protected network rejected: '+suffix).encode())
            self.assertEqual(value.terminal_reason,expected)


class R16FreshnessControls(unittest.TestCase):
    def test_rejection_preserves_exact_reason_and_only_relative_deltas(self):
        now = 1800000000
        cases = [(-3610, -30, dict(epoch_elapsed_s=3610, epoch_remaining_s=-10, refresh_age_s=30, epoch_delta=0)),
                 (30, -10, dict(epoch_elapsed_s=-30, epoch_remaining_s=3630, refresh_age_s=10, epoch_delta=0)),
                 (-60, -3601, dict(epoch_elapsed_s=60, epoch_remaining_s=3540, refresh_age_s=3601, epoch_delta=0)),
                 (-60, 61, dict(epoch_elapsed_s=60, epoch_remaining_s=3540, refresh_age_s=-61, epoch_delta=0))]
        for start_delta, refresh_delta, expected in cases:
            value = document(now)
            value['epoch']['current_epoch_start'] = dt.datetime.fromtimestamp(now+start_delta,dt.timezone.utc).isoformat()
            value['basic']['metadata']['refreshed_at'] = dt.datetime.fromtimestamp(now+refresh_delta,dt.timezone.utc).strftime('%Y-%m-%d %H:%M:%S.%f +00:00:00')
            with self.subTest(expected=expected), self.assertRaises(nym.DirectoryFreshnessFailure) as caught:
                nym.Selection(nym.encoded(value),now=now)
            self.assertEqual(str(caught.exception),'directory_stale')
            self.assertIsInstance(caught.exception,nym.Blocked)
            self.assertEqual(caught.exception.freshness,expected)
            self.assertEqual(set(caught.exception.freshness),{'epoch_elapsed_s','epoch_remaining_s','refresh_age_s','epoch_delta'})
            self.assertNotIn(ENTRY,json.dumps(caught.exception.freshness))
            self.assertNotIn('current_epoch_start',json.dumps(caught.exception.freshness))

    def test_valid_selection_and_last_five_minutes_policy_unchanged(self):
        now = 1800000000
        current = nym.Selection(nym.encoded(document(now)),now=now)
        self.assertEqual(current.epoch,1)
        value = document(now)
        value['epoch']['current_epoch_start'] = dt.datetime.fromtimestamp(now-3300,dt.timezone.utc).isoformat()
        with self.assertRaises(nym.DirectoryFreshnessFailure) as caught:
            nym.Selection(nym.encoded(value),now=now)
        self.assertEqual(str(caught.exception),'directory_rollover')
        self.assertEqual(caught.exception.freshness['epoch_remaining_s'],300)


class FlowObservationControls(unittest.TestCase):
    temporary = ControllerControls.temporary
    child_reader = ControllerControls.child_reader
    process_reader = TerminalControls.process_reader
    flow = b'YNX_FLOW_STATE queue_used=12 queue_capacity=32 multiplier=2 pending_packets=40 connection_packets=4 retransmission_packets=30 surb_packets=6'

    def test_flow_gauges_validate_exact_fields_and_totals(self):
        value = nym.flow_record(self.flow)
        self.assertEqual(value, dict(event='mixnet_flow', queue_used=12, queue_capacity=32,
            multiplier=2, pending_packets=40, connection_packets=4, retransmission_packets=30, surb_packets=6))
        for raw in [self.flow+b' extra', self.flow+b'\n', b' '+self.flow,
                    self.flow.replace(b'queue_used=12', b'queue_used=33'),
                    self.flow.replace(b'queue_used=12', b'queue_used=012'),
                    self.flow.replace(b'queue_capacity=32', b'queue_capacity=0'),
                    self.flow.replace(b'multiplier=2', b'multiplier=0'),
                    self.flow.replace(b'multiplier=2', b'multiplier=7'),
                    self.flow.replace(b'pending_packets=40', b'pending_packets=39'),
                    self.flow.replace(b'pending_packets=40', b'pending_packets=4294967296'),
                    self.flow.replace(b'surb_packets=6', b'surb_packets=identity')]:
            self.assertIsNone(nym.flow_record(raw))

    def test_new_fixed_ack_lane_and_sink_events_are_metadata_only(self):
        stages = ['ack_invalid', 'ack_cover_received', 'ack_real_received', 'ack_timer_started',
            'ack_timer_expired', 'ack_pending_removed', 'ack_untracked', 'lane_connection_dequeued',
            'lane_retransmission_dequeued', 'lane_surb_dequeued', 'lane_other_dequeued',
            'gateway_write_started', 'gateway_write_completed', 'gateway_write_failed',
            'gateway_write_abandoned', 'gateway_write_stalled']
        for stage in stages:
            raw = f'YNX_RUNTIME_EVENT stage={stage} count=3 amount=1800 peer=na'.encode()
            self.assertEqual(nym.runtime_record(raw), dict(event='mixnet', stage=stage, count=3, amount=1800, peer='na'))
        self.assertIsNone(nym.runtime_record(b'YNX_RUNTIME_EVENT stage=gateway_remote_delivered count=1 amount=1 peer=na'))

    def test_partial_wrong_stream_disabled_and_budget_controls(self):
        child = self.child_reader(nym.Startup(selection(), nym.digest(ADDRESS.encode())))
        child.diagnostic_budget = 1
        child.line(0, self.flow, True)
        child.line(1, self.flow, False)
        self.assertEqual(child.diagnostic_budget, 1)
        records = []
        with mock.patch.object(nym.time, 'CLOCK_BOOTTIME', 7, create=True), \
                mock.patch.object(nym.time, 'clock_gettime', return_value=42, create=True), \
                mock.patch.object(nym.os, 'write', side_effect=lambda fd, raw: records.append((fd, json.loads(raw))) or len(raw)):
            child.line(1, self.flow, True)
            child.line(1, b'YNX_RUNTIME_EVENT stage=ack_real_received count=1 amount=21 peer=na', True)
        self.assertEqual(len(records), 1)
        self.assertEqual(records[0], (2, dict(nym.flow_record(self.flow), boottime=42)))
        self.assertEqual(child.diagnostic_budget, 0)
        self.assertEqual(child.data, b'')
        self.assertIsNone(child.diagnostics.reason)
        self.assertFalse(child.startup.ready)
        self.assertIsNone(child.failure)

    def test_real_harmless_child_gauges_never_become_readiness_or_failure(self):
        program = "import os; os.write(2, " + repr(self.flow+b'\n') + "); raise SystemExit(0)"
        child = self.process_reader(program, startup=True)
        child.process.wait(timeout=2)
        session = nym.Session(self.temporary(), 60)
        session.child = child
        session.check = mock.Mock()
        code, raw = session.finish_child(child, 'runtime', time.monotonic()+2)
        self.assertEqual(code, 0)
        self.assertEqual(raw, b'')
        self.assertEqual(session.exit_reason(child, 'runtime', code), 'backend_exited')
        self.assertFalse(session.ready)
        self.assertTrue(session.terminal_result['stdout_eof'])
        self.assertTrue(session.terminal_result['stderr_eof'])


class R16ObservationControls(unittest.TestCase):
    temporary = ControllerControls.temporary
    child_reader = ControllerControls.child_reader

    def test_only_exact_anonymous_relative_freshness_frames_are_consumed(self):
        raw = b'YNX_DIRECTORY_FRESHNESS epoch_elapsed_ms=652000 epoch_remaining_ms=2948000 refresh_age_ms=371000 epoch_delta=0'
        expected = dict(epoch_elapsed_s=652.0,epoch_remaining_s=2948.0,refresh_age_s=371.0,epoch_delta=0)
        self.assertEqual(nym.freshness_record(raw),expected)
        for wrong in [raw+b' extra', b' '+raw, raw+b'\n', raw.replace(b'652000',b'0652000'),
                      raw.replace(b'epoch_delta=0',b'epoch_delta=-0'),
                      raw.replace(b'epoch_delta=0',b'epoch_delta=identity')]:
            self.assertIsNone(nym.freshness_record(wrong))
        child = self.child_reader()
        child.process = mock.Mock(pid=12345)
        child.line(1,raw,False)
        self.assertIsNone(child.diagnostics.freshness_pending)
        child.line(1,raw,True)
        child.line(0,b'An error occurred: Directory freshness stale',True)
        session = nym.Session(self.temporary(),60)
        frames = []
        with mock.patch.object(nym.os,'write',side_effect=lambda fd,raw: frames.append(json.loads(raw)) or len(raw)):
            session.observations(child)
        self.assertEqual(frames[0]['freshness'],expected)
        self.assertEqual(frames[0]['reason'],'directory_freshness')
        self.assertEqual(nym.Session.exit_reason(child,'directory',1),'directory_stale')
        self.assertIsNone(child.diagnostics.freshness_pending)
        self.assertFalse(session.ready)

    def test_completed_retry_is_recorded_without_masking_later_real_rejection(self):
        raw = b'directory endpoint=basic page=Some(0) phase=Body elapsed_ms=20000 status=Some(200) body_bytes=120 failure=BodyIdleTimedOut'
        value = nym.Diagnostics()
        value.line(raw+b' event=retry')
        self.assertIsNone(value.reason)
        self.assertIsNone(value.first_failure)
        self.assertIs(value.take()[0]['retry'],True)
        value.line(b'directory endpoint=basic page=Some(0) phase=Complete elapsed_ms=1000 status=Some(200) body_bytes=300')
        value.line(b'An error occurred: Directory freshness stale')
        self.assertEqual(value.reason,'directory_stale')
        fatal = nym.Diagnostics()
        fatal.line(raw)
        fatal.line(b'An error occurred: Directory freshness stale')
        self.assertEqual(fatal.reason,'directory_body_idle_timeout')
        not_retry = nym.Diagnostics()
        not_retry.line(raw+b' event=retry other')
        self.assertEqual(not_retry.reason,'directory_body_idle_timeout')

    def test_early_metadata_or_old_epoch_never_grants_late_selection(self):
        now = 1800000000
        value = document(now)
        value['epoch']['current_epoch_start'] = dt.datetime.fromtimestamp(now-3290,dt.timezone.utc).isoformat()
        nym.Selection(nym.encoded(value),now=now)
        with self.assertRaisesRegex(nym.Blocked,'directory_rollover'):
            nym.Selection(nym.encoded(value),now=now+11)
        with self.assertRaisesRegex(nym.Blocked,'directory_stale'):
            nym.Selection(nym.encoded(value),now=now+311)


class GatewayPreflight(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        s = self.s = nym.Session(Path(temp.name).resolve(), 60)
        self.plan, self.raw = s.planned()
        s.profile_id = self.plan['profileID']
        s.check = mock.Mock()
        s.notify = mock.Mock()
        s.command = mock.Mock(side_effect=nym.Blocked('sentinel'))
        self.doc = document()
        nodes, described = self.doc['basic']['nodes'], self.doc['described']
        self.backup = 'C'*43
        extra = copy.deepcopy(described['data'][0])
        extra['node_id'] = 3
        info = extra['description']['host_information']
        info['keys']['ed25519'] = self.backup
        info['hostname'], info['ip_address'] = 'backup.example.org', ['8.8.8.8']
        described['data'].append(extra)
        nodes['data'].append(dict(nodes['data'][0], node_id=3, ed25519_identity_pubkey=self.backup,
            ip_addresses=info['ip_address'], entry=dict(hostname=info['hostname'], wss_port=443)))
        described['pagination']['total'] = nodes['pagination']['total'] = 3
        self.intent = s.root/'profile-init-unknown.json'
        s.directory = lambda until: setattr(s, 'selection', nym.Selection(nym.encoded(self.doc)))

    def prepare(self):
        self.s.prepare_profile(self.plan, self.raw, time.monotonic()+55)

    def test_no_contact_never_leaves_a_registration_ambiguity(self):
        with mock.patch.object(nym, 'gateway_handshake', return_value=False) as contact:
            with self.assertRaisesRegex(nym.Blocked, 'gateway_preflight_unreachable'):
                self.prepare()
        self.assertEqual(contact.call_count, 2)
        self.assertFalse(self.intent.exists())
        self.assertFalse(self.s.mutation_attempted)
        self.s.command.assert_not_called()

    @staticmethod
    def websocket_fixture(tls, status=101, accept=True, extra=b"", tail=b""):
        request = bytearray()
        remaining = None
        def send(data):
            request.extend(data)
            return len(data)
        def recv(size):
            nonlocal remaining
            if remaining is None:
                headers = dict(line.split(b": ", 1) for line in bytes(request).split(b"\r\n")[1:] if b": " in line)
                key = headers[b"Sec-WebSocket-Key"]
                response_key = base64.b64encode(hashlib.sha1(key + b"258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest())
                remaining = (b"HTTP/1.1 " + str(status).encode() + b" Fixture\r\nUpgrade: websocket\r\n"
                    b"Connection: Upgrade\r\nSec-WebSocket-Accept: " + (response_key if accept else b"wrong")
                    + b"\r\n" + extra + b"\r\n" + tail)
            part, remaining = remaining[:size], remaining[size:]
            return part
        tls.send.side_effect = send
        tls.recv.side_effect = recv
        return request, lambda: remaining

    def test_preflight_checks_cert_hostname_with_numeric_socket_only_and_no_registration_data(self):
        endpoint = selection().endpoints[-1]
        for ok in (True, False):
            with mock.patch.object(nym.socket, 'socket') as socket, mock.patch.object(
                    nym.ssl, 'SSLContext') as context, mock.patch.object(nym.socket, 'getaddrinfo',
                    side_effect=AssertionError('controller must never resolve a gateway hostname')):
                raw = socket.return_value.__enter__.return_value
                raw.connect_ex.return_value = 0
                tls = context.return_value.wrap_socket.return_value.__enter__.return_value
                request, _ = self.websocket_fixture(tls)
                if not ok:
                    tls.do_handshake.side_effect = nym.ssl.SSLCertVerificationError('rejected')
                self.assertIs(nym.gateway_handshake(endpoint, time.monotonic()+2, lambda: None), ok)
                context.assert_called_once_with(nym.ssl.PROTOCOL_TLS_CLIENT)
                context.return_value.wrap_socket.assert_called_once_with(raw, server_hostname='gateway.example.org',
                                                                         do_handshake_on_connect=False)
                raw.connect_ex.assert_called_once_with(('1.1.1.1', 443))
                if ok:
                    self.assertTrue(request.startswith(b'GET / HTTP/1.1\r\nHost: gateway.example.org\r\n'))
                    self.assertEqual(bytes(request).count(b'GET '), 1)
                    self.assertNotIn(self.plan['profileID'].encode(), request)
                else:
                    tls.send.assert_not_called()
                tls.write.assert_not_called()
                self.assertFalse(self.intent.exists())

    def test_preflight_cancellation_and_non_public_address_never_create_intent(self):
        endpoint = selection().endpoints[-1]
        with mock.patch.object(nym.socket, 'socket') as socket, mock.patch.object(nym.ssl, 'SSLContext'):
            for ip in ('127.0.0.1', '::1', '::ffff:1.1.1.1', 'ff02::1', '10.1.2.3'):
                with self.assertRaisesRegex(nym.Blocked, 'gateway_binding'):
                    nym.gateway_handshake(dict(endpoint, addresses=[ip]), time.monotonic()+2, lambda: None)
            socket.assert_not_called()
            raw = socket.return_value.__enter__.return_value
            raw.connect_ex.return_value = nym.errno.EINPROGRESS
            cancel = mock.Mock(side_effect=[None, nym.Cancelled])
            with self.assertRaises(nym.Cancelled):
                nym.gateway_handshake(endpoint, time.monotonic()+2, cancel)
            socket.return_value.__exit__.assert_called_once()
            self.assertFalse(self.intent.exists())

    def test_next_entry_same_snapshot_before_first_mutation_only(self):
        def preflight(endpoint, *args):
            self.assertFalse(self.intent.exists())
            return endpoint['host'] == 'backup.example.org'
        with mock.patch.object(nym, 'gateway_handshake', side_effect=preflight) as contact:
            with self.assertRaisesRegex(nym.Blocked, 'sentinel'):
                self.prepare()
            with self.assertRaisesRegex(nym.Blocked, 'provisioning_unknown'):
                self.prepare()
        self.assertTrue(self.intent.exists())
        self.assertEqual(contact.call_count, 2)
        self.s.command.assert_called_once()
        args = self.s.command.call_args.args[0]
        self.assertEqual(args[args.index('--gateway')+1], self.backup)
        chosen = self.s.selection
        self.assertEqual(chosen.requester, REQUESTER)
        self.assertEqual(chosen.endpoints[-1]['addresses'], ['8.8.8.8'])
        restored = nym.Selection(nym.encoded(self.doc), chosen.fingerprints)
        self.assertEqual(restored.entry, self.backup)
        self.assertEqual(restored.initial_entries, ())

    def test_expired_or_cancelled_during_probe_never_registers(self):
        def stale(*args):
            self.s.selection.expires = 0
            return True
        for error, pattern in ((nym.Cancelled, ''), (stale, 'directory_expired')):
            with mock.patch.object(nym, 'gateway_handshake', side_effect=error) as contact:
                with self.assertRaisesRegex(nym.Cancelled if not pattern else nym.Blocked, pattern):
                    self.prepare()
                contact.assert_called_once()
            self.assertFalse(self.intent.exists())


    def test_tls_only_http_or_bad_upgrade_never_creates_init_intent(self):
        for status, accept, extra in [(200, True, b""), (302, True, b"Location: https://other.invalid/\r\n"),
                                      (101, False, b""), (101, True, b"Sec-WebSocket-Protocol: unrequested\r\n"),
                                      (101, True, b"Sec-WebSocket-Accept: duplicate\r\n")]:
            with self.subTest(status=status, accept=accept, extra=extra), \
                    mock.patch.object(nym.socket, 'socket') as socket, \
                    mock.patch.object(nym.ssl, 'SSLContext') as context:
                self.setUp()  # independent fixture; never erase a prior test's UNKNOWN
                socket.return_value.__enter__.return_value.connect_ex.return_value = 0
                tls = context.return_value.wrap_socket.return_value.__enter__.return_value
                self.websocket_fixture(tls, status, accept, extra)
                with self.assertRaisesRegex(nym.Blocked, 'gateway_preflight_unreachable'):
                    self.prepare()
                self.assertFalse(self.intent.exists())
                self.assertFalse(self.s.mutation_attempted)
                self.s.command.assert_not_called()
                self.assertEqual(tls.send.call_count, 2)  # one GET for each unused directory candidate
                context.return_value.wrap_socket.return_value.__exit__.assert_called()

    def test_upgrade_uses_declared_nondefault_port_and_does_not_read_gateway_frames(self):
        endpoint = dict(selection().endpoints[-1], port=9001)
        with mock.patch.object(nym.socket, 'socket') as socket, mock.patch.object(nym.ssl, 'SSLContext') as context:
            socket.return_value.__enter__.return_value.connect_ex.return_value = 0
            tls = context.return_value.wrap_socket.return_value.__enter__.return_value
            request, remainder = self.websocket_fixture(tls, tail=b'DATA gateway frame not read')
            self.assertTrue(nym.gateway_handshake(endpoint, time.monotonic()+5, lambda: None))
            self.assertIn(b'Host: gateway.example.org:9001\r\n', request)
            self.assertEqual(remainder(), b'DATA gateway frame not read')
            self.assertEqual(bytes(request).count(b'GET '), 1)
            self.assertNotIn(b'Origin:', request)
            self.assertNotIn(b'Authorization:', request)

    def test_late_tls_success_is_not_accepted_beyond_real_client_secure_step(self):
        now = [100.0]
        with mock.patch.object(nym.socket, 'socket') as socket, mock.patch.object(nym.ssl, 'SSLContext') as context, \
                mock.patch.object(nym.time, 'monotonic', side_effect=lambda: now[0]):
            socket.return_value.__enter__.return_value.connect_ex.return_value = 0
            tls = context.return_value.wrap_socket.return_value.__enter__.return_value
            tls.do_handshake.side_effect = lambda: now.__setitem__(0, 108.1)
            self.assertFalse(nym.gateway_handshake(selection().endpoints[-1], 110.0, lambda: None))
            tls.send.assert_not_called()

    def test_late_tcp_success_never_sends_tls_or_upgrade(self):
        endpoint = selection().endpoints[-1]
        now = [100.0]
        with mock.patch.object(nym.socket, 'socket') as socket, mock.patch.object(nym.ssl, 'SSLContext') as context, \
                mock.patch.object(nym.time, 'monotonic', side_effect=lambda: now[0]):
            raw = socket.return_value.__enter__.return_value
            def connect(address):
                now[0] = 102.1
                return 0
            raw.connect_ex.side_effect = connect
            self.assertFalse(nym.gateway_handshake(endpoint, 105.0, lambda: None))
            context.return_value.wrap_socket.assert_not_called()

    def test_upgrade_eof_oversize_and_cancel_leave_no_intent(self):
        for failure in ('eof', 'oversize', 'cancel'):
            with self.subTest(failure=failure), mock.patch.object(nym.socket, 'socket') as socket, \
                    mock.patch.object(nym.ssl, 'SSLContext') as context:
                self.setUp()  # independent fixture; never erase a prior test's UNKNOWN
                socket.return_value.__enter__.return_value.connect_ex.return_value = 0
                tls = context.return_value.wrap_socket.return_value.__enter__.return_value
                self.websocket_fixture(tls, extra=b'X-Large: ' + b'X'*16384 + b'\r\n')
                if failure == 'eof':
                    tls.recv.side_effect = lambda size: b''
                if failure == 'cancel':
                    tls.recv.side_effect = nym.Cancelled
                    with self.assertRaises(nym.Cancelled):
                        self.prepare()
                else:
                    with self.assertRaisesRegex(nym.Blocked, 'gateway_preflight_unreachable'):
                        self.prepare()
                self.assertFalse(self.intent.exists())
                self.s.command.assert_not_called()

    def test_upgrade_partial_io_and_want_read_write_stay_one_get(self):
        endpoint = selection().endpoints[-1]
        with mock.patch.object(nym.socket, 'socket') as socket, mock.patch.object(nym.ssl, 'SSLContext') as context, \
                mock.patch.object(nym.select, 'select', side_effect=lambda r, w, x, delay: (r, w, [])):
            socket.return_value.__enter__.return_value.connect_ex.return_value = 0
            tls = context.return_value.wrap_socket.return_value.__enter__.return_value
            request, _ = self.websocket_fixture(tls)
            original_send, original_recv = tls.send.side_effect, tls.recv.side_effect
            sent, received = [False], [False]
            def send(data):
                if not sent[0]:
                    sent[0] = True
                    raise nym.ssl.SSLWantWriteError()
                return original_send(data[:7])
            def recv(size):
                if not received[0]:
                    received[0] = True
                    raise nym.ssl.SSLWantReadError()
                return original_recv(size)
            tls.send.side_effect, tls.recv.side_effect = send, recv
            self.assertTrue(nym.gateway_handshake(endpoint, time.monotonic()+5, lambda: None))
            self.assertEqual(bytes(request).count(b'GET '), 1)
            self.assertTrue(request.endswith(b'\r\n\r\n'))
            nonce = dict(line.split(b': ', 1) for line in bytes(request).split(b'\r\n')[1:] if b': ' in line)[b'Sec-WebSocket-Key']
            self.assertEqual(len(base64.b64decode(nonce, validate=True)), 16)

    def test_malformed_and_excess_headers_are_rejected_before_intent(self):
        for extra in [b'X-Invalid: value\x00bad\r\n', b'X-Duplicate: value\r\n'*124]:
            with self.subTest(extraBytes=len(extra)), mock.patch.object(nym.socket, 'socket') as socket, \
                    mock.patch.object(nym.ssl, 'SSLContext') as context:
                self.setUp()
                socket.return_value.__enter__.return_value.connect_ex.return_value = 0
                tls = context.return_value.wrap_socket.return_value.__enter__.return_value
                self.websocket_fixture(tls, extra=extra)
                with self.assertRaisesRegex(nym.Blocked, 'gateway_preflight_unreachable'):
                    self.prepare()
                self.assertFalse(self.intent.exists())
                self.s.command.assert_not_called()

    def test_delayed_tls_and_upgrade_share_new_window_without_replay(self):
        now = [100.0]
        with mock.patch.object(nym.socket, 'socket') as socket, mock.patch.object(nym.ssl, 'SSLContext') as context, \
                mock.patch.object(nym.time, 'monotonic', side_effect=lambda: now[0]):
            socket.return_value.__enter__.return_value.connect_ex.return_value = 0
            tls = context.return_value.wrap_socket.return_value.__enter__.return_value
            request, _ = self.websocket_fixture(tls)
            tls.do_handshake.side_effect = lambda: now.__setitem__(0, 103.2)
            recv = tls.recv.side_effect
            advanced = [False]
            def delayed_recv(size):
                if not advanced[0]:
                    advanced[0] = True
                    now[0] += 1
                return recv(size)
            tls.recv.side_effect = delayed_recv
            self.assertTrue(nym.gateway_handshake(selection().endpoints[-1], 110.0, lambda: None))
            self.assertEqual(bytes(request).count(b'GET '), 1)
            self.assertFalse(self.intent.exists())
            self.s.command.assert_not_called()

    def test_short_original_deadline_still_wins_over_new_allowance(self):
        now = [100.0]
        with mock.patch.object(nym.socket, 'socket') as socket, mock.patch.object(nym.ssl, 'SSLContext') as context, \
                mock.patch.object(nym.time, 'monotonic', side_effect=lambda: now[0]):
            socket.return_value.__enter__.return_value.connect_ex.return_value = 0
            tls = context.return_value.wrap_socket.return_value.__enter__.return_value
            tls.do_handshake.side_effect = lambda: now.__setitem__(0, 103.2)
            self.assertFalse(nym.gateway_handshake(selection().endpoints[-1], 103.0, lambda: None))
            tls.send.assert_not_called()
            self.assertFalse(self.intent.exists())

    def test_fresh_stage_still_has_one_eighteen_second_total(self):
        self.s.directory(130.0)
        now = [100.0]
        ends = []
        def preflight(endpoint, until, check):
            ends.append(until)
            now[0] = until
            return False
        with mock.patch.object(nym.time, 'monotonic', side_effect=lambda: now[0]), \
                mock.patch.object(nym, 'gateway_handshake', side_effect=preflight):
            with self.assertRaisesRegex(nym.Blocked, 'gateway_preflight_unreachable'):
                self.s.initial_gateway(130.0)
        self.assertEqual(ends, [110.0, 118.0])
        self.assertEqual(now[0], 118.0)
        self.assertFalse(self.intent.exists())
        self.s.command.assert_not_called()

    def test_new_preflight_does_not_relax_current_cohort_configuration(self):
        value = dict(nym.PINS, runtimeSHA256='1' * 64)
        self.assertEqual(nym.runtime_configuration(value), value)  # DATA, not supply approval.
        old = dict(value, sourceFiles=6614,
            sourceTreeSHA256='f383133399aac156c7153dbb79dce0d3a1df6447fb39d3f6918b48305b7d65b4',
            runtimeDiagnosticsPatchSHA256='9c9eae83176c5547cbd6b1a02400ba6b66a19bb0906fcb17fde087392bd9bd22')
        with self.assertRaises(nym.Blocked):
            nym.runtime_configuration(old)

    def test_contact_budget_is_not_restarted_after_a_failed_numeric_address(self):
        now = [100.0]
        endpoint = dict(selection().endpoints[-1], addresses=['1.1.1.1', '8.8.8.8'])
        with mock.patch.object(nym.socket, 'socket') as socket, mock.patch.object(nym.ssl, 'SSLContext') as context, \
                mock.patch.object(nym.time, 'monotonic', side_effect=lambda: now[0]), \
                mock.patch.object(nym, '_gateway_websocket_upgrade', return_value=True) as upgrade:
            raw = socket.return_value.__enter__.return_value
            calls = [0]
            def connect(address):
                calls[0] += 1
                now[0] += 1.9
                return nym.errno.ECONNREFUSED if calls[0] == 1 else 0
            raw.connect_ex.side_effect = connect
            tls = context.return_value.wrap_socket.return_value.__enter__.return_value
            tls.do_handshake.side_effect = lambda: now.__setitem__(0, 108.5)
            self.assertTrue(nym.gateway_handshake(endpoint, 200.0, lambda: None))
            self.assertEqual(raw.connect_ex.call_count, 2)
            self.assertEqual(upgrade.call_args.args[3], 110.0)
            self.assertFalse(self.intent.exists())

    def test_observation_delay_cannot_start_a_late_tcp_attempt(self):
        now = [100.0]
        def delayed(*args):
            now[0] = 120.0
        with mock.patch.object(nym.socket, 'socket') as socket, mock.patch.object(nym.ssl, 'SSLContext'), \
                mock.patch.object(nym.time, 'monotonic', side_effect=lambda: now[0]), \
                mock.patch.object(nym, '_gateway_preflight_report', side_effect=delayed):
            self.assertFalse(nym.gateway_handshake(selection().endpoints[-1], 130.0, lambda: None))
            socket.return_value.__enter__.return_value.connect_ex.assert_not_called()
            self.assertFalse(self.intent.exists())

    def test_observation_after_valid_upgrade_cannot_return_late_success(self):
        now = [100.0]
        def delayed(phase, event, *args):
            if phase == 'secure_upgrade' and event == 'complete':
                now[0] = 109.0
        with mock.patch.object(nym.socket, 'socket') as socket, mock.patch.object(nym.ssl, 'SSLContext') as context, \
                mock.patch.object(nym.time, 'monotonic', side_effect=lambda: now[0]), \
                mock.patch.object(nym, '_gateway_preflight_report', side_effect=delayed):
            socket.return_value.__enter__.return_value.connect_ex.return_value = 0
            tls = context.return_value.wrap_socket.return_value.__enter__.return_value
            request, _ = self.websocket_fixture(tls)
            self.assertFalse(nym.gateway_handshake(selection().endpoints[-1], 110.0, lambda: None))
            self.assertEqual(bytes(request).count(b'GET '), 1)
            self.assertFalse(self.intent.exists())

    def test_preflight_observation_is_opt_in_bounded_and_uses_the_existing_codec(self):
        with mock.patch.object(nym, '_PREFLIGHT_DIAGNOSTIC_FRAMES', 0), \
                mock.patch.object(nym, 'write_runtime_summary', return_value=True) as output, \
                mock.patch.object(nym.time, 'monotonic', return_value=101.25), \
                mock.patch.object(nym.time, 'CLOCK_BOOTTIME', 7, create=True), \
                mock.patch.object(nym.time, 'clock_gettime', return_value=12.125):
            with mock.patch.dict(nym.os.environ, {'YNX_RUNTIME_DIAGNOSTICS': '0'}):
                nym._gateway_preflight_report('tcp', 'start', 100.0, 2.0)
            output.assert_not_called()
            self.assertEqual(nym._PREFLIGHT_DIAGNOSTIC_FRAMES, 0)
            with mock.patch.dict(nym.os.environ, {'YNX_RUNTIME_DIAGNOSTICS': '1'}):
                for _ in range(40):
                    nym._gateway_preflight_report('secure_upgrade', 'timeout', 100.0, 8.0)
            self.assertEqual(output.call_count, 32)
            self.assertEqual(nym._PREFLIGHT_DIAGNOSTIC_FRAMES, 32)
            item = json.loads(output.call_args.args[0])
            expected = nym.gateway_step_record(b'YNX_GATEWAY_STEP phase=secure_upgrade event=timeout elapsed_ms=1250 limit_ms=8000 class=none')
            self.assertEqual(item, dict(expected, boottime=12.125, operation='preflight'))
            self.assertLess(len(output.call_args.args[0]), 256)
            self.assertTrue(set(item).isdisjoint({'host', 'profile', 'identity', 'endpoint', 'address'}))

    def test_observation_failures_are_silent_but_known_cancellation_is_not_swallowed(self):
        with mock.patch.object(nym, '_PREFLIGHT_DIAGNOSTIC_FRAMES', 0), \
                mock.patch.dict(nym.os.environ, {'YNX_RUNTIME_DIAGNOSTICS': '1'}), \
                mock.patch.object(nym.time, 'CLOCK_BOOTTIME', 7, create=True), \
                mock.patch.object(nym.time, 'clock_gettime', return_value=12.0), \
                mock.patch.object(nym, 'write_runtime_summary', side_effect=RuntimeError('local fixture')):
            nym._gateway_preflight_report('tcp', 'start', time.monotonic(), 2.0)
        with mock.patch.object(nym, '_PREFLIGHT_DIAGNOSTIC_FRAMES', 0), \
                mock.patch.dict(nym.os.environ, {'YNX_RUNTIME_DIAGNOSTICS': '1'}), \
                mock.patch.object(nym.time, 'CLOCK_BOOTTIME', 7, create=True), \
                mock.patch.object(nym.time, 'clock_gettime', return_value=12.0), \
                mock.patch.object(nym, 'write_runtime_summary', side_effect=nym.Cancelled):
            with self.assertRaises(nym.Cancelled):
                nym._gateway_preflight_report('tcp', 'start', time.monotonic(), 2.0)

    def test_existing_unknown_is_not_replayed_or_contacted(self):
        original = b'DATA retain unresolved init'
        self.intent.write_bytes(original)
        with mock.patch.object(nym, 'gateway_handshake') as contact:
            with self.assertRaisesRegex(nym.Blocked, 'provisioning_unknown'):
                self.prepare()
            contact.assert_not_called()
        self.assertEqual(self.intent.read_bytes(), original)
        self.s.command.assert_not_called()


class DirectoryRepresentationControls(unittest.TestCase):
    temporary = ControllerControls.temporary

    def test_default_is_json_and_only_exact_enum_is_accepted(self):
        self.assertEqual(nym.Session(self.temporary(), 60).directory_format, 'json')
        for value in [None, True, '', 'Bincode', 'yaml', 'bincode\n']:
            with self.subTest(value=value), self.assertRaisesRegex(nym.Blocked, 'directory_representation'):
                nym.Session(self.temporary(), 60, directory_format=value)

    def test_binary_selection_still_uses_full_original_consumer(self):
        session = nym.Session(self.temporary(), 60, directory_format='bincode')
        original = dict(HOME='owned-local-fixture', TMPDIR='owned-temporary-fixture')
        session.environment = original
        value = nym.encoded(document())
        observed = []
        def command(arguments, until, limit, phase, **kwargs):
            observed.append((arguments, until, limit, phase, kwargs, dict(session.environment)))
            return value, 12345
        session.command = command
        result = session.directory(time.monotonic()+5)
        self.assertIs(result, session.selection)
        self.assertEqual(len(observed), 1)
        self.assertEqual(observed[0][0], ['ynx-reviewed-directory'])
        self.assertEqual(observed[0][2], 16*1024**2)
        self.assertEqual(observed[0][5], dict(original, YNX_DIRECTORY_OUTPUT='bincode'))
        self.assertIs(session.environment, original)
        self.assertNotIn('YNX_DIRECTORY_OUTPUT', original)
        self.assertFalse(session.ready)
        self.assertFalse(session.mutation_attempted)

    def test_failed_representation_does_not_fallback_or_change_first_reason(self):
        session = nym.Session(self.temporary(), 60, directory_format='bincode')
        original = dict(HOME='owned-local-fixture')
        session.environment = original
        session.command = mock.Mock(side_effect=nym.Blocked('directory_json'))
        with self.assertRaisesRegex(nym.Blocked, 'directory_json'):
            session.directory(time.monotonic()+5)
        self.assertEqual(session.command.call_count, 1)
        self.assertIs(session.environment, original)
        self.assertIsNone(session.selection)
        self.assertFalse(session.mutation_attempted)

    def test_binary_cannot_accept_stale_snapshot_or_bypass_cancel(self):
        session = nym.Session(self.temporary(), 60, directory_format='bincode')
        original = dict(HOME='owned-local-fixture')
        session.environment = original
        session.command = mock.Mock(return_value=(nym.encoded(document(time.time()-4000)),12345))
        with self.assertRaisesRegex(nym.Blocked, 'directory_stale'):
            session.directory(time.monotonic()+5)
        self.assertEqual(session.command.call_count, 1)
        self.assertIsNone(session.selection)
        session.command = mock.Mock(side_effect=nym.Cancelled())
        with self.assertRaises(nym.Cancelled):
            session.directory(time.monotonic()+5)
        self.assertEqual(session.command.call_count, 1)
        self.assertIs(session.environment, original)

    def test_cli_exposes_format_choice_without_starting_backend(self):
        code = subprocess.run([sys.executable, '-I', '-B', str(SOURCE), '--help'],
                              capture_output=True, timeout=5)
        self.assertEqual(code.returncode, 0)
        self.assertIn(b'--directory-format {json,bincode}',code.stdout)
        code = subprocess.run([sys.executable, '-I', '-B', str(SOURCE), '--runtime-dir',
                               '/run/ynx-nym', '--directory-format','yaml'],
                              capture_output=True, timeout=5)
        self.assertEqual(code.returncode, 2)
        self.assertEqual(code.stdout, b'')


class R26RetirementObservationControls(unittest.TestCase):
    child_reader = ControllerControls.child_reader

    def test_exact_aggregate_retirement_frames(self):
        for stage, amount in [('ack_timer_already_active',0),('lane_closed',40)]:
            line = f'YNX_RUNTIME_EVENT stage={stage} count=1 amount={amount} peer=na'.encode()
            self.assertEqual(nym.runtime_record(line),dict(event='mixnet',stage=stage,count=1,amount=amount,peer='na'))
            for invalid in [line+b' extra',b' '+line,line+b'\n',line.replace(b'count=1',b'count=0')]:
                self.assertIsNone(nym.runtime_record(invalid))
        self.assertIsNone(nym.runtime_record(b'YNX_RUNTIME_EVENT stage=ack_timer_already_active count=1 amount=1 peer=na'))
        self.assertIsNone(nym.runtime_record(b'YNX_RUNTIME_EVENT stage=lane_closed_unknown count=1 amount=0 peer=na'))

    def test_actual_child_forwards_one_without_readiness_or_reason_change(self):
        child = self.child_reader(nym.Startup(selection(),nym.digest(ADDRESS.encode())))
        child.diagnostic_budget = 1
        child.diagnostics.reason = 'gateway_policy_expired'
        with mock.patch.object(nym.os,'write') as write, mock.patch.object(nym.time,'clock_gettime',return_value=10,create=True), mock.patch.object(nym.time,'CLOCK_BOOTTIME',7,create=True):
            child.line(1,b'YNX_RUNTIME_EVENT stage=ack_timer_already_active count=1 amount=0 peer=na',True)
            child.line(1,b'YNX_RUNTIME_EVENT stage=lane_closed count=1 amount=40 peer=na',True)
        self.assertEqual(write.call_count,1)
        self.assertEqual(json.loads(write.call_args.args[1]),dict(event='mixnet',stage='ack_timer_already_active',count=1,amount=0,peer='na',boottime=10))
        self.assertEqual(child.diagnostic_budget,0)
        self.assertEqual(child.diagnostics.reason,'gateway_policy_expired')
        self.assertIsNone(child.failure)
        self.assertFalse(child.startup.ready)
        self.assertEqual(child.data,b'')

    def test_disabled_or_wrong_stream_does_not_forward_retirement(self):
        for budget, stream in [(0,1),(1,0)]:
            child = self.child_reader()
            child.diagnostic_budget = budget
            with mock.patch.object(nym.os,'write') as write:
                child.line(stream,b'YNX_RUNTIME_EVENT stage=lane_closed count=1 amount=40 peer=na',True)
            self.assertFalse(write.called)
            self.assertIsNone(child.diagnostics.reason)


class RuntimeLeaseControls(unittest.TestCase):
    """Offline DATA clocks and publisher checks; no route or SDK is started."""
    temporary = ControllerControls.temporary

    def test_actual_policy_bounds_epoch_and_requested_duration_without_renewal(self):
        session = nym.Session(self.temporary(), 180, 3600)
        session.scratch = session.root
        session.selection = SimpleNamespace(expires=1600, endpoints=[], epoch=1,
                                            parts=['a' * 64] * 3, entry=ENTRY,
                                            require_current=mock.Mock())
        with (mock.patch.object(nym.time, 'time', return_value=1000),
              mock.patch.object(nym.time, 'monotonic', return_value=100)):
            _, end, wall = session.policy()
            self.assertEqual((end, wall), (700, 1600))
            lease = nym.RuntimeLease(end, wall, 'directory_epoch')
            self.assertEqual(lease.notice(), dict(remainingSeconds=600, limiter='directory_epoch', renewable=False))
        session.selection.expires = 9000
        with (mock.patch.object(nym.time, 'time', return_value=1000),
              mock.patch.object(nym.time, 'monotonic', return_value=100)):
            _, end, wall = session.policy()
            self.assertEqual((end, wall), (3700, 4600))
            self.assertEqual(nym.RuntimeLease(end, wall, 'session_duration').notice()['remainingSeconds'], 3600)

    def test_dual_clock_countdown_never_increases_or_revives(self):
        lease = nym.RuntimeLease(700, 1600, 'directory_epoch')
        with (mock.patch.object(nym.time, 'monotonic', return_value=100),
              mock.patch.object(nym.time, 'time', return_value=1000)):
            self.assertEqual(lease.notice()['remainingSeconds'], 600)
        with (mock.patch.object(nym.time, 'monotonic', return_value=101),
              mock.patch.object(nym.time, 'time', return_value=1500)):
            self.assertEqual(lease.notice()['remainingSeconds'], 100)
        with (mock.patch.object(nym.time, 'monotonic', return_value=102),
              mock.patch.object(nym.time, 'time', return_value=1100)):
            self.assertEqual(lease.notice()['remainingSeconds'], 100)
        with (mock.patch.object(nym.time, 'monotonic', return_value=700),
              mock.patch.object(nym.time, 'time', return_value=1100)):
            self.assertEqual(lease.notice()['remainingSeconds'], 0)
        with (mock.patch.object(nym.time, 'monotonic', return_value=701),
              mock.patch.object(nym.time, 'time', return_value=1000)):
            self.assertEqual(lease.notice()['remainingSeconds'], 0)

    def test_ready_and_heartbeat_only_publish_current_lease_and_terminal_does_not(self):
        session = nym.Session(self.temporary(), 180)
        session.child = SimpleNamespace(process=SimpleNamespace(pid=12345))
        session.runtime_lease = nym.RuntimeLease(700, 1600, 'directory_epoch')
        session.ready = True
        messages = []
        def write(fd, raw):
            messages.append(json.loads(raw))
            return len(raw)
        with (mock.patch.object(nym.os, 'write', side_effect=write),
              mock.patch.object(nym.time, 'monotonic', return_value=640),
              mock.patch.object(nym.time, 'time', return_value=1540)):
            session.notify('ready', 'bootstrap_complete')
            session.notify('heartbeat', 'process_listener_live')
            session.notify('blocked', 'policy_expired')
        for value in messages[:2]:
            self.assertEqual(value['progress'], 100)
            self.assertEqual(value['pid'], 12345)
            self.assertEqual(value['lease'], dict(remainingSeconds=60, limiter='directory_epoch', renewable=False))
            self.assertEqual(set(value), {'state', 'pid', 'progress', 'reason', 'host', 'port', 'remoteDNS', 'lease'})
        self.assertNotIn('lease', messages[2])
        session.ready = False
        with mock.patch.object(nym, 'emit') as emit:
            session.notify('bootstrapping', 'connecting', 'gateway')
            self.assertNotIn('lease', emit.call_args.kwargs)
        self.assertIsNone(nym.Session(self.temporary(), 180).runtime_lease)

    def test_publisher_rejects_unknown_fields_types_and_non_ready_states(self):
        good = dict(remainingSeconds=60, limiter='directory_epoch', renewable=False)
        for bad in [dict(good, remainingSeconds=True), dict(good, remainingSeconds=-1),
                    dict(good, remainingSeconds=3601), dict(good, limiter='renewed'),
                    dict(good, renewable=True), dict(good, url='DATA'), {}]:
            with self.subTest(value=bad), mock.patch.object(nym.os, 'write') as write:
                with self.assertRaisesRegex(nym.Blocked, '^runtime_lease_metadata$'):
                    nym.emit('heartbeat', 12345, 100, lease=bad)
                write.assert_not_called()
        with self.assertRaisesRegex(nym.Blocked, '^runtime_lease_metadata$'):
            nym.emit('blocked', 12345, 0, lease=good)

    def test_runtime_path_binds_new_lease_to_actual_policy_before_child(self):
        for wall, limiter in [(1600, 'directory_epoch'), (1500, 'session_duration')]:
            session = nym.Session(self.temporary(), 180, 3600)
            session.selection = SimpleNamespace(expires=1600, requester=REQUESTER)
            session.complete = dict(configSHA256='a' * 64, addressSHA256='b' * 64)
            session.planned = mock.Mock(return_value=({'profileID': 'DATA-only-profile'}, b'DATA'))
            for name in ['check', 'prepare_profile', 'ensure_gateway', 'refresh_if_needed', 'prepare_runtime_view', 'notify']:
                setattr(session, name, mock.Mock())
            with (mock.patch.object(nym.time, 'monotonic', return_value=100),
                  mock.patch.object(nym.time, 'time', return_value=1000),
                  mock.patch.object(nym, 'lock_runtime', return_value=None),
                  mock.patch.object(nym, 'Supply'),
                  mock.patch.object(nym, 'kernel_listener', return_value=None),
                  mock.patch.object(nym, 'profile_config', return_value='a' * 64),
                  mock.patch.object(session, 'policy', return_value=([], 700, wall)),
                  mock.patch.object(nym, 'Startup'),
                  mock.patch.object(nym, 'Child', side_effect=nym.Cancelled)):
                with self.assertRaises(nym.Cancelled):
                    session.run()
            with (mock.patch.object(nym.time, 'monotonic', return_value=100),
              mock.patch.object(nym.time, 'time', return_value=1000)):
                self.assertEqual(session.runtime_lease.notice()['limiter'], limiter)
            self.assertFalse(session.ready)

    def test_warning_is_not_permission_and_original_expiry_cancel_first_cause_remain(self):
        session = nym.Session(self.temporary(), 180)
        session.ready = True
        session.owner = SimpleNamespace(poll=lambda _: [])
        session.runtime_lease = nym.RuntimeLease(700, 1600, 'directory_epoch')
        with (mock.patch.object(nym.time, 'monotonic', return_value=700),
              mock.patch.object(nym.time, 'time', return_value=1600)):
            self.assertEqual(session.runtime_lease.notice()['remainingSeconds'], 0)
            with self.assertRaisesRegex(nym.Blocked, '^policy_expired$'):
                session.check(700)
            session.cancelled.set()
            with self.assertRaises(nym.Cancelled):
                session.check(700)
        session.cancelled.clear()
        session.run = mock.Mock(side_effect=nym.Blocked('gateway_policy_expired'))
        session.cleanup = mock.Mock(return_value=False)
        messages = []
        with mock.patch.object(nym, 'emit', side_effect=lambda *a, **k: messages.append((a, k))):
            self.assertEqual(session.supervise(), 2)
        self.assertTrue(all(a[3] == 'gateway_policy_expired' for a, k in messages))
        self.assertTrue(all('lease' not in k for a, k in messages))


class RuntimeSummaryControls(unittest.TestCase):
    """Offline anonymous record/cleanup checks; no backend or IP socket."""
    temporary = ControllerControls.temporary

    def child(self, enabled=True):
        child = nym.Child.__new__(nym.Child)
        child.lock = threading.Lock()
        child.failure = None
        child.data = bytearray()
        child.diagnostics = nym.Diagnostics()
        child.diagnostic_budget = 0  # Original per-line output already exhausted.
        child.startup = mock.Mock()
        child.process = SimpleNamespace(returncode=0)
        child.eof = [True, True]
        child.threads = []
        child.runtime_summary = nym.RuntimeSummary() if enabled else None
        return child

    def test_late_valid_samples_survive_per_line_budget_without_raw_log(self):
        with mock.patch.object(nym.time, 'monotonic', return_value=100):
            child = self.child()
        with mock.patch.object(nym.os, 'write') as write:
            for now, count, amount in [(101, 3, 512), (120, 4, 128)]:
                with mock.patch.object(nym.time, 'monotonic', return_value=now):
                    child.line(1, f'YNX_RUNTIME_EVENT stage=provider_network_data count={count} amount={amount} peer=na'.encode(), True)
            write.assert_not_called()
        record = json.loads(child.runtime_summary.encoded())
        self.assertEqual(record, dict(event='nym_runtime_summary', samples=2,
            columns=['stage', 'count', 'amount', 'first_ms', 'last_ms', 'peer'],
            rows=[['provider_network_data', 4, 128, 1000, 20000, 'na']]))
        self.assertEqual(child.diagnostic_budget, 0)
        self.assertIsNone(child.failure)
        child.line(1, b'YNX_RUNTIME_EVENT stage=observation_limit count=1 amount=0 peer=na', True)
        capped = json.loads(child.runtime_summary.encoded())
        self.assertIn('observation_limit', [row[0] for row in capped['rows']])

    def test_off_wrong_stream_partial_unknown_and_private_data_never_exported(self):
        line = b'YNX_RUNTIME_EVENT stage=local_write count=1 amount=99 peer=na'
        off = self.child(False)
        off.line(1, line, True)
        self.assertIsNone(off.runtime_summary)
        child = self.child()
        for index, raw, terminated in [(0, line, True), (1, line, False),
                (1, line + b' extra', True),
                (1, line.replace(b'local_write', b'unknown_stage'), True)]:
            child.line(index, raw, terminated)
        self.assertEqual(child.runtime_summary.samples, 0)
        child.line(1, b'PRIVATE KEY must never be exported', True)
        self.assertEqual(child.failure, 'backend_output_invalid')
        self.assertNotIn(b'PRIVATE', child.runtime_summary.encoded())

    def test_fixed_table_worst_case_remains_under_one_atomic_pipe_frame(self):
        with mock.patch.object(nym.time, 'monotonic', return_value=0):
            summary = nym.RuntimeSummary()
        with mock.patch.object(nym.time, 'monotonic', return_value=1e20):
            for stage in nym.RUNTIME_SUMMARY_STAGES:
                summary.observe(dict(stage=stage, count=9999999999999999999,
                    amount=9999999999999999999, peer='unset'))
        frame = summary.encoded()
        self.assertLessEqual(len(frame), 4096)
        self.assertEqual(len(json.loads(frame)['rows']), len(nym.RUNTIME_SUMMARY_STAGES))
        self.assertNotIn(b'boottime', frame)
        self.assertNotIn(b'pid', frame)

    def test_only_reaped_dual_eof_joined_child_can_report_once(self):
        child = self.child()
        child.line(1, b'YNX_RUNTIME_EVENT stage=lane_closed count=1 amount=0 peer=na', True)
        with mock.patch.object(nym, 'write_runtime_summary', return_value=True) as write:
            child.process.returncode = None
            self.assertFalse(child.emit_runtime_summary())
            child.process.returncode = 0
            child.eof[1] = False
            self.assertFalse(child.emit_runtime_summary())
            child.eof[1] = True
            worker = mock.Mock()
            worker.is_alive.return_value = True
            child.threads = [worker]
            self.assertFalse(child.emit_runtime_summary())
            worker.is_alive.return_value = False
            self.assertTrue(child.emit_runtime_summary())
            self.assertFalse(child.emit_runtime_summary())
            write.assert_called_once()

    def test_existing_journal_socket_is_nonblocking_without_changing_owner_flags(self):
        import socket
        left, right = socket.socketpair()
        try:
            for blocking in (True, False):
                left.setblocking(blocking)
                flags = nym.fcntl.fcntl(left.fileno(), nym.fcntl.F_GETFL)
                self.assertTrue(nym.write_runtime_summary(b'{}\n', left.fileno()))
                self.assertEqual(right.recv(32), b'{}\n')
                self.assertEqual(nym.fcntl.fcntl(left.fileno(), nym.fcntl.F_GETFL), flags)
        finally:
            left.close()
            right.close()

    def test_full_journal_socket_never_waits_and_cannot_change_cleanup(self):
        import socket
        self.assertTrue(callable(getattr(nym, 'write_runtime_summary', None)))
        left, right = socket.socketpair()
        try:
            left.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 4096)
            right.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 4096)
            left.setblocking(False)
            for _ in range(256):
                try:
                    left.send(b'x' * 4096)
                except BlockingIOError:
                    break
            else:
                self.fail('bounded local socket did not reach backpressure')
            left.setblocking(True)
            started = time.monotonic()
            self.assertFalse(nym.write_runtime_summary(b'{}\n', left.fileno()))
            self.assertLess(time.monotonic() - started, .2)
            self.assertTrue(left.getblocking())
        finally:
            left.close()
            right.close()

    def test_summary_follows_actual_cleanup_and_never_masks_original_failure(self):
        for clean in [True, False]:
            session = nym.Session(self.temporary(), 180)
            events = []
            session.child = SimpleNamespace(process=SimpleNamespace(pid=123),
                stop=lambda: events.append('stop') or clean,
                emit_runtime_summary=lambda: events.append('summary'))
            session.supply = SimpleNamespace(close=lambda: events.append('supply-close'))
            self.assertIs(session.cleanup(), clean)
            self.assertEqual(events, ['stop', 'supply-close', 'summary'] if clean else ['stop', 'supply-close'])
        session = nym.Session(self.temporary(), 180)
        session.child = SimpleNamespace(process=SimpleNamespace(pid=123), stop=lambda: True,
                                       emit_runtime_summary=mock.Mock(side_effect=OSError('ignored')))
        session.run = mock.Mock(side_effect=nym.Blocked('gateway_policy_expired'))
        notices = []
        with mock.patch.object(nym, 'emit', side_effect=lambda *args, **kwargs: notices.append(args)):
            self.assertEqual(session.supervise(), 1)
        self.assertTrue(all(item[3] == 'gateway_policy_expired' for item in notices))

    def test_closed_unsupported_and_oversized_log_destinations_are_best_effort_only(self):
        self.assertFalse(nym.write_runtime_summary(b'{}\n', -1))
        self.assertFalse(nym.write_runtime_summary(b'x' * 4097, -1))
        with mock.patch.object(nym.os, 'fstat', return_value=SimpleNamespace(st_mode=nym.stat.S_IFREG)):
            self.assertFalse(nym.write_runtime_summary(b'{}\n', -1))


class RolloverRecoveryControls(unittest.TestCase):
    """Injected clock and DATA batches; only the final test starts a harmless pipe child."""
    temporary = ControllerControls.temporary

    def setup_clock(self):
        clock = SimpleNamespace(mono=0.0, wall=1800000000.0, hook=None)
        class Event(threading.Event):
            def wait(event, seconds=None):
                clock.mono += seconds or 0
                clock.wall += seconds or 0
                if clock.hook is not None:
                    clock.hook(event)
                return event.is_set()
        session = nym.Session(self.temporary(), 180)
        session.environment = dict(PATH='/usr/bin:/bin')
        session.owner = SimpleNamespace(poll=lambda _: [])
        session.cancelled = Event()
        patches = [mock.patch.object(nym.time, 'monotonic', side_effect=lambda: clock.mono),
                   mock.patch.object(nym.time, 'time', side_effect=lambda: clock.wall),
                   mock.patch.object(nym, 'emit')]
        entered = [p.start() for p in patches]
        for patch in patches:
            self.addCleanup(patch.stop)
        return session, clock, entered[-1]

    def stale_child(self, session, clock, remaining=79.148, *, clean=True, complete_eof=True, consumed=123):
        child = nym.Child.__new__(nym.Child)
        child.owner = session
        child.lock = threading.Lock()
        child.failure = None
        child.startup = None
        child.data = bytearray(b'partial-DATA-must-disappear')
        child.counts = [consumed, 0]
        child.eof = [False, False]
        child.threads = []
        child.process = SimpleNamespace(pid=123, returncode=None)
        child.process.poll = lambda: child.process.returncode
        fresh = dict(epoch_elapsed_s=3600-remaining, epoch_remaining_s=remaining,
                     refresh_age_s=149.032, epoch_delta=0)
        child.diagnostics = SimpleNamespace(freshness_anchor=(fresh, clock.mono, clock.wall))
        def stop():
            child.process.returncode = -2
            child.eof[:] = [True, complete_eof]
            return clean
        child.stop = mock.Mock(side_effect=stop)
        session.child = child
        return child

    def test_original_real_sample_waits_boundary_then_new_full_batch_same_budgets(self):
        session, clock, emit = self.setup_clock()
        old = None
        calls = []
        def command(args, deadline, limit, phase, directory=False):
            nonlocal old
            calls.append((args, deadline, limit, clock.mono))
            self.assertIsNone(session.selection)
            if len(calls) == 1:
                old = self.stale_child(session, clock)
                raise nym.Blocked('directory_rollover')
            self.assertIsNone(session.child)
            self.assertTrue(all(old.eof))
            self.assertEqual(old.data, b'')
            self.assertGreaterEqual(clock.mono, 84.148)
            return nym.encoded(document(clock.wall)), 124
        session.command = mock.Mock(side_effect=command)
        result = session.directory(180)
        self.assertIs(session.selection, result)
        self.assertEqual(len(calls), 2)
        self.assertEqual([row[1] for row in calls], [110, 110])
        self.assertEqual(calls[1][2], 16*1024**2-123)
        self.assertTrue(all(row[0] == ['ynx-reviewed-directory'] for row in calls))
        self.assertEqual(session.environment, dict(PATH='/usr/bin:/bin'))
        wait = next(call for call in emit.call_args_list if call.args[3] == 'directory_rollover_waiting')
        self.assertEqual(wait.kwargs['directory_retry'], dict(attempt=2, afterSeconds=85, remainingSeconds=110,
                                                            previousReason='directory_rollover'))
        self.assertTrue(wait.kwargs['terminal']['reaped'])
        self.assertNotIn('freshness', wait.kwargs)  # Do not re-anchor the old four values.

    def test_expired_same_epoch_recovers_once_but_a_second_failure_stays_failure(self):
        for second_reason in ('directory_epoch_time_mismatch', 'directory_connect_timeout'):
            session, clock, _ = self.setup_clock()
            def command(*args, **kwargs):
                child = self.stale_child(session, clock, remaining=-136.595)
                if session.command.call_count == 1:
                    raise nym.Blocked('directory_epoch_time_mismatch')
                raise nym.Blocked(second_reason)
            session.command = mock.Mock(side_effect=command)
            with self.assertRaisesRegex(nym.Blocked, '^'+second_reason+'$'):
                session.directory(180)
            self.assertEqual(session.command.call_count, 2)
            self.assertGreaterEqual(clock.mono, 5)
            self.assertLess(clock.mono, 6)
            self.assertIsNone(session.selection)

    def test_future_old_far_past_network_and_mutation_never_get_extra_attempt(self):
        cases = [(3601, 'directory_epoch_time_mismatch', False), (-301, 'directory_epoch_time_mismatch', False),
                 (79, 'directory_connect_timeout', False), (79, 'directory_body_idle_timeout', False),
                 (79, 'directory_epoch_time_mismatch', True), (300, 'directory_rollover', False)]
        for remaining, reason, mutated in cases:
            session, clock, _ = self.setup_clock()
            session.mutation_attempted = mutated
            old = []
            def command(*args, **kwargs):
                old.append(self.stale_child(session, clock, remaining))
                raise nym.Blocked(reason)
            session.command = mock.Mock(side_effect=command)
            with self.assertRaisesRegex(nym.Blocked, '^'+reason+'$'):
                session.directory(180)
            self.assertEqual(session.command.call_count, 1)
            old[0].stop.assert_not_called()  # Original outer cleanup still owns it.
            self.assertEqual(clock.mono, 0)

    def test_unknown_or_incomplete_old_cleanup_is_sticky_and_never_retried(self):
        for clean, eof, live_thread, reaped in [(False, True, False, True), (True, False, False, True),
                                               (True, True, True, True), (True, True, False, False)]:
            session, clock, _ = self.setup_clock()
            old = []
            def command(*args, **kwargs):
                child = self.stale_child(session, clock, remaining=-16.011, clean=clean, complete_eof=eof)
                if live_thread:
                    child.threads = [SimpleNamespace(is_alive=lambda: True)]
                if not reaped:
                    child.stop.side_effect = lambda: child.eof.__setitem__(slice(None), [True, True]) or True
                old.append(child)
                raise nym.Blocked('directory_epoch_time_mismatch')
            session.command = mock.Mock(side_effect=command)
            with self.assertRaisesRegex(nym.Blocked, '^directory_epoch_time_mismatch$'):
                session.directory(180)
            self.assertEqual(session.command.call_count, 1)
            self.assertIs(session.child, old[0])
            self.assertTrue(session._directory_cleanup_unknown)
            old[0].stop.side_effect = lambda: old[0].eof.__setitem__(slice(None), [True, True]) or True
            self.assertFalse(session.cleanup())  # Later local stop cannot erase UNKNOWN.

    def test_old_foreign_or_runtime_child_cannot_be_used_as_retirement_proof(self):
        for kind in ('old', 'foreign', 'runtime'):
            session, clock, _ = self.setup_clock()
            original = self.stale_child(session, clock) if kind == 'old' else None
            seen = []
            def command(*args, **kwargs):
                child = original or self.stale_child(session, clock)
                if kind == 'foreign':
                    child.owner = object()
                if kind == 'runtime':
                    child.startup = mock.Mock()
                seen.append(child)
                raise nym.Blocked('directory_rollover')
            session.command = mock.Mock(side_effect=command)
            with self.assertRaisesRegex(nym.Blocked, '^directory_rollover$'):
                session.directory(180)
            self.assertEqual(session.command.call_count, 1)
            seen[0].stop.assert_not_called()
            self.assertIs(session.child, seen[0])

    def test_cancel_owner_loss_and_wait_budget_keep_distinct_reasons(self):
        for action, expected in [('cancel', nym.Cancelled), ('owner', 'owner_closed'),
                                 ('stall', 'directory_rollover_wait_timeout'),
                                 ('rollback', 'directory_rollover_wait_timeout')]:
            session, clock, _ = self.setup_clock()
            def hook(event):
                if action == 'cancel':
                    event.set()
                elif action == 'owner':
                    session.owner = SimpleNamespace(poll=lambda _: [(1, 1)])
                elif action == 'rollback':
                    clock.wall -= 200
                else:
                    clock.mono = 111
                    clock.wall += 111
            clock.hook = hook
            def command(*args, **kwargs):
                self.stale_child(session, clock, remaining=79.148)
                raise nym.Blocked('directory_rollover')
            session.command = mock.Mock(side_effect=command)
            if expected is nym.Cancelled:
                with self.assertRaises(nym.Cancelled):
                    session.directory(180)
            else:
                with self.assertRaisesRegex(nym.Blocked, '^'+expected+'$'):
                    session.directory(180)
            self.assertEqual(session.command.call_count, 1)
            self.assertIsNone(session.child)
            self.assertIsNone(session.selection)

    def test_complete_json_rollover_requires_original_success_terminal_before_retry(self):
        for proof in [False, True]:
            session, clock, _ = self.setup_clock()
            def command(*args, **kwargs):
                value = document(clock.wall)
                if session.command.call_count == 1:
                    value['epoch']['current_epoch_start'] = dt.datetime.fromtimestamp(clock.wall-3520, dt.timezone.utc).isoformat()
                    if proof:
                        session._last_directory_terminal = dict(phase='directory', exit_code=0, signal=None,
                                                               reaped=True, stdout_eof=True, stderr_eof=True)
                return nym.encoded(value), 123
            session.command = mock.Mock(side_effect=command)
            if proof:
                session.directory(180)
                self.assertEqual(session.command.call_count, 2)
            else:
                with self.assertRaisesRegex(nym.Blocked, '^directory_rollover$'):
                    session.directory(180)
                self.assertEqual(session.command.call_count, 1)

    def test_failed_stdout_bytes_are_charged_and_full_budget_never_refetched(self):
        session, clock, _ = self.setup_clock()
        def command(*args, **kwargs):
            self.stale_child(session, clock, remaining=-16.011, consumed=16*1024**2)
            raise nym.Blocked('directory_epoch_time_mismatch')
        session.command = mock.Mock(side_effect=command)
        with self.assertRaisesRegex(nym.Blocked, '^directory_epoch_time_mismatch$'):
            session.directory(180)
        self.assertEqual(session.command.call_count, 1)
        self.assertIsNone(session.child)
        self.assertIsNone(session.selection)

    def test_wait_hint_is_strict_diagnostic_not_readiness_or_authority(self):
        good = dict(attempt=2, afterSeconds=5, remainingSeconds=110, previousReason='directory_rollover')
        for changed in [dict(good, attempt=True), dict(good, afterSeconds=-1), dict(good, remainingSeconds=111),
                        dict(good, afterSeconds=110), dict(good, previousReason='network'), dict(good, url='DATA')]:
            with mock.patch.object(nym.os, 'write') as write:
                with self.assertRaisesRegex(nym.Blocked, '^directory_retry_metadata$'):
                    nym.emit('bootstrapping', None, 0, 'directory_rollover_waiting', 'directory', directory_retry=changed)
                write.assert_not_called()
        with self.assertRaisesRegex(nym.Blocked, '^directory_retry_metadata$'):
            nym.emit('ready', 123, 100, directory_retry=good)

    def test_original_pipe_child_is_reaped_and_both_streams_closed_before_release(self):
        session = nym.Session(self.temporary(), 180)
        child = nym.Child.__new__(nym.Child)
        child.owner, child.limit, child.startup = session, 4096, None
        child.lock = threading.Lock()
        child.data, child.counts, child.eof = bytearray(), [0, 0], [False, False]
        child.failure, child.diagnostics = None, nym.Diagnostics()
        child.process = subprocess.Popen([sys.executable, '-I', '-B', '-c', 'import time; time.sleep(2)'],
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=0)
        session.child = child
        child.threads = [threading.Thread(target=child.drain, args=(i, stream), daemon=True)
                         for i, stream in enumerate([child.process.stdout, child.process.stderr])]
        for worker in child.threads:
            worker.start()
        try:
            used, terminal = session._retire_directory(child, 'directory_rollover')
            self.assertIsNone(session.child)
            self.assertIsNotNone(child.process.returncode)
            self.assertTrue(all(child.eof))
            self.assertTrue(all(not worker.is_alive() for worker in child.threads))
            self.assertTrue(terminal['reaped'])
            self.assertTrue(terminal['stdout_eof'] and terminal['stderr_eof'])
        finally:
            if child.process.poll() is None:
                child.process.kill()
            child.process.wait(timeout=2)
            for worker in child.threads:
                worker.join(timeout=1)

class DirectoryTransportControls(unittest.TestCase):
    temporary = ControllerControls.temporary
    child_reader = ControllerControls.child_reader
    process_reader = TerminalControls.process_reader

    @staticmethod
    def frame(phase='AwaitHeaders', flags=(False, True, False, False), retry=False):
        bits = ', '.join(key + ': ' + str(value).lower() for key, value in
                         zip(('timeout', 'connect', 'body', 'decode'), flags))
        status, size = ('Some(200)', 123) if phase == 'Body' else ('None', 0)
        raw = (f'directory endpoint=basic page=Some(0) phase={phase} elapsed_ms=8 '
               f'status={status} body_bytes={size} failure=Transport {{ {bits} }}')
        return raw.encode('ascii') + (b' event=retry' if retry else b'')

    def test_exact_vendor_transport_bits_distinguish_supported_failures(self):
        for phase, bits, reason in [
                ('AwaitHeaders', (True, True, False, False), 'directory_connect_timeout'),
                ('AwaitHeaders', (False, True, False, False), 'directory_connect_failed'),
                ('AwaitHeaders', (True, False, False, False), 'directory_request_timeout'),
                ('Body', (True, False, True, False), 'directory_body_read_timeout'),
                ('Body', (True, False, False, False), 'directory_body_read_timeout'),
                ('Body', (False, False, True, False), 'directory_body_read_failed'),
                ('Body', (False, False, False, True), 'directory_decode_failed')]:
            with self.subTest(phase=phase, bits=bits):
                value = nym.Diagnostics()
                value.line(self.frame(phase, bits))
                self.assertEqual(value.reason, reason)
                self.assertEqual(value.first_failure['phase'], phase)
                self.assertTrue(reason.startswith('directory_'))

    def test_unknown_or_conflicting_bits_do_not_infer_tcp_tls_reset_or_certificate(self):
        for phase, bits in [
                ('AwaitHeaders', (False, False, False, False)),
                ('Body', (False, False, False, False)),
                ('AwaitHeaders', (False, False, True, False)),
                ('Body', (False, True, True, False)),
                ('Body', (True, False, False, True))]:
            with self.subTest(phase=phase, bits=bits):
                value = nym.Diagnostics()
                value.line(self.frame(phase, bits))
                self.assertEqual(value.reason, 'directory_transport')
                self.assertNotIn('reset', value.reason)
                self.assertNotIn('tls', value.reason)

    def test_transport_cannot_replace_existing_typed_first_cause(self):
        for first, reason in [(b'An error occurred: Directory epoch rollover', 'directory_rollover'),
                              (b'Error: numeric-connect-timeout', 'gateway_tcp_timeout')]:
            with self.subTest(reason=reason):
                value = nym.Diagnostics()
                value.line(first)
                value.line(self.frame())
                self.assertEqual(value.reason, reason)
                self.assertIsNotNone(value.first_failure)

    def test_retry_observation_is_not_terminal_and_later_failure_is_sticky(self):
        value = nym.Diagnostics()
        value.line(self.frame(retry=True))
        self.assertIsNone(value.reason)
        self.assertIsNone(value.first_failure)
        value.line(self.frame('Body', (False, False, True, False)))
        self.assertEqual(value.reason, 'directory_body_read_failed')
        value.line(self.frame('Body', (True, False, True, False)))
        self.assertEqual(value.reason, 'directory_body_read_failed')

    def test_actual_owned_reader_exit_and_deadline_use_typed_cause_after_dual_eof(self):
        line = self.frame() + b'\n'
        program = 'import os; os.write(2, ' + repr(line) + '); raise SystemExit(1)'
        child = self.process_reader(program)
        session = nym.Session(self.temporary(), 60)
        session.child = child
        session.check = mock.Mock()
        child.process.wait(timeout=2)
        code, _ = session.finish_child(child, 'directory', time.monotonic() + 2)
        self.assertEqual(code, 1)
        self.assertTrue(all(child.eof))
        self.assertEqual(session.exit_reason(child, 'directory', code), 'directory_connect_failed')
        self.assertEqual(session.directory_deadline_reason('directory_total_timeout'), 'directory_connect_failed')
        self.assertTrue(session.terminal_result['reaped'])
        self.assertNotIn('URL', nym.encoded(child.diagnostics.take()).decode())

    def test_cancel_and_partial_unknown_frames_do_not_gain_classification_or_retry(self):
        child = self.child_reader()
        child.line(1, self.frame(), False)
        self.assertIsNone(child.diagnostics.reason)
        child.line(1, b'DATA private detail only', True)
        self.assertIsNone(child.diagnostics.reason)
        session = nym.Session(self.temporary(), 60)
        session.child = child
        session.cancelled.set()
        with self.assertRaises(nym.Cancelled):
            session.check(time.monotonic() + 2, timeout_reason='directory_total_timeout')


class CleanupExceptionControls(unittest.TestCase):
    temporary = ControllerControls.temporary

    def session(self, root=None, *, error=None, clean=True):
        session = nym.Session(root or self.temporary(), 60)
        session.lock = nym.lock_runtime(session.root)
        session.supply = mock.Mock()
        session.child = mock.Mock()
        session.child.process.pid = 12345  # DATA only; no PID-based operation is performed.
        session.child.stop = mock.Mock(side_effect=error, return_value=clean)
        return session

    def test_stop_exception_records_unknown_before_unlock_without_retry(self):
        for error in (OSError('DATA'), ValueError('DATA'), nym.Blocked('DATA')):
            with self.subTest(error=type(error).__name__):
                session = self.session(error=error)
                supply, child, original_lock = session.supply, session.child, session.lock
                write = nym.write_new
                def persist(path, value):
                    self.assertEqual(session.lock, original_lock)
                    os.fstat(original_lock)
                    with self.assertRaisesRegex(nym.Blocked, '^session_in_use$'):
                        nym.lock_runtime(session.root)
                    return write(path, value)
                with mock.patch.object(nym, 'write_new', side_effect=persist):
                    self.assertFalse(session.cleanup())
                marker = session.root / 'cleanup-unknown.json'
                self.assertEqual(nym.parse_json(marker.read_bytes()),
                                 dict(schema='YNX_NYM_CLEANUP_UNKNOWN_1', pid=12345))
                child.stop.assert_called_once()
                supply.close.assert_called_once()
                self.assertIsNone(session.lock)
                self.assertIsNone(session.supply)
                with self.assertRaises(OSError):
                    os.fstat(original_lock)

    def test_explicit_reconnect_cannot_pass_unknown_to_supply_or_backend(self):
        session = self.session(error=OSError('DATA'))
        self.assertFalse(session.cleanup())
        retry = nym.Session(session.root, 60)
        try:
            with mock.patch.object(nym, 'Supply') as supply, mock.patch.object(nym, 'Child') as child, \
                    mock.patch.object(nym, 'kernel_listener', side_effect=nym.Blocked('would_start_after_unknown')):
                with self.assertRaisesRegex(nym.Blocked, '^cleanup_unconfirmed$'):
                    retry.run()
                supply.assert_not_called()
                child.assert_not_called()
        finally:
            retry.cleanup()

    def test_original_failure_and_uncertain_exit_are_preserved(self):
        session = self.session(error=OSError('DATA'))
        session.run = mock.Mock(side_effect=nym.Blocked('directory_connect_failed'))
        events = []
        with mock.patch.object(nym, 'emit', side_effect=lambda *args, **kwargs: events.append(args)):
            self.assertEqual(session.supervise(), 2)
        self.assertTrue((session.root / 'cleanup-unknown.json').exists())
        self.assertEqual([event[3] for event in events], ['directory_connect_failed', 'directory_connect_failed'])
        self.assertTrue(all(event[0] == 'blocked' for event in events))

    def test_success_and_existing_unknown_record_keep_original_contract(self):
        session = self.session()
        self.assertTrue(session.cleanup())
        self.assertFalse((session.root / 'cleanup-unknown.json').exists())
        failed = self.session(error=ValueError('DATA'))
        marker = failed.root / 'cleanup-unknown.json'
        marker.write_bytes(b'DATA immutable earlier failure')
        with mock.patch.object(nym, 'write_new') as write:
            self.assertFalse(failed.cleanup())
            write.assert_not_called()
        self.assertEqual(marker.read_bytes(), b'DATA immutable earlier failure')

    def test_source_close_uncertainty_is_recorded_before_lock_release(self):
        session = self.session()
        session.supply.close.side_effect = OSError('DATA')
        self.assertFalse(session.cleanup())
        self.assertTrue((session.root / 'cleanup-unknown.json').exists())
        session.child.stop.assert_called_once()
        self.assertIsNone(session.supply)
        self.assertIsNone(session.lock)

    def test_marker_write_error_never_becomes_confirmed_cleanup(self):
        session = self.session(error=OSError('DATA'))
        child, supply = session.child, session.supply
        with mock.patch.object(nym, 'write_new', side_effect=OSError('DATA')) as write:
            self.assertFalse(session.cleanup())
            write.assert_called_once()
        child.stop.assert_called_once()
        supply.close.assert_called_once()
        self.assertIsNone(session.lock)


class RuntimePublicationControls(unittest.TestCase):
    temporary = ControllerControls.temporary

    def run_case(self, change=None, *, heartbeat=False, during_encoding=False, fail_write=False):
        session = nym.Session(self.temporary(), 60)
        clock = [100.0, 1000.0]
        session.last_resource = clock[0]
        session.owner = SimpleNamespace(poll=lambda _: [1] if lost[0] else [])
        session.selection = SimpleNamespace(expires=2000, requester=REQUESTER)
        session.complete = dict(configSHA256='a' * 64, addressSHA256='b' * 64)
        session.planned = mock.Mock(return_value=({'profileID': 'DATA'}, b'DATA'))
        for name in ['prepare_profile', 'ensure_gateway', 'refresh_if_needed', 'prepare_runtime_view']:
            setattr(session, name, mock.Mock())
        child = SimpleNamespace(process=mock.Mock(pid=12345), lock=threading.Lock(),
                                eof=[False, False], require_output=mock.Mock())
        child.process.poll.return_value = None
        startup = SimpleNamespace(ready=True)
        lost, calls, frames = [False], [0], []
        def invalidate():
            if change == 'monotonic':
                clock[0] = 200 if heartbeat else 160
            elif change == 'fractional':
                clock[0] = 199.5 if heartbeat else 159.5
            elif change == 'wall':
                clock[1] = 2000
            elif change == 'cancel':
                session.cancelled.set()
            elif change == 'exit':
                child.process.poll.return_value = 1
            elif change == 'eof':
                child.eof[:] = [True, True]
            elif change == 'owner':
                lost[0] = True
        def listener(*args, **kwargs):
            calls[0] += 1
            if calls[0] == 1:
                return None
            if not during_encoding and calls[0] == (5 if heartbeat else 3):
                invalidate()
            return 77
        def adopt(*args):
            session.child = child
            return child
        def write(fd, raw):
            frame = json.loads(raw)
            if fail_write and frame['state'] in ('ready', 'heartbeat'):
                raise BlockingIOError('DATA unavailable owner pipe')
            frames.append(frame)
            return len(raw)
        def encode(value):
            if during_encoding and value.get('state') == ('heartbeat' if heartbeat else 'ready'):
                invalidate()
            return original_encoded(value)
        def pause(seconds):
            if frames and frames[-1]['state'] == ('heartbeat' if heartbeat else 'ready'):
                raise nym.Cancelled  # End this offline loop after observing one publication.
            clock[0] += 1.1
            return False
        socket_peer = mock.MagicMock()
        socket_peer.__enter__.return_value.recv.return_value = b'\x05\x00'
        original_encoded = nym.encoded
        error = None
        with (mock.patch.object(nym.time, 'monotonic', side_effect=lambda: clock[0]),
              mock.patch.object(nym.time, 'time', side_effect=lambda: clock[1]),
              mock.patch.object(Path, 'read_text', return_value='VmRSS: 0 kB\n'),
              mock.patch.object(nym, 'lock_runtime', return_value=None),
              mock.patch.object(nym, 'Supply'),
              mock.patch.object(nym, 'kernel_listener', side_effect=listener),
              mock.patch.object(nym, 'profile_config', return_value='a' * 64),
              mock.patch.object(session, 'policy', return_value=([], 200, 2000)),
              mock.patch.object(nym, 'Startup', return_value=startup),
              mock.patch.object(nym, 'Child', side_effect=adopt),
              mock.patch.object(nym.socket, 'create_connection', return_value=socket_peer),
              mock.patch.object(session.cancelled, 'wait', side_effect=pause),
              mock.patch.object(nym.os, 'write', side_effect=write),
              mock.patch.object(nym, 'encoded', side_effect=encode)):
            try:
                session.run()
            except (nym.Blocked, nym.Cancelled) as caught:
                error = caught
        return session, frames, error

    def test_ready_does_not_publish_invalidation_during_last_kernel_read(self):
        for change in ('monotonic', 'wall', 'cancel', 'exit', 'eof', 'owner'):
            with self.subTest(change=change):
                session, frames, error = self.run_case(change)
                self.assertIsNotNone(error)
                self.assertNotIn('ready', [frame['state'] for frame in frames])
                self.assertFalse(session.ready)

    def test_heartbeat_does_not_publish_invalidation_during_last_kernel_read(self):
        for change in ('monotonic', 'wall', 'cancel', 'exit', 'eof', 'owner'):
            with self.subTest(change=change):
                _, frames, error = self.run_case(change, heartbeat=True)
                self.assertIsNotNone(error)
                self.assertEqual([frame['state'] for frame in frames].count('ready'), 1)
                self.assertNotIn('heartbeat', [frame['state'] for frame in frames])

    def test_encoding_delay_cannot_publish_late_or_cancelled_frame(self):
        for heartbeat in (False, True):
            for change in ('monotonic', 'wall', 'cancel', 'exit'):
                with self.subTest(heartbeat=heartbeat, change=change):
                    _, frames, error = self.run_case(change, heartbeat=heartbeat, during_encoding=True)
                    self.assertIsNotNone(error)
                    state = 'heartbeat' if heartbeat else 'ready'
                    self.assertNotIn(state, [frame['state'] for frame in frames])

    def test_failed_ready_pipe_write_does_not_commit_ready(self):
        session, frames, error = self.run_case(fail_write=True)
        self.assertEqual(str(error), 'owner_closed')
        self.assertNotIn('ready', [frame['state'] for frame in frames])
        self.assertFalse(session.ready)

    def test_fractional_unexpired_lease_is_not_a_new_minimum_duration_gate(self):
        _, frames, _ = self.run_case('fractional', heartbeat=True)
        notice = next(frame for frame in frames if frame['state'] == 'heartbeat')
        self.assertEqual(notice['lease']['remainingSeconds'], 0)

    def test_valid_ready_and_heartbeat_keep_original_success_fields(self):
        for heartbeat in (False, True):
            with self.subTest(heartbeat=heartbeat):
                session, frames, _ = self.run_case(heartbeat=heartbeat)
                successes = [frame for frame in frames if frame['state'] in ('ready', 'heartbeat')]
                self.assertEqual([frame['state'] for frame in successes],
                                 ['ready', 'heartbeat'] if heartbeat else ['ready'])
                self.assertTrue(session.ready)
                self.assertTrue(all(frame['host'] == '127.0.0.1' and frame['port'] == 19052
                                    and frame['remoteDNS'] is True for frame in successes))
                self.assertTrue(all(frame['lease']['renewable'] is False for frame in successes))


class PrelaunchRevocationControls(unittest.TestCase):
    temporary = ControllerControls.temporary

    def make(self):
        session = nym.Session(self.temporary(), 60)
        session.scratch = self.temporary()
        session.environment = {}
        session.owner = SimpleNamespace(poll=lambda _: [])
        session.supply = mock.Mock()
        session.last_resource = 100
        return session

    def test_command_rechecks_cancel_and_original_clocks_after_source_validation(self):
        for change, expected in [('cancel', nym.Cancelled), ('monotonic', nym.Blocked), ('wall', nym.Blocked)]:
            with self.subTest(change=change):
                session = self.make()
                clock = [100., 1000.]
                def validate():
                    if change == 'cancel':
                        session.cancelled.set()
                    elif change == 'monotonic':
                        clock[0] = 160
                    else:
                        clock[1] = 2000
                session.supply.require_current.side_effect = validate
                with (mock.patch.object(nym.time, 'monotonic', side_effect=lambda: clock[0]),
                      mock.patch.object(nym.time, 'time', side_effect=lambda: clock[1]),
                      mock.patch.object(session, 'policy', return_value=([], 200, 2000)),
                      mock.patch.object(nym, 'Child', side_effect=nym.Blocked('DATA would launch')) as launch):
                    with self.assertRaises(expected) as caught:
                        session.command(['ynx-reviewed-directory'], 160, 4096, 'directory', directory=True)
                    launch.assert_not_called()
                if change == 'monotonic':
                    self.assertEqual(str(caught.exception), 'directory_total_timeout')
                elif change == 'wall':
                    self.assertEqual(str(caught.exception), 'directory_policy_expired')
                self.assertIsNone(session.child)

    def test_cancel_after_init_intent_never_launches_or_clears_unknown(self):
        session = self.make()
        session.selection = selection()
        session.directory = mock.Mock()
        session.initial_gateway = mock.Mock()
        plan, raw = session.planned()
        session.profile_id = plan['profileID']
        checks = []
        def validate():
            checks.append(True)
            if len(checks) == 2:
                session.cancelled.set()
        session.supply.require_current.side_effect = validate
        with mock.patch.object(nym, 'Child', side_effect=nym.Blocked('DATA would launch')) as launch:
            with self.assertRaises(nym.Cancelled):
                session.prepare_profile(plan, raw, time.monotonic() + 60)
            launch.assert_not_called()
        self.assertTrue(session.mutation_attempted)
        self.assertTrue((session.root / 'profile-init-unknown.json').exists())
        self.assertFalse((session.root / 'profile-complete.json').exists())
        self.assertIsNone(session.child)

    def test_runtime_rechecks_cancel_and_original_clocks_after_policy_preparation(self):
        for change in ('cancel', 'monotonic', 'wall', 'valid'):
            with self.subTest(change=change):
                session = self.make()
                session.selection = SimpleNamespace(expires=2000, requester=REQUESTER)
                session.complete = dict(configSHA256='a' * 64, addressSHA256='b' * 64)
                session.planned = mock.Mock(return_value=({'profileID':'DATA'}, b'DATA'))
                for name in ['prepare_profile','ensure_gateway','refresh_if_needed','prepare_runtime_view','notify']:
                    setattr(session, name, mock.Mock())
                clock = [100.,1000.]
                def policy():
                    if change == 'cancel':
                        session.cancelled.set()
                    elif change == 'monotonic':
                        clock[0] = 160
                    elif change == 'wall':
                        clock[1] = 2000
                    return [],200,2000
                with (mock.patch.object(nym.time, 'monotonic', side_effect=lambda: clock[0]),
                      mock.patch.object(nym.time, 'time', side_effect=lambda: clock[1]),
                      mock.patch.object(nym, 'lock_runtime', return_value=None),
                      mock.patch.object(nym, 'Supply', return_value=session.supply),
                      mock.patch.object(nym, 'kernel_listener', return_value=None),
                      mock.patch.object(nym, 'profile_config', return_value='a'*64),
                      mock.patch.object(session, 'policy', side_effect=policy),
                      mock.patch.object(nym, 'Child', side_effect=nym.Blocked('DATA would launch')) as launch):
                    with self.assertRaises((nym.Cancelled,nym.Blocked)) as caught:
                        session.run()
                    if change == 'valid':
                        self.assertEqual(str(caught.exception), 'DATA would launch')
                        launch.assert_called_once()
                    else:
                        launch.assert_not_called()
                    if change == 'cancel':
                        self.assertIsInstance(caught.exception, nym.Cancelled)
                    elif change == 'monotonic':
                        self.assertEqual(str(caught.exception), 'bootstrap_timeout')
                    elif change == 'wall':
                        self.assertEqual(str(caught.exception), 'policy_expired')
                self.assertFalse(session.ready)
                self.assertIsNone(session.child)


class FinalPrelaunchDeadlineControls(unittest.TestCase):
    temporary = ControllerControls.temporary
    make = PrelaunchRevocationControls.make
    def test_last_command_validation_cannot_carry_launch_past_original_boundary(self):
        for phase in ('directory', 'initializing', 'gateway'):
            for change in ('deadline', 'cancel', 'owner', 'valid'):
                with self.subTest(phase=phase, change=change):
                    session = self.make()
                    clock = [100., 1000.]
                    validations = []
                    owner_lost = [False]
                    session.owner = SimpleNamespace(poll=lambda _: [1] if owner_lost[0] else [])
                    def validate():
                        validations.append(True)
                        if len(validations) == 3:
                            if change == 'deadline':
                                clock[0] = 160.
                            elif change == 'cancel':
                                session.cancelled.set()
                            elif change == 'owner':
                                owner_lost[0] = True
                    session.supply.require_current.side_effect = validate
                    with (mock.patch.object(nym.time, 'monotonic', side_effect=lambda: clock[0]),
                          mock.patch.object(nym.time, 'time', side_effect=lambda: clock[1]),
                          mock.patch.object(session, 'policy', return_value=([], 200., 2000.)),
                          mock.patch.object(nym, 'Child', side_effect=nym.Blocked('DATA would launch')) as launch):
                        with self.assertRaises((nym.Cancelled, nym.Blocked)) as caught:
                            session.command(['DATA operation'], 160., 4096, phase,
                                            directory=phase == 'directory')
                    if change == 'valid':
                        launch.assert_called_once()
                        self.assertEqual(str(caught.exception), 'DATA would launch')
                    else:
                        launch.assert_not_called()
                        if change == 'deadline':
                            expected = 'directory_total_timeout' if phase == 'directory' else 'bootstrap_timeout'
                            self.assertEqual(str(caught.exception), expected)
                        elif change == 'cancel':
                            self.assertIsInstance(caught.exception, nym.Cancelled)
                        else:
                            self.assertEqual(str(caught.exception), 'owner_closed')
                    self.assertFalse(session.ready)
                    self.assertIsNone(session.child)

    def test_final_guard_covers_config_resource_reads_and_preserves_actual_failure(self):
        for read in ('source', 'config', 'resource'):
            with self.subTest(read=read):
                session = self.make()
                clock = [100.]
                def expire():
                    clock[0] = 160.
                if read == 'source':
                    session.supply.require_current.side_effect = expire
                elif read == 'config':
                    session.runtime_view = ('DATA',)
                    session.require_runtime_view = expire
                else:
                    session.last_resource = 0.
                def walk(*args, **kwargs):
                    expire()
                    return iter(())
                with (mock.patch.object(nym.time, 'monotonic', side_effect=lambda: clock[0]),
                      mock.patch.object(nym, 'shutil_free', return_value=1024**3),
                      mock.patch.object(nym.os, 'walk', side_effect=walk)):
                    with self.assertRaisesRegex(nym.Blocked, '^bootstrap_timeout$'):
                        session.check(160.)
        session = self.make()
        def failed_validation():
            session.cancelled.set()
            raise nym.Blocked('profile_changed')
        session.supply.require_current.side_effect = failed_validation
        with mock.patch.object(nym.time, 'monotonic', return_value=100.):
            with self.assertRaisesRegex(nym.Blocked, '^profile_changed$'):
                session.check(160.)

    def test_final_guard_preserves_ready_and_directory_deadline_meanings(self):
        for ready, wall, expected in ((False, None, 'bootstrap_timeout'),
                                      (True, None, 'policy_expired'),
                                      (False, 1001., 'directory_policy_expired')):
            with self.subTest(ready=ready, wall=wall):
                session = self.make()
                session.ready = ready
                clock = [100., 1000.]
                def validate():
                    clock[1 if wall is not None else 0] += 60.
                session.supply.require_current.side_effect = validate
                with (mock.patch.object(nym.time, 'monotonic', side_effect=lambda: clock[0]),
                      mock.patch.object(nym.time, 'time', side_effect=lambda: clock[1])):
                    with self.assertRaisesRegex(nym.Blocked, '^' + expected + '$'):
                        session.check(160., directory_wall_end=wall)

    def test_runtime_final_source_validation_obeys_original_startup_boundary(self):
        for change in ('deadline', 'cancel', 'valid'):
            with self.subTest(change=change):
                session = self.make()
                session.selection = SimpleNamespace(expires=2000, requester=REQUESTER)
                session.complete = dict(configSHA256='a' * 64, addressSHA256='b' * 64)
                session.planned = mock.Mock(return_value=({'profileID': 'DATA'}, b'DATA'))
                for name in ('prepare_profile', 'ensure_gateway', 'refresh_if_needed',
                             'prepare_runtime_view', 'notify'):
                    setattr(session, name, mock.Mock())
                clock = [100., 1000.]
                policy_prepared = [False]
                def policy():
                    policy_prepared[0] = True
                    return [], 200., 2000.
                def validate():
                    if policy_prepared[0]:
                        if change == 'deadline':
                            clock[0] = 160.
                        elif change == 'cancel':
                            session.cancelled.set()
                session.supply.require_current.side_effect = validate
                with (mock.patch.object(nym.time, 'monotonic', side_effect=lambda: clock[0]),
                      mock.patch.object(nym.time, 'time', side_effect=lambda: clock[1]),
                      mock.patch.object(nym, 'lock_runtime', return_value=None),
                      mock.patch.object(nym, 'Supply', return_value=session.supply),
                      mock.patch.object(nym, 'kernel_listener', return_value=None),
                      mock.patch.object(nym, 'profile_config', return_value='a' * 64),
                      mock.patch.object(session, 'policy', side_effect=policy),
                      mock.patch.object(nym, 'Child', side_effect=nym.Blocked('DATA would launch')) as launch):
                    with self.assertRaises((nym.Cancelled, nym.Blocked)) as caught:
                        session.run()
                if change == 'valid':
                    launch.assert_called_once()
                    self.assertEqual(str(caught.exception), 'DATA would launch')
                else:
                    launch.assert_not_called()
                    if change == 'cancel':
                        self.assertIsInstance(caught.exception, nym.Cancelled)
                    else:
                        self.assertEqual(str(caught.exception), 'bootstrap_timeout')
                self.assertFalse(session.ready)
                self.assertIsNone(session.child)


class OwnedLaunchBoundaryControls(unittest.TestCase):
    temporary = ControllerControls.temporary

    def exercise(self, boundary, change, runtime=False):
        session = nym.Session(self.temporary(), 60)
        session.environment = {}
        session.owner = SimpleNamespace(poll=lambda _: [])
        session.supply = mock.Mock(fd=99, stat=SimpleNamespace(st_dev=1, st_ino=2))
        session.last_resource = 100.
        clock = [100.]
        original = nym.Diagnostics
        process = SimpleNamespace(pid=1234, stdout=io.BytesIO(), stderr=io.BytesIO(), returncode=0)
        def transition():
            if change == 'cancel':
                session.cancelled.set()
            elif change == 'deadline':
                clock[0] = 160.
        def prepare():
            result = original()
            if boundary == 'metadata':
                transition()
            return result
        def popen(*args, **kwargs):
            if boundary == 'popen_return':
                transition()
            return process
        def current():
            session.check(160.)
        returned = None
        failure = None
        with (mock.patch.object(nym.time, 'monotonic', side_effect=lambda: clock[0]),
              mock.patch.object(nym, 'Diagnostics', side_effect=prepare),
              mock.patch.object(nym.subprocess, 'Popen', side_effect=popen) as launch,
              mock.patch.object(nym, 'process_birth', return_value=(os.getpid(), os.getpgrp(), 1)),
              mock.patch.object(nym.Path, 'stat', return_value=session.supply.stat)):
            current()  # The normal caller's original pre-Child check.
            try:
                startup = nym.Startup(selection(), nym.digest(ADDRESS.encode())) if runtime else None
                returned = nym.Child(session, ['DATA-client', '--no-banner', 'run' if runtime else 'list-gateways'],
                                     4096, startup, identity_check=current)
            except (nym.Cancelled, nym.Blocked) as exc:
                failure = exc
            child = session.child
            if child is not None:
                for worker in child.threads:
                    worker.join(1)
                    self.assertFalse(worker.is_alive())
            if change == 'valid':
                self.assertIsNotNone(returned)
                self.assertIsNone(failure)
                launch.assert_called_once()
            else:
                self.assertIsNone(returned, 'Child returned after its original boundary was lost')
                if change == 'cancel':
                    self.assertIsInstance(failure, nym.Cancelled)
                else:
                    self.assertEqual(str(failure), 'bootstrap_timeout')
                if boundary == 'metadata':
                    launch.assert_not_called()
                    self.assertIsNone(session.child)
                else:
                    launch.assert_called_once()
                    self.assertIsNotNone(session.child)  # Still owned for normal cleanup.
                    self.assertTrue(all(session.child.eof))
            self.assertFalse(session.ready)

    def test_no_popen_after_last_metadata_preparation_loses_original_boundary(self):
        for change in ('cancel', 'deadline', 'valid'):
            with self.subTest(change=change):
                self.exercise('metadata', change)

    def test_normal_matched_exec_return_rechecks_original_boundary_before_handoff(self):
        for change in ('cancel', 'deadline', 'valid'):
            with self.subTest(change=change):
                self.exercise('popen_return', change)

    def test_runtime_metadata_and_matched_return_use_the_same_original_guard(self):
        for boundary in ('metadata', 'popen_return'):
            for change in ('cancel', 'deadline', 'valid'):
                with self.subTest(boundary=boundary, change=change):
                    self.exercise(boundary, change, runtime=True)


if __name__ == '__main__':
    unittest.main()
