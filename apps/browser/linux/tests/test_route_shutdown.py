"""Owned child SIGTERM lifecycle; GTK and guest boundaries are explicit doubles.

No network, systemd mutation, VM or real profile. The subprocess executes the
actual route.main and receives a real SIGTERM. Its loop is not a GTK runtime.
"""
import importlib.util
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time
from types import SimpleNamespace as NS
import types
import unittest
from unittest.mock import Mock, patch

SOURCE = Path(os.environ.get('YNX_ROUTE_SOURCE', str(Path(__file__).resolve().parents[1] / 'guest/route.py')))
OBSERVATIONS = []


def load_route():
    spec = importlib.util.spec_from_file_location('shutdown_actual_route', SOURCE)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def owned_child(directory, behavior):
    root = Path(directory)
    events = root / 'events.jsonl'
    def emit(event):
        with events.open('a') as out:
            out.write(json.dumps({'event': event}) + '\n')
            out.flush()
            os.fsync(out.fileno())

    route = load_route()
    route.check_isolated = lambda: None
    route.pwd.getpwuid = lambda _uid: NS(pw_name='ynx-standard')
    route.stat.S_ISSOCK = lambda _mode: True

    class Pipe:
        def readline(self, _limit):
            return b'unix:path=/owned-qa-bus\n'
        def close(self):
            emit('bus-pipe-closed')

    class Helper:
        stdout = Pipe()
        def poll(self):
            return None
        def terminate(self):
            emit('helper-term')
        def wait(self, timeout=None):
            emit('helper-reaped')
            return 0

    route.subprocess.Popen = lambda *args, **kwargs: Helper()
    route.start_input = lambda: None
    original_controller = route.Controller

    class Controller:
        def __init__(self, mode):
            emit('controller-created')
            self.window = None
        def close(self):
            emit('controller-closed')
            if behavior == 'after-loop':
                os.kill(os.getpid(), signal.SIGTERM)

    if hasattr(original_controller, 'request_shutdown'):
        Controller.request_shutdown = original_controller.request_shutdown
    route.Controller = Controller
    pending = []

    class Loop:
        PRIORITY_HIGH = -100
        @staticmethod
        def set_prgname(_):
            pass
        @staticmethod
        def set_application_name(_):
            pass
        @staticmethod
        def idle_add(callback, *args, **kwargs):
            emit('idle-queued')
            pending.append((callback, args))
            return len(pending)

    gi = types.ModuleType('gi')
    repository = types.ModuleType('gi.repository')
    repository.GLib = Loop
    gi.repository = repository
    sys.modules['gi'] = gi
    sys.modules['gi.repository'] = repository

    class Window:
        closed = False
        def close(self):
            emit('window-close')
            if behavior == 'refuse':
                emit('save-declined')
                return
            emit('profile-flushed')
            self.closed = True

    def run(_mode, controller):
        if behavior == 'before-loop':
            os.kill(os.getpid(), signal.SIGTERM)
            emit('before-window')
        controller.window = Window()
        if behavior in ('normal', 'after-loop'):
            controller.window.close()
        emit('ready')
        if behavior == 'error':
            raise RuntimeError('owned UI fixture failure')
        deadline = time.monotonic() + 4
        while not controller.window.closed and time.monotonic() < deadline:
            while pending:
                callback, args = pending.pop(0)
                callback(*args)
            time.sleep(.005)
        if not controller.window.closed:
            raise TimeoutError('owned test child exceeded its bound')
        emit('run-returned')

    ui = types.ModuleType('ui')
    browser = types.ModuleType('ui.browser')
    browser.run = run
    sys.modules['ui'] = ui
    sys.modules['ui.browser'] = browser
    os.environ['WAYLAND_DISPLAY'] = str(events)
    os.environ['XDG_RUNTIME_DIR'] = str(root)
    sys.argv = [str(SOURCE), 'standard']
    previous = signal.getsignal(signal.SIGTERM)
    route.main()
    emit('handler-restored' if signal.getsignal(signal.SIGTERM) is previous else 'handler-not-restored')
    emit('main-returned')


