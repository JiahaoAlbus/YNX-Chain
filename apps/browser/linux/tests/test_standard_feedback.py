"""Offline snapshots, not a grant of internet or browser eligibility."""
import json
from pathlib import Path
import socket
import sys
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from guest import broker, proxy, route
from ui import browser


class StandardFeedback(unittest.TestCase):
    def setUp(self):
        self.now = 101.0
        self.logs = self.enterContext(patch.object(broker, "log"))
        self.enterContext(patch.object(socket, "MSG_NOSIGNAL", 0, create=True))
        self.enterContext(patch.object(broker.host_link, "required", return_value=False))
        for module in (broker, route):
            self.enterContext(patch.object(module, "uptime", lambda: self.now))
        self.sent = []
        control = Mock()
        control.send.side_effect = self.capture
        self.agent = broker.Broker("standard", control)
        self.agent.state = "ready"
        self.receiver = object.__new__(route.Controller)
        self.receiver.mode = "standard"
        self.receiver._connected, self.receiver._requested_stop = True, False
        self.receiver._poll = Mock(side_effect=AssertionError("must not open or poll"))

    def capture(self, data, flags):
        self.sent.append(json.loads(data))
        return len(data)

    def observe(self):
        self.agent.emit()
        self.receiver.message = self.sent[-1]
        return browser._standard_problem("standard", self.receiver)

    def test_explanation_is_local_bounded_and_not_attributed_to_main_request(self):
        self.assertEqual(set(browser._STANDARD_PROBLEMS), set(proxy.STANDARD_FAILURE_REPS))
        for cause, rep in proxy.STANDARD_FAILURE_REPS.items():
            with self.subTest(cause=cause):
                sent_before = len(self.sent)
                self.agent.relay._standard_failure(cause, rep)
                self.agent.relay._standard_failure(cause, rep)
                self.assertEqual(len(self.sent), sent_before, "excess traffic on the control socket")
                self.logs.assert_called_with("standard_connection_failure",
                                             mode="standard", cause=cause, rep=rep)
                shown = self.observe()
                self.assertIn(browser._STANDARD_PROBLEMS[cause], shown)
                self.assertIn("其他标签", shown)
                self.assertNotIn("本页面", shown)
                self.assertEqual(self.sent[-1]["standard_issue"], {"cause": cause, "observed": self.now})
                self.assertEqual(self.sent[-1]["state"], "ready")
        self.assertEqual(self.logs.call_count, len(proxy.STANDARD_FAILURE_REPS))
        self.assertFalse(self.agent.end.is_set())
        self.receiver._poll.assert_not_called()

    def test_old_and_replaced_observations_never_set_a_route_state(self):
        self.agent.standard_failure("dns_nonpublic", 2)
        self.assertIn("非公网", self.observe())
        self.now += 4
        self.assertIsNone(self.receiver.recent_standard_issue())
        self.assertIn("非公网", self.observe())
        self.now += 26
        self.assertIsNone(self.receiver.recent_standard_issue())
        self.assertEqual(self.observe(), "")
        self.assertNotIn("standard_issue", self.sent[-1])
        self.assertIsNone(self.agent.last_standard_issue)
        self.agent.standard_failure("literal_nonpublic", 2)
        self.agent.standard_failure("network_unreachable", 3)
        self.assertIn("网络不可达", self.observe())
        self.assertNotIn("非公网", self.observe())
        self.agent.end.set()
        self.assertFalse(self.observe())
        self.agent.standard_failure("dns_nonpublic", 2)
        self.assertIsNone(self.agent.last_standard_issue)

    def test_malformed_and_wrong_mode_hints_are_not_shown(self):
        for cause, rep in [("not a known hostname", 2), ("dns_nonpublic", 1), ([], 2),
                           ("dns_failed", True), (None, None)]:
            self.agent.standard_failure(cause, rep)
        self.assertFalse(self.observe())
        self.logs.assert_not_called()
        self.agent.standard_failure("dns_nonpublic", 2)
        self.assertTrue(self.observe())
        snapshot = self.receiver.message.copy()
        for bad in ([], None, 4, {"cause": "dns_nonpublic", "observed": True},
                    {"cause": "dns_nonpublic", "observed": 102.0},
                    {"cause": "dns_nonpublic", "observed": float("nan")},
                    {"cause": "invented", "observed": 101.0},
                    {"cause": "dns_nonpublic", "observed": 101.0, "url": "never visible"}):
            self.receiver.message = dict(snapshot, standard_issue=bad)
            self.assertFalse(browser._standard_problem("standard", self.receiver))
        for field, value in (("mode", "tor"), ("state", "stopping"), ("stamp", 500)):
            self.receiver.message = dict(snapshot, **{field: value})
            self.assertFalse(self.receiver.recent_standard_issue())
        self.receiver.message = snapshot
        self.receiver._requested_stop = True
        self.assertFalse(self.receiver.recent_standard_issue())
        for mode in ("tor", "nym", "chain"):
            ctrl = Mock()
            self.assertFalse(browser._standard_problem(mode, ctrl))
            ctrl.recent_standard_issue.assert_not_called()
            agent = broker.Broker(mode, Mock())
            agent.state = "ready"
            self.assertIsNone(agent.relay._standard_failure)
            agent.standard_failure("dns_nonpublic", 2)
            self.assertIsNone(agent.last_standard_issue)

    def test_benchmark_answer_is_a_short_lived_window_hint_not_a_proxy_diagnosis(self):
        self.agent.standard_failure("dns_benchmark", 2)
        shown = self.observe()
        self.assertIn("保留测试地址", shown)
        self.assertIn("198.18.0.0/15", shown)
        self.assertIn("本窗口", shown)
        self.assertIn("其他标签", shown)
        self.assertNotIn("本页面", shown)
        self.assertNotIn("已启用代理", shown)
        self.assertEqual(self.sent[-1]["state"], "ready")
        self.assertNotIn("198.18", str(self.sent[-1]))
        self.assertFalse(browser._standard_problem("nym", self.receiver))
        self.now += 30
        self.assertEqual(self.observe(), "")
        self.receiver._poll.assert_not_called()

    def test_local_policy_hint_explains_how_to_read_observations(self):
        msg = "SOCKSv5 proxy connection not allowed by ruleset"
        self.assertIn("Ctrl+Shift+I", browser.friendly_error(msg, route="standard"))
        self.assertNotIn("解析到", browser.friendly_error(msg, route="standard"))
        self.assertNotIn("Ctrl+Shift+I", browser.friendly_error(msg, route="tor"))
        self.assertNotIn("Ctrl+Shift+I", browser.friendly_error("HTTP 403", route="standard"))
