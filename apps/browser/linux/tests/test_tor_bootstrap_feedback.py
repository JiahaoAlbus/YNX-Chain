"""Offline Tor control/bootstrap feedback. No Tor process, network or user profile."""
import asyncio
import io
import tempfile
from contextlib import ExitStack
import importlib.util
import json
import os
from pathlib import Path
import sys
import time
import unittest
from unittest.mock import Mock, patch

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("tor_feedback_cases", HERE / "test_tor_session.py")
cases = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cases)
if os.environ.get("YNX_TOR_SOURCE"):
    spec = importlib.util.spec_from_file_location("tor_feedback_source", os.environ["YNX_TOR_SOURCE"])
    cases.tor = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(cases.tor)
tor = cases.tor
sys.path.insert(0, os.environ.get("YNX_TOR_FEEDBACK_GUEST", str(HERE.parent)))
from guest import broker, route


def warning(reason="TIMEOUT", count=1, recommendation="ignore"):
    fields = cases.observation(50, "loading_descriptors", "0")
    fields["status/bootstrap-phase"] = (
        f'WARN BOOTSTRAP PROGRESS=50 TAG=loading_descriptors SUMMARY="not emitted" '
        f'WARNING="sensitive text" REASON={reason} COUNT={count} RECOMMENDATION={recommendation} '
        'HOST="private-fingerprint" HOSTADDR="private-address"')
    return fields


class BootstrapFeedback(unittest.TestCase):
    def test_same_progress_warning_is_a_real_transition(self):
        phase = tor.Bootstrap(cases.PID, True)
        self.assertEqual(phase.observe(cases.observation(50, "loading_descriptors", "0"), 321), "bootstrapping")
        self.assertEqual(phase.observe(warning(), 321), "bootstrapping")
        self.assertFalse(phase.ready)
        self.assertEqual(phase.problem, {"problem": "timeout", "severity": "warn", "recommendation": "ignore", "count": 1})
        self.assertIsNone(phase.observe(warning(), 321))
        self.assertEqual(phase.observe(warning(count=2), 321), "bootstrapping")
        self.assertEqual(phase.observe(cases.observation(50, "loading_descriptors", "0"), 321), "bootstrapping")
        self.assertIsNone(phase.problem)

    def test_problem_parser_does_not_read_keys_from_quoted_summary(self):
        value = ('WARN BOOTSTRAP PROGRESS=50 TAG=loading_descriptors '
                 'SUMMARY="REASON=IDENTITY COUNT=999 RECOMMENDATION=warn" '
                 'WARNING="HOSTADDR=secret \\"quoted\\"" REASON=TIMEOUT COUNT=2 RECOMMENDATION=ignore')
        result = tor.bootstrap_problem(value)
        self.assertEqual(result, {"problem": "timeout", "severity": "warn", "recommendation": "ignore", "count": 2})
        self.assertIsNone(tor.bootstrap_problem(value.replace("WARN ", "NOTICE ", 1)))

    def test_unknown_malformed_and_duplicate_details_are_bounded(self):
        for suffix in ('REASON=private COUNT=-1 RECOMMENDATION=private',
                       'REASON=TIMEOUT REASON=IDENTITY COUNT=9999999999999',
                       'SUMMARY="unterminated REASON=IDENTITY COUNT=9'):
            result = tor.bootstrap_problem('WARN BOOTSTRAP PROGRESS=50 TAG=loading_descriptors ' + suffix)
            self.assertEqual(result["problem"], "other")
            self.assertNotIn("count", result)
            self.assertNotIn("private", json.dumps(result))
        for reason, fixed in tor.BOOTSTRAP_PROBLEMS.items():
            result = tor.bootstrap_problem(f'ERR BOOTSTRAP PROGRESS=50 TAG=loading_descriptors REASON={reason}')
            self.assertEqual((result["problem"], result["severity"]), (fixed, "error"))

    def test_json_only_contains_whitelisted_warning_fields(self):
        session = tor.Session(Path("/run/ynx-tor"), 420)
        session.child = Mock(pid=cases.PID)
        session.bootstrap = tor.Bootstrap(cases.PID, True)
        session.bootstrap.observe(warning(count=10, recommendation="warn"), 321)
        emitted = []
        with patch.object(tor.os, "write", side_effect=lambda fd, raw: emitted.append(json.loads(raw)) or len(raw)):
            session.notify("bootstrapping", tor_bootstrap={"phase_seconds": 13})
            session.notify("blocked", reason="bootstrap_timeout")
        hint = emitted[0]["tor_bootstrap"]
        self.assertEqual(hint, {"problem": "timeout", "severity": "warn", "recommendation": "warn", "count": 10, "phase_seconds": 13})
        self.assertNotIn("tor_bootstrap", emitted[1])
        raw = json.dumps(emitted)
        for private in ("sensitive", "private-fingerprint", "private-address", "not emitted"):
            self.assertNotIn(private, raw)


