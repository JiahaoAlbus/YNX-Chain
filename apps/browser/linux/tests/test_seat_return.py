"""Offline compositor-event/guard tests. No GUI, Sway process, VM or network."""
import importlib.util
import json
import os
from pathlib import Path
import struct
import unittest
from types import SimpleNamespace as NS
from unittest.mock import Mock, patch

SOURCE = Path(os.environ.get('YNX_SEAT_SOURCE', str(Path(__file__).resolve().parents[1] / 'guest/desktop/seat.py')))
spec = importlib.util.spec_from_file_location('actual_seat_return', SOURCE)
seat = importlib.util.module_from_spec(spec)
spec.loader.exec_module(seat)
OWN_PID = 900


def view(identity, app, focused=False, pid=901):
    return dict(id=identity, type='con', app_id=app, pid=pid, focused=focused,
                nodes=[], floating_nodes=[], name='synthetic QA title, never used')


def tree(number=1, windows=(), floating=()):
    workspaces = []
    for num in (1, 2, 3, 4, 5):
        leaves = list(windows) if num == number else []
        floats = list(floating) if num == number else []
        if num == 4:
            leaves.append(view(400, 'ynx-seat', pid=OWN_PID))
        focused = num == number and not any(x.get('focused') for x in leaves + floats)
        workspaces.append(dict(id=num * 10, type='workspace', num=num, focused=focused,
                               nodes=leaves, floating_nodes=floats))
    return dict(id=1, type='root', nodes=[dict(id=2, type='output', nodes=workspaces)])


def with_scratch(current):
    # Debian 13 Sway1.10.1 actual tree shape: synthetic output/workspace IDs
    # are positive but the internal workspace omits num entirely.
    scratch = dict(id=2147483646, type='workspace', name='__i3_scratch', focused=False,
                   nodes=[], floating_nodes=[view(9100, 'ynx-tor')])
    current['nodes'].insert(0, dict(id=2147483647, type='output', name='__i3',
                                    focused=False, nodes=[scratch], floating_nodes=[]))
    return current


def event(change, identity=100, app='ynx-standard'):
    return dict(change=change, container=view(identity, app, change == 'focus'))


class LaunchNoticeTests(unittest.TestCase):
    def setUp(self):
        self.active = True
        self.sensitive = True
        self.handlers, self.timers, self.calls = {}, {}, []
        def schedule(delay, callback):
            self.assertEqual(delay, 8)
            self.timers[len(self.calls)] = callback
            return len(self.calls)
        window = NS(connect=self.handlers.__setitem__, is_active=lambda: self.active)
        shutdown = NS(get_sensitive=lambda: self.sensitive)
        loop = NS(timeout_add_seconds=schedule, source_remove=self.timers.pop)
        self.note = dict(text="back", name="message")
        note = NS(get_name=lambda: self.note["name"], set_name=lambda name: self.note.update(name=name),
                  set_text=lambda text: self.note.update(text=text))
        self.enterContext(patch.object(seat, "open_window", self.calls.append))
        self.start = seat._bind_launch(window, shutdown, note, "back", seat.MODES, loop)

    def test_leaving_and_returning_clears_only_launch_notice(self):
        self.start(None, "nym")
        self.start(None, "nym")
        self.assertEqual(self.calls, ["nym"])
        self.assertIn("Nym", self.note["text"])
        self.active = False
        self.handlers["focus-out-event"](None, None)
        self.assertFalse(self.timers)
        self.active = True
        self.handlers["focus-in-event"](None, None)
        self.assertEqual(self.note["text"], "back")
        self.start(None, "nym")
        self.assertEqual(self.calls, ["nym", "nym"])
        self.sensitive = False
        self.note.update(text="shutdown", name="message")
        self.handlers["focus-out-event"](None, None)
        self.handlers["focus-in-event"](None, None)
        self.assertEqual(self.note["text"], "shutdown")

    def test_timeout_only_suggests_retry_while_still_at_chooser(self):
        self.start(None, "tor")
        self.active = False
        self.assertFalse(self.timers.pop(1)())
        self.assertEqual(self.note["text"], "back")
        self.active = True
        self.start(None, "tor")
        self.assertFalse(self.timers.pop(2)())
        self.assertIn("重试", self.note["text"])
        self.assertEqual(self.calls, ["tor", "tor"])
        self.handlers["focus-in-event"](None, None)
        self.assertEqual(self.note["text"], "back")

    def test_failed_request_and_shutdown_are_not_overridden(self):
        with patch.object(seat, "open_window", side_effect=OSError("not available")):
            self.start(None, "standard")
        self.assertIn("未能打开", self.note["text"])
        self.assertFalse(self.timers)
        self.handlers["focus-in-event"](None, None)
        self.assertIn("未能打开", self.note["text"])
        self.sensitive = False
        self.start(None, "standard")
        self.assertFalse(self.calls)


