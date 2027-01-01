"""Presence and lifetime of a route are decided by the broker, never by UI hints."""
import asyncio
from contextlib import redirect_stdout
import json
import os
from pathlib import Path
import socket
import sys
import threading
import time
import unittest
from unittest.mock import AsyncMock, Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from guest import broker, route


def hint(seconds, limiter="directory_epoch", renewable=False, **extra):
    return {"lease": {"remainingSeconds": seconds, "limiter": limiter,
                      "renewable": renewable, **extra}}


class TorJournal(unittest.TestCase):
    """Journal output cannot stall the broker's state or watchdog loop."""
    def setUp(self):
        self.enterContext(patch.object(broker, "uptime", return_value=110.))
        self.enterContext(patch.object(broker.host_link, "required", return_value=False))
        self.enterContext(patch.object(socket, "MSG_NOSIGNAL", 0, create=True))
        self.channel = Mock()
        self.channel.send.side_effect = lambda data, flags: len(data)
        self.b = broker.Broker("tor", self.channel)
        self.tx, self.rx = socket.socketpair(socket.AF_UNIX, socket.SOCK_STREAM)
        self.addCleanup(self.rx.close)
        self.addCleanup(self.tx.close)
        self.rx.settimeout(1)
        self.output = self.enterContext(os.fdopen(os.dup(self.tx.fileno()), "w"))

    def test_full_journal_does_not_delay_a_progress_or_watchdog_frame(self):
        self.tx.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 8192)
        self.tx.setblocking(False)
        with self.assertRaises(BlockingIOError):
            for _ in range(4096):
                self.tx.send(b"x" * 1024)
        self.tx.setblocking(True)
        # Release a regression without hanging the suite. The journal must
        # not be drained to deliver either frame on an available channel.
        drained = threading.Event()
        def release():
            drained.set()
            self.rx.recv(1 << 18)
        timer = threading.Timer(1, release)
        timer.start()
        try:
            with redirect_stdout(self.output), patch.object(
                    broker.asyncio, "sleep", new=AsyncMock(side_effect=lambda _: self.b.closing.set())):
                self.b.mark("bootstrapping", phase="descriptors", progress=62)
                asyncio.run(self.b.heartbeat())
        finally:
            timer.cancel()
            timer.join()
        self.assertFalse(drained.is_set())
        self.assertTrue(os.get_blocking(self.tx.fileno()))
        self.assertEqual(self.channel.send.call_count, 2)
        for call in self.channel.send.call_args_list:
            msg = json.loads(call.args[0])
            self.assertEqual((msg["state"], msg["progress"]), ("bootstrapping", 62))
        self.assertFalse(self.b.ready())

    def test_three_second_watchdog_still_revokes_when_journal_is_lost(self):
        self.b.state, self.b.phase, self.b.progress = "bootstrapping", "descriptors", 62
        self.b.last -= 3
        self.b.last_awake -= 3
        self.rx.close()
        with redirect_stdout(self.output), patch.object(
                broker.asyncio, "sleep", new=AsyncMock(side_effect=lambda _: self.b.closing.set())):
            asyncio.run(self.b.heartbeat())
        self.assertFalse(self.b.ready())
        self.assertTrue(self.b.end.is_set())
        self.assertEqual(self.b.first_stop, "watchdog_gap")
        packet = json.loads(self.channel.send.call_args.args[0])
        self.assertEqual((packet["state"], packet["reason"]), ("stopping", "watchdog_gap"))

    def test_ordinary_journal_retains_exact_event_and_shared_socket_flags(self):
        with redirect_stdout(self.output):
            self.b.mark("bootstrapping", phase="descriptors", progress=62)
        self.assertEqual(json.loads(self.rx.recv(4096)), {
            "event": "route", "mode": "tor", "state": "bootstrapping",
            "phase": "descriptors", "progress": 62, "boottime": 110.})
        self.assertTrue(os.get_blocking(self.tx.fileno()))
        self.channel.send.assert_called_once()


