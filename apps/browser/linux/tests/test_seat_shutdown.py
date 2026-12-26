"""Seat shutdown tests, using owned in-memory replies only. No services, VM, GUI or real sessions."""
import importlib.util
import json
import os
from pathlib import Path
import struct
from types import SimpleNamespace as NS
import unittest
from unittest.mock import Mock, patch

SOURCE = Path(os.environ.get('YNX_SEAT_SOURCE', str(Path(__file__).resolve().parents[1] / 'guest/desktop/seat.py')))
spec = importlib.util.spec_from_file_location('shutdown_actual_seat', SOURCE)
seat = importlib.util.module_from_spec(spec)
spec.loader.exec_module(seat)
ROUTES = {"standard": ("Standard", 1), "tor": ("Tor", 2), "nym": ("Nym", 3)}
OFF = ["/usr/bin/systemctl", "poweroff", "--no-ask-password"]


def show(**statuses):
    blocks = []
    for mode, (_, number) in seat.MODES.items():
        status = statuses.get(mode, "never")
        fields = dict(status if isinstance(status, dict) else {})
        state = fields.pop('status', status if isinstance(status, str) else 'active')
        active, closing, failed = state == "active", state == "closing", state == "failed"
        pid = 0 if state == "never" else 200 + number
        data = dict(Id="ynx-open@" + mode + ".service", User="ynx-" + mode, LoadState="loaded",
                    ActiveState="active" if active else "deactivating" if closing else "failed" if failed else "inactive",
                    SubState="running" if active else "stop-sigterm" if closing else "failed" if failed else "dead",
                    Result="exit-code" if failed else "success", ControlPID=0, MainPID=pid if active else 0,
                    ExecMainPID=pid, ExecMainStartTimestampMonotonic=pid*1000,
                    ExecMainCode=0 if not pid or active else 1, ExecMainStatus=1 if failed else 0)
        data.update(fields)
        blocks.append('\n'.join(f"{k}={v}" for k, v in data.items()))
    return ('\n\n'.join(blocks) + '\n').encode('ascii')


def window(mode, **extra):
    num = seat.MODES[mode][1] if mode != 'seat' else 4
    item = dict(type="con", id=num + 20, shell="xdg_shell", app_id="ynx-" + mode,
                pid=os.getpid() if mode == "seat" else 200 + num, nodes=[], floating_nodes=[])
    item.update(extra)
    return item


def tree(*modes):
    # Sway 1.10.1 includes the non-displayed scratch workspace without num.
    hidden = dict(type="output", id=2147483647, name="__i3", nodes=[
        dict(type="workspace", id=2147483646, name="__i3_scratch", focused=False, nodes=[])])
    desktop = dict(type="output", id=3, name="HEADLESS-1", nodes=[
        dict(type="workspace", num=4, id=6, nodes=[window("seat")])])
    for mode in modes:
        num = seat.MODES[mode][1]
        desktop["nodes"].append(dict(type="workspace", num=num, id=num+10, nodes=[window(mode)]))
    return dict(type="root", id=1, nodes=[hidden, desktop])


class Channel:
    """Exercise the real bounded framing on synthetic compositor replies."""
    def __init__(self, trees=(), pid=104, command=None, uid=None):
        self.pid, self.uid = pid, os.getuid() if uid is None else uid
        self.trees, self.sent = list(trees), []
        self.reply = [{"success": True}] if command is None else command
        self.pending = b""

    def getsockopt(self, *args):
        return struct.pack("3i", self.pid, self.uid, 0)

    def __enter__(self):
        return self

    def __exit__(self, *args):
        pass

    def settimeout(self, seconds):
        if not 0 < seconds <= .51:
            raise AssertionError("unbounded IPC")

    def sendall(self, packet):
        magic, size, kind = seat.IPC_HEADER.unpack_from(packet)
        payload = packet[seat.IPC_HEADER.size:]
        if (magic, size) != (b"i3-ipc", len(payload)):
            raise AssertionError("unexpected packet")
        if kind == 4 and not payload:
            result = self.trees.pop(0)
        elif kind == 0:
            self.sent.append(payload.decode('ascii'))
            result = self.reply
        else:
            raise AssertionError("unexpected IPC method")
        self.pending = seat.SelectorEvents.packet(kind, json.dumps(result).encode())

    def recv(self, size):
        result, self.pending = self.pending[:size], self.pending[size:]
        return result