class ShutdownTests(unittest.TestCase):
    def run_child(self, behavior, send_term=False):
        with tempfile.TemporaryDirectory(prefix='ynx-route-stop-') as name:
            root = Path(name)
            (root / 'events.jsonl').touch()
            home = root / 'home'
            home.mkdir()
            env = dict(os.environ, HOME=str(home), YNX_ROUTE_SOURCE=str(SOURCE), PYTHONDONTWRITEBYTECODE='1')
            with (root / 'out').open('wb') as out, (root / 'err').open('wb') as err:
                proc = subprocess.Popen([sys.executable, '-B', __file__, '--owned-child', name, behavior],
                                        env=env, stdout=out, stderr=err)
                try:
                    deadline = time.monotonic() + 2
                    while proc.poll() is None and time.monotonic() < deadline:
                        if '"ready"' in (root / 'events.jsonl').read_text():
                            break
                        time.sleep(.005)
                    if send_term:
                        self.assertIsNone(proc.poll(), (root / 'err').read_text())
                        proc.send_signal(signal.SIGTERM)
                    if behavior == 'refuse':
                        deadline = time.monotonic() + .4
                        while proc.poll() is None and time.monotonic() < deadline:
                            if 'save-declined' in (root / 'events.jsonl').read_text():
                                break
                            time.sleep(.005)
                        alive_after_refusal = proc.poll() is None
                        if alive_after_refusal:
                            proc.kill()  # Only this test-owned child, as a bounded service-stop analogue.
                    code = proc.wait(timeout=2)
                finally:
                    if proc.poll() is None:
                        proc.kill()
                        proc.wait(timeout=2)
            events = [json.loads(line)['event'] for line in (root / 'events.jsonl').read_text().splitlines()]
            OBSERVATIONS.append({'behavior': behavior, 'exit': code, 'events': events,
                                 'ownedPID': proc.pid, 'reaped': proc.returncode is not None,
                                 'signal': 'SIGTERM' if send_term else 'self-SIGTERM' if behavior in ('before-loop', 'after-loop') else None,
                                 'aliveAfterRefusal': locals().get('alive_after_refusal')})
            return code, events, (root / 'err').read_text(), locals().get('alive_after_refusal')

    def test_real_term_uses_normal_close_before_controller_and_helpers(self):
        code, events, error, _ = self.run_child('term', send_term=True)
        self.assertEqual(code, 0, error)
        self.assertLess(events.index('profile-flushed'), events.index('controller-closed'))
        self.assertLess(events.index('controller-closed'), events.index('helper-reaped'))
        self.assertEqual(events[-2:], ['handler-restored', 'main-returned'])

    def test_normal_window_close_keeps_original_cleanup_and_handler(self):
        code, events, error, _ = self.run_child('normal')
        self.assertEqual(code, 0, error)
        self.assertEqual(events.count('profile-flushed'), 1)
        self.assertEqual(events[-2:], ['handler-restored', 'main-returned'])

    def test_term_before_main_loop_is_queued_until_window_exists(self):
        code, events, error, _ = self.run_child('before-loop')
        self.assertEqual(code, 0, error)
        self.assertLess(events.index('idle-queued'), events.index('before-window'))
        self.assertLess(events.index('before-window'), events.index('window-close'))
        self.assertIn('profile-flushed', events)

    def test_term_after_main_loop_does_not_reopen_or_interrupt_final_cleanup(self):
        code, events, error, _ = self.run_child('after-loop')
        self.assertEqual(code, 0, error)
        self.assertEqual(events.count('window-close'), 1)
        self.assertEqual(events.count('profile-flushed'), 1)
        self.assertLess(events.index('run-returned'), events.index('idle-queued'))
        self.assertLess(events.index('idle-queued'), events.index('helper-reaped'))
        self.assertEqual(events[-2:], ['handler-restored', 'main-returned'])

    def test_original_ui_failure_stays_nonzero_and_runs_cleanup(self):
        code, events, error, _ = self.run_child('error')
        self.assertEqual(code, 1)
        self.assertIn('owned UI fixture failure', error)
        self.assertIn('controller-closed', events)
        self.assertIn('helper-reaped', events)
        self.assertNotIn('main-returned', events)

    def test_refused_close_is_not_promoted_to_success(self):
        code, events, _error, alive = self.run_child('refuse', send_term=True)
        self.assertTrue(alive)
        self.assertIn('save-declined', events)
        self.assertNotIn('profile-flushed', events)
        self.assertNotIn('main-returned', events)
        self.assertEqual(code, -signal.SIGKILL)

    def test_before_attach_remembers_shutdown_without_busy_loop(self):
        route = load_route()
        ctl = object.__new__(route.Controller)
        ctl.window = None
        self.assertTrue(hasattr(ctl, 'request_shutdown'), 'route lacks a normal shutdown entry')
        self.assertFalse(ctl.request_shutdown())
        self.assertTrue(ctl._shutdown_requested)
        loop = NS(io_add_watch=Mock(return_value=1), idle_add=Mock(return_value=2),
                  PRIORITY_DEFAULT=0, PRIORITY_HIGH=-100, IO_IN=1)
        ctl.opener = NS(fileno=lambda: 3)
        ctl._watch_channel = Mock()
        repository = types.ModuleType('gi.repository')
        repository.GLib = loop
        with patch.dict(sys.modules, {'gi.repository': repository}):
            ctl.attach(Mock())
        loop.idle_add.assert_called_once_with(ctl.request_shutdown, priority=-100)
        self.assertIsNotNone(ctl.window)

    def test_shutdown_keeps_transport_until_normal_close_owns_cleanup(self):
        route = load_route()
        ctl = object.__new__(route.Controller)
        ctl.window = Mock()
        ctl.channel = Mock()
        ctl._drop = Mock()
        self.assertTrue(hasattr(ctl, 'request_shutdown'), 'route lacks a normal shutdown entry')
        self.assertFalse(ctl.request_shutdown())
        ctl.window.close.assert_called_once_with()
        ctl.channel.close.assert_not_called()
        ctl._drop.assert_not_called()

    def test_existing_unit_order_graph_has_no_cycle_or_new_service_pull(self):
        units = SOURCE.parent / 'units'
        for mode in ('standard', 'tor', 'nym', 'chain'):
            graph = {}
            for path in units.glob('*'):
                if path.suffix not in ('.service', '.socket'):
                    continue
                name = path.name.replace('@.', '@' + mode + '.')
                lines = path.read_text().split('[Service]', 1)[0].split('[Socket]', 1)[0].splitlines()
                for line in lines:
                    if line.startswith('After='):
                        for before in line.split('=', 1)[1].split():
                            graph.setdefault(before.replace('%i', mode), set()).add(name)
                    elif line.startswith('Before='):
                        for after in line.split('=', 1)[1].split():
                            graph.setdefault(name, set()).add(after.replace('%i', mode))
                if name.endswith('.socket'):
                    graph.setdefault(name, set()).add(name[:-7] + '.service')
            def visit(node, stack, complete):
                self.assertNotIn(node, stack, 'explicit/same-name socket ordering cycle')
                if node in complete:
                    return
                for child in graph.get(node, ()):
                    visit(child, stack | {node}, complete)
                complete.add(node)
            complete = set()
            for node in graph:
                visit(node, set(), complete)
            service = units / 'ynx-open@.service'
            text = service.read_text()
            self.assertNotIn('Requires=ynx-net@%i.service', text)
            self.assertNotIn('Wants=ynx-net@%i.service', text)
            self.assertNotIn('ExecStartPre=', text)

    def test_service_only_orders_existing_transport_and_retains_failure_semantics(self):
        service = SOURCE.parent / 'units/ynx-open@.service'
        text = service.read_text()
        unit = text.split('[Service]', 1)[0]
        after = next(line for line in unit.splitlines() if line.startswith('After=')).split('=', 1)[1].split()
        self.assertIn('ynx-net@%i.service', after)
        requires = next(line for line in unit.splitlines() if line.startswith('Requires=')).split('=', 1)[1].split()
        self.assertNotIn('ynx-net@%i.service', requires)
        self.assertIn('TimeoutStopSec=14', text)
        self.assertIn('KillMode=mixed', text)
        self.assertNotIn('SuccessExitStatus=', text)
        self.assertNotIn('ExecStop=', text)


if __name__ == '__main__':
    if len(sys.argv) == 4 and sys.argv[1] == '--owned-child':
        owned_child(sys.argv[2], sys.argv[3])
    else:
        unittest.main()