class TorExpiry(unittest.TestCase):
    def poll(self, packets, previous=107.75, mode="tor"):
        ctl = object.__new__(route.Controller)
        ctl.mode, ctl.last, ctl._checked_at = mode, 100., previous
        ctl.message = dict(mode=mode, stamp=100., state="bootstrapping",
                           phase="descriptors", progress=62, ignored="private-tag")
        ctl._connected = ctl._had_loss = ctl._requested_stop = False
        ch = ctl.channel = Mock()
        ch.recv.side_effect = [json.dumps(dict(mode=mode, **p)).encode() for p in packets] + [BlockingIOError]
        with patch.object(route, "uptime", return_value=108.):
            self.assertFalse(ctl.ready())
        self.assertIsNone(ctl.channel)
        self.assertFalse(ctl._connected)
        self.assertEqual(ctl.message["reason"], "expired")
        ch.close.assert_called_once()
        ch.send.assert_not_called()
        self.assertNotIn("private-tag", str(ctl.message))
        self.assertNotIn("private-tag", ctl.connection_stage())
        return ctl

    def test_silent_channel_and_delayed_consumer_report_distinct_observations(self):
        for previous, text in [(107.75, "未收到新状态"), (100., "窗口检查间隔过长")]:
            with self.subTest(previous=previous):
                ctl = self.poll([], previous)
                self.assertIn(text, ctl.connection_stage())
                self.assertIn("读取 Tor 中继信息", ctl.connection_stage())
                self.assertEqual(ctl.last, 100.)
                self.assertNotIn("stamp", ctl.message)
        self.assertEqual(self.poll([], mode="nym").message, {"state": "blocked", "reason": "expired"})

    def test_unusable_stop_hint_does_not_hide_expiry(self):
        ctl = self.poll([dict(stamp=101., state="stopping", reason="host_link_lost")])
        for value in ([], {"reason": "not-for-display"}, None):
            ctl.message["tor_stop_hint"] = value
            stage = ctl.connection_stage()
            self.assertIn("停止通知", stage)
            self.assertNotIn("服务报告", stage)
            self.assertNotIn("not-for-display", stage)

    def test_stale_stop_preserves_only_bounded_observation_not_a_denial_ticket(self):
        for reason in ("watchdog_gap", "host_link_lost", "private-tag"):
            ctl = self.poll([dict(stamp=100.5, state="bootstrapping", phase="descriptors"),
                             dict(stamp=101., state="stopping", reason=reason, new_reply=42)])
            self.assertIn("停止通知", ctl.connection_stage())
            self.assertEqual(reason in ctl.connection_stage(), reason != "private-tag")
            self.assertNotIn("new_reply", ctl.message)
            self.assertEqual(ctl.last, 100.5)

    def test_queued_check_or_ready_and_missing_intervals_remain_closed(self):
        for state in ("checking", "ready"):
            ctl = self.poll([dict(stamp=100.5, state="bootstrapping", phase="descriptors"),
                             dict(stamp=102., state=state, reason="private-tag")])
            self.assertIn("状态积压期间", ctl.connection_stage())
            self.assertEqual(ctl.last, 100.5)
        self.assertIn("消息间隔过长", self.poll([dict(stamp=107.9, state="ready")]).connection_stage())
        self.assertIn("时序", self.poll([dict(stamp=99., state="stopping",
                                              reason="private-tag")]).connection_stage())


