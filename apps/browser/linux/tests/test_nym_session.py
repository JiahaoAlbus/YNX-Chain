#!/usr/bin/python3
"""Offline controller regression. DATA SDK responses are never route acceptance."""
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

    def test_initialization_unknown_and_completed_explicit_reconnect_do_not_reinitialize(self):
        root = self.temporary()
        session = nym.Session(root, 60)
        plan, plan_raw = session.planned()
        session.profile_id = plan['profileID']
        calls = []
        def directory(until, previous=None):
            session.selection = nym.Selection(nym.encoded(document()), previous)
        session.directory = directory
        session.check = lambda until: None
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


if __name__ == '__main__':
    unittest.main()