class DesktopModeTests(unittest.TestCase):
    def test_small_firmware_display_selects_only_a_reported_pair(self):
        current = dict(width=640, height=505)
        screen = dict(active=True, scale=1.0, current_mode=current,
                      modes=[current, dict(width=1280, height=800), dict(width=1440, height=900)])
        seat_event = NS(request=Mock(return_value=[screen]), command=Mock())
        seat.SelectorEvents.fit_console(seat_event)
        seat_event.request.assert_called_once_with(3)
        seat_event.command.assert_called_once_with('output * mode 1440x900')
        seat_event.command.reset_mock()
        screen['modes'].pop()
        seat.SelectorEvents.fit_console(seat_event)
        seat_event.command.assert_called_once_with('output * mode 1280x800')

    def test_keep_usable_multimonitor_unlisted_scaled_or_inactive_displays(self):
        small = dict(width=640, height=505)
        good = dict(width=1280, height=800)
        screen = dict(active=True, scale=1, current_mode=small, modes=[good])
        for outputs in ([dict(screen, current_mode=good)], [dict(screen, scale=2)],
                        [screen, screen], [dict(screen, modes=[small])], [dict(screen, active=False)],
                        [dict(screen, modes=[dict(width='1280', height=800)])], None, []):
            event = NS(request=Mock(return_value=outputs), command=Mock())
            seat.SelectorEvents.fit_console(event)
            event.command.assert_not_called()