class GatewayFeedback(unittest.TestCase):
    def controller(self, reason, phase="", **fields):
        c = object.__new__(route.Controller)
        c.mode = "nym"
        c._requested_stop = c._connected = c._had_loss = False
        c.last = c.connect_started = 99
        c.channel = Mock()
        c.channel.recv.side_effect = BlockingIOError()
        self.enterContext(patch.object(route, "uptime", return_value=100))
        c.message = dict(state="blocked", mode="nym", reason=reason, phase=phase, **fields)
        c._start = Mock()
        return c

    def test_tor_listener_failures_are_explained_without_reopening(self):
        for mode in ("tor", "chain"):
            for reason, text in (("listener_conflict", "端口"),
                                 ("listener_unconfirmed", "无法核实")):
                with self.subTest(mode=mode, reason=reason):
                    c = self.controller(reason)
                    c.mode = c.message["mode"] = mode
                    self.assertFalse(c.ready())
                    self.assertIn(text, c.status())
                    self.assertNotIn(reason, c.status())
                    self.assertIn("本地 Tor 连接", c.connection_stage())
                    self.assertIn(reason, c.connection_stage())
                    self.assertTrue(c.can_retry())
                    c._start.assert_not_called()
                    c.channel.sendmsg.assert_not_called()

    def test_unknown_registration_blocks_retries_even_after_channel_loss(self):
        for reason, phase in [("provisioning_unknown", "directory"),
                              ("gateway_tls_or_wss_timeout", "initializing")]:
            with self.subTest(reason=reason):
                c = self.controller(reason, phase)
                channel = c.channel
                self.assertFalse(c.can_retry())
                self.assertIn("未确认", c.status())
                self.assertIn("注册", c.connection_stage())
                self.assertIn(reason, c.connection_stage())
                self.assertNotIn("重新连接", c.status())
                with self.assertRaises(RuntimeError):
                    c.reconnect()
                c._drop("control_lost")
                self.assertEqual(c.message["reason"], reason)
                self.assertIsNone(c.channel)
                self.assertFalse(c.can_retry())
                with self.assertRaises(RuntimeError):
                    c.reconnect()
                c._start.assert_not_called()
                channel.send.assert_not_called()

    def test_unknown_denial_cannot_offer_reply_or_become_ready(self):
        c = self.controller("provisioning_unknown", new_reply=37)
        self.assertIsNone(c.new_reply_offer())
        with self.assertRaises(RuntimeError):
            c.reconnect(new_reply=37)
        c.channel.send.assert_not_called()
        c.channel.recv.side_effect = [b'{"mode":"nym","stamp":99.9,"state":"ready"}', BlockingIOError()]
        self.assertFalse(c.ready())
        self.assertFalse(c.can_retry())
        self.assertIsNone(c.connection_details())

    def test_preflight_runtime_and_fresh_reply_remain_retryable(self):
        self.enterContext(patch.object(route.socket, "if_nameindex", return_value=[(1, "lo")]))
        for phase, reason, ticket in [("checking_gateway", "gateway_preflight_unreachable", None),
                                      ("gateway", "gateway_tls_or_wss_timeout", None),
                                      ("gateway", "gateway_tls_or_wss_timeout", 17)]:
            with self.subTest(phase=phase, ticket=ticket):
                c = self.controller(reason, phase, **({"new_reply":ticket} if ticket else {}))
                self.assertTrue(c.can_retry())
                self.assertIn("网关", c.connection_stage())
                self.assertIn(reason, c.connection_stage())
                self.assertEqual(c.new_reply_offer(), ticket)
                c.channel.send.side_effect = len
                c.reconnect(new_reply=ticket)
                c.channel.send.assert_called_once_with(b"new-reply:17" if ticket else b"connect")
                self.assertNotIn(reason, c.connection_stage())

    def test_stage_is_whitelisted_and_reads_only_existing_state(self):
        c = self.controller("private-example", "private-path", accepted=8, secret="private-secret")
        for phase in ("private-phase", [], {}, None):
            c.message.update(phase=phase)
            self.assertNotIn("private", c.connection_stage())
        c.message.update(state="bootstrapping", phase="checking_gateway", reason="")
        self.assertIn("网关", c.connection_stage())
        c.message.update(state="checking")
        self.assertIn("HTTPS", c.connection_stage())
        c.message.update(state="ready")
        c._connected = True
        self.assertIsNone(c.connection_stage())
        c.channel.recv.assert_not_called()
        c.channel.send.assert_not_called()


