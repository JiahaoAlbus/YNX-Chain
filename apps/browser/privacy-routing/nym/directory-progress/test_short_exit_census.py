"""Real harmless short-child RED/GREEN and deterministic census boundaries; no network."""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import threading
import time
import types
import unittest

HERE = Path(__file__).resolve().parent
QA = HERE.parent / 'qa-glue'
GUARD = Path('@LOCAL_WORK_VOLUME@/YNX-large-work/coordination-v5-20261031/owners/P05/privacy-routing/nym-qa-cdn-fullfeature-20261108/run_fullfeature_v4.py')
OUTPUT = None
REAL_CHILDREN = []


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


adapter = load('short_exit_census', QA / 'short_exit_census.py')


def owner(guard):
    return guard.Build({'requestedLimitsNotYetGranted': {'aggregateSeconds': 1800, 'cleanupReserveSeconds': 15}},
                       OUTPUT, time.monotonic())


def row(pid=22001, group=22001, parent=1, start='inert-original-birth', rss=12345):
    return {'pid': pid, 'pgid': group, 'ppid': parent, 'start': start, 'rss': rss}


class FakeChild:
    pid = 22001

    def __init__(self, live=False):
        self.returncode = None
        self._waitpid_lock = threading.Lock()
        self.live = live
        self.waited = False

    def poll(self):
        assert not self._waitpid_lock.locked(), 'poll was called inside non-reentrant identity lock'
        if not self.live:
            self.returncode = 0
        return self.returncode

    def wait(self, timeout):
        assert not self._waitpid_lock.locked(), 'wait was called inside non-reentrant identity lock'
        if self.returncode is None:
            raise subprocess.TimeoutExpired('inert', timeout)
        self.waited = True
        return self.returncode