class SessionFeedback(unittest.TestCase):
    def test_local_bridge_poll_is_bounded_and_not_a_live_lease(self):
        for tag in ('conn_done', 'handshake', 'onehop_create'):
            with self.subTest(tag=tag), patch.object(tor.time, 'monotonic', return_value=10):
                session = tor.Session(Path('/run/ynx-tor'), 420)
                session.bootstrap = tor.Bootstrap(cases.PID, True)
                session.bootstrap.observe(cases.observation(10, tag, '0'), 321)
                control = Mock()
                control.command.return_value = cases.observation(10, tag, '0')
                session.query_status(control, 100, 12)
                self.assertEqual(control.command.call_args.args[1], 18)
                session.query_status(control, 14, 12)
                self.assertEqual(control.command.call_args.args[1], 14)
                session.via_nym = True
                session.query_status(control, 100, 12)
                control.command.assert_called_with(tor.QUERY, 12)
                session.via_nym = False
                session.bootstrap.observe(cases.observation(), 321)
                session.query_status(control, 100, 12)
                control.command.assert_called_with(tor.QUERY, 12)

    def test_verified_bridge_wait_cannot_open_from_a_stale_done_or_replace_the_listener(self):
        for inode, outcome in ((321, 'fresh'), (322, 'listener_changed'), (None, 'listener_changed')):
            with self.subTest(outcome=outcome, inode=inode):
                session = tor.Session(Path('/run/ynx-tor'), 420)
                session.bootstrap = tor.Bootstrap(cases.PID, True)
                session.bootstrap.observe(cases.observation(10, 'conn_done', '0'), 321)
                clock = [10.0]
                def frames(*args):
                    if clock[0] == 10:
                        clock[0] = 13.0
                        return cases.observation()
                    return cases.observation(95, 'circuit_create', '0')
                control = Mock()
                control.command.side_effect = frames
                with patch.object(tor.time, 'monotonic', side_effect=lambda: clock[0]), \
                        patch.object(tor, 'kernel_listener', return_value=inode), \
                        patch.object(session, 'check'):
                    if outcome == 'fresh':
                        fields = session.query_status(control, 100, 12)
                        self.assertEqual(fields['status/circuit-established'], '0')
                        self.assertEqual(control.command.call_count, 2)
                        self.assertEqual(control.command.call_args.args[1], 15)
                    else:
                        with self.assertRaisesRegex(tor.Blocked, 'listener_changed'):
                            session.query_status(control, 100, 12)
                        self.assertEqual(control.command.call_count, 1)
                    self.assertFalse(session.bootstrap.ready)

    def test_circuit_build_wait_is_preflight_only(self):
        # In the installed TCG guest the first circuit took longer than a
        # live heartbeat to answer after the last descriptors were read.
        for bridged in (True, False):
            session = tor.Session(Path('/run/ynx-tor'), 420)
            boot = session.bootstrap = tor.Bootstrap(cases.PID, bridged)
            boot.observe(cases.observation(95, 'circuit_create', '0'), 321)
            with self.subTest(bridged=bridged), patch.object(tor.time, 'monotonic', return_value=10):
                wire = Mock()
                wire.command.return_value = cases.observation(95, 'circuit_create', '0')
                session.query_status(wire, 100, 12)
                self.assertEqual(wire.command.call_args.args[1], 18)
                session.query_status(wire, 13, 12)
                self.assertEqual(wire.command.call_args.args[1], 13)
                self.assertFalse(boot.ready)
                session.via_nym = True
                session.query_status(wire, 100, 12)
                wire.command.assert_called_with(tor.QUERY, 12)
                session.via_nym = False
                boot.observe(cases.observation(), 321)
                session.query_status(wire, 100, 12)
                wire.command.assert_called_with(tor.QUERY, 12)

    def test_circuit_build_delayed_ready_needs_another_fresh_query(self):
        for cancellation in (None, tor.Cancelled, 'replaced'):
            session = tor.Session(Path('/run/ynx-tor'), 420)
            boot = session.bootstrap = tor.Bootstrap(cases.PID, True)
            boot.observe(cases.observation(95, 'circuit_create', '0'), 321)
            now = [10.]
            def reply(*args):
                if now[0] == 10:
                    now[0] = 15.
                    return cases.observation()
                return cases.observation(95, 'circuit_create', '0')
            ctl = Mock()
            ctl.command.side_effect = reply
            with self.subTest(cancellation=cancellation), patch.object(tor.time, 'monotonic', side_effect=lambda: now[0]), \
                    patch.object(session, 'check', side_effect=tor.Cancelled if cancellation is tor.Cancelled else None), \
                    patch.object(tor, 'kernel_listener', return_value=322 if cancellation == 'replaced' else 321):
                if cancellation:
                    with self.assertRaises(tor.Cancelled if cancellation is tor.Cancelled else tor.Blocked):
                        session.query_status(ctl, 100, 12)
                    self.assertEqual(ctl.command.call_count, 1)
                else:
                    result = session.query_status(ctl, 100, 12)
                    self.assertEqual(ctl.command.call_count, 2)
                    self.assertEqual(ctl.command.call_args.args[1], 17)
                    self.assertEqual(result['status/circuit-established'], '0')
                self.assertFalse(boot.ready)

    def test_circuit_build_local_timeout_has_its_own_reason(self):
        session = tor.Session(Path('/run/ynx-tor'), 420)
        boot = session.bootstrap = tor.Bootstrap(cases.PID, True)
        boot.observe(cases.observation(95, 'circuit_create', '0'), 321)
        ctl = Mock()
        ctl.command.side_effect = tor.Blocked('control_timeout')
        with patch.object(session, 'check'), patch.object(tor.time, 'monotonic', return_value=10):
            with self.assertRaisesRegex(tor.Blocked, '^control_circuit_timeout$'):
                session.query_status(ctl, 100, 12)
        self.assertEqual(ctl.command.call_count, 1)
        self.assertFalse(boot.ready)

    def test_slow_bridge_control_checks_cancellation_and_has_a_distinct_timeout(self):
        for failure in (tor.Cancelled, tor.Blocked):
            session = tor.Session(Path('/run/ynx-tor'), 420)
            session.bootstrap = tor.Bootstrap(cases.PID, True)
            session.bootstrap.observe(cases.observation(10, 'conn_done', '0'), 321)
            wire = cases.MemoryControl(b"250-", TimeoutError(), b"ok")
            clock = [10.]
            def poll(_):
                if failure is tor.Cancelled:
                    raise tor.Cancelled
                clock[0] = 18.01
            with patch.object(tor.time, 'monotonic', side_effect=lambda: clock[0]), \
                    patch.object(tor, 'kernel_listener', return_value=321), \
                    patch.object(session, 'check', side_effect=poll):
                with self.assertRaises(failure) as error:
                    session.query_status(tor.Control(wire), 100, 12)
                if failure is tor.Blocked:
                    self.assertEqual(str(error.exception), 'control_bootstrap_timeout')
                self.assertFalse(session.bootstrap.ready)
                self.assertEqual(wire.requests, [tor.QUERY + b'\r\n'])

    def test_directory_query_does_not_resend_partial_responses(self):
        session = tor.Session(Path('/run/ynx-tor'), 420)
        session.bootstrap = tor.Bootstrap(cases.PID)
        session.bootstrap.observe(cases.observation(50, "loading_descriptors", "0"), 321)
        wire = cases.MemoryControl(b"250-process/pid=", TimeoutError(), b"123\r\n250 OK\r\n")
        with patch.object(session, 'check') as check, patch.object(tor, 'kernel_listener', return_value=321):
            fields = session.query_status(tor.Control(wire), time.monotonic()+30, time.monotonic()+2)
            check.assert_called_once()
        self.assertEqual(fields, {'process/pid': '123'})
        self.assertEqual(wire.requests, [tor.QUERY + b'\r\n'])
        self.assertFalse(session.bootstrap.ready)

    def test_directory_poll_budget_stops_at_bootstrap_cutoff_and_never_renews_a_lease(self):
        session = tor.Session(Path('/run/ynx-tor'), 420)
        session.bootstrap = tor.Bootstrap(cases.PID)
        control = Mock()
        with patch.object(tor.time, 'monotonic', return_value=10):
            session.query_status(control, 100, 12)
            control.command.assert_called_with(tor.QUERY, 12)
            session.bootstrap.observe(cases.observation(50, "loading_descriptors", "0"), 321)
            session.query_status(control, 100, 12)
            self.assertEqual(control.command.call_args.args[1], 18)
            session.query_status(control, 13, 12)
            self.assertEqual(control.command.call_args.args[1], 13)
            session.via_nym = True
            session.query_status(control, 100, 12)
            control.command.assert_called_with(tor.QUERY, 12)
            session.via_nym = False
            session.bootstrap.observe(cases.observation(), 321)
            self.assertTrue(session.bootstrap.ready)
            session.bootstrap.phase = 'descriptors'
            session.query_status(control, 100, 12)
            control.command.assert_called_with(tor.QUERY, 12)

    def test_directory_control_read_stops_on_cancel_or_listener_replacement(self):
        for cancelled in (True, False):
            session = tor.Session(Path('/run/ynx-tor'), 420)
            session.bootstrap = tor.Bootstrap(cases.PID)
            session.bootstrap.observe(cases.observation(50, "loading_descriptors", "0"), 321)
            wire = cases.MemoryControl(TimeoutError(), b"250 OK\r\n")
            with patch.object(tor, 'kernel_listener', return_value=322), \
                    patch.object(session, 'check', side_effect=tor.Cancelled if cancelled else None), \
                    self.assertRaises(tor.Cancelled if cancelled else tor.Blocked):
                session.query_status(tor.Control(wire), time.monotonic()+30, time.monotonic()+2)
            self.assertEqual(wire.requests, [tor.QUERY + b'\r\n'])

    def fixture(self, timeline):
        session, child, launch, listener, control, events, untouched = cases.LifecycleTests.fixture(self)
        clock = [0.0]
        values = iter(timeline)
        listener.side_effect = [None] + [321] * len(timeline)
        def observe(*args):
            now, fields = next(values)
            clock[0] = now
            if isinstance(fields, Exception):
                raise fields
            return fields
        control.command.side_effect = observe
        return session, child, launch, listener, control, clock

    def test_timing_uses_only_existing_samples_and_preserves_bootstrap_edges(self):
        timeline = [(1, cases.observation(25, "requesting_status", "0")),
                    (2, cases.observation(30, "loading_status", "0")),
                    (3, cases.observation(30, "loading_status", "0")),
                    (6, cases.observation(30, "loading_status", "0")),
                    (11, cases.observation(30, "loading_status", "0")),
                    (12, cases.observation(50, "loading_descriptors", "0")),
                    (13, cases.observation(95, "circuit_create", "0")),
                    (14, cases.observation()), (15, tor.Cancelled())]
        session, _, _, _, control, clock = self.fixture(timeline)
        session.notify = tor.Session.notify.__get__(session)
        updates = []
        with patch.object(tor, "TOR_ROOT", session.root), patch.dict(os.environ, YNX_RUNTIME_DIAGNOSTICS="1"), \
                patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]), \
                patch.object(tor, "_child_cpu_ms", return_value=None), \
                patch.object(tor, "_public_sizes", return_value=(None,None,None)), \
                patch.object(tor, "emit", side_effect=lambda s, pid, p, **kw: updates.append((s,p,kw))):
            self.assertEqual(session.supervise(), 0)
        self.assertEqual(control.command.call_count, len(timeline))
        self.assertTrue(all(call.args[0] == tor.QUERY for call in control.command.call_args_list))
        self.assertEqual([p for s,p,f in updates if "directoryTiming" in f], [25,30,30,50,95])
        self.assertTrue(all(s == "bootstrapping" for s,_,f in updates if "directoryTiming" in f))
        self.assertEqual([p for s,p,f in updates if s == "ready"], [100])

    def test_no_timing_reads_without_explicit_service_setting(self):
        session, _, _, _, control, clock = self.fixture(
            [(1, cases.observation(50, "loading_descriptors", "0")), (2,tor.Cancelled())])
        with patch.object(tor, "TOR_ROOT", session.root), patch.dict(os.environ, YNX_RUNTIME_DIAGNOSTICS="0"), \
                patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]), \
                patch.object(tor, "DirectoryTiming") as meter:
            self.assertEqual(session.supervise(), 0)
            meter.assert_not_called()
            self.assertEqual(control.command.call_count, 2)

    def test_cancel_or_deadline_during_qa_sample_never_grants_or_delays_access(self):
        for cancel in (True,False):
            session, _, _, _, control, clock = self.fixture([(1,cases.observation(50, "loading_descriptors", "0"))])
            session.notify = Mock()
            def observe(_):
                if cancel:
                    session.cancelled.set()
                else:
                    clock[0] = 40
                return None
            with self.subTest(cancel=cancel), patch.object(tor, "TOR_ROOT", session.root), \
                    patch.dict(os.environ, YNX_RUNTIME_DIAGNOSTICS="1"), \
                    patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]), \
                    patch.object(tor, "_child_cpu_ms", side_effect=observe), \
                    patch.object(tor, "_public_sizes", return_value=(None,None,None)):
                self.assertEqual(session.supervise(), 0 if cancel else 1)
                self.assertEqual([c.args[0] for c in session.notify.call_args_list],
                                 ["starting","stopped" if cancel else "blocked"])
                self.assertEqual(control.command.call_count, 1)

    def test_long_phase_fresh_feedback_without_claiming_progress_or_ready(self):
        fields = cases.observation(50, "loading_descriptors", "0")
        timeline = [(1, fields), (5.99, fields), (6, fields), (11, fields),
                    (11.1, cases.observation(75, "enough_dirinfo", "0")), (12, tor.Cancelled())]
        session, child, launch, listener, control, clock = self.fixture(timeline)
        session.notify = tor.Session.notify.__get__(session)
        emitted = []
        with patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]), \
                patch.object(tor, "emit", side_effect=lambda state, pid, progress, **hint: emitted.append((state, progress, hint))):
            self.assertEqual(session.supervise(), 0)
        waits = [event for event in emitted if "tor_bootstrap" in event[2]]
        self.assertEqual(waits, [("bootstrapping", 50, {"phase": "descriptors", "tor_bootstrap": {"phase_seconds": 5}}),
                                 ("bootstrapping", 50, {"phase": "descriptors", "tor_bootstrap": {"phase_seconds": 10}})])
        self.assertFalse(any(event[0] in ("ready", "heartbeat") for event in emitted))
        self.assertEqual(launch.call_count, 1)
        self.assertEqual(control.command.call_count, 6)
        self.assertEqual(emitted[-1][0], "stopped")

    def test_descriptor_progress_keeps_phase_age_until_phase_change(self):
        first = cases.observation(45, "requesting_descriptors", "0")
        timeline = [(1, first), (6, first),
                    (6.2, cases.observation(50, "loading_descriptors", "0")),
                    (7.5, cases.observation(64, "loading_descriptors", "0")),
                    (8, cases.observation(75, "enough_dirinfo", "0")), (8.1, tor.Cancelled())]
        session, child, launch, listener, control, clock = self.fixture(timeline)
        session.notify = tor.Session.notify.__get__(session)
        emitted = []
        def capture(state, pid, progress, **hint):
            emitted.append((state, progress, hint.get("tor_bootstrap", {}).get("phase_seconds")))
        with patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]), patch.object(tor, "emit", capture):
            self.assertEqual(session.supervise(), 0)
        self.assertEqual([(pct, age) for state, pct, age in emitted if state == "bootstrapping"],
                         [(45, None), (45, 5), (50, 5), (64, 6), (75, None)])
        self.assertFalse(any(state in ("ready", "heartbeat") for state, _, _ in emitted))
        self.assertEqual(control.command.call_count, len(timeline))
        launch.assert_called_once()

    def test_failed_fresh_poll_and_cancel_do_not_emit_waiting_status(self):
        for error in (tor.Blocked("control_timeout"), tor.Cancelled()):
            fields = cases.observation(50, "loading_descriptors", "0")
            session, child, launch, listener, control, clock = self.fixture([(1, fields), (6, error)])
            session.notify = tor.Session.notify.__get__(session)
            emitted = []
            with patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]), \
                    patch.object(tor, "emit", side_effect=lambda state, pid, progress, **hint: emitted.append((state, hint))):
                self.assertIn(session.supervise(), (0, 1))
            self.assertFalse(any("tor_bootstrap" in hint for state, hint in emitted))
            self.assertFalse(any(state in ("ready", "heartbeat") for state, hint in emitted))
            self.assertEqual(launch.call_count, 1)

    def test_listener_replacement_prevents_due_feedback(self):
        fields = cases.observation(50, "loading_descriptors", "0")
        session, child, launch, listener, control, clock = self.fixture([(1, fields), (6, fields)])
        listener.side_effect = [None, 321, 322]
        session.notify = tor.Session.notify.__get__(session)
        emitted = []
        with patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]), \
                patch.object(tor, "emit", side_effect=lambda state, pid, progress, **hint: emitted.append((state, hint))):
            self.assertEqual(session.supervise(), 1)
        self.assertEqual(emitted[-1], ("blocked", {"reason": "listener_changed"}))
        self.assertFalse(any("tor_bootstrap" in hint for state, hint in emitted))

    def test_progress_100_still_requires_circuit_and_normal_post_ready_checks(self):
        pending = cases.observation(100, "done", "0")
        session, child, launch, listener, control, clock = self.fixture(
            [(1, pending), (6, pending), (7, cases.observation()), (9, cases.observation()), (9.1, tor.Cancelled())])
        session.notify = tor.Session.notify.__get__(session)
        emitted = []
        with patch.object(tor.time, "monotonic", side_effect=lambda: clock[0]), \
                patch.object(tor, "emit", side_effect=lambda state, pid, progress, **hint: emitted.append((clock[0], state, hint))):
            self.assertEqual(session.supervise(), 0)
        self.assertEqual([at for at, state, hint in emitted if state == "ready"], [7])
        self.assertEqual([at for at, state, hint in emitted if state == "heartbeat"], [9])
        self.assertEqual([at for at, state, hint in emitted if "tor_bootstrap" in hint], [6])
        self.assertEqual(launch.call_count, 1)


