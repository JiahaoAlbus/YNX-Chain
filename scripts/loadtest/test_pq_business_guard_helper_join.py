#!/usr/bin/env python3
"""PUBLIC synthetic fixed-argv/FD join; no driver, nodes or real binaries.

The child executes the actual helper CLI. Git identity and Go build-info are
provided by explicitly fake test executables; this is not source qualification.
"""
import contextlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import unittest


HERE = Path(__file__).resolve().parent
VERIFY = HERE.parent / 'verify'
sys.path.insert(0, str(VERIFY))
import test_pq_fresh_business_data_v2 as fixture_module

spec = importlib.util.spec_from_file_location('guard_helper_join', HERE / 'pq-business-data-guard.py')
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)


class SyntheticJoinControls(unittest.TestCase):
    def test_fixed_invocation_passes_four_fds_to_original_helper_for_seal_and_inspect(self):
        fixture = fixture_module.Controls('test_original_capsule_and_same_run_eleven_leaf_round_trip')
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        root, source, signed = fixture.root, fixture.source, fixture.signed
        scripts = source / 'scripts/verify'
        scripts.mkdir(parents=True, mode=0o700)
        for name in ('pq_fresh_business_data_v2.py', 'pq_fresh_client_data_v2.py', 'pq_fresh_client_same_run.py'):
            shutil.copyfile(VERIFY / name, scripts / name)
            (scripts / name).chmod(0o600)
            self.assertEqual((scripts / name).read_bytes(), (VERIFY / name).read_bytes())

        binding = root / 'binding.json'
        contract = root / 'contract.json'
        fixture_module.put(binding, fixture.binding)
        fixture_module.put(contract, fixture_module.raw(fixture.contract))
        fake_config = root / 'fake-tools.json'
        fixture_module.put(fake_config, fixture_module.raw({
            'root': str(source), 'commit': fixture.bind['sourceCommit'],
            'tree': fixture.bind['sourceTree'],
            'blobs': {name: fixture_module.blob(data) for name, data in fixture.leaf_raw.items()},
            'goInfoHex': fixture.info.hex(),
        }))
        fake_tools = root / 'fake-tools'
        fake_tools.mkdir(mode=0o700)
        git = '''import json,os,sys
c=json.load(open(os.environ['YNX_TEST_FAKE_TOOLS_CONFIG']))
a=sys.argv[1:]
if len(a)!=4 or a[:3]!=['-C',c['root'],'rev-parse']:
    raise SystemExit('unexpected synthetic git call')
with open(os.environ['YNX_TEST_FAKE_TOOLS_TRACE'],'a') as f: f.write('git\\n')
v=a[3]
if v=='HEAD': print(c['commit'])
elif v=='HEAD^{tree}': print(c['tree'])
elif v.startswith('HEAD:') and v[5:] in c['blobs']: print(c['blobs'][v[5:]])
else: raise SystemExit('unexpected synthetic git object')
'''
        go = '''import json,os,sys
if len(sys.argv)!=4 or sys.argv[1:3]!=['version','-m']:
    raise SystemExit('unexpected synthetic go call')
c=json.load(open(os.environ['YNX_TEST_FAKE_TOOLS_CONFIG']))
with open(os.environ['YNX_TEST_FAKE_TOOLS_TRACE'],'a') as f: f.write('go\\n')
sys.stdout.buffer.write(bytes.fromhex(c['goInfoHex']))
'''
        for name, body in (('git', git), ('go', go)):
            path = fake_tools / name
            path.write_text('#!' + sys.executable + '\n' + body)
            path.chmod(0o700)
        env = dict(os.environ, PATH=str(fake_tools) + os.pathsep + os.environ.get('PATH', ''),
                   YNX_TEST_FAKE_TOOLS_CONFIG=str(fake_config),
                   YNX_TEST_FAKE_TOOLS_TRACE=str(root / 'fake-tools.trace'))
        flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW

        def operation(name):
            op = root / name
            op.mkdir(mode=0o700)
            private = op / '.private'
            private.mkdir(mode=0o700)
            scratch = private / 'scratch'
            scratch.mkdir(mode=0o700)
            return op, private, scratch

        def open_five(stack, scratch, output_parent):
            result = []
            for directory in (source, signed, scratch, output_parent, root/'capsule'):
                fd = os.open(directory, flags)
                stack.callback(os.close, fd)
                result.append(fd)
            return tuple(result)

        def invoke(mode, op, fds, *, supply=None, source_sha=None):
            from types import SimpleNamespace
            args = SimpleNamespace(mode=mode, signed_root=str(signed), binding=str(binding),
                capsule=str(root / 'capsule'), capsule_sha256=fixture.cap_sha,
                contract=str(contract), supply=None if supply is None else str(supply), source_sha256=source_sha)
            command = guard.fixed_invocation(args, source, op, fds)
            names = ('--protocol-root-fd', '--signed-root-fd', '--scratch-parent-fd', '--output-parent-fd', '--capsule-root-fd')
            self.assertEqual([int(command[command.index(name) + 1]) for name in names], list(fds))
            # Execute the exact fixed argv and preserve those same five real
            # FDs. There is no guard monitor, driver receipt or scheduler.
            result = subprocess.run(command, env=env, pass_fds=fds, capture_output=True, text=True, timeout=15)
            for fd in fds:
                os.fstat(fd)  # caller retains the original handle
            return result

        with contextlib.ExitStack() as stack:
            seal_op, seal_parent, seal_scratch = operation('seal-operation')
            seal_fds = open_five(stack, seal_scratch, seal_parent)
            sealed = invoke('seal', seal_op, seal_fds)
            self.assertEqual(sealed.returncode, 0, sealed.stderr)
            sealed_data = json.loads(sealed.stdout)
            self.assertEqual(sealed_data['leafCount'], 11)
            self.assertFalse(sealed_data['executionAuthorized'])
            supply = seal_parent / 'supply'
            source_raw = (supply / 'SOURCE.json').read_bytes()
            manifest_raw = (supply / 'build/business-manifest.json').read_bytes()
            self.assertEqual(fixture_module.core.sha(source_raw), sealed_data['sourceSHA256'])
            source_record = fixture_module.core.parse(source_raw)
            self.assertEqual(len(source_record['files']), 10)
            for name, pin in source_record['files'].items():
                self.assertEqual(fixture_module.core.pin((supply / name).read_bytes()), pin)

            inspect_op, _, inspect_scratch = operation('inspect-operation')
            inspect_fds = open_five(stack, inspect_scratch, seal_parent)
            inspected = invoke('inspect', inspect_op, inspect_fds,
                               supply=supply, source_sha=sealed_data['sourceSHA256'])
            self.assertEqual(inspected.returncode, 0, inspected.stderr)
            inspected_data = json.loads(inspected.stdout)
            # Random scratch names differ; compare the stable original DATA
            # and independently read each of the two retained originals.
            fixture.assert_same_business_result(sealed_data, inspected_data, seal_scratch, inspect_scratch)
            self.assertEqual((supply / 'SOURCE.json').read_bytes(), source_raw)
            self.assertEqual((supply / 'build/business-manifest.json').read_bytes(), manifest_raw)
            trace = (root / 'fake-tools.trace').read_text().splitlines()
            self.assertGreaterEqual(trace.count('git'), 4)
            self.assertEqual(trace.count('go'), 4)  # two original readbacks per mode

            with self.assertRaisesRegex(RuntimeError, 'five original business directory FDs'):
                guard.fixed_invocation(None, source, seal_op, seal_fds[:4])
            wrong = (inspect_fds[0], inspect_fds[1], inspect_fds[3], inspect_fds[2], inspect_fds[4])
            refused = invoke('inspect', inspect_op, wrong,
                             supply=supply, source_sha=sealed_data['sourceSHA256'])
            self.assertNotEqual(refused.returncode, 0)
            self.assertIn('original source root changed', refused.stderr)
            self.assertEqual((supply / 'SOURCE.json').read_bytes(), source_raw)
            self.assertEqual((supply / 'build/business-manifest.json').read_bytes(), manifest_raw)
            wrong_capsule = (inspect_fds[0], inspect_fds[1], inspect_fds[2], inspect_fds[3], inspect_fds[0])
            with self.assertRaisesRegex(RuntimeError, 'five original business directory FDs'):
                guard.fixed_invocation(None, source, inspect_op, wrong_capsule)
            foreign_capsule = root/'foreign-capsule'; foreign_capsule.mkdir(mode=0o700)
            foreign_fd = os.open(foreign_capsule, flags); stack.callback(os.close, foreign_fd)
            wrong_capsule = (*inspect_fds[:4], foreign_fd)
            before = set(inspect_scratch.iterdir())
            refused = invoke('inspect', inspect_op, wrong_capsule,
                             supply=supply, source_sha=sealed_data['sourceSHA256'])
            self.assertNotEqual(refused.returncode, 0)
            self.assertEqual(set(inspect_scratch.iterdir()), before)
            self.assertEqual(list(foreign_capsule.iterdir()), [])
            self.assertEqual((supply / 'SOURCE.json').read_bytes(), source_raw)


if __name__ == '__main__':
    unittest.main(verbosity=2)