class FocusReturnTests(unittest.TestCase):
    def setUp(self):
        self.assertTrue(hasattr(seat, 'ReturnToSelector'), 'No compositor close/focus subscription handler')
        self.query = Mock(return_value=tree())
        self.command = Mock()
        self.handler = seat.ReturnToSelector(self.query, self.command, OWN_PID)

    def focus(self, identity=100, app='ynx-standard'):
        self.handler.event(3, event('focus', identity, app))

    def test_last_current_window_returns_by_server_guard_only_once(self):
        self.focus()
        self.handler.event(3, event('close'))
        self.command.assert_called_once_with('[pid=900 app_id="__focused__"] focus')
        self.handler.event(3, event('close'))
        self.assertEqual(self.command.call_count, 1)

    def test_current_returns_with_sway_internal_scratch_output(self):
        self.query.return_value = with_scratch(tree(2))
        self.focus(200, 'ynx-tor')
        self.handler.event(3, event('close', 200, 'ynx-tor'))
        self.command.assert_called_once_with('[pid=900 app_id="__focused__"] focus')

    def test_scratch_never_supplies_focus_or_visible_selector_identity(self):
        focused = with_scratch(tree())
        focused['nodes'][0]['nodes'][0]['focused'] = True
        with self.assertRaises(ValueError):
            seat.layout(focused, OWN_PID)
        hidden_selector = with_scratch(tree())
        real_output = hidden_selector['nodes'][1]
        real_output['nodes'][3]['nodes'] = []
        hidden_selector['nodes'][0]['nodes'][0]['floating_nodes'].append(view(9101, 'ynx-seat', pid=OWN_PID))
        with self.assertRaises(ValueError):
            seat.layout(hidden_selector, OWN_PID)
        unnamed_visible = with_scratch(tree())
        del unnamed_visible['nodes'][1]['nodes'][0]['num']
        with self.assertRaises(ValueError):
            seat.layout(unnamed_visible, OWN_PID)

    def test_sway_scratch_with_initial_no_focus_then_real_focus_close_sequence(self):
        initial = with_scratch(tree(4))
        for workspace in initial['nodes'][1]['nodes']:
            workspace['focused'] = False
        self.handler.seed(initial)
        self.assertIsNone(self.handler.last_focus)
        self.focus(200, 'ynx-tor')
        self.query.return_value = with_scratch(tree(2))
        self.handler.event(3, event('close', 200, 'ynx-tor'))
        self.assertEqual(self.command.call_count, 1)
        self.focus(100, 'ynx-standard')
        self.focus(300, 'ynx-nym')
        self.handler.event(3, event('close', 100, 'ynx-standard'))
        self.assertEqual(self.command.call_count, 1)
        self.query.return_value = with_scratch(tree(3))
        self.handler.event(3, event('close', 300, 'ynx-nym'))
        self.assertEqual(self.command.call_count, 2)
        self.focus(201, 'ynx-tor')
        self.query.return_value = with_scratch(tree(2, [view(200, 'ynx-tor', True)]))
        self.handler.event(3, event('close', 201, 'ynx-tor'))
        self.assertEqual(self.command.call_count, 2)
        self.focus(200, 'ynx-tor')
        self.query.return_value = with_scratch(tree(2))
        self.handler.event(3, event('close', 200, 'ynx-tor'))
        self.assertEqual(self.command.call_count, 3)

    def test_all_enabled_routes_retain_fixed_workspace_contract(self):
        for mode, (_, number) in seat.MODES.items():
            self.command.reset_mock()
            self.query.return_value = tree(number)
            self.focus(100 + number, 'ynx-' + mode)
            self.handler.event(3, event('close', 100 + number, 'ynx-' + mode))
            self.command.assert_called_once()

    def test_existing_foreground_can_be_seeded_but_early_unmapped_selector_is_not_assumed(self):
        self.handler.seed(tree(1, [view(100, 'ynx-standard', True)]))
        self.handler.event(3, event('close'))
        self.command.assert_called_once()
        self.command.reset_mock()
        fresh = seat.ReturnToSelector(self.query, self.command, OWN_PID)
        fresh.seed(dict(id=1, nodes=[]))
        fresh.event(3, event('close'))
        self.command.assert_not_called()
        fresh.event(3, event('focus'))
        fresh.event(3, event('close'))
        self.command.assert_called_once()

    def test_background_close_does_not_query_or_refocus(self):
        self.focus(200, 'ynx-tor')
        self.handler.event(3, event('close'))
        self.query.assert_not_called()
        self.command.assert_not_called()

    def test_user_workspace_switch_invalidates_previous_foreground(self):
        self.focus()
        self.handler.event(0, dict(change='focus', current=dict(num=3)))
        self.handler.event(3, event('close'))
        self.query.assert_not_called()
        self.command.assert_not_called()

    def test_fresh_workspace_or_window_wins_over_old_focus_event(self):
        self.focus()
        self.query.return_value = tree(2, [view(200, 'ynx-tor', True)])
        self.handler.event(3, event('close'))
        self.command.assert_not_called()

    def test_other_tiled_floating_or_unknown_placeholder_prevents_return(self):
        for windows, floating in [([view(101, 'ynx-standard', True)], []),
                                  ([], [view(102, 'dialog', True)]),
                                  ([dict(id=103, type='con', nodes=[], floating_nodes=[])], [])]:
            self.focus()
            self.query.return_value = tree(1, windows, floating)
            self.handler.event(3, event('close'))
        self.command.assert_not_called()

    def test_selector_missing_wrong_pid_or_ambiguous_tree_is_unknown(self):
        missing = tree()
        missing['nodes'][0]['nodes'][3]['nodes'] = []
        wrong = tree()
        wrong['nodes'][0]['nodes'][3]['nodes'][0]['pid'] = OWN_PID + 1
        duplicate = tree()
        duplicate['nodes'][0]['nodes'][3]['nodes'].append(view(401, 'ynx-seat', pid=OWN_PID))
        for current in (missing, wrong, duplicate, dict(id=1, nodes='bad')):
            self.focus()
            self.query.return_value = current
            self.handler.event(3, event('close'))
        self.command.assert_not_called()

    def test_failed_query_or_command_never_falls_back_to_workspace_command(self):
        self.focus()
        self.query.side_effect = TimeoutError('owned fixture')
        self.handler.event(3, event('close'))
        self.command.assert_not_called()
        self.query.side_effect = None
        self.focus()
        self.command.side_effect = ValueError('owned command refusal')
        self.handler.event(3, event('close'))
        self.assertEqual(self.command.call_count, 1)
        self.assertNotIn('workspace', self.command.call_args.args[0])

    def test_titles_new_moves_or_foreign_close_do_not_trigger_focus(self):
        self.focus()
        for change in ('title', 'new', 'move', 'urgent'):
            self.handler.event(3, event(change))
        self.handler.event(3, event('close', app='foreign-app'))
        self.handler.event(3, dict(change='close', container=[]))
        self.command.assert_not_called()

    def test_switch_between_query_and_command_is_blocked_by_native_criterion_model(self):
        # Model the two reviewed Sway versions' public source semantics. This
        # does not execute Sway: actual server/input ordering remains VM QA.
        for active_app in ('ynx-standard', 'ynx-tor', 'ynx-nym', 'unrelated-app', None):
            allowed = []
            def native_guard(command):
                self.assertEqual(command, '[pid=900 app_id="__focused__"] focus')
                if active_app is None or active_app == 'ynx-seat':
                    allowed.append(True)
            self.handler.command = native_guard
            self.focus()
            self.handler.event(3, event('close'))
            self.assertEqual(bool(allowed), active_app is None)

    def test_selector_already_current_does_not_refocus(self):
        self.focus()
        self.query.return_value = tree(4)
        self.handler.event(3, event('close'))
        self.command.assert_not_called()