class BrokerFeedbackPath(unittest.IsolatedAsyncioTestCase):
    async def test_qa_flag_reaches_only_tor_controller_without_enabling_stderr(self):
        for enabled in ("1", "0"):
            with self.subTest(enabled=enabled), patch.dict(os.environ, YNX_RUNTIME_DIAGNOSTICS=enabled), \
                    patch.object(broker, "uptime", return_value=100), patch.object(broker, "log"), \
                    patch.object(broker, "uplink", return_value=([1], [], ["ok"])), \
                    patch.object(broker.asyncio, "create_subprocess_exec", side_effect=RuntimeError) as spawn:
                owner = broker.Broker("tor", Mock())
                owner.channel.send.side_effect = lambda raw, flags: len(raw)
                owner.same_link = Mock(return_value=True)
                await owner.drive()
                spawn.assert_awaited_once()
                kwargs = spawn.call_args.kwargs
                self.assertEqual(kwargs["env"].get("YNX_RUNTIME_DIAGNOSTICS"), "1" if enabled == "1" else None)
                self.assertEqual(kwargs["stderr"], broker.asyncio.subprocess.DEVNULL)
                self.assertEqual(owner.reason, "transport_exit")

    async def test_timing_goes_to_qa_only_and_cannot_authorize(self):
        sample = {"cpu_ms": 1200, "consensus_64k": 45, "descriptors_64k": 24,
                  "certs_present": True, "poll_max_ms": 300, "polls": 9}
        for on, mode, supplied, expected in [
                ("1", "tor", sample, True), ("0", "tor", sample, False),
                ("1", "nym", sample, False), ("1", "tor", dict(sample, cpu_ms=True), False),
                ("1", "tor", dict(sample, raw="never forward"), False),
                ("1", "tor", dict(sample, descriptors_64k=257), False)]:
            with self.subTest(enabled=on, mode=mode, valid=expected), \
                    patch.dict(os.environ, YNX_RUNTIME_DIAGNOSTICS=on), \
                    patch.object(broker, "uptime", return_value=100), \
                    patch.object(broker, "log"), patch.object(broker, "_write_tor_timing") as write:
                owner = broker.Broker(mode, Mock())
                owner.channel.send.side_effect = lambda raw, flags: len(raw)
                stream = asyncio.StreamReader()
                owner.supervisor = Mock(stdout=stream)
                message = {"state": "bootstrapping", "phase": "descriptors", "progress": 50,
                           "directoryTiming": supplied}
                stream.feed_data((json.dumps(message) + "\n"
                                  + json.dumps({"state":"blocked", "reason":"cancelled"}) + "\n").encode())
                await owner.watch()
                self.assertEqual(write.called, expected)
                if expected:
                    self.assertEqual(write.call_args.args[0], dict(sample, phase="descriptors", progress=50))
                packet = json.loads(owner.channel.send.call_args_list[0].args[0])
                self.assertEqual(packet["state"], "bootstrapping")
                self.assertNotIn("directoryTiming", packet)
                self.assertNotIn("never forward", json.dumps(packet))
                self.assertEqual(owner.reason, "cancelled")
                self.assertIsNone(owner.proof)

    def test_private_timing_never_logs_malformed_phase_or_raw_value(self):
        stamp = dict(cpu_ms=None, consensus_64k=12, descriptors_64k=None,
                     certs_present=None, poll_max_ms=812, polls=1)
        for phase, progress in (("descriptors", 100), ("raw", 50), ("consensus", True)):
            self.assertIsNone(broker.tor_directory_timing(phase, progress, stamp))
        self.assertEqual(broker.tor_directory_timing("consensus", 30, stamp),
                         dict(stamp, phase="consensus", progress=30))

    async def test_real_watch_emit_and_user_stage_validate_the_optional_hint(self):
        good = {"phase_seconds": 40, "severity": "warn", "problem": "timeout", "recommendation": "warn", "count": 10}
        for supplied, expected in ((good, good), (dict(good, raw="not emitted"), None), (None, None)):
            with patch.object(broker, "uptime", return_value=100):
                owner = broker.Broker("tor", Mock())
            owner.channel.send.side_effect = lambda raw, flags: len(raw)
            stream = asyncio.StreamReader()
            owner.supervisor = Mock(stdout=stream)
            message = {"state": "bootstrapping", "pid": cases.PID, "phase": "descriptors", "progress": 50}
            if supplied is not None:
                message["tor_bootstrap"] = supplied
            stream.feed_data((json.dumps(message) + "\n" + json.dumps({"state": "blocked", "reason": "cancelled"}) + "\n").encode())
            with patch.object(broker, "uptime", return_value=100), patch.object(broker, "log"):
                await owner.watch()
            packet = json.loads(owner.channel.send.call_args_list[0].args[0])
            self.assertEqual(packet.get("tor_bootstrap"), expected)
            self.assertNotIn("not emitted", json.dumps(packet))
            self.assertTrue(owner.end.is_set())
            self.assertEqual(owner.reason, "cancelled")
            controller = route.Controller.__new__(route.Controller)
            controller.mode = "tor"
            controller._connected = controller._requested_stop = False
            controller.message = packet
            text = controller._stage()
            self.assertIn("Tor 中继信息", text)
            self.assertNotIn("已连接", text)
            self.assertEqual("40 秒" in text, expected is not None)