class ReconnectFeedback(unittest.TestCase):
    """Replay the broker heartbeat that crosses the explicit reconnect command."""
    def setUp(self):
        self.now = 100.
        for target in (route, broker):
            self.enterContext(patch.object(target, "uptime", lambda: self.now))
        self.enterContext(patch.object(socket, "MSG_NOSIGNAL", 0, create=True))
        self.enterContext(patch.object(route, "loopback_only", return_value=True))
        self.enterContext(patch.object(broker.host_link, "required", return_value=False))
        self.enterContext(patch.object(broker, "log"))

    def begin(self, mode, ticket=None):
        packets = []
        b = broker.Broker(mode, Mock())
        b.channel.send.side_effect = lambda packet, flags: packets.append(packet) or len(packet)
        b.state, b.reason, b.reply_ticket = "blocked", "cancelled", ticket
        b.emit()
        c = object.__new__(route.Controller)
        c.mode, c.channel, c.last = mode, Mock(), self.now
        c._connected = c._had_loss = c._requested_stop = False
        c.message = {"state": "starting"}

        def receive(_):
            if not packets:
                raise BlockingIOError
            return packets.pop(0)

        def send(command):
            # The broker has not consumed the command yet.
            self.now += .1
            b.emit()
            return len(command)

        c.channel.recv.side_effect = receive
        c.channel.send.side_effect = send
        self.assertTrue(c.can_retry())
        c.reconnect(new_reply=ticket)
        return c, b

    def test_old_denial_does_not_reoffer_the_button_or_send_a_second_command(self):
        for mode, ticket in (("tor", None), ("nym", None), ("nym", 17)):
            with self.subTest(mode=mode, ticket=ticket):
                c, b = self.begin(mode, ticket)
                self.now += .45
                b.emit()
                if ticket:
                    with self.assertRaises(RuntimeError):
                        c.reconnect(new_reply=ticket)
                else:
                    c.reconnect()
                c.channel.send.assert_called_once_with(b"new-reply:17" if ticket else b"connect")
                self.assertTrue(c.is_connecting())
                self.assertFalse(c.can_retry())
                self.assertFalse(c.ready())
                self.assertIsNone(c.new_reply_offer())
                self.assertNotIn("已取消", c.status())
                # The same reason after begin() is a new denial, even in the same clock tick.
                b.reason, b.reply_ticket = "", None
                b.mark("starting")
                b.reason = "cancelled"
                b.mark("blocked")
                self.assertTrue(c.can_retry())
                self.assertIn("已取消", c.status())

    def test_old_denials_cannot_extend_silence_or_authorize_any_request(self):
        for mode in ("tor", "nym"):
            with self.subTest(mode=mode):
                c, b = self.begin(mode)
                deadline = c.last + route.STALE
                self.now = deadline - .1
                b.emit()
                self.assertFalse(c.ready())
                self.assertFalse(c.can_retry())
                self.assertEqual(c.last, deadline - route.STALE)
                self.now = deadline
                self.assertFalse(c.ready())
                self.assertIsNone(c.channel)
                self.assertEqual(c.message["reason"], "expired")

    def test_changed_denial_and_unknown_cleanup_win_immediately(self):
        for mode, reason in (("tor", "host_link_lost"), ("tor", "cleanup_unknown"),
                             ("nym", "provisioning_unknown"), ("nym", "cleanup_unknown")):
            with self.subTest(mode=mode, reason=reason):
                c, b = self.begin(mode)
                b.reason = reason
                b.emit()
                self.assertFalse(c.is_connecting())
                self.assertFalse(c.ready())
                self.assertEqual(c.message["reason"], reason)
                self.assertEqual(c.can_retry(), reason == "host_link_lost")

    def test_reply_change_channel_change_and_cancel_are_not_hidden(self):
        c, b = self.begin("nym", 17)
        b.reply_ticket = 18
        b.emit()
        self.assertTrue(c.can_retry())
        self.assertEqual(c.new_reply_offer(), 18)
        c, b = self.begin("tor")
        c.channel = Mock(recv=c.channel.recv)
        self.assertTrue(c.can_retry())
        c, b = self.begin("tor")
        c.cancel()
        self.assertFalse(c.ready())
        self.assertFalse(c.can_retry())
        self.assertIn("停止", c.status())
        b.reason = ""
        b.mark("starting")
        b.reason = "cancelled"
        b.mark("blocked")
        self.assertIn("已取消", c.status())
        self.assertTrue(c.can_retry())
        self.assertEqual([call.args[0] for call in c.channel.send.call_args_list], [b"connect", b"cancel"])

    def test_crossed_heartbeat_still_checks_order_and_closure(self):
        c, b = self.begin("tor")
        self.now -= .05
        b.mark("starting")
        self.assertFalse(c.ready())
        self.assertIsNone(c.channel)
        self.assertEqual(c.message["reason"], "expired")
        c, b = self.begin("nym", 1)
        b.reply_ticket = True
        b.emit()
        self.assertFalse(c.is_connecting())
        self.assertIsNone(c.new_reply_offer())
        c, b = self.begin("tor")
        self.assertFalse(c.ready())
        c.channel.recv.side_effect = [b""]
        self.assertFalse(c.ready())
        self.assertIsNone(c.channel)
        self.assertEqual(c.message["reason"], "control_lost")

    def test_duplicate_does_not_bridge_a_missing_interval_before_ready(self):
        c, b = self.begin("tor")
        deadline = c.last + route.STALE
        self.assertFalse(c.ready())
        self.now = deadline - .1
        b.emit()
        b.reason = ""
        self.now += .2
        b.mark("ready")
        self.assertFalse(c.ready())
        self.assertIsNone(c.channel)
        self.assertEqual(c.message["reason"], "expired")