class IpcBoundsTests(unittest.TestCase):
    def setUp(self):
        self.assertTrue(hasattr(seat, 'SelectorEvents'), 'No bounded compositor event receiver')
        self.monitor = object.__new__(seat.SelectorEvents)
        self.monitor.loop = NS(IO_IN=1, IO_HUP=2, IO_ERR=4, IO_NVAL=8, source_remove=Mock())
        self.monitor.source = 12
        self.monitor.channel = Mock()
        self.monitor.handler = NS(event=Mock())
        self.monitor.buffer = bytearray()

    def packet(self, kind, payload):
        return seat.SelectorEvents.packet(kind, json.dumps(payload).encode())

    def test_partial_frames_dispatch_once_without_unbounded_polling(self):
        packet = self.packet(0x80000003, event('focus'))
        self.monitor.channel.recv.side_effect = [packet[:5], packet[5:]]
        self.assertTrue(self.monitor.drain(None, 1))
        self.monitor.handler.event.assert_not_called()
        self.assertTrue(self.monitor.drain(None, 1))
        self.monitor.handler.event.assert_called_once()

    def test_hup_shutdown_oversize_bad_magic_or_bad_json_stop_without_focus(self):
        for condition, raw in [(2, b''), (1, self.packet(0x80000006, {'change': 'exit'})),
                               (1, seat.IPC_HEADER.pack(b'i3-ipc', seat.IPC_LIMIT + 1, 3)),
                               (1, b'badipc' + struct.pack('=II', 0, 3)),
                               (1, seat.SelectorEvents.packet(0x80000003, b'{'))]:
            self.setUp()
            channel = self.monitor.channel
            channel.recv.return_value = raw
            self.assertFalse(self.monitor.drain(None, condition))
            self.monitor.handler.event.assert_not_called()
            channel.close.assert_called_once()
            self.assertIsNone(self.monitor.source)

    def test_reply_has_total_read_budget_not_per_byte_renewal(self):
        channel = Mock()
        channel.recv.return_value = b'i3'
        with patch.object(seat.time, 'monotonic', side_effect=[0, .3, .6]):
            with self.assertRaises(TimeoutError):
                seat.SelectorEvents.reply(channel, 7)
        self.assertEqual(channel.recv.call_count, 1)

    def test_wrong_reply_kind_is_rejected_before_json(self):
        channel = Mock()
        channel.recv.return_value = seat.IPC_HEADER.pack(b'i3-ipc', 0, 5)
        with self.assertRaises(ValueError):
            seat.SelectorEvents.reply(channel, 7)

    def test_unknown_version_or_boolean_version_never_opens_subscription(self):
        uid = os.getuid()
        directory = NS(st_mode=0o040700, st_uid=uid)
        endpoint = NS(st_mode=0o140600, st_uid=uid)
        for version in [dict(major=1, minor=12, patch=0), dict(major=1, minor=10, patch=True), []]:
            with patch.dict(os.environ, {'SWAYSOCK': '/run/ynx-seat/sway.sock'}), \
                 patch.object(Path, 'lstat', side_effect=[directory, endpoint]), \
                 patch.object(seat.SelectorEvents, 'request', return_value=version), \
                 patch.object(seat.SelectorEvents, 'connect') as connect:
                with self.assertRaises(ValueError):
                    seat.SelectorEvents(self.monitor.loop)
                connect.assert_not_called()

    def test_foreign_socket_peer_is_closed(self):
        monitor = object.__new__(seat.SelectorEvents)
        monitor.path = Path('/run/ynx-seat/sway.sock')
        channel = Mock()
        channel.getsockopt.return_value = struct.pack('3i', 88, os.getuid() + 1, 1)
        with patch.object(seat.socket, 'socket', return_value=channel), \
             patch.object(seat.socket, 'SO_PEERCRED', 17, create=True):
            with self.assertRaises(ValueError):
                monitor.connect()
        channel.close.assert_called_once()

    def test_event_burst_is_bounded_and_closes_the_monitor(self):
        packet = self.packet(0x80000003, event('title'))
        self.monitor.channel.recv.return_value = packet * 65
        self.assertFalse(self.monitor.drain(None, 1))
        self.assertEqual(self.monitor.handler.event.call_count, 64)
        self.assertIsNone(self.monitor.channel)

    def test_startup_requires_a_choice_and_keeps_shortcuts_and_poweroff(self):
        code = SOURCE.read_text()
        self.assertNotIn('GLib.idle_add(start, "standard")', code)
        self.assertIn('["/usr/bin/systemctl", "poweroff", "--no-ask-password"]', code)
        config = SOURCE.with_name('sway.conf').read_text()
        self.assertIn('bindsym Ctrl+Mod1+0 workspace number 4', config)
        for key, mode in (('s', 'standard'), ('t', 'tor'), ('n', 'nym')):
            self.assertIn(f'bindsym Ctrl+Mod1+{key} exec /usr/bin/python3 -I -B '
                          f'/usr/lib/ynx-browser/guest/desktop/seat.py {mode}', config)
        self.assertNotIn('SWAYSOCK', config)


if __name__ == '__main__':
    unittest.main()
