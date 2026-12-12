"""Offline producer role layout with inert inputs/signing doubles; never genuine supply."""
import hashlib
import importlib.util
import json
from pathlib import Path
import plistlib
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

SCRIPTS = Path(__file__).resolve().parents[1] / 'scripts'
sys.path.insert(0, str(SCRIPTS))
spec = importlib.util.spec_from_file_location('packaged_route_modes', SCRIPTS / 'package-macos-native.py')
packager = importlib.util.module_from_spec(spec)
spec.loader.exec_module(packager)
ALL_HELPERS = {'tor': 'YNX Tor Route.app', 'nym': 'YNX Nym Route.app'}
ROUTE_METADATA = ('YNXPackagedRouteModes', 'packagedRouteModes')


class PackagedRouteModesTests(unittest.TestCase):
    def assemble(self, root, modes, *, formal=True, standard=False, stale=None):
        binary = root / 'inert-input'
        binary.write_bytes(b'Inert metadata fixture; never executed or signed.\n')
        gate = root / 'inert-gate'
        gate.write_bytes(b'Inert gate fixture; never executed or signed.\n')
        template = {'CFBundleIdentifier': 'com.ynxweb4.browser.macos',
                    'YNXPackagedRouteModes': stale, 'packagedRouteModes': stale}
        if formal:
            template['YNXReviewedTeamIdentifier'] = 'EXAMPLE123'
        if formal and not standard:
            template.update(YNXNymProofHelper=False, YNXNymProofHelperSHA256='0' * 64,
                            YNXNymProofOrigin='https://old-proof.example.org', YNXNymProofResponseSHA256='0' * 64)
        sealed = {}
        observed = []

        def sign(path, identifier, signer):
            observed.append(identifier)
            if path.suffix == '.app':
                sealed[identifier] = plistlib.loads((path / 'Contents/Info.plist').read_bytes())

        def read_supply(mode, directory, **kwargs):
            body = (mode + '-public-inert-resource').encode()
            return {'fixture.txt': (body, 0o644, hashlib.sha256(body).hexdigest())}

        def stage_supply(mode, files, app):
            target = app / 'Contents/Resources' / packager.RESOURCE_PATHS[mode]
            target.mkdir(parents=True)
            for name, (body, _, _) in files.items():
                (target / name).write_bytes(body)
            return {'resourcePath': packager.RESOURCE_PATHS[mode],
                    'filesSHA256': {name: value[2] for name, value in files.items()}}

        class SigningDouble:
            team = 'EXAMPLE123'

            def require_inputs(self, info, binding, supplies, gate_bytes):
                if standard:
                    if supplies or gate_bytes or binding:
                        raise ValueError('Standard fixture refuses route inputs')
                elif not supplies or not gate_bytes or not binding:
                    raise ValueError('At least one reviewed route is required')

            def verify_vendors(self, *_):
                pass

        app = root / 'Candidate.app'
        binding = {'providerExecutableSHA256': '1' * 64} if formal and not standard else None
        with mock.patch.object(packager, 'read_normal_template', return_value=dict(template)), \
             mock.patch.object(packager, 'read_supply', side_effect=read_supply), \
             mock.patch.object(packager, 'stage_supply', side_effect=stage_supply), \
             mock.patch.object(packager, 'validate_route_filter_provider', return_value=binding), \
             mock.patch.object(packager, 'sign_owned_component', side_effect=sign), \
             mock.patch.object(packager, 'signature_identity', return_value={'fixtureOnly': True}), \
             mock.patch.object(packager.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0)):
            packager.package(binary, app, tor_supply=root if 'tor' in modes else None,
                             nym_supply=root if 'nym' in modes else None,
                             spawn_gate_helper=None if standard else gate,
                             reviewed_signer=SigningDouble() if formal else None,
                             standard_only=standard)
        return app, sealed, json.loads(app.with_suffix('.package.json').read_bytes()), observed

    def check_formal_layout(self, modes):
        with tempfile.TemporaryDirectory() as name:
            app, sealed, receipt, calls = self.assemble(Path(name), modes, stale=['unrelated'])
            main = sealed['com.ynxweb4.browser.macos']
            self.assertEqual(main.get('YNXPackagedRouteModes'), sorted(modes))
            self.assertNotIn('packagedRouteModes', main)
            self.assertEqual(receipt.get('packagedRouteModes'), sorted(modes))
            self.assertEqual(set(receipt['routedExecutables']), modes)
            self.assertEqual(set(receipt['backendStartGates']), modes)
            self.assertEqual(set(receipt['codeSignatures']), modes | {'ordinary'})
            self.assertEqual(set(receipt['bundledBackends']), modes)
            self.assertEqual({p.name for p in (app / 'Contents/Helpers').iterdir()},
                             {ALL_HELPERS[mode] for mode in modes})
            self.assertNotIn('YNXNymProofHelper', main)
            self.assertNotIn('YNXNymProofHelperSHA256', main)
            for identifier, info in sealed.items():
                if identifier != 'com.ynxweb4.browser.macos':
                    for key in ROUTE_METADATA:
                        self.assertNotIn(key, info)
            for mode in modes:
                helper = app / 'Contents/Helpers' / ALL_HELPERS[mode]
                expected = {'YNXBackendStartGate'} | ({'YNX Nym Probe.app'} if mode == 'nym' else set())
                self.assertEqual({p.name for p in (helper / 'Contents/Helpers').iterdir()}, expected)
                self.assertEqual(set(sealed['com.ynxweb4.browser.route.' + mode]['YNXBundledPrivacyBackends']), {mode})
            if 'nym' not in modes:
                for key in ('nymProofHelper', 'nymProofResourceConfiguration', 'nymProofNetworkValidated'):
                    self.assertNotIn(key, receipt)
                self.assertNotIn('com.ynxweb4.browser.route.nym.probe', calls)
                for info in sealed.values():
                    for key in ('YNXNymProofHelper', 'YNXNymProofHelperSHA256', 'YNXNymProofOrigin', 'YNXNymProofResponseSHA256'):
                        self.assertNotIn(key, info)
            else:
                self.assertIsNotNone(receipt['nymProofHelper'])
                self.assertIsNone(receipt['nymProofResourceConfiguration'])
                self.assertIs(receipt['nymProofNetworkValidated'], False)
            self.assertIs(receipt['platformIsolationAdmitted'], False)
            self.assertIs(receipt['releaseAccepted'], False)

    def test_formal_nym_only(self):
        self.check_formal_layout({'nym'})

    def test_formal_tor_only(self):
        self.check_formal_layout({'tor'})

    def test_formal_dual_route(self):
        self.check_formal_layout({'tor', 'nym'})

    def test_qa_keeps_legacy_helpers_and_has_no_route_declaration(self):
        for modes in (set(), {'tor'}, {'nym'}, {'tor', 'nym'}):
            with self.subTest(modes=modes), tempfile.TemporaryDirectory() as name:
                app, sealed, receipt, _ = self.assemble(Path(name), modes, formal=False, stale=False)
                self.assertEqual(set(receipt['routedExecutables']), {'tor', 'nym'})
                self.assertEqual({p.name for p in (app / 'Contents/Helpers').iterdir()}, set(ALL_HELPERS.values()))
                self.assertIsNotNone(receipt['nymProofHelper'])
                self.assertNotIn('packagedRouteModes', receipt)
                for info in sealed.values():
                    for key in ROUTE_METADATA:
                        self.assertNotIn(key, info)

    def test_standard_keeps_no_helpers_and_no_route_declaration(self):
        for formal in (False, True):
            with self.subTest(formal=formal), tempfile.TemporaryDirectory() as name:
                app, sealed, receipt, _ = self.assemble(Path(name), set(), formal=formal, standard=True, stale=False)
                self.assertFalse((app / 'Contents/Helpers').exists())
                self.assertEqual(receipt['routedExecutables'], {})
                self.assertNotIn('packagedRouteModes', receipt)
                for key in ROUTE_METADATA:
                    self.assertNotIn(key, sealed['com.ynxweb4.browser.macos'])

    def test_formal_empty_supply_still_refuses_before_output(self):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            with self.assertRaisesRegex(ValueError, 'At least one reviewed route'):
                self.assemble(root, set())
            self.assertFalse((root / 'Candidate.app').exists())


if __name__ == '__main__':
    unittest.main()