class RouteFeedback(unittest.TestCase):
    def setUp(self):
        self.now = 101
        self.packets = []
        self.channel = Mock()
        self.channel.send.side_effect = self.record
        self.log = Mock()
        self.enterContext(patch.object(broker, "uptime", lambda: self.now))
        self.enterContext(patch.object(broker, "log", self.log))
        self.enterContext(patch.object(socket, "MSG_NOSIGNAL", 0, create=True))
        self.enterContext(patch.object(broker.host_link, "required", return_value=False))

    def record(self, data, flags):
        self.packets.append(json.loads(data))
        return len(data)

    def open(self, mode):
        b = broker.Broker(mode, self.channel, ("bridge.example.org", 443) if mode == "uplink" else None)
        b.child = 51
        b.identity = Mock(return_value=True)
        b.state = "ready"
        b.relay.stop = Mock()
        b.last_transport = 100
        return b

    def test_exec_diagnostics_preserve_rejection_before_logging(self):
        record = dict(stage="directory", sameDevice=True, sameInode=False,
                      sourceFDMatches=True, procFDMatches=None, observedIsController=False,
                      procSelfPIDMatches=True, childBirthMatches=True,
                      childState="not_reaped", launchElapsedMs=46)
        message = dict(state="blocked", reason="backend_executable_mismatch", execIdentity=record)
        for mode in ("nym", "uplink"):
            with self.subTest(mode=mode):
                b = self.open(mode)
                b.supervisor = Mock()
                b.supervisor.stdout.readline = AsyncMock(return_value=json.dumps(message).encode() + b"\n")
                def checked(event, **fields):
                    if event == "exec_identity":
                        self.assertTrue(b.end.is_set())
                        b.relay.stop.assert_called_once()
                self.log.reset_mock()
                self.log.side_effect = checked
                asyncio.run(b.watch())
                self.assertEqual((b.state, b.reason), ("stopping", "backend_executable_mismatch"))
                self.log.assert_any_call("exec_identity", mode=mode, **record)
                b.supervisor.stdout.readline.assert_awaited_once()
                self.log.side_effect = None
        self.log.reset_mock()
        for invalid in (None, [], {}, dict(record, sameInode=True), dict(record, sameDevice=1),
                        dict(record, procFDMatches="path"), dict(record, childBirthMatches=0),
                        dict(record, stage="unexpected"), dict(record, childState={"field": 1}),
                        dict(record, launchElapsedMs=-1), dict(record, launchElapsedMs=True),
                        dict(record, launchElapsedMs=2**31), dict(record, token="private")):
            broker.log_exec_mismatch("nym", dict(message, execIdentity=invalid))
        broker.log_exec_mismatch("standard", message)
        broker.log_exec_mismatch("tor", message)
        broker.log_exec_mismatch("nym", dict(message, state="stopped"))
        broker.log_exec_mismatch("nym", dict(message, reason="another"))
        self.log.assert_not_called()

    def test_lease_data_rejects_malformed_or_extended_estimates(self):
        for packet in ({}, hint(3601), hint(-1), hint(False), hint(50.0), hint(0, "unknown"),
                       hint(4, renewable=True), hint(3, token=42), hint(12, renewable=0)):
            self.assertIsNone(broker.nym_lease_hint(packet))
        before = (59, "directory_epoch")
        self.assertIsNone(broker.nym_lease_hint(hint(60), before))
        self.assertIsNone(broker.nym_lease_hint(hint(59, "session_duration"), before))
        self.assertEqual(broker.nym_lease_hint(hint(0), before), (0, "directory_epoch"))

    def test_only_a_live_nym_session_can_show_a_notice(self):
        b = self.open("nym")
        for seconds, label in [(61, None), (60, "directory_epoch"), (30, "directory_epoch"),
                               (3500, "directory_epoch")]:
            self.assertTrue(b.accept_heartbeat(dict(pid=51, **hint(seconds))))
            b.emit()
            self.assertEqual(self.packets[-1].get("expiring"), label)
            self.assertNotIn("lease", self.packets[-1])
            self.now += 1
        self.assertEqual(b.nym_lease, (30, "directory_epoch"))
        b.stop("policy_expired")
        b.emit()
        self.assertNotIn("expiring", self.packets[-1])
        b.relay.stop.assert_called_once()
        t = self.open("tor")
        self.assertTrue(t.accept_heartbeat(dict(pid=51, progress=100, **hint(30))))
        t.emit()
        self.assertNotIn("expiring", self.packets[-1])

    def test_exact_deadline_rejects_ready_with_valid_lifetime(self):
        b = self.open("nym")
        self.now = 108
        self.assertFalse(b.accept_heartbeat(dict(pid=51, **hint(3500))))
        self.assertEqual((b.last_transport, b.state), (100, "stopping"))
        self.assertTrue(b.end.is_set())
        b.relay.stop.assert_called_once()
        self.log.assert_called_with("heartbeat_gap", mode="nym", fault="late", age_ms=8000)

    def test_invalid_identity_and_malformed_progress_stop_before_reporting(self):
        for msg, alive, expected in [({"pid": False, "progress": 100}, True, "format"),
                                     ({"pid": 51, "progress": 100.0}, True, "format"),
                                     ({"pid": 52, "progress": 100}, True, "owner"),
                                     ({"pid": 51, "progress": 100}, False, "owner")]:
            b = self.open("tor")
            b.identity.return_value = alive
            seen = []
            b.relay.stop.side_effect = lambda: seen.append("closed")
            self.log.side_effect = lambda key, **kw: seen.append(key)
            self.assertFalse(b.accept_heartbeat(msg))
            self.assertEqual(seen, ["closed", "stop", "heartbeat_gap"])
            self.log.assert_called_with("heartbeat_gap", mode="tor", fault=expected, age_ms=1000)
            self.assertEqual(b.reason, "transport_unresponsive")
            b.stop("cancelled")
            b.reason = "cleanup_unknown"
            b.state = "blocked"
            b.emit()
            self.assertEqual(self.packets[-1]["first_stop"], "transport_unresponsive")

    def test_directory_failure_text_keeps_first_stage_and_stays_closed(self):
        c = object.__new__(route.Controller)
        c._requested_stop = c._connected = False
        c.mode = "nym"
        stages = {
            "directory_connect_failed": "未能连上",
            "directory_request_timeout": "等待",
            "directory_body_read_timeout": "读取节点列表超时",
            "directory_body_read_failed": "没能读完",
            "directory_decode_failed": "解码",
            "directory_connect_timeout": "连接 Nym 节点目录超时",
            "directory_transport": "连接中断",
        }
        for reason, visible in stages.items():
            with self.subTest(reason=reason):
                c.message = dict(state="blocked", reason=reason)
                self.assertIn(visible, c._stage())
                self.assertNotIn("已连接", c._stage())
                c.message.update(reason="cleanup_unknown", first_stop=reason)
                self.assertIn(visible, c._stage())
                self.assertIn("确认退出", c._stage())
                self.assertFalse(c._connected)

    def test_first_stop_is_specific_to_the_directory_and_never_offers_retry_during_cleanup(self):
        for mode, code, expected in [
            ("nym", "directory_connect_failed", True),
            ("uplink", "directory_body_read_failed", True),
            ("nym", "directory_failure_from_an_arbitrary_provider", False),
            ("standard", "directory_connect_failed", False),
            ("tor", "directory_connect_failed", False),
        ]:
            with self.subTest(mode=mode, code=code):
                b = self.open(mode)
                b.stop(code)
                b.stop("cancelled")
                b.reason, b.state = "cleanup_unknown", "blocked"
                b.emit()
                self.assertEqual(self.packets[-1].get("first_stop"), code if expected else None)
                c = object.__new__(route.Controller)
                c._requested_stop = c._connected = False
                c.mode, c.message = mode, self.packets[-1]
                self.assertNotIn("请重新连接", c._stage())
                self.assertIn("关闭", c._stage())
                b.relay.stop.assert_called_once()

    def test_user_status_distinguishes_expiry_from_connection_failure(self):
        c = object.__new__(route.Controller)
        c._requested_stop = False
        c.mode = "nym"
        c._connected = True
        c.message = dict(state="ready", expiring="directory_epoch")
        self.assertIn("即将换期", c._stage())
        c.message["expiring"] = "session_duration"
        self.assertIn("下载", c._stage())
        c._connected = False
        c.message = dict(state="blocked", reason="policy_expired")
        self.assertIn("已到期", c._stage())
        c.message = dict(state="blocked", reason="cleanup_unknown", first_stop="transport_unresponsive")
        self.assertIn(route.REASON["transport_unresponsive"], c._stage())
        self.assertIn("确认退出", c._stage())


    def test_rollover_countdown_and_elapsed_action_update_on_the_same_broker_hint(self):
        # Start with a real current monotonic time, then advance without waiting.
        self.now = time.clock_gettime(getattr(time, 'CLOCK_BOOTTIME', time.CLOCK_MONOTONIC))
        initial = self.now
        boundary = broker.rollover_boundary(241, self.now)
        b = self.open('nym')
        b.stop('directory_rollover')
        b.state, b.rollover_at = 'blocked', boundary
        b.emit()
        packet = self.packets[-1]
        self.assertEqual(packet['next_epoch'], boundary)
        c = object.__new__(route.Controller)
        c.mode, c.message = 'nym', packet
        c._connected = c._requested_stop = False
        c._poll, c.channel = Mock(), Mock()
        with patch.object(route, 'uptime', lambda: self.now):
            future_text = c.status()
            self.assertIn('241 秒', future_text)
            self.now = boundary - 0.01
            self.assertIn('1 秒', c.status())
            for instant in (boundary, boundary + 30, boundary + 600):
                self.now = instant
                text = c.status()
                self.assertIn('预计换期时间已到', text)
                self.assertIn('手动重新连接', text)
                self.assertIn('可能尚未更新', text)
                self.assertNotIn('秒', text)
                self.assertNotIn('已连接', text)
                self.assertTrue(c.can_retry())
                self.assertFalse(c.ready())
        self.assertIn('手动重新连接', future_text)
        self.assertIs(c.message, packet)
        self.assertEqual(packet['next_epoch'], initial + 241)
        c.channel.send.assert_not_called()
        self.assertEqual(len(self.packets), 1)

    def test_countdown_does_not_round_a_whole_second_up_again(self):
        # Boot timestamps near a change of exponent can round on addition.
        c = object.__new__(route.Controller)
        c.mode = 'nym'
        c._connected = c._requested_stop = False
        c._poll, c.channel = Mock(), Mock()
        for now in (128.1, 4095.1, 1048336.1):
            with self.subTest(now=now), patch.object(route, 'uptime', return_value=now):
                c.connect_started = now
                for delay, expected in ((241, 241), (241.001, 242), (0.01, 1)):
                    c.message = dict(state='blocked', reason='directory_rollover',
                                     next_epoch=broker.rollover_boundary(delay, now))
                    self.assertIn(f'{expected} 秒', c.status())
                    self.assertFalse(c.ready())
                c.message = dict(state='bootstrapping', phase='directory',
                                 directory_retry_at=now + 95)
                self.assertIn('95 秒', c.status())
                self.assertFalse(c.ready())
        c.channel.send.assert_not_called()

    def test_unknown_or_invalid_rollover_time_gives_no_false_countdown_or_completion(self):
        self.now = time.monotonic()
        c = object.__new__(route.Controller)
        c.mode, c._connected, c._requested_stop = 'nym', False, False
        c._poll, c.channel = Mock(), Mock()
        for boundary in (None, True, 0, -1, 'later', float('nan'), float('inf'), self.now + 301):
            with self.subTest(boundary=boundary), patch.object(route, 'uptime', lambda: self.now):
                c.message = dict(state='blocked', reason='directory_rollover', next_epoch=boundary)
                text = c.status()
                self.assertIn('手动重新连接', text)
                self.assertNotIn('预计换期时间已到', text)
                self.assertNotIn('秒', text)
                self.assertFalse(c.ready())
        c.channel.send.assert_not_called()

    def test_elapsed_hint_never_overrides_unknown_cleanup_or_another_failure(self):
        c = object.__new__(route.Controller)
        c.mode, c._connected, c._requested_stop = 'nym', False, False
        c._poll = Mock()
        c.message = dict(state='blocked', reason='cleanup_unknown', first_stop='directory_rollover',
                         next_epoch=time.monotonic() - 10)
        self.assertIn('关闭', c.status())
        self.assertNotIn('手动重新连接', c.status())
        self.assertFalse(c.can_retry())
        c.message = dict(state='blocked', reason='directory_connect_failed', next_epoch=1)
        self.assertEqual(c.status(), route.REASON['directory_connect_failed'])