class FeedbackContract(unittest.TestCase):
    def test_qa_environment_is_not_passed_to_tor_or_plugins(self):
        binary=Mock(st_uid=0,st_mode=0o100755)
        with tempfile.TemporaryDirectory() as root, patch.dict(os.environ,YNX_RUNTIME_DIAGNOSTICS="1"), \
                patch.object(tor.os,"stat",return_value=binary), patch.object(tor,"torrc",return_value=""), \
                patch.object(tor.subprocess,"Popen") as spawn:
            tor.launch(Path(root))
            self.assertNotIn("YNX_RUNTIME_DIAGNOSTICS",spawn.call_args.kwargs["env"])
            self.assertEqual(spawn.call_args.kwargs["stderr"],tor.subprocess.DEVNULL)

    def test_journal_pressure_drops_sample_without_blocking_or_altering_stdout(self):
        with patch.object(broker.os,"dup",return_value=888) as duplicate, \
                patch.object(broker.socket,"socket") as wrap, \
                patch.object(broker.socket,"MSG_DONTWAIT",64,create=True), \
                patch.object(broker.socket,"MSG_NOSIGNAL",128,create=True), \
                patch.object(broker,"uptime",return_value=10):
            journal=wrap.return_value.__enter__.return_value
            journal.family=broker.socket.AF_UNIX
            journal.send.side_effect=BlockingIOError
            broker._write_tor_timing({"phase":"consensus"})
            duplicate.assert_called_once_with(1)
            wrap.assert_called_once_with(fileno=888)
            raw, flags = journal.send.call_args.args
            self.assertEqual(flags, 192)
            self.assertEqual(json.loads(raw)["event"], "tor_directory_timing")
            self.assertEqual(len(journal.send.call_args_list),1)
            journal.family=broker.socket.AF_INET
            broker._write_tor_timing({"phase":"consensus"})
            self.assertEqual(len(journal.send.call_args_list),1)

    def test_public_timing_counts_only_owned_metadata_without_following_links(self):
        with tempfile.TemporaryDirectory() as d:
            folder = Path(d)
            cache = folder / "cache"
            cache.mkdir(mode=0o700)
            for name,size in [(tor.CERTS, 1), (tor.CONSENSUS, 65537),
                              (tor.MICRODESCS, 65535), (tor.MICRODESCS+".new", 2)]:
                item = cache/name
                with item.open("xb") as stream:
                    stream.truncate(size)
                item.chmod(0o600)
            self.assertEqual(tor._public_sizes(folder), (2, 2, True))
            (cache/tor.MICRODESCS).unlink()
            (cache/tor.MICRODESCS).symlink_to(cache/tor.CERTS)
            self.assertEqual(tor._public_sizes(folder), (2, None, True))
            (cache/tor.CERTS).chmod(0o644)
            self.assertEqual(tor._public_sizes(folder), (2, None, None))
            cache.rename(folder/"saved")
            cache.symlink_to(folder/"saved", target_is_directory=True)
            self.assertEqual(tor._public_sizes(folder), (None, None, None))

    def test_cpu_from_own_child_only_and_counter_quantization(self):
        # stat after "comm" starts with state, ppid, then nine fields before utime.
        line = b"567 (redacted ) name) R 123 " + b"0 " * 9 + b"111 16 0 0\n"
        with patch.object(tor.os, "getpid", return_value=123), \
                patch.object(tor.os, "sysconf", return_value=100), \
                patch.object(tor, "open", create=True, side_effect=lambda *_: io.BytesIO(line)):
            self.assertEqual(tor._child_cpu_ms(567), 1200)
            self.assertIsNone(tor._child_cpu_ms(568))
            with patch.object(tor.os,"getpid",return_value=777):
                self.assertIsNone(tor._child_cpu_ms(567))

    def test_bounded_qa_samples_measure_pending_control_without_exposing_sources(self):
        boot = tor.Bootstrap(cases.PID, True)
        boot.observe(cases.observation(50, "loading_descriptors", "0"), 321)
        probe = tor.DirectoryTiming()
        with patch.object(tor, "_public_sizes", return_value=(26, 41, True)) as sizes, \
                patch.object(tor, "_child_cpu_ms", return_value=1200):
            probe.read(0.0,0.25)
            result = probe.sample(boot, Path("/never-read"), 0.25)
            self.assertEqual(result,dict(cpu_ms=1200, consensus_64k=26, descriptors_64k=41,
                                         certs_present=True, polls=1, poll_max_ms=250))
            probe.read(1.0,1.25)
            self.assertIsNone(probe.sample(boot, Path("/never-read"), 1.25))
            probe.read(2.0,5.75)
            result = probe.sample(boot, Path("/never-read"), 5.75)
            self.assertEqual((result["polls"], result["poll_max_ms"]), (2,3750))
            self.assertEqual(sizes.call_count,2)
            probe.remaining = 0
            self.assertIsNone(probe.sample(boot, Path("/never-read"), 11.5))
            probe.remaining = 1
            boot.observe(cases.observation(),321)
            self.assertIsNone(probe.sample(boot, Path("/never-read"), 12))
            self.assertEqual(sizes.call_count,2)

    def test_late_directory_report_does_not_restart_the_early_directory_label(self):
        # The current Tor maps onehop_create and enough_dirinfo to the
        # same public phase. Neither the percentage nor the label is a lease.
        boot = tor.Bootstrap(cases.PID, True)
        c = route.Controller.__new__(route.Controller)
        c.mode, c.channel = "tor", None
        c._connected = c._requested_stop = False
        for pct, tag, text in ((20, "onehop_create", "获取 Tor 目录"),
                               (50, "loading_descriptors", "获取 Tor 中继信息"),
                               (75, "enough_dirinfo", "准备 Tor 线路"),
                               (95, "circuit_create", "建立 Tor 线路")):
            state = boot.observe(cases.observation(pct, tag, "0"), 321)
            c.message = dict(mode="tor", state=state, phase=boot.phase, progress=boot.progress)
            self.assertIn(text, c._stage())
            self.assertIn(f"{pct}%", c._stage())
            self.assertFalse(c.ready())
            if pct == 75:
                self.assertIn(text, c.connection_stage())
                self.assertNotIn("已连接", c._stage())
                c.message.update(state="blocked", reason="bridge_bootstrap_timeout", stamp=10.)
                c.last = 10.
                with patch.object(route, "uptime", return_value=10.):
                    c._control_eof()
                self.assertIn("准备线路超时", c.status())
                self.assertIn(text, c.connection_stage())
                self.assertFalse(c.ready())
                self.assertTrue(c.can_retry())
        for progress in (None, 20, 74, 76, 75., "75", True):
            c.message = dict(state="bootstrapping", phase="directory", progress=progress)
            self.assertNotIn("准备 Tor 线路", c._stage())
        c.mode = "nym"
        c.message.update(progress=75)
        self.assertNotIn("Tor", c._stage())

    def test_known_control_errors_keep_the_exact_stage_without_exposing_backend_text(self):
        controller = route.Controller.__new__(route.Controller)
        controller._connected = controller._requested_stop = False
        for mode in ('tor', 'chain', 'nym'):
            controller.mode = mode
            for code in ('control_startup_timeout', 'control_directory_timeout', 'control_bootstrap_timeout', 'control_circuit_timeout', 'control_auth_timeout', 'control_closed',
                         'control_identity_timeout', 'control_enable_timeout', 'control_timeout'):
                controller.message = {'state': 'blocked', 'reason': code}
                self.assertEqual(controller._stage(), '连接控制已中断' if mode == 'nym' else route.REASON[code])
            controller.message = {'state': 'blocked', 'reason': 'control_private-key-data'}
            self.assertNotIn('private', controller._stage())

    def test_seeded_start_is_not_yet_a_circuit(self):
        controller = route.Controller.__new__(route.Controller)
        controller._connected = controller._requested_stop = False
        controller.message = {'state': 'starting', 'phase': 'local_directory'}
        for mode in ('tor', 'nym', 'chain'):
            controller.mode = mode
            self.assertEqual('本机缓存' in controller._stage(), mode == 'tor')
            self.assertNotIn('已连接', controller._stage())

    def test_same_phase_updates_wake_display_without_clock_churn(self):
        controller = route.Controller.__new__(route.Controller)
        controller.mode, controller.channel, controller.connect_started = "tor", None, 12.0
        controller._connected = controller._requested_stop = False
        controller.message = dict(state="bootstrapping", phase="descriptors", progress=45)
        before = controller._display_state()
        controller.message.update(progress=50)
        updated = controller._display_state()
        self.assertNotEqual(before, updated)
        controller.message.update(tor_bootstrap={"phase_seconds": 15})
        waiting = controller._display_state()
        self.assertNotEqual(updated, waiting)
        controller.message.update(stamp=120, accepted=7)
        self.assertEqual(controller._display_state(), waiting)
        with patch.object(route, "uptime", return_value=120):
            text = controller.status()
        self.assertIn("50%", text)
        self.assertIn("本阶段已用时 15 秒", text)
        self.assertIn("总用时 108 秒", text)
        self.assertFalse(controller.ready())

    def test_done_without_circuit_never_displays_completion(self):
        controller = route.Controller.__new__(route.Controller)
        controller.mode, controller.channel = "tor", None
        controller._connected = controller._requested_stop = False
        controller.message = dict(state="bootstrapping", phase="circuit", progress=100)
        self.assertIn("确认", controller._stage())
        self.assertNotIn("100%", controller._stage())
        self.assertTrue(controller.is_connecting())
        self.assertFalse(controller.ready())
        controller.message.update(state="checking")
        self.assertIn("HTTPS", controller._stage())
        self.assertFalse(controller.ready())
        controller._requested_stop = True
        self.assertIn("停止", controller._stage())

    def test_bounded_hint_and_user_text_never_confer_a_route(self):
        good = {"phase_seconds": 40, "severity": "warn", "problem": "timeout", "recommendation": "warn", "count": 10}
        self.assertEqual(route.tor_bootstrap_hint(good), good)
        text = route.tor_bootstrap_status(good)
        self.assertIn("40 秒", text)
        self.assertIn("超时", text)
        self.assertIn("取消", text)
        self.assertNotIn("已连接", text)
        for bad in (dict(good, raw="private"), dict(good, phase_seconds=True), dict(good, phase_seconds=601),
                    dict(good, problem=[]), dict(good, problem="private"), dict(good, count=-1),
                    dict(good, count=True), {"recommendation": "warn"}, None):
            self.assertIsNone(route.tor_bootstrap_hint(bad))
            self.assertEqual(route.tor_bootstrap_status(bad), "")

    def test_broker_forwards_only_tor_bootstrap_and_drops_at_checking(self):
        with patch.object(broker, "uptime", return_value=100):
            owner = broker.Broker("tor", Mock())
        owner.channel.send.side_effect = lambda raw, flags: len(raw)
        owner.tor_bootstrap = {"phase_seconds": 15}
        for state, present in (("bootstrapping", True), ("checking", False), ("ready", False), ("blocked", False)):
            owner.state = state
            with patch.object(broker, "uptime", return_value=100):
                owner.emit()
            self.assertEqual("tor_bootstrap" in json.loads(owner.channel.send.call_args.args[0]), present)
        owner.mode = owner.transport = "nym"
        owner.state = "bootstrapping"
        with patch.object(broker, "uptime", return_value=100):
            owner.emit()
        self.assertNotIn("tor_bootstrap", json.loads(owner.channel.send.call_args.args[0]))


if __name__ == "__main__":
    unittest.main()