class Shutdown(unittest.TestCase):
    def setUp(self):
        for ctx in (patch.object(seat, "MODES", ROUTES.copy()),
                    patch.object(seat.socket, "SO_PEERCRED", 17, create=True),
                    patch.object(seat, "open_window", side_effect=AssertionError("no activation")),
                    patch.object(seat, "focus", side_effect=AssertionError("no focus change"))):
            ctx.start()
            self.addCleanup(ctx.stop)
        self.assertTrue(hasattr(seat, '_request_poweroff'), "seat bypasses orderly window closure")

    def exercise(self, records, channel=None, power_status=0):
        now = [10.0]
        self.power, self.queries = 0, []
        history = list(records)
        selector = None if channel is None else NS(channel=Channel(), connect=lambda: channel,
                         packet=seat.SelectorEvents.packet, reply=seat.SelectorEvents.reply)
        def run(argv, **kwargs):
            if argv == OFF:
                self.power += 1
                return NS(returncode=power_status)
            self.assertEqual(argv[:5], ["/usr/bin/systemctl", "--system", "--no-pager", "--no-ask-password", "show"])
            self.assertEqual(set(argv[7:]), {"ynx-open@" + m + ".service" for m in seat.MODES})
            self.assertLessEqual(kwargs["timeout"], 3)
            self.queries.append(argv)
            reply = history.pop(0) if len(history) > 1 else history[0]
            return NS(returncode=0, stdout=reply)
        def sleep(sec):
            now[0] += sec
        with patch.object(seat.subprocess, "run", side_effect=run), \
                patch.object(seat, "time", NS(monotonic=lambda: now[0], sleep=sleep)):
            result = seat._request_poweroff(selector)
        self.assertLessEqual(now[0] - 10, 14)
        self.assertEqual(self.power, int(result in ("requested", "refused")))
        return result

    def test_same_process_clean_exit_precedes_one_poweroff_without_activation(self):
        channel = Channel([tree("standard"), tree()])
        result = self.exercise([show(standard="active"), show(standard="closing"), show(standard="done")], channel)
        self.assertEqual(result, "requested")
        self.assertEqual(len(self.queries), 3)
        self.assertEqual(channel.sent, [
            '[con_id=21 pid=201 app_id="^ynx-standard$" shell="^xdg_shell$" tiling] kill'])
        self.assertNotIn('ynx-open@chain.service', self.queries[0])

    def test_multiple_enabled_modes_each_close_once(self):
        seat.MODES['chain'] = ("Chain", 5)
        channel = Channel([tree("tor", "chain", "standard"), tree()])
        result = self.exercise([show(standard="active", tor="active", chain="active"),
                                show(standard="done", tor="done", chain="done")], channel)
        self.assertEqual(result, "requested")
        self.assertEqual(len(set(channel.sent)), 3)
        self.assertTrue(all(c.endswith(" tiling] kill") and "focus" not in c for c in channel.sent))

    def test_wait_for_declined_save_is_bounded_and_not_retried(self):
        channel = Channel([tree("standard")])
        self.assertEqual(self.exercise([show(standard="active")], channel), "waiting")
        self.assertEqual(len(channel.sent), 1)
        self.assertLessEqual(len(self.queries), 58)

    def test_failure_signal_and_pid_reuse_block_this_request(self):
        for changed in (show(standard="failed"), show(standard=dict(status="done", ExecMainCode=2, ExecMainStatus=15)),
                        show(standard=dict(status="done", ExecMainStartTimestampMonotonic=400)),
                        show(standard='done', nym='active'), show(standard='never')):
            channel = Channel([tree("standard")])
            self.assertIn(self.exercise([show(standard="active"), changed], channel), ("failed", "changed"))
            self.assertEqual(len(channel.sent), 1)

    def test_existing_inactive_failure_and_unsupported_ipc_do_not_lock_the_seat(self):
        for channel in (None, Channel([tree(), tree()])):
            self.assertEqual(self.exercise([show(standard="failed")], channel), "requested")
            self.assertEqual(len(self.queries), 2)
        self.assertEqual(self.exercise([show(standard="active")]), "window")
        self.assertEqual(self.exercise([show(), show(tor="active")]), "window")
        self.assertEqual(self.exercise([show()], power_status=1), "refused")

    def test_inactive_failure_of_another_mode_is_not_relabelled_or_cleared(self):
        channel = Channel([tree("standard"), tree()])
        self.assertEqual(self.exercise([show(standard="active", tor="failed"),
                                       show(standard="done", tor="failed")], channel), "requested")
        self.assertEqual(len(channel.sent), 1)

    def test_refuse_spoofed_ambiguous_foreign_floating_or_hidden_views(self):
        variants = []
        for wrong in ({"pid": 303}, {"pid": True}, {"app_id": "ynx-tor"}, {"app_id": "ynx-standard;anything"},
                      {"shell": "xwayland"}, {"id": 1}, {"type": "floating_con"}):
            item = tree("standard")
            item["nodes"][1]["nodes"][1]["nodes"][0].update(wrong)
            variants.append(item)
        item = tree("standard")
        item["nodes"][1]["nodes"][1]["floating_nodes"] = [window("standard", id=122)]
        variants.append(item)
        item = tree("standard")
        item["nodes"][0]["nodes"][0]["nodes"] = [window("tor", id=181)]
        variants.append(item)
        item = tree("standard")
        item["nodes"][0]["nodes"][0]["focused"] = True
        variants.append(item)
        item = tree("standard")
        del item["nodes"][1]["nodes"][1]["num"]
        variants.append(item)
        for wrong in variants:
            channel = Channel([wrong])
            self.assertIn(self.exercise([show(standard="active")], channel), ("window", "display"))
            self.assertEqual(channel.sent, [])

    def test_unknown_status_wrong_peer_or_unconfirmed_close_never_powers_off(self):
        initial = show(standard='active')
        for data in (b'', b'Id=ynx-open@tor.service\n', initial+initial, initial.replace(b'User=ynx-standard',b'User=other'),
                     initial.replace(b'LoadState=loaded',b'LoadState=unknown')):
            channel = Channel([tree("standard")])
            self.assertNotEqual(self.exercise([data], channel), "requested")
            self.assertEqual(channel.sent, [])
        for channel in (Channel(pid=106), Channel(uid=os.getuid()+1)):
            self.assertEqual(self.exercise([initial], channel), "display")
            self.assertEqual(channel.sent, [])
        for reply in ([], [{"success": False}], [{"success": True}]*2):
            channel = Channel([tree("standard")], command=reply)
            self.assertEqual(self.exercise([initial], channel), "changed")
            self.assertEqual(len(channel.sent), 1)
        self.assertEqual(self.exercise([initial, show(standard="done")], Channel([tree('standard'), tree('tor')])), 'window')

    def test_dialog_cancel_never_closes_a_window_and_unknown_shutdown_recovers(self):
        button, note, gtk, glib = Mock(), Mock(), Mock(), Mock()
        dialog = gtk.MessageDialog.return_value
        dialog.run.return_value = gtk.ResponseType.CANCEL
        with patch.object(seat, "_request_poweroff") as action:
            seat._confirm_poweroff(button, Mock(), note, gtk, glib, Mock())
            action.assert_not_called()
            button.set_sensitive.assert_not_called()
            dialog.set_default_response.assert_called_once_with(gtk.ResponseType.CANCEL)
        dialog.run.return_value = gtk.ResponseType.OK
        glib.idle_add.side_effect = lambda callback, *args: callback(*args)
        for result in ("waiting", "failed", "unknown", "refused", "busy", "power_unconfirmed"):
            button.reset_mock()
            with patch.object(seat, "_request_poweroff", return_value=result), \
                    patch("threading.Thread", side_effect=lambda target, daemon: NS(start=target)):
                seat._confirm_poweroff(button, Mock(), note, gtk, glib, Mock())
            self.assertEqual([call.args for call in button.set_sensitive.call_args_list], [(False,), (True,)])

    def test_idle_display_read_timeout_rechecks_same_sessions_once(self):
        # A stalled TCG compositor can miss one read-only request. Both
        # snapshots and a fresh display read remain mandatory.
        class Busy(Channel):
            timed_out = False
            def recv(self, size):
                if not self.timed_out:
                    self.timed_out = True
                    raise TimeoutError
                return super().recv(size)
        channel = Busy([tree(), tree(), tree()])
        self.assertEqual(self.exercise([show(standard="done")], channel), "requested")
        self.assertEqual(channel.sent, [])
        self.assertEqual(len(self.queries), 3)
        changed = Busy([tree(), tree(), tree()])
        self.assertEqual(self.exercise([show(), show(tor="active")], changed), "changed")
        self.assertEqual(changed.sent, [])
        self.assertEqual(self.power, 0)
        busy = Channel([tree(), tree()])
        busy.recv = Mock(side_effect=TimeoutError)
        self.assertEqual(self.exercise([show()], busy), "busy")
        self.assertEqual(len(self.queries), 2)
        self.assertEqual(self.power, 0)

    def test_ambiguous_close_or_poweroff_never_replayed(self):
        class NoReply(Channel):
            def recv(self, size):
                if self.sent:
                    raise TimeoutError
                return super().recv(size)
        channel = NoReply([tree("standard")])
        self.assertEqual(self.exercise([show(standard="active")], channel), "busy")
        self.assertEqual(len(channel.sent), 1)
        self.assertEqual(self.power, 0)
        with patch.object(seat, "_close_windows"), patch.object(
                seat.subprocess, "run", side_effect=seat.subprocess.TimeoutExpired(OFF, 5)) as request:
            self.assertEqual(seat._request_poweroff(None), "power_unconfirmed")
            self.assertEqual(request.call_count, 1)


if __name__ == "__main__":
    unittest.main()