class CensusTests(unittest.TestCase):
    def scripted(self, snapshots, child=None):
        guard = load('guard_scripted_' + str(id(snapshots)), GUARD)
        calls = []

        def census():
            item = snapshots[len(calls)]
            calls.append(item)
            if isinstance(item, Exception):
                raise item
            return {r['pid']: dict(r) for r in item}

        guard.processes = census
        obj = owner(adapter.adapt(guard))
        child = child or FakeChild()
        obj.children.append(child)
        obj.groups.add(child.pid)
        return obj, child, calls

    def test_two_fresh_complete_zero_snapshots(self):
        obj, child, calls = self.scripted([[row()], [row()], [], []])
        obj.adopt_original(child)
        self.assertEqual(obj.owned(), [])
        self.assertEqual(len(calls), 4)  # adoption, conflicting old census, two NEW censuses
        self.assertTrue(child.waited)
        self.assertEqual(obj.groups, {child.pid})
        self.assertEqual(obj.identities, {})

    def test_live_original_still_returns_original_rss_rows(self):
        obj, child, calls = self.scripted([[row()], [row()]], FakeChild(live=True))
        obj.adopt_original(child)
        self.assertEqual(obj.owned(), [row()])
        self.assertEqual(obj.owned.__self__.identities[child.pid], row()['start'])
        self.assertFalse(obj._recovery_used)
        self.assertFalse(child.waited)

    def test_nonempty_unknown_or_reused_fresh_groups_refused(self):
        for fresh in ([row(pid=22002)], [row(start='different-birth')],
                      [row(pid=22002, group=22002, parent=22001)]):
            with self.subTest(fresh=fresh):
                # The escaped descendant is visible in the failed snapshot as well.
                first = [row()] + (fresh if fresh[0]['pgid'] != 22001 else [])
                obj, child, _ = self.scripted([[row()], first, fresh, []])
                obj.adopt_original(child)
                with self.assertRaises(RuntimeError):
                    obj.owned()
                self.assertEqual(obj.groups, {22001})

    def test_second_zero_sample_is_required(self):
        obj, child, calls = self.scripted([[row()], [row()], [], [row(pid=22002)]])
        obj.adopt_original(child)
        with self.assertRaises(RuntimeError):
            obj.owned()
        self.assertEqual(len(calls), 4)

    def test_read_or_birth_failures_are_not_swallowed(self):
        for snapshots in ([[row()], [row()], OSError('local-census-failure')],
                          [[row()], [row(start='changed-before-poll')]],
                          [[]]):
            with self.subTest(snapshots=snapshots):
                obj, child, _ = self.scripted(snapshots)
                with self.assertRaises((RuntimeError, OSError)):
                    obj.adopt_original(child)
                    obj.owned()

    def test_reaped_before_birth_and_missing_wait_proof_refused(self):
        child = FakeChild()
        child.returncode = 0
        obj, child, calls = self.scripted([], child)
        with self.assertRaisesRegex(RuntimeError, 'before reap'):
            obj.adopt_original(child)
        self.assertEqual(calls, [])
        obj, child, _ = self.scripted([[row()], [row()]])
        obj.adopt_original(child)
        child.wait = lambda timeout: 7
        with self.assertRaises(RuntimeError):
            obj.owned()

    def test_unknown_original_and_group_tracking_remain(self):
        obj, child, calls = self.scripted([[row()], [], [], []], FakeChild(live=True))
        obj.adopt_original(child)
        with self.assertRaises(RuntimeError):
            obj.owned()
        self.assertEqual(len(calls), 2)
        self.assertEqual(obj.groups, {child.pid})

    def real_race(self, corrected):
        guard = load('guard_real_' + str(corrected), GUARD)
        obj = owner(adapter.adapt(guard) if corrected else guard)
        child = subprocess.Popen(['/bin/sh', '-c', 'read ready; exit 0'], stdin=subprocess.PIPE,
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
        obj.children.append(child)
        obj.groups.add(child.pid)
        try:
            if corrected:
                obj.adopt_original(child)
            original_poll = child.poll
            sent = False

            def poll_after_snapshot():
                nonlocal sent
                if not sent:
                    sent = True
                    child.stdin.write(b'finish\n')
                    child.stdin.close()
                    child.wait(timeout=2)
                return original_poll()

            child.poll = poll_after_snapshot
            if corrected:
                self.assertEqual(obj.owned(), [])
                self.assertTrue(obj._recovery_used)
                outcome = 'original-wait-and-two-fresh-zero-censuses'
            else:
                with self.assertRaisesRegex(RuntimeError, 'no live original identity anchor'):
                    obj.owned()
                outcome = 'RED-original-snapshot-before-poll-anchor-error'
            REAL_CHILDREN.append({'pid': child.pid, 'PGID': child.pid, 'originalWait': child.wait(timeout=2),
                                  'reaped': True, 'outcome': outcome})
        finally:
            if child.returncode is None:
                child.stdin.close()
                child.wait(timeout=2)

    def test_actual_short_child_deterministic_red_then_green(self):
        self.real_race(False)
        self.real_race(True)

    def test_actual_child_constructor_registers_before_first_poll(self):
        guard = load('guard_constructor', GUARD)
        guarded = adapter.adapt(guard)
        load('qa_directory_capture', QA / 'qa_directory_capture.py')
        glue = load('mac_cdn_exit_census_executor', QA / 'mac_cdn_exit_census_executor.py')
        r2 = load('r2_constructor', GUARD.parent.parent.parent / 'r2-20261107/nym/r2_executor.py')
        glue.configure(r2, guarded, types.SimpleNamespace(facts=lambda: {}), Path('/usr/bin/true'))
        test_owner = types.SimpleNamespace(out=OUTPUT, environment={'PATH': '/usr/bin:/bin'}, children=[], event=lambda *_: None)
        child = r2.Child(test_owner, 'local-short-command', ['/usr/bin/true'], 1024)
        try:
            self.assertIsNotNone(child.custodian._birth)
            self.assertEqual(child.custodian._birth[:2], (child.pid, child.pid))
            code = child.process.wait(timeout=2)
            for thread in child.threads:
                thread.join(timeout=2)
                self.assertFalse(thread.is_alive())
            self.assertEqual(code, 0)
            self.assertTrue(all(child.closed) and all(child.eof))
            self.assertEqual(child.custodian.owned(), [])
            REAL_CHILDREN.append({'pid': child.pid, 'PGID': child.pid, 'originalWait': code, 'reaped': True,
                                  'outcome': 'actual-Child-constructor-birth-before-caller-poll'})
        finally:
            child.process.wait(timeout=2)

    def test_original_guard_and_single_line_constructor_delta(self):
        self.assertEqual(hashlib.sha256(GUARD.read_bytes()).hexdigest(), adapter.GUARD_SHA256)
        old = (QA / 'mac_cdn_fresh_executor.py').read_text()
        new = (QA / 'mac_cdn_exit_census_executor.py').read_text()
        hook = '            self.custodian.adopt_original(self.process)\n'
        self.assertEqual(new.replace(hook, ''), old)
        self.assertEqual(new.count(hook), 1)
        self.assertLess(new.index(hook), new.index('if os.getpgid(self.pid)'))

    def test_successor_uses_adapter_before_original_child_factory(self):
        runner = load('normal_fresh_route_ca180_rebound_census', HERE / 'normal_fresh_route_ca180_rebound_census.py')
        deps = runner.load_dependencies()
        adapted = deps['short_exit_census'].adapt(deps['normal_guard'])
        self.assertTrue(hasattr(adapted.Build, 'adopt_original'))
        code = Path(runner.__file__).read_text()
        begin = code.index('def execute(')
        adoption = code.index("guard = deps['short_exit_census'].adapt(guard)", begin)
        self.assertLess(adoption, code.index('make = glue.configure(', begin))
        old = (HERE / 'normal_fresh_route_ca180_rebound.py').read_text()
        expected = old.replace("'owned_lifecycle': (NYM/'qa-glue/mac_cdn_fresh_executor.py', '8a9e3955d5481efbf3a25b6b70b75ad0edb8a109b73007e83b1cd077f639c8f8')", "'owned_lifecycle': (NYM/'qa-glue/mac_cdn_exit_census_executor.py', '8a2160a545b8a4924d617a461d986e29412192bb2a3751d550d0dfbc0731bdd1')")
        needle = " 'normal_guard': (PR/'nym-qa-cdn-fullfeature-20261108/run_fullfeature_v4.py', 'b66d0f7e39649885d38281ad44edec5720e2105dff87f052309779653414cb05'),\n"
        expected = expected.replace(needle, needle + " 'short_exit_census': (NYM/'qa-glue/short_exit_census.py', '7ca98bcf4519efe66a5339a1abd5216bc4c865cd861be0837819813d3fc091ba'),\n")
        needle = "    r2, guard, glue, capture = (deps[k] for k in ('normal_r2','normal_guard','owned_lifecycle','normal_capture'))\n"
        expected = expected.replace(needle, needle + "    guard = deps['short_exit_census'].adapt(guard)\n")
        self.assertEqual(code, expected)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=Path, required=True)
    args, extra = parser.parse_known_args()
    OUTPUT = args.output.resolve()
    OUTPUT.mkdir(mode=0o700, exist_ok=False)
    result = unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromTestCase(CensusTests))
    rows = subprocess.check_output(['/bin/ps', '-axo', 'pid=,pgid='], text=True).splitlines()
    ids = {c['pid'] for c in REAL_CHILDREN}
    remaining = [r.strip() for r in rows if len(r.split()) == 2 and (int(r.split()[0]) in ids or int(r.split()[1]) in ids)]
    receipt = {'passed': result.wasSuccessful() and not remaining, 'tests': result.testsRun,
               'realChildren': REAL_CHILDREN, 'remainingOwned': remaining, 'network': False,
               'adapterSHA256': hashlib.sha256((QA / 'short_exit_census.py').read_bytes()).hexdigest(),
               'testSHA256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
    (OUTPUT / 'RESULT.json').write_text(json.dumps(receipt, indent=2) + '\n')
    print(json.dumps(receipt))
    raise SystemExit(0 if receipt['passed'] else 1)
