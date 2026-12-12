#!/usr/bin/python3
"""Signing boundary regression with actual macOS tools. Never signs with a Developer ID identity."""
import os
import copy
import hashlib
import json
from pathlib import Path
import plistlib
import runpy
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
import zipfile

SCRIPTS = Path(__file__).resolve().parents[1] / 'scripts'


@unittest.skipUnless(sys.platform == 'darwin', 'requires system codesign and security')
class ReviewedAssembly(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.scripts = self.root / 'scripts'
        self.scripts.mkdir()
        for name in ('package-macos-native.py', 'package-macos-reviewed.py', 'privacy_backend_supply.py', 'nym_build_pins.py'):
            shutil.copyfile(SCRIPTS / name, self.scripts / name)
        self.template = self.root / 'native/AppBundle/Info.plist'
        self.template.parent.mkdir(parents=True)
        self.info = {'CFBundleIdentifier': 'com.ynxweb4.browser.macos'}
        self.template.write_bytes(plistlib.dumps(self.info))
        self.command = [sys.executable, '-B', str(self.scripts / 'package-macos-reviewed.py')]
        self.inputs = ['assemble', '--binary', '/usr/bin/true', '--spawn-gate-helper', '/usr/bin/true',
                       '--route-filter-provider', str(self.root / 'absent.systemextension'),
                       '--route-filter-provider-sha256', '0'*64, '--browser-sha256', '0'*64,
                       '--gate-sha256', '0'*64, '--output-directory', str(self.root / 'out')]

    def test_missing_reviewed_team_refuses_before_output(self):
        result = subprocess.run(self.command + self.inputs + ['--identity-sha1', '-'], capture_output=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(b'Reviewed Apple Team missing', result.stderr)
        self.assertFalse((self.root / 'out').exists())

    def test_reviewed_entry_rejects_adhoc_identity(self):
        self.template.write_bytes(plistlib.dumps({**self.info, 'YNXReviewedTeamIdentifier': 'EXAMPLE123'}))
        result = subprocess.run(self.command + self.inputs + ['--identity-sha1', '-'], capture_output=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(b'exact SHA-1 fingerprint', result.stderr)
        self.assertFalse((self.root / 'out').exists())

    def test_qa_cli_has_no_identity_or_team_override(self):
        result = subprocess.run([sys.executable, '-B', str(self.scripts / 'package-macos-native.py'),
                                 '--help'], check=True, capture_output=True)
        self.assertNotIn(b'--identity', result.stdout)
        self.assertNotIn(b'--team', result.stdout)

    def test_candidate_promotion_matches_both_exported_inputs(self):
        root = self.root / 'same build'
        raw = root / 'inputs'
        raw.mkdir(parents=True)
        stage = root / '.package.test'
        app = stage / 'YNX Browser Testnet Preview.app'
        app.mkdir(parents=True)
        archive = stage / 'YNX-Browser-Testnet-Preview-macOS.zip'
        archive.write_bytes(b'archive bytes')
        receipt = app.with_suffix('.package.json')
        data = {'schema': 'YNX_NATIVE_LOCAL_PACKAGE_V1', 'application': str(app), 'signing': 'ad-hoc QA only'}
        for name, field in (('YNXBrowserNative', 'inputExecutableSHA256'), ('YNXBackendStartGate', 'inputStartGateSHA256')):
            (raw / name).write_bytes(name.encode())
            data[field] = hashlib.sha256(name.encode()).hexdigest()
        receipt.write_text(json.dumps(data))
        finish = [*self.command, 'finish-candidate', '--build-directory', str(root), '--staging-directory', str(stage)]
        gate = raw / 'YNXBackendStartGate'
        gate.write_bytes(b'other build')
        denied = subprocess.run(finish, capture_output=True)
        self.assertNotEqual(denied.returncode, 0)
        self.assertIn(b'different build inputs', denied.stderr)
        self.assertFalse((root / 'candidate').exists())
        self.assertTrue(receipt.is_file())
        gate.write_bytes(gate.name.encode())
        subprocess.run(finish, check=True)
        promoted = json.loads((root / 'candidate' / receipt.name).read_bytes())
        self.assertEqual(promoted['application'], str(root / 'candidate' / app.name))
        self.assertEqual(promoted['qaArchive']['sha256'], hashlib.sha256(b'archive bytes').hexdigest())

    def test_resume_reuses_original_executables_and_refuses_mismatched_or_published_inputs(self):
        root = self.root / 'retained build'
        executable = Path('/usr/bin/true')
        subprocess.run([*self.command, 'export-build-inputs', '--binary', str(executable),
                        '--spawn-gate-helper', str(executable), '--output-directory', str(root)],
                       check=True, capture_output=True)
        pin = hashlib.sha256(executable.read_bytes()).hexdigest()
        verify = [*self.command, 'verify-build-inputs', '--build-directory', str(root), '--browser-sha256', pin]
        subprocess.run([*verify, '--gate-sha256', pin], check=True, capture_output=True)
        mismatch = subprocess.run([*verify, '--gate-sha256', '0' * 64], capture_output=True)
        self.assertIn(b'does not match the original build', mismatch.stderr)
        self.assertNotEqual(mismatch.returncode, 0)
        (root / 'candidate').mkdir()
        published = subprocess.run([*verify, '--gate-sha256', pin], capture_output=True)
        self.assertNotEqual(published.returncode, 0)
        self.assertIn(b'unpublished candidate', published.stderr)

    def test_cannot_bind_one_provider_and_distribute_a_different_host(self):
        result = subprocess.run(self.command + self.inputs + ['--identity-sha1', '-',
                                '--route-filter-host', str(self.root / 'different.app')], capture_output=True)
        self.assertEqual(result.returncode, 2)
        self.assertIn(b'not allowed with argument --route-filter-provider', result.stderr)
        self.assertFalse((self.root / 'out').exists())

    def test_standard_cli_requires_reviewed_identity_and_rejects_route_inputs(self):
        command = [*self.command, 'assemble-standard', '--binary', '/usr/bin/true',
                   '--output-directory', str(self.root / 'out'), '--identity-sha1', '-',
                   '--browser-sha256', '0' * 64]
        missing = subprocess.run(command, capture_output=True)
        self.assertIn(b'Reviewed Apple Team missing', missing.stderr)
        self.template.write_bytes(plistlib.dumps({**self.info, 'YNXReviewedTeamIdentifier': 'EXAMPLE123'}))
        adhoc = subprocess.run(command, capture_output=True)
        self.assertIn(b'exact SHA-1 fingerprint', adhoc.stderr)
        for option in ('--tor-supply', '--nym-supply', '--route-filter-host'):
            refused = subprocess.run([*command, option, str(self.root)], capture_output=True)
            self.assertEqual(refused.returncode, 2)
        self.assertFalse((self.root / 'out').exists())

    def test_standard_archive_has_one_ordinary_executable_and_no_route_helpers(self):
        import runpy
        sys.path.insert(0, str(self.scripts))
        self.addCleanup(sys.path.remove, str(self.scripts))
        module = runpy.run_path(str(self.scripts / 'package-macos-reviewed.py'))
        info = {**self.info, 'CFBundleExecutable': 'YNXBrowserNative', 'CFBundlePackageType': 'APPL',
                'YNXRouteFilterProviderSHA256': '0' * 64, 'YNXRoutedExecutableSHA256': {'nym': 'old'}}
        self.template.write_bytes(plistlib.dumps(info))
        stage = self.root / 'stage'
        app = stage / 'YNX Browser.app'
        package = module['packager']['package']
        executable = self.root / 'ordinary-test-input'
        subprocess.run(['/usr/bin/xcrun', 'clang', '-x', 'c', '-', '-o', str(executable)],
                       input=b'int main(void) { return 0; }\n', check=True)
        with self.assertRaisesRegex(ValueError, 'cannot contain routed inputs'):
            package(executable, app, tor_supply=self.root, standard_only=True)
        package(executable, app, standard_only=True)
        receipt = json.loads(app.with_suffix('.package.json').read_bytes())
        self.assertEqual(set(receipt['codeSignatures']), {'ordinary'})
        self.assertEqual(receipt['bundledBackends'], {})
        self.assertFalse(receipt['platformIsolationAdmitted'])
        self.assertFalse((app / 'Contents/Helpers').exists())
        plist = plistlib.loads((app / 'Contents/Info.plist').read_bytes())
        self.assertIs(plist['YNXStandardBrowserOnly'], True)
        self.assertEqual(plist['YNXRoutedExecutableSHA256'], {})
        self.assertNotIn('YNXRouteFilterProviderSHA256', plist)
        app.with_suffix('.package.json').rename(self.root / 'receipt.json')
        archive = self.root / 'standard.zip'
        module['archive_installable_apps'](stage, archive, include_filter=False)
        with zipfile.ZipFile(archive) as contents:
            entries = [name for name in contents.namelist() if not name.startswith('__MACOSX/')]
        self.assertIn('YNX Browser.app/Contents/MacOS/YNXBrowserNative', entries)
        self.assertEqual({path.split('/')[0] for path in entries}, {'YNX Browser.app'})

    def test_pair_archive_roundtrip_excludes_build_machine_files(self):
        import hashlib
        import runpy
        sys.path.insert(0, str(SCRIPTS))
        self.addCleanup(sys.path.remove, str(SCRIPTS))
        archive_apps = runpy.run_path(str(SCRIPTS / 'package-macos-reviewed.py'))['archive_installable_apps']
        pair = self.root / 'candidate'
        names = ('YNX Browser.app', 'YNX Route Filter Host.app')
        for name in names:
            executable = pair / name / 'Contents/MacOS/marker'
            executable.parent.mkdir(parents=True)
            executable.write_bytes(name.encode())
            executable.chmod(0o755)
        receipt = pair / 'receipt.json'
        receipt.touch()
        archive = self.root / 'pair.zip'
        with self.assertRaises(ValueError):
            archive_apps(pair, archive, include_filter=True)
        self.assertFalse(archive.exists())
        receipt.rename(self.root / receipt.name)
        result = archive_apps(pair, archive, include_filter=True)
        self.assertEqual(result['sha256'], hashlib.sha256(archive.read_bytes()).hexdigest())
        with zipfile.ZipFile(archive) as bundle:
            roots = {name.split('/')[0] for name in bundle.namelist()}
            self.assertEqual(roots - {'__MACOSX'}, set(names))
        restored = self.root / 'restored'
        subprocess.run(['/usr/bin/ditto', '-x', '-k', str(archive), str(restored)], check=True)
        for name in names:
            executable = restored / name / 'Contents/MacOS/marker'
            self.assertEqual(executable.read_bytes(), name.encode())
            self.assertTrue(os.access(executable, os.X_OK))

    def test_system_verifier_rejects_adhoc_vendor(self):
        import runpy
        sys.path.insert(0, str(SCRIPTS))
        self.addCleanup(sys.path.remove, str(SCRIPTS))
        reviewed = runpy.run_path(str(SCRIPTS / 'package-macos-reviewed.py'))
        vendor = self.root / 'inert-copy'
        shutil.copyfile('/usr/bin/true', vendor)
        os.chmod(vendor, 0o700)
        subprocess.run(['/usr/bin/codesign', '--force', '--sign', '-', '--timestamp=none', str(vendor)],
                       check=True, capture_output=True)
        subprocess.run(['/usr/bin/codesign', '--verify', '--strict', str(vendor)], check=True)
        with self.assertRaises(subprocess.CalledProcessError):
            reviewed['verify_distribution_code'](vendor, reviewed['DEVELOPER_ID'])


@unittest.skipUnless(sys.platform == 'darwin', 'uses macOS archive tools')
class StandardDistribution(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        sys.path.insert(0, str(SCRIPTS))
        self.addCleanup(sys.path.remove, str(SCRIPTS))
        self.module = runpy.run_path(str(SCRIPTS / 'package-macos-reviewed.py'))
        self.source = self.root / 'signed'
        self.source.mkdir()
        self.archive = self.source / self.module['STANDARD_ARCHIVE']
        stage = self.root / 'stage'
        app = stage / self.module['STANDARD_APP']
        exe = app / 'Contents/MacOS/YNXBrowserNative'
        exe.parent.mkdir(parents=True)
        exe.write_bytes(b'inert executable fixture')
        self.team = 'EXAMPLE123'
        info = {'CFBundleIdentifier': 'com.ynxweb4.browser.macos', 'CFBundleExecutable': exe.name,
                'YNXStandardBrowserOnly': True, 'YNXReviewedTeamIdentifier': self.team,
                'CFBundleVersion': '45', 'CFBundleShortVersionString': '0.4.3'}
        (app / 'Contents/Info.plist').write_bytes(plistlib.dumps(info))
        self.raw = hashlib.sha256(b'pre-sign input').hexdigest()
        self.receipt = {'schema': 'YNX_NATIVE_DEVELOPER_ID_CANDIDATE_V1', 'signing': 'Developer ID Application',
                        'inputExecutableSHA256': self.raw, 'signedExecutableSHA256': self.module['file_sha256'](exe),
                        'reviewedTeamIdentifier': self.team, 'signingIdentitySHA1': 'F' * 40, 'bundledBackends': {},
                        'codeSignatures': {'ordinary': {}},
                        'distributionArchive': self.module['archive_installable_apps'](stage, self.archive, include_filter=False)}
        self.out = self.root / 'release'

    def finalize(self, *, receipt_sha=None):
        value = json.dumps(self.receipt).encode()
        (self.source / 'YNX Browser.package.json').write_bytes(value)
        self.module['finalize_standard'](self.source, receipt_sha or hashlib.sha256(value).hexdigest(), self.raw, self.out)

    def test_mismatched_receipt_and_archive_refused_before_apple_tools(self):
        with self.assertRaisesRegex(ValueError, 'Signing receipt differs'):
            self.finalize(receipt_sha='0' * 64)
        self.archive.write_bytes(b'changed archive')
        with self.assertRaisesRegex(ValueError, 'Archive differs'):
            self.finalize()
        self.assertFalse(self.out.exists())

    def test_untrusted_app_fails_real_signature_check(self):
        with self.assertRaises(subprocess.CalledProcessError) as error:
            self.finalize()
        self.assertEqual(error.exception.cmd[0], '/usr/bin/codesign')
        self.assertFalse(self.out.exists())

    def test_final_zip_roundtrip_and_refusal_preserve_candidate(self):
        # Simulate only Apple's success or rejection. Both archive round trips use real ditto.
        # The marker exercises preservation of the staple across the final ZIP.
        real_run = subprocess.run
        actions = []
        def apple_tools(args, **kwargs):
            app = Path(args[-1])
            if args[:2] == ['/usr/bin/xcrun', 'stapler']:
                actions.append(args[2])
                if deny == args[2]:
                    raise subprocess.CalledProcessError(65, args)
                marker = app / 'Contents/test-ticket'
                if args[2] == 'staple':
                    marker.write_bytes(b'local test')
                else:
                    self.assertEqual(marker.read_bytes(), b'local test')
                    self.assertEqual(app.parent.name, 'roundtrip')
            elif args[0] == '/usr/sbin/spctl':
                actions.append('assess')
                if deny == 'assess':
                    raise subprocess.CalledProcessError(3, args)
            else:
                return real_run(args, **kwargs)
        entry = self.module['finalize_standard']
        with mock.patch.dict(entry.__globals__, verify_distribution_code=mock.Mock()), mock.patch.object(subprocess, 'run', apple_tools):
            for deny in ('staple', 'validate', 'assess'):
                with self.subTest(reject=deny), self.assertRaises(subprocess.CalledProcessError):
                    self.finalize()
                self.assertFalse(self.out.exists())
            deny = None
            self.finalize()
        self.assertEqual(actions, ['staple', 'staple', 'validate'] + ['staple', 'validate', 'assess'] * 2)
        result = json.loads((self.out / 'distribution.json').read_bytes())
        self.assertEqual(result['distributionArchive']['sha256'], self.module['file_sha256'](self.out / self.archive.name))
        self.assertFalse(result['installed'] or result['launched'])
        self.assertEqual(self.receipt['distributionArchive']['sha256'], self.module['file_sha256'](self.archive))


class NymProofDistributionReadback(unittest.TestCase):
    """Artifact/configuration readback only; Apple signature outcomes are explicit doubles."""
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix='ynx-nym-proof-readback-')
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        sys.path.insert(0, str(SCRIPTS))
        self.addCleanup(sys.path.remove, str(SCRIPTS))
        self.module = runpy.run_path(str(SCRIPTS / 'package-macos-reviewed.py'))
        self.team = 'EXAMPLE123'
        self.provider_sha = 'a' * 64
        self.app = self.root / 'YNX Browser.app'
        self.nym = self.app / 'Contents/Helpers/YNX Nym Route.app'
        self.proof = self.nym / 'Contents/Helpers/YNX Nym Probe.app'
        self.proof_exe = self.proof / 'Contents/MacOS/YNXBrowserNative'
        self.proof_exe.parent.mkdir(parents=True)
        self.proof_bytes = b'inert signed-proof fixture, never executed'
        self.proof_exe.write_bytes(self.proof_bytes)
        self.proof_sha = hashlib.sha256(self.proof_bytes).hexdigest()
        self.proof_signature = {'identifier': 'com.ynxweb4.browser.route.nym.probe',
            'teamIdentifier': self.team, 'codeDirectoryHash': 'b' * 40}
        self.version = {'CFBundleVersion': '51', 'CFBundleShortVersionString': '0.4.3'}
        self.proof_info = {**self.version, 'CFBundleIdentifier': self.proof_signature['identifier'],
            'CFBundleExecutable': 'YNXBrowserNative', 'CFBundlePackageType': 'APPL',
            'YNXNymProofHelper': True, 'LSBackgroundOnly': True,
            'YNXReviewedTeamIdentifier': self.team, 'YNXRouteFilterProviderSHA256': self.provider_sha}
        self.write_proof_info(self.proof_info)
        self.config = {'origin': 'https://proof.example.org',
            'responseSHA256': hashlib.sha256(b'generated-public-body').hexdigest()}
        self.backends = {}
        gates = {}
        self.pins = {}
        for mode, name in [('tor', 'YNX Tor Route.app'), ('nym', 'YNX Nym Route.app')]:
            role = self.app / 'Contents/Helpers' / name
            exe = role / 'Contents/MacOS/YNXBrowserNative'
            exe.parent.mkdir(parents=True, exist_ok=True)
            exe.write_bytes(('inert ' + mode + ' route').encode())
            self.pins[mode] = hashlib.sha256(exe.read_bytes()).hexdigest()
            gate = role / 'Contents/Helpers/YNXBackendStartGate'
            gate.parent.mkdir(exist_ok=True)
            gate.write_bytes(b'inert start gate')
            gate.chmod(0o700)
            gates[mode] = hashlib.sha256(gate.read_bytes()).hexdigest()
            relative = self.module['RESOURCE_PATHS'][mode]
            data = ('inert ' + mode + ' manifest').encode()
            for app in (self.app, role):
                root = app / 'Contents/Resources' / relative
                root.mkdir(parents=True)
                (root / 'manifest.json').write_bytes(data)
            self.backends[mode] = {'resourcePath': relative,
                'filesSHA256': {'manifest.json': hashlib.sha256(data).hexdigest()}}
            info = {**self.version, 'CFBundleIdentifier': 'com.ynxweb4.browser.route.' + mode,
                'YNXBackendStartGateSHA256': gates[mode], 'YNXBundledPrivacyBackends': {mode: self.backends[mode]},
                'CFBundleExecutable': 'YNXBrowserNative', 'YNXPrivacyRouteMode': mode,
                'YNXReviewedTeamIdentifier': self.team, 'YNXRouteFilterProviderSHA256': self.provider_sha}
            if mode == 'nym':
                info.update(YNXNymProofHelperSHA256=self.proof_sha,
                    YNXNymProofOrigin=self.config['origin'],
                    YNXNymProofResponseSHA256=self.config['responseSHA256'])
            (role / 'Contents/Info.plist').write_bytes(plistlib.dumps(info))
        self.review = {'routeFilterSetupSupported': False}
        self.info = {**self.version, 'YNXRoutedExecutableSHA256': self.pins, 'YNXBundledPrivacyBackends': self.backends}
        self.receipt = {'reviewedTeamIdentifier': self.team,
            'normalRouteFilterProviderBinding': {'providerExecutableSHA256': self.provider_sha},
            'routeFilterHost': {'bundleName': self.module['FILTER_HOST'], 'review': self.review},
            'routedExecutables': self.pins, 'bundledBackends': self.backends, 'backendStartGates': gates,
            'codeSignatures': {'ordinary': {}, 'tor': {}, 'nym': {}},
            'nymProofHelper': {'binarySHA256': self.proof_sha, 'codeSignature': copy.deepcopy(self.proof_signature),
                'relativePath': 'Contents/Helpers/YNX Nym Probe.app', 'networkTested': False},
            'nymProofResourceConfiguration': copy.deepcopy(self.config)}

    def write_proof_info(self, info):
        (self.proof / 'Contents/Info.plist').write_bytes(plistlib.dumps(info))

    def write_role_info(self, info):
        (self.nym / 'Contents/Info.plist').write_bytes(plistlib.dumps(info))

    def verify(self, *, signature_failure=False):
        entry = self.module['verify_routed_pair']
        self.verified = []
        def distribution(path, requirement):
            self.verified.append((Path(path), requirement))
            if signature_failure and Path(path) == self.proof:
                raise subprocess.CalledProcessError(1, ['inert-signature-verifier'])
        with mock.patch.dict(entry.__globals__, verify_companion=mock.Mock(return_value=self.review),
                             verify_distribution_code=distribution), \
             mock.patch.dict(self.module['packager'], signature_identity=mock.Mock(return_value=self.proof_signature)), \
             mock.patch.object(subprocess, 'run', return_value=subprocess.CompletedProcess([], 0)):
            entry(self.app, self.info, self.receipt)

    def test_matching_proof_receipt_checks_its_developer_id_identity(self):
        self.verify()
        self.assertEqual(len(self.verified), 1)
        path, requirement = self.verified[0]
        self.assertEqual(path, self.proof)
        self.assertIn(self.team, requirement)
        self.assertIn(self.proof_signature['identifier'], requirement)

    def test_no_proof_configuration_and_tor_only_remain_unconfigured(self):
        role = plistlib.loads((self.nym / 'Contents/Info.plist').read_bytes())
        role.pop('YNXNymProofOrigin')
        role.pop('YNXNymProofResponseSHA256')
        self.write_role_info(role)
        self.receipt['nymProofResourceConfiguration'] = None
        self.verify()
        self.receipt.pop('nymProofResourceConfiguration')
        nym_supply = self.backends.pop('nym')
        for app in (self.app, self.nym):
            shutil.rmtree(app / 'Contents/Resources' / nym_supply['resourcePath'])
        role.pop('YNXBundledPrivacyBackends')
        self.write_role_info(role)
        self.verify()

    def test_routed_apps_must_match_the_browser_build_and_version(self):
        for app in (self.app / 'Contents/Helpers/YNX Tor Route.app', self.nym, self.proof):
            path = app / 'Contents/Info.plist'
            original = path.read_bytes()
            for key, value in [('CFBundleVersion', '50'), ('CFBundleShortVersionString', '0.4.2'),
                               ('CFBundleVersion', None)]:
                with self.subTest(app=app.name, field=key, value=value):
                    info = plistlib.loads(original)
                    if value is None:
                        del info[key]
                    else:
                        info[key] = value
                    path.write_bytes(plistlib.dumps(info))
                    try:
                        with self.assertRaisesRegex(ValueError, 'version'):
                            self.verify()
                    finally:
                        path.write_bytes(original)

    def test_proof_bytes_pin_and_role_mismatches_refuse(self):
        original_role = plistlib.loads((self.nym / 'Contents/Info.plist').read_bytes())
        for change in ['bytes', 'info-pin', 'identifier', 'team', 'helper-false', 'helper-integer',
                       'background-false', 'background-integer', 'executable', 'mode', 'url-types', 'provider']:
            with self.subTest(change=change):
                role = copy.deepcopy(original_role)
                proof = copy.deepcopy(self.proof_info)
                if change == 'bytes':
                    self.proof_exe.write_bytes(b'another inert signed component')
                elif change == 'info-pin': role['YNXNymProofHelperSHA256'] = '0' * 64
                elif change == 'identifier': proof['CFBundleIdentifier'] = 'com.ynxweb4.browser.route.tor'
                elif change == 'team': proof['YNXReviewedTeamIdentifier'] = 'OTHER12345'
                elif change == 'helper-false': proof['YNXNymProofHelper'] = False
                elif change == 'helper-integer': proof['YNXNymProofHelper'] = 1
                elif change == 'background-false': proof['LSBackgroundOnly'] = False
                elif change == 'background-integer': proof['LSBackgroundOnly'] = 1
                elif change == 'executable': proof['CFBundleExecutable'] = 'Other'
                elif change == 'mode': proof['YNXPrivacyRouteMode'] = 'nym'
                elif change == 'url-types': proof['CFBundleURLTypes'] = []
                else: proof['YNXRouteFilterProviderSHA256'] = '0' * 64
                self.write_role_info(role)
                self.write_proof_info(proof)
                with self.assertRaises(ValueError): self.verify()
                self.proof_exe.write_bytes(self.proof_bytes)
        self.write_role_info(original_role)
        self.write_proof_info(self.proof_info)

    def test_proof_receipt_mismatches_refuse(self):
        original = copy.deepcopy(self.receipt['nymProofHelper'])
        for change in ['missing', 'pin', 'path', 'signature']:
            with self.subTest(change=change):
                value = copy.deepcopy(original)
                if change == 'missing': value = None
                elif change == 'pin': value['binarySHA256'] = '0' * 64
                elif change == 'path': value['relativePath'] = 'Contents/Helpers/Other.app'
                else: value['codeSignature']['codeDirectoryHash'] = '0' * 40
                self.receipt['nymProofHelper'] = value
                with self.assertRaises(ValueError): self.verify()
        self.receipt['nymProofHelper'] = original

    def test_resource_configuration_mismatches_refuse(self):
        original = plistlib.loads((self.nym / 'Contents/Info.plist').read_bytes())
        for change in ['origin', 'hash', 'missing-origin', 'noncanonical-origin', 'invalid-origin', 'receipt-none']:
            with self.subTest(change=change):
                role = copy.deepcopy(original)
                self.receipt['nymProofResourceConfiguration'] = copy.deepcopy(self.config)
                if change == 'origin': role['YNXNymProofOrigin'] = 'https://other.example.org'
                elif change == 'hash': role['YNXNymProofResponseSHA256'] = '0' * 64
                elif change == 'missing-origin': role.pop('YNXNymProofOrigin')
                elif change == 'noncanonical-origin': role['YNXNymProofOrigin'] += '/'
                elif change == 'invalid-origin': role['YNXNymProofOrigin'] = 'http://proof.example.org'
                else: self.receipt['nymProofResourceConfiguration'] = None
                self.write_role_info(role)
                with self.assertRaises(ValueError): self.verify()

    def test_matching_metadata_still_requires_a_usable_proof_resource(self):
        info = plistlib.loads((self.nym / 'Contents/Info.plist').read_bytes())
        for origin, pin in [('https://proof.internal', self.config['responseSHA256']),
                            (self.config['origin'], hashlib.sha256(b'').hexdigest())]:
            with self.subTest(origin=origin, pin=pin):
                info['YNXNymProofOrigin'] = origin
                info['YNXNymProofResponseSHA256'] = pin
                self.write_role_info(info)
                self.receipt['nymProofResourceConfiguration'] = {'origin': origin, 'responseSHA256': pin}
                with self.assertRaises(ValueError): self.verify()

    def test_proof_signature_refusal_cannot_pass_the_pair(self):
        with self.assertRaises(subprocess.CalledProcessError): self.verify(signature_failure=True)


class FilterSetupBinding(unittest.TestCase):
    """Info/caller wiring only, with verification/signing doubles; no signed artifact."""
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        sys.path.insert(0, str(SCRIPTS))
        self.addCleanup(sys.path.remove, str(SCRIPTS))
        self.native = runpy.run_path(str(SCRIPTS / 'package-macos-native.py'))
        self.reviewed = runpy.run_path(str(SCRIPTS / 'package-macos-reviewed.py'))
        self.team = 'EXAMPLE123'
        self.review = dict(schema='P05_NE_PACKAGED_HOST_REVIEW_V1', team=self.team,
            hostIdentifier='com.ynxweb4.browser.routefilter.host',
            providerIdentifier='com.ynxweb4.browser.routefilter.provider',
            hostExecutableSHA256='a' * 64, providerExecutableSHA256='b' * 64,
            codeSignaturesChecked=True, signingClass='Developer ID Application',
            syntheticAcceptanceCompiled=False, routeFilterSetupVersion=1,
            routeFilterSetupSupported=True)
        self.binding = {'providerExecutableSHA256': 'b' * 64}
        self.signer = type('SigningDouble', (), {'team': self.team,
            'require_inputs': lambda *args: None, 'verify_vendors': lambda *args: None})()

    def test_exact_two_pins_and_unsupported_host(self):
        binding = self.native['route_filter_setup_metadata']
        expected = {'hostSHA256': 'a' * 64, 'providerSHA256': 'b' * 64}
        self.assertEqual(binding(self.review, self.binding, self.team, self.signer, False), expected)
        old = {**self.review, 'routeFilterSetupVersion': None, 'routeFilterSetupSupported': False}
        self.assertIsNone(binding(old, self.binding, self.team, self.signer, False))
        self.assertIsNone(binding(None, self.binding, self.team, self.signer, False))

    def test_qa_standard_mismatch_and_boolean_claim_refused(self):
        binding = self.native['route_filter_setup_metadata']
        for signer, standard in [(None, False), (self.signer, True)]:
            with self.subTest(signer=signer, standard=standard), self.assertRaises(ValueError):
                binding(self.review, self.binding, self.team, signer, standard)
        for change in [{'team': 'OTHER12345'}, {'hostExecutableSHA256': 'A' * 64},
                       {'providerExecutableSHA256': 'c' * 64}, {'codeSignaturesChecked': False},
                       {'syntheticAcceptanceCompiled': True}, {'routeFilterSetupVersion': True}]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                binding({**self.review, **change}, self.binding, self.team, self.signer, False)

    def test_support_comes_from_verified_host_info_integer(self):
        function = self.reviewed['verify_companion']
        host = self.root / 'Host.app'
        (host / 'Contents').mkdir(parents=True)
        verifier = {'read_regular': lambda path: path.read_bytes(),
                    'verify_packaged_host': lambda *args: copy.deepcopy(self.review),
                    'Refused': ValueError}
        for marker, supported in [(None, False), (1, True), (True, False), ('1', False), (2, False)]:
            with self.subTest(marker=marker):
                info = {} if marker is None else {'YNXRouteFilterSetupVersion': marker}
                (host / 'Contents/Info.plist').write_bytes(plistlib.dumps(info))
                with mock.patch.object(runpy, 'run_path', return_value=verifier), \
                     mock.patch.dict(function.__globals__, {'verify_distribution_code': mock.Mock()}):
                    result = function(host, self.team, 'b' * 64)
                self.assertIs(result['routeFilterSetupSupported'], supported)
                self.assertEqual(result['routeFilterSetupVersion'], marker if type(marker) is int else None)

    def test_only_formal_supported_main_info_contains_setup_before_signing(self):
        package = self.native['package']
        binary = self.root / 'inert-input'
        binary.write_bytes(b'not executable: metadata fixture only')
        info = {'CFBundleIdentifier': 'com.ynxweb4.browser.macos', 'YNXReviewedTeamIdentifier': self.team,
                'YNXRouteFilterSetup': {'hostSHA256': 'stale', 'providerSHA256': 'stale'}}
        old = {**self.review, 'routeFilterSetupVersion': None, 'routeFilterSetupSupported': False}
        cases = [('formal', self.signer, False, self.review, True),
                 ('legacy-host', self.signer, False, old, False),
                 ('provider-only', self.signer, False, None, False),
                 ('QA', None, False, None, False), ('Standard', None, True, None, False)]
        for name, signer, standard, review, present in cases:
            with self.subTest(name=name):
                app = self.root / (name + '.app')
                seen = {}
                def seal(path, identifier, signer):
                    if path.suffix == '.app':
                        seen[identifier] = plistlib.loads((path / 'Contents/Info.plist').read_bytes())
                globals = {'read_normal_template': lambda: dict(info),
                    'validate_route_filter_provider': lambda *args: None if standard else self.binding,
                    'sign_owned_component': seal,
                    'signature_identity': lambda _: {'identifier': 'fixture', 'codeDirectoryHash': 'c' * 40,
                                                      'teamIdentifier': None}}
                with mock.patch.dict(package.__globals__, globals), \
                     mock.patch.object(subprocess, 'run', return_value=subprocess.CompletedProcess([], 0)):
                    package(binary, app, reviewed_signer=signer, standard_only=standard,
                            route_filter_host_review=review)
                main = seen['com.ynxweb4.browser.macos']
                self.assertEqual('YNXRouteFilterSetup' in main, present)
                if present:
                    self.assertEqual(main['YNXRouteFilterSetup'], {'hostSHA256': 'a' * 64, 'providerSHA256': 'b' * 64})
                for identifier, sealed in seen.items():
                    if identifier != 'com.ynxweb4.browser.macos':
                        self.assertNotIn('YNXRouteFilterSetup', sealed)

    def _formal_main(self, *, change_copy=False, change_final=False):
        main = self.reviewed['main']
        host = self.root / 'SignedHost.app'
        host.mkdir()
        output = self.root / 'formal-output'
        captured = []
        reviews = []
        def verify(path, *args):
            result = copy.deepcopy(self.review)
            index = len(reviews)
            if change_copy and index == 1:
                result.update(routeFilterSetupVersion=None, routeFilterSetupSupported=False)
            if change_final and index == 2:
                result['hostExecutableSHA256'] = 'd' * 64
            reviews.append(result)
            return result
        def package(binary, app, *args, **kwargs):
            captured.append(kwargs.get('route_filter_host_review'))
            app.mkdir(parents=True)
            app.with_suffix('.package.json').write_text(json.dumps({'inputExecutableSHA256': 'e' * 64}))
        def copy_host(argv, **kwargs):
            self.assertEqual(argv[0], '/usr/bin/ditto')
            shutil.copytree(argv[1], argv[2])
            return subprocess.CompletedProcess(argv, 0)
        def archive(stage, path, **kwargs):
            path.write_bytes(b'archive fixture')
            return {'sha256': hashlib.sha256(path.read_bytes()).hexdigest()}
        packager = main.__globals__['packager']
        signer = lambda team, *args: type('SigningDouble', (), {'team': team, 'fingerprint': 'F' * 40})()
        argv = ['assemble', '--binary', str(self.root / 'not-run'), '--output-directory', str(output),
                '--identity-sha1', 'F' * 40, '--browser-sha256', 'e' * 64,
                '--spawn-gate-helper', str(self.root / 'not-run-gate'), '--gate-sha256', 'f' * 64,
                '--route-filter-host', str(host), '--route-filter-provider-sha256', 'b' * 64,
                '--tor-supply', str(self.root / 'not-read-supply')]
        with mock.patch.object(sys, 'argv', ['test', *argv]), \
             mock.patch.dict(main.__globals__, {'ReviewedSigner': signer, 'verify_companion': verify,
                                               'archive_installable_apps': archive}), \
             mock.patch.dict(packager, {'read_normal_template': lambda: {
                 'CFBundleIdentifier': 'com.ynxweb4.browser.macos', 'YNXReviewedTeamIdentifier': self.team},
                 'validate_route_filter_provider': lambda *args: self.binding, 'package': package}), \
             mock.patch.object(subprocess, 'run', side_effect=copy_host):
            if change_copy or change_final:
                with self.assertRaisesRegex(ValueError, 'companion changed'):
                    main()
                self.assertFalse((output / 'candidate').exists())
            else:
                self.assertEqual(main(), 0)
                self.assertEqual(captured, [self.review])
                self.assertEqual(len(reviews), 3)
        return captured

    def test_formal_caller_passes_exact_staged_review(self):
        self._formal_main()

    def test_copy_support_change_refuses_before_packaging(self):
        self.assertEqual(self._formal_main(change_copy=True), [])

    def test_final_companion_change_refuses_publication(self):
        self._formal_main(change_final=True)


@unittest.skipUnless(sys.platform == 'darwin', 'uses actual macOS ditto; Apple decisions are doubles')
class RoutedDistribution(unittest.TestCase):
    """Inert on-disk pair and real archives; never a signed/activated positive."""
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir='/tmp', prefix='ynx-routed-finalize-')
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        sys.path.insert(0, str(SCRIPTS))
        self.addCleanup(sys.path.remove, str(SCRIPTS))
        self.module = runpy.run_path(str(SCRIPTS / 'package-macos-reviewed.py'))
        self.source = self.root / 'signed-fixture'
        self.source.mkdir(mode=0o700)
        self.stage = self.root / 'fixture-apps'
        self.stage.mkdir(mode=0o700)
        self.app_name = 'YNX Browser.app'
        self.host_name = 'YNX Route Filter Host.app'
        self.provider_relative = self.module['EMBEDDED_PROVIDER']
        self.app = self.stage / self.app_name
        self.host = self.stage / self.host_name
        self.team = 'EXAMPLE123'
        self.raw = hashlib.sha256(b'inert pre-sign Browser fixture').hexdigest()
        self.host_id = 'com.ynxweb4.browser.routefilter.host'
        self.provider_id = 'com.ynxweb4.browser.routefilter.provider'
        self._file(self.app / 'Contents/MacOS/YNXBrowserNative', b'inert Browser fixture')
        self._file(self.host / 'Contents/MacOS/YNXFilterHost', b'inert host fixture')
        self._file(self.host / self.provider_relative / 'Contents/MacOS/YNXPrivacyFilter', b'inert provider fixture')
        self._plist(self.host, {'CFBundleIdentifier': self.host_id, 'CFBundleExecutable': 'YNXFilterHost',
            'CFBundlePackageType': 'APPL', 'CFBundleShortVersionString': '1.0', 'CFBundleVersion': '1',
            'YNXReviewedTeamIdentifier': self.team, 'YNXRouteFilterSetupVersion': 1})
        self._plist(self.host / self.provider_relative, {'CFBundleIdentifier': self.provider_id,
            'CFBundleExecutable': 'YNXPrivacyFilter', 'CFBundlePackageType': 'SYSX',
            'YNXReviewedTeamIdentifier': self.team})
        self.review = self._review(self.host)
        self.provider_pin = self.review['providerExecutableSHA256']
        self.route_pins = {}
        self.gate_pins = {}
        self.proof_signature = {'identifier': 'com.ynxweb4.browser.route.nym.probe',
            'teamIdentifier': self.team, 'codeDirectoryHash': 'c' * 40}
        self.backends = {'tor': {'resourcePath': 'PrivacyBackends/Tor',
            'filesSHA256': {'manifest.json': hashlib.sha256(b'inert backend manifest').hexdigest()},
            'runtimeActivated': False, 'productionIsolationAdmitted': False}}
        for mode in ('tor', 'nym'):
            helper = self.app / ('Contents/Helpers/YNX ' + mode.title() + ' Route.app')
            exe = helper / 'Contents/MacOS/YNXBrowserNative'
            gate = helper / 'Contents/Helpers/YNXBackendStartGate'
            self._file(exe, ('inert ' + mode + ' helper').encode())
            self._file(gate, b'inert owned gate')
            self.route_pins[mode] = self._sha(exe)
            self.gate_pins[mode] = self._sha(gate)
            helper_info = {'CFBundleIdentifier': 'com.ynxweb4.browser.route.' + mode,
                'CFBundleExecutable': 'YNXBrowserNative', 'CFBundlePackageType': 'APPL',
                'CFBundleVersion': '46', 'CFBundleShortVersionString': '0.4.3',
                'YNXReviewedTeamIdentifier': self.team, 'YNXPrivacyRouteMode': mode,
                'YNXRouteFilterProviderSHA256': self.provider_pin,
                'YNXBackendStartGateSHA256': self.gate_pins[mode]}
            if mode == 'nym':
                proof = helper / 'Contents/Helpers/YNX Nym Probe.app'
                proof_exe = proof / 'Contents/MacOS/YNXBrowserNative'
                self._file(proof_exe, b'inert normal proof helper')
                self.proof_pin = self._sha(proof_exe)
                helper_info['YNXNymProofHelperSHA256'] = self.proof_pin
                self._plist(proof, {'CFBundleIdentifier': self.proof_signature['identifier'],
                    'CFBundleShortVersionString': '0.4.3', 'CFBundleVersion': '46',
                    'CFBundleExecutable': 'YNXBrowserNative', 'CFBundlePackageType': 'APPL',
                    'YNXNymProofHelper': True, 'LSBackgroundOnly': True,
                    'YNXReviewedTeamIdentifier': self.team,
                    'YNXRouteFilterProviderSHA256': self.provider_pin})
            if mode == 'tor':
                helper_info['YNXBundledPrivacyBackends'] = copy.deepcopy(self.backends)
                self._file(helper / 'Contents/Resources/PrivacyBackends/Tor/manifest.json', b'inert backend manifest')
            self._plist(helper, helper_info)
        self._file(self.app / 'Contents/Resources/PrivacyBackends/Tor/manifest.json', b'inert backend manifest')
        self._plist(self.app, {'CFBundleIdentifier': 'com.ynxweb4.browser.macos',
            'CFBundleExecutable': 'YNXBrowserNative', 'CFBundlePackageType': 'APPL',
            'CFBundleShortVersionString': '0.4.3', 'CFBundleVersion': '46',
            'YNXReviewedTeamIdentifier': self.team,
            'YNXBundledPrivacyBackends': copy.deepcopy(self.backends),
            'YNXRoutedExecutableSHA256': copy.deepcopy(self.route_pins),
            'YNXRouteFilterSetup': {'hostSHA256': self.review['hostExecutableSHA256'],
                                   'providerSHA256': self.provider_pin}})
        # A real routed assembly has at least one independently pinned backend.
        # These are inert DATA; no vendor path is executed or treated as trusted.
        self.receipt = {'schema': 'YNX_NATIVE_DEVELOPER_ID_CANDIDATE_V1',
            'signing': 'Developer ID Application', 'inputExecutableSHA256': self.raw,
            'signedExecutableSHA256': self._sha(self.app / 'Contents/MacOS/YNXBrowserNative'),
            'reviewedTeamIdentifier': self.team, 'signingIdentitySHA1': 'F' * 40,
            'normalRouteFilterProviderBinding': {'providerExecutableSHA256': self.provider_pin,
                'codeSignature': {'identifier': self.provider_id, 'teamIdentifier': self.team,
                                  'codeDirectoryHash': 'b' * 40},
                'platformIsolationAdmitted': False, 'installedOrActivated': False},
            'routeFilterSetup': {'hostSHA256': self.review['hostExecutableSHA256'],
                                 'providerSHA256': self.provider_pin},
            'routeFilterHost': {'bundleName': self.host_name, 'review': copy.deepcopy(self.review)},
            'bundledBackends': copy.deepcopy(self.backends),
            'codeSignatures': {'ordinary': {}, 'tor': {}, 'nym': {}},
            'routedExecutables': copy.deepcopy(self.route_pins),
            'backendStartGates': copy.deepcopy(self.gate_pins),
            'nymProofHelper': {'binarySHA256': self.proof_pin,
                'codeSignature': copy.deepcopy(self.proof_signature),
                'relativePath': 'Contents/Helpers/YNX Nym Probe.app', 'networkTested': False},
            'nymProofResourceConfiguration': None,
            'installed': False, 'launched': False, 'platformIsolationAdmitted': False}
        self.archive = self.source / 'YNX-Browser-and-Route-Filter-macOS.zip'
        self.out = self.root / 'delivery'
        self._archive()
        self.initial_archive = self.archive.read_bytes()

    @staticmethod
    def _sha(path):
        return hashlib.sha256(path.read_bytes()).hexdigest()

    @staticmethod
    def _file(path, data):
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        path.write_bytes(data)
        path.chmod(0o755)

    @staticmethod
    def _plist(app, value):
        (app / 'Contents').mkdir(parents=True, exist_ok=True, mode=0o700)
        (app / 'Contents/Info.plist').write_bytes(plistlib.dumps(value))

    def _review(self, host):
        info = plistlib.loads((host / 'Contents/Info.plist').read_bytes())
        provider = host / self.provider_relative
        pinfo = plistlib.loads((provider / 'Contents/Info.plist').read_bytes())
        if (info.get('CFBundleIdentifier') != self.host_id
                or pinfo.get('CFBundleIdentifier') != self.provider_id
                or info.get('YNXReviewedTeamIdentifier') != self.team
                or pinfo.get('YNXReviewedTeamIdentifier') != self.team):
            raise ValueError('fixture identity mismatch')
        return {'schema': 'P05_NE_PACKAGED_HOST_REVIEW_V1', 'team': self.team,
            'hostIdentifier': self.host_id, 'providerIdentifier': self.provider_id,
            'hostExecutableSHA256': self._sha(host / 'Contents/MacOS/YNXFilterHost'),
            'providerExecutableSHA256': self._sha(provider / 'Contents/MacOS/YNXPrivacyFilter'),
            'codeSignaturesChecked': True, 'signingClass': 'Developer ID Application',
            'syntheticAcceptanceCompiled': False, 'localSigningPerformed': False,
            'profileView': 'PLIST_COMPATIBILITY_ONLY_SYSTEM_CMS_DER_POLICY_REMAINS_AUTHORITATIVE',
            'installed': False, 'activated': False, 'notarization': 'NOT_CHECKED',
            'productionRouteAdmission': False,
            'routeFilterSetupVersion': info.get('YNXRouteFilterSetupVersion'),
            'routeFilterSetupSupported': type(info.get('YNXRouteFilterSetupVersion')) is int
                and info['YNXRouteFilterSetupVersion'] == 1}

    def _archive(self):
        if self.archive.exists():
            self.archive.unlink()
        self.receipt['distributionArchive'] = self.module['archive_installable_apps'](
            self.stage, self.archive, include_filter=True)

    def _finalize(self, receipt_sha=None):
        raw = json.dumps(self.receipt).encode()
        (self.source / 'YNX Browser.package.json').write_bytes(raw)
        return self.module['finalize_routed'](self.source,
            receipt_sha or hashlib.sha256(raw).hexdigest(), self.raw, self.out)

    def _apple_scope(self, deny=None):
        """Mock trust/Apple outcomes only; ditto remains the actual system tool."""
        from contextlib import ExitStack
        stack = ExitStack()
        real_run = subprocess.run
        self.actions = []
        self.deep_checks = []
        self.companion_paths = []
        def companion(host, team, pin):
            self.companion_paths.append(Path(host))
            self.assertEqual(team, self.team)
            review = self._review(Path(host))
            if review['providerExecutableSHA256'] != pin:
                raise ValueError('fixture provider bytes differ from the requested pin')
            return review
        def apple(argv, **kwargs):
            if argv[0] == '/usr/bin/ditto':
                return real_run(argv, **kwargs)
            if argv[:2] == ['/usr/bin/unzip', '-tq']:
                # CRC verification remains the real system tool on this inert ZIP.
                return real_run(argv, **kwargs)
            path = Path(argv[-1])
            if argv[0] == '/usr/bin/codesign':
                self.assertIn('--verify', argv)
                self.assertIn('--deep', argv)
                self.assertIn('--strict', argv)
                self.assertIn('--all-architectures', argv)
                self.assertEqual(path.name, self.app_name)
                self.deep_checks.append(list(argv))
                if deny == (self.app_name, 'deep'):
                    raise subprocess.CalledProcessError(3, argv)
                return subprocess.CompletedProcess(argv, 0, stdout=b'', stderr=b'')
            if argv[:2] == ['/usr/bin/xcrun', 'stapler']:
                action = argv[2]
            elif argv[0] == '/usr/sbin/spctl':
                action = 'assess'
            else:
                raise AssertionError('unexpected external tool in inert routed fixture: ' + repr(argv))
            self.assertIn(path.name, {self.app_name, self.host_name})
            self.actions.append((path.name, action))
            if deny == (path.name, action):
                raise subprocess.CalledProcessError(65 if action != 'assess' else 3, argv)
            marker = path / 'Contents/test-ticket'
            if action == 'staple':
                marker.write_bytes(('fixture ticket ' + path.name).encode())
            else:
                self.assertEqual(marker.read_bytes(), ('fixture ticket ' + path.name).encode())
                self.assertNotEqual(path.parent, self.stage)
            return subprocess.CompletedProcess(argv, 0)
        entry = self.module['finalize_routed']
        stack.enter_context(mock.patch.dict(entry.__globals__,
            verify_distribution_code=mock.Mock(), verify_companion=companion))
        stack.enter_context(mock.patch.dict(self.module['packager'],
            signature_identity=mock.Mock(return_value=self.proof_signature)))
        stack.enter_context(mock.patch.object(subprocess, 'run', side_effect=apple))
        return stack

    def test_two_app_stapled_archive_roundtrip_preserves_input_pair(self):
        with self._apple_scope():
            self._finalize()
        for name in (self.app_name, self.host_name):
            for action in ('staple', 'validate', 'assess'):
                self.assertEqual(self.actions.count((name, action)), 1)
        self.assertGreaterEqual(len(self.companion_paths), 2)
        self.assertGreaterEqual(len(self.deep_checks), 2)
        result = json.loads((self.out / 'distribution.json').read_bytes())
        self.assertEqual(result['distributionArchive']['sha256'], self._sha(self.out / self.archive.name))
        self.assertFalse(result['installed'] or result['launched'])
        self.assertEqual(result['applications'], [self.app_name, self.host_name])
        self.assertIs(result['stapledTicketValidated'], True)
        self.assertIs(result['gatekeeperAssessmentPassed'], True)
        self.assertIs(result['platformIsolationAdmitted'], False)
        with zipfile.ZipFile(self.out / self.archive.name) as z:
            roots = {n.split('/')[0] for n in z.namelist()} - {'__MACOSX'}
            self.assertEqual(roots, {self.app_name, self.host_name})
            for name in roots:
                self.assertEqual(z.read(name + '/Contents/test-ticket'), ('fixture ticket ' + name).encode())
        self.assertEqual(self.archive.read_bytes(), self.initial_archive)
        self.assertFalse((self.app / 'Contents/test-ticket').exists())
        self.assertFalse((self.host / 'Contents/test-ticket').exists())

    def test_either_app_staple_validate_or_assess_failure_publishes_nothing(self):
        for name in (self.app_name, self.host_name):
            for action in ('staple', 'validate', 'assess'):
                with self.subTest(app=name, action=action), self._apple_scope((name, action)):
                    with self.assertRaises(subprocess.CalledProcessError):
                        self._finalize()
                self.assertFalse(self.out.exists())
                self.assertEqual(self.archive.read_bytes(), self.initial_archive)
                self.assertFalse((self.app / 'Contents/test-ticket').exists())
                self.assertFalse((self.host / 'Contents/test-ticket').exists())

    def test_wrong_receipt_or_archive_never_reaches_apple_tools(self):
        for change in ('receipt', 'archive'):
            with self.subTest(change=change), self._apple_scope():
                if change == 'archive':
                    self.archive.write_bytes(b'changed archive fixture')
                with self.assertRaises(ValueError):
                    self._finalize(receipt_sha='0' * 64 if change == 'receipt' else None)
                self.assertEqual(self.actions, [])
                self.assertFalse(self.out.exists())
        self.archive.write_bytes(self.initial_archive)

    def test_provider_or_host_bytes_cannot_change_under_pinned_review(self):
        for relative in ('Contents/MacOS/YNXFilterHost',
                         str(self.provider_relative / 'Contents/MacOS/YNXPrivacyFilter')):
            file = self.host / relative
            original = file.read_bytes()
            with self.subTest(component=relative):
                file.write_bytes(b'mismatched fixture component')
                self._archive()  # Bind archive integrity, leaving the original reviewed component pins.
                with self._apple_scope():
                    with self.assertRaises(ValueError):
                        self._finalize()
                    self.assertEqual(self.actions, [])
                self.assertFalse(self.out.exists())
                file.write_bytes(original)
        self._archive()

    def test_main_provider_setup_binding_cannot_disagree_with_companion(self):
        path = self.app / 'Contents/Info.plist'
        info = plistlib.loads(path.read_bytes())
        info['YNXRouteFilterSetup']['providerSHA256'] = '0' * 64
        path.write_bytes(plistlib.dumps(info))
        self._archive()
        with self._apple_scope():
            with self.assertRaises(ValueError):
                self._finalize()
            self.assertEqual(self.actions, [])
        self.assertFalse(self.out.exists())

    def test_archive_must_contain_exact_pair_no_third_root_or_links(self):
        for kind in ('third-root', 'link'):
            with self.subTest(kind=kind):
                with zipfile.ZipFile(self.archive, 'w') as z:
                    if kind == 'third-root':
                        z.writestr('Other.app/Contents/marker', b'not part of the receipt')
                    else:
                        link = zipfile.ZipInfo(self.app_name + '/Contents/link')
                        link.create_system = 3
                        link.external_attr = 0o120777 << 16
                        z.writestr(link, '/private/tmp/not-a-fixture-input')
                self.receipt['distributionArchive']['sha256'] = self._sha(self.archive)
                with self._apple_scope():
                    with self.assertRaises(ValueError):
                        self._finalize()
                    self.assertEqual(self.actions, [])
                self.assertFalse(self.out.exists())

    def test_each_route_helper_mode_and_provider_binding_must_match(self):
        for mode in ('tor', 'nym'):
            helper = self.app / ('Contents/Helpers/YNX ' + mode.title() + ' Route.app')
            info_path = helper / 'Contents/Info.plist'
            exe = helper / 'Contents/MacOS/YNXBrowserNative'
            original_info = info_path.read_bytes()
            original_exe = exe.read_bytes()
            for change in ('mode', 'provider', 'executable'):
                with self.subTest(mode=mode, change=change):
                    info = plistlib.loads(original_info)
                    if change == 'mode':
                        info['YNXPrivacyRouteMode'] = 'nym' if mode == 'tor' else 'tor'
                    elif change == 'provider':
                        info['YNXRouteFilterProviderSHA256'] = '0' * 64
                    else:
                        exe.write_bytes(b'different inert route helper')
                    info_path.write_bytes(plistlib.dumps(info))
                    self._archive()
                    with self._apple_scope():
                        with self.assertRaises(ValueError):
                            self._finalize()
                        self.assertEqual(self.actions, [])
                    self.assertFalse(self.out.exists())
                    info_path.write_bytes(original_info)
                    exe.write_bytes(original_exe)
        self._archive()

    def test_nested_browser_signature_refusal_publishes_nothing(self):
        with self._apple_scope((self.app_name, 'deep')):
            with self.assertRaises(subprocess.CalledProcessError):
                self._finalize()
            self.assertEqual(self.actions, [])
            self.assertTrue(self.deep_checks)
        self.assertFalse(self.out.exists())
        self.assertEqual(self.archive.read_bytes(), self.initial_archive)


@unittest.skipUnless(sys.platform == 'darwin', 'uses real private ZIP/ditto fixtures')
class StandardNotarization(unittest.TestCase):
    """Actual archive/binding code; Apple transport/signature outcomes are explicit doubles."""
    def setUp(self):
        StandardDistribution.setUp(self)
        self.identifier = 'f3f53754-989a-485f-85f9-f463844c68a3'
        self.calls = []
        self.info_status = 'Accepted'
        self.log_id = self.identifier.upper()
        self.log_sha = self.receipt['distributionArchive']['sha256']
        self.submit_body = {'id': self.identifier, 'message': 'fixture upload recorded'}
        self.submit_code = 0
        self.on_submit = None
        self.receipt_path = self.source / 'YNX Browser.package.json'
        self.receipt_path.write_text(json.dumps(self.receipt))
        self.receipt_sha = self.module['file_sha256'](self.receipt_path)
        self.submit_out = self.root / 'submission'
        self.status_count = 0
        self.signature = mock.Mock()

    def apple(self, argv, output, label, timeout):
        self.calls.append(list(argv))
        self.assertEqual(argv[:2], ['/usr/bin/xcrun', 'notarytool'])
        self.assertNotIn('--force', argv)
        self.assertIn('--keychain-profile', argv)
        if label == 'submit':
            self.assertNotEqual(Path(argv[3]), self.archive)
            self.assertEqual(self.module['file_sha256'](Path(argv[3])), self.receipt['distributionArchive']['sha256'])
            self.assertTrue((output / 'request.json').is_file())
            if self.on_submit:
                self.on_submit()
            body, code = self.submit_body, self.submit_code
        elif label == 'info':
            self.assertEqual(argv[3], self.identifier)
            body, code = {'id': self.identifier, 'status': self.info_status}, 0
        elif label == 'log':
            self.assertEqual(argv[3], self.identifier)
            body, code = {'jobId': self.log_id, 'status': self.info_status, 'sha256': self.log_sha,
                          'issues': [{'severity': 'warning', 'message': 'fixture only'}]}, 0
        else:
            self.fail('Unexpected Apple operation')
        (output / (label + '.stdout')).write_text(json.dumps(body) if isinstance(body, dict) else body)
        (output / (label + '.stderr')).write_bytes(b'')
        record = {'originalWait': code, 'timedOut': code == -15, 'TEST_DOUBLE_NO_APPLE_PROCESS': True}
        (output / (label + '-process.json')).write_text(json.dumps(record))
        return record

    def submit(self, *, receipt_sha=None):
        entry = self.module['submit_standard']
        with mock.patch.dict(entry.__globals__, verify_distribution_code=self.signature, invoke_notary=self.apple):
            return entry(self.source, receipt_sha or self.receipt_sha, self.raw, 'existing-owner-profile', self.submit_out)

    def status(self):
        self.status_count += 1
        entry = self.module['notarization_status']
        receipt = self.submit_out / 'submission.json'
        out = self.root / ('status-' + str(self.status_count))
        with mock.patch.dict(entry.__globals__, invoke_notary=self.apple):
            result = entry(receipt, self.module['file_sha256'](receipt), 'existing-owner-profile', out)
        return result, out

    def test_submit_records_exact_signed_snapshot_and_never_claims_acceptance(self):
        original = self.archive.read_bytes()
        self.on_submit = lambda: self.archive.write_bytes(b'changed original after snapshot')
        result = self.submit()
        self.assertEqual(result['state'], 'SUBMISSION_RECORDED_STATUS_NOT_YET_CHECKED')
        self.assertFalse(result['appleAccepted'] or result['installed'] or result['launched'])
        self.assertEqual((self.submit_out / self.archive.name).read_bytes(), original)
        self.signature.assert_called_once()
        self.assertEqual(len(self.calls), 1)
        with self.assertRaises(FileExistsError):
            self.archive.write_bytes(original)
            self.submit()
        self.assertEqual(len(self.calls), 1)

    def test_submit_keeps_verified_receipt_bytes_when_producer_replaces_after_final_check(self):
        original = self.receipt_path.read_bytes()
        replacement = json.dumps({**self.receipt, 'producerRevision': 'newer-after-final-check'}, sort_keys=True).encode()
        entry = self.module['submit_standard']
        read = entry.__globals__['notary_file']
        replaced = []

        def update_after_verified_read(path, *, json_bytes=False):
            value = read(path, json_bytes=json_bytes)
            if Path(path) == self.receipt_path and self.signature.called and not replaced:
                # A real atomic producer update after the last source check but
                # before the consumer persists its signing-receipt snapshot.
                pending = self.receipt_path.with_name('producer-update.json')
                pending.write_bytes(replacement)
                os.replace(pending, self.receipt_path)
                replaced.append(True)
            return value

        with mock.patch.dict(entry.__globals__, notary_file=update_after_verified_read):
            result = self.submit()
        self.assertEqual(replaced, [True])
        self.assertEqual(self.receipt_path.read_bytes(), replacement)
        self.assertEqual((self.submit_out / 'signing-receipt.json').read_bytes(), original)
        request = json.loads((self.submit_out / 'request.json').read_bytes())
        self.assertEqual(request['candidateReceiptSHA256'], hashlib.sha256(original).hexdigest())
        self.assertEqual(self.module['file_sha256'](self.submit_out / 'signing-receipt.json'), self.receipt_sha)
        self.assertEqual(result['state'], 'SUBMISSION_RECORDED_STATUS_NOT_YET_CHECKED')
        self.assertFalse(result['appleAccepted'] or result['installed'] or result['launched'])
        self.assertEqual([call[2] for call in self.calls], ['submit'])

    def test_status_parses_only_pinned_receipt_bytes_during_producer_updates(self):
        self.submit()
        saved = {name: (self.submit_out / name).read_bytes()
                 for name in ['submission.json', 'request.json', 'signing-receipt.json']}
        entry = self.module['notarization_status']
        read = entry.__globals__['notary_file']
        updates = {'submission.json': ('submissionID', '11455cd5-cf2e-43ab-ad39-b203190831b1'),
                   'request.json': ('inputExecutableSHA256', '0' * 64),
                   'signing-receipt.json': ('reviewedTeamIdentifier', 'CHANGED999')}
        for name, (field, changed) in updates.items():
            with self.subTest(receipt=name):
                for restore, raw in saved.items():
                    (self.submit_out / restore).write_bytes(raw)
                target = self.submit_out / name
                value = json.loads(saved[name]); value[field] = changed
                replacement = json.dumps(value, sort_keys=True).encode()
                replaced = []

                def update_after_verified_read(path, *, json_bytes=False):
                    raw = read(path, json_bytes=json_bytes)
                    if Path(path) == target and not replaced:
                        pending = target.with_name('producer-update.json')
                        pending.write_bytes(replacement)
                        os.replace(pending, target)
                        replaced.append(True)
                    return raw

                calls_before = len(self.calls)
                with mock.patch.dict(entry.__globals__, notary_file=update_after_verified_read):
                    result, _out = self.status()
                self.assertEqual(replaced, [True])
                self.assertEqual(target.read_bytes(), replacement)
                self.assertEqual(result['submissionID'], self.identifier)
                self.assertEqual(result['submissionReceiptSHA256'], hashlib.sha256(saved['submission.json']).hexdigest())
                self.assertEqual(result['requestSHA256'], hashlib.sha256(saved['request.json']).hexdigest())
                self.assertEqual(result['archiveSHA256'], self.receipt['distributionArchive']['sha256'])
                self.assertTrue(result['appleAccepted'])  # Explicit Apple outcome double only.
                self.assertFalse(result['installed'] or result['launched'])
                self.assertEqual([call[2] for call in self.calls[calls_before:]], ['info', 'log'])

    def test_wrong_receipt_archive_and_role_refuse_before_apple_submit(self):
        with self.assertRaisesRegex(ValueError, 'Signing receipt differs'):
            self.submit(receipt_sha='0' * 64)
        self.assertFalse(self.submit_out.exists())
        original = copy.deepcopy(self.receipt)
        self.receipt['codeSignatures']['nym'] = {}
        self.receipt_path.write_text(json.dumps(self.receipt))
        self.receipt_sha = self.module['file_sha256'](self.receipt_path)
        with self.assertRaisesRegex(ValueError, 'original Standard'):
            self.submit()
        self.assertFalse(self.submit_out.exists())
        self.receipt = original
        self.receipt_path.write_text(json.dumps(self.receipt))
        self.receipt_sha = self.module['file_sha256'](self.receipt_path)
        self.archive.write_bytes(b'wrong archive')
        with self.assertRaisesRegex(ValueError, 'Archive differs'):
            self.submit()
        self.assertFalse(self.calls)

    def test_signature_refusal_cannot_upload_qa_or_inert_artifact(self):
        self.signature.side_effect = subprocess.CalledProcessError(1, ['codesign-fixture'])
        with self.assertRaises(subprocess.CalledProcessError):
            self.submit()
        self.assertFalse(self.calls)
        self.assertFalse((self.submit_out / 'request.json').exists())

    def test_lost_submit_response_stays_unknown_and_status_cannot_resubmit(self):
        for body, code in [('not JSON', -15), ({'message': 'no ID'}, 1)]:
            with self.subTest(code=code):
                self.submit_out = self.root / ('unknown-' + str(abs(code)))
                self.submit_body, self.submit_code = body, code
                result = self.submit()
                self.assertEqual(result['state'], 'UNKNOWN')
                self.assertIsNone(result['submissionID'])
                before = len(self.calls)
                with self.assertRaisesRegex(ValueError, 'Missing Apple submission identifier'):
                    self.status()
                self.assertEqual(len(self.calls), before)

    def test_pending_and_accepted_terminal_log_stay_bound_to_same_request(self):
        self.submit()
        self.info_status = 'In Progress'
        pending, _out = self.status()
        self.assertEqual(pending['state'], 'IN_PROGRESS')
        self.assertFalse(pending['appleAccepted'])
        self.assertEqual([a[2] for a in self.calls], ['submit', 'info'])
        self.info_status = 'Accepted'
        accepted, out = self.status()
        self.assertTrue(accepted['appleAccepted'])
        self.assertEqual(accepted['terminalLogSHA256'], self.module['file_sha256'](out / 'log.stdout'))
        self.assertEqual(accepted['infoResponseSHA256'], self.module['file_sha256'](out / 'info.stdout'))
        self.assertEqual(accepted['logProcessReceiptSHA256'], self.module['file_sha256'](out / 'log-process.json'))
        self.assertEqual(accepted['archiveSHA256'], self.receipt['distributionArchive']['sha256'])
        self.assertFalse(accepted['installed'] or accepted['launched'])
        self.assertIn('finalize-standard', accepted['nextFinalizeArgv'])
        self.assertEqual([a[2] for a in self.calls], ['submit', 'info', 'info', 'log'])

    def test_invalid_terminal_log_is_preserved_without_delivery(self):
        self.submit()
        self.info_status = 'Invalid'
        result, out = self.status()
        self.assertEqual(result['state'], 'INVALID')
        self.assertFalse(result['appleAccepted'])
        self.assertNotIn('nextFinalizeArgv', result)
        self.assertTrue((out / 'log.stdout').is_file())
        self.assertFalse((out / self.archive.name).exists())

    def test_other_job_or_archive_log_never_becomes_accepted(self):
        self.submit()
        for field in ['id', 'digest']:
            with self.subTest(field=field):
                self.log_id = '11455cd5-cf2e-43ab-ad39-b203190831b1' if field == 'id' else self.identifier
                self.log_sha = '0' * 64 if field == 'digest' else self.receipt['distributionArchive']['sha256']
                result, _out = self.status()
                self.assertEqual(result['state'], 'UNKNOWN')
                self.assertFalse(result['appleAccepted'])
                self.assertNotIn('nextFinalizeArgv', result)

    def test_changed_saved_archive_or_receipt_fails_before_status_request(self):
        self.submit()
        (self.submit_out / self.archive.name).write_bytes(b'changed saved bytes')
        before = len(self.calls)
        with self.assertRaisesRegex(ValueError, 'archive or signing receipt changed'):
            self.status()
        self.assertEqual(len(self.calls), before)
        self.assertFalse((self.root / 'status-1').exists())

    def test_self_rehashed_request_cannot_change_original_raw_browser_binding(self):
        self.submit()
        request = self.submit_out / 'request.json'
        value = json.loads(request.read_text()); value['inputExecutableSHA256'] = '0' * 64
        request.write_text(json.dumps(value))
        receipt = self.submit_out / 'submission.json'
        value = json.loads(receipt.read_text()); value['requestSHA256'] = self.module['file_sha256'](request)
        receipt.write_text(json.dumps(value))
        before = len(self.calls)
        with self.assertRaisesRegex(ValueError, 'metadata differs'):
            self.status()
        self.assertEqual(len(self.calls), before)

    def test_cli_exposes_profile_reference_without_password_or_team_override(self):
        for command in ['submit-standard', 'notarization-status']:
            result = subprocess.run([sys.executable, '-B', str(SCRIPTS / 'package-macos-reviewed.py'), command, '--help'],
                                    capture_output=True, check=True, timeout=10)
            self.assertIn(b'--keychain-profile', result.stdout)
            self.assertNotIn(b'--password', result.stdout)
            self.assertNotIn(b'--team-id', result.stdout)
            self.assertNotIn(b'--key-id', result.stdout)

    def test_json_duplicates_fifo_and_profile_injection_refuse(self):
        duplicate = self.root / 'duplicate.json'; duplicate.write_text('{"id":"a","id":"b"}')
        with self.assertRaisesRegex(ValueError, 'Duplicate'):
            self.module['notary_json'](duplicate)
        fifo = self.root / 'unwritten-fifo'; os.mkfifo(fifo)
        with self.assertRaisesRegex(ValueError, 'bounded regular'):
            self.module['notary_json'](fifo)
        for profile in ['', '--password', 'profile\nsecret']:
            with self.assertRaises(ValueError): self.module['notary_profile'](profile)

    def test_actual_local_cli_timeout_reaps_only_harmless_child_and_retains_output(self):
        out = self.root / 'local-child'; out.mkdir()
        record = self.module['invoke_notary']([sys.executable, '-c', 'import time; print("offline fixture", flush=True); time.sleep(20)'],
                                              out, 'local', 0.1)
        self.assertTrue(record['timedOut'] and record['reaped'])
        self.assertNotEqual(record['originalWait'], 0)
        self.assertIn(b'offline fixture', (out / 'local.stdout').read_bytes())
        self.assertTrue((out / 'local-process.json').exists())


@unittest.skipUnless(sys.platform == 'darwin', 'uses actual private ditto pair fixtures')
class RoutedNotarization(unittest.TestCase):
    """Original pair validators and real archives; signature/notary outcomes are doubles."""
    _sha = staticmethod(RoutedDistribution._sha)
    _file = staticmethod(RoutedDistribution._file)
    _plist = staticmethod(RoutedDistribution._plist)
    _review = RoutedDistribution._review
    _archive = RoutedDistribution._archive
    _apple_scope = RoutedDistribution._apple_scope

    def setUp(self):
        RoutedDistribution.setUp(self)
        self.identifier = '5dc2a767-817f-4480-92a3-4991a19803f6'
        self.calls = []
        self.submit_out = self.root / 'submission'
        self.status_out = self.root / 'status'
        self.bad_response = False
        self.status_text = 'Accepted'

    def _notary(self, argv, output, label, timeout):
        self.calls.append(argv)
        self.assertEqual(argv[:2], ['/usr/bin/xcrun', 'notarytool'])
        if label == 'submit':
            self.assertEqual(self._sha(Path(argv[3])), self.receipt['distributionArchive']['sha256'])
            self.assertEqual(Path(argv[3]).name, self.module['ROUTED_ARCHIVE'])
            self.assertNotEqual(Path(argv[3]), self.archive)
            body = 'bad response' if self.bad_response else json.dumps({'id': self.identifier})
        elif label == 'info':
            body = json.dumps({'id': self.identifier, 'status': self.status_text})
        elif label == 'log':
            body = json.dumps({'jobId': self.identifier.upper(), 'status': self.status_text,
                               'sha256': self.receipt['distributionArchive']['sha256']})
        else: self.fail('Unexpected operation')
        (output / (label + '.stdout')).write_text(body)
        (output / (label + '.stderr')).write_bytes(b'')
        record = {'originalWait': 0, 'timedOut': False, 'TEST_DOUBLE_NO_APPLE_PROCESS': True}
        (output / (label + '-process.json')).write_text(json.dumps(record))
        return record

    def _submit(self):
        value = json.dumps(self.receipt).encode()
        (self.source / 'YNX Browser.package.json').write_bytes(value)
        entry = self.module['submit_routed']
        with mock.patch.dict(entry.__globals__, invoke_notary=self._notary):
            return entry(self.source, hashlib.sha256(value).hexdigest(), self.raw,
                         'existing-owner-profile', self.submit_out)

    def _status(self):
        entry = self.module['notarization_status']
        path = self.submit_out / 'submission.json'
        with mock.patch.dict(entry.__globals__, invoke_notary=self._notary):
            return entry(path, self._sha(path), 'existing-owner-profile', self.status_out)

    def test_pair_uses_original_companion_and_nested_checks_before_upload(self):
        with self._apple_scope():
            result = self._submit()
            self.assertEqual(len(self.companion_paths), 1)
            self.assertEqual(self.companion_paths[0].name, self.host_name)
            self.assertEqual(self.companion_paths[0].parent.name, 'input-check')
            self.assertEqual(len(self.deep_checks), 1)
            self.assertFalse(self.actions)  # No stapler/Gatekeeper operation in submit.
        self.assertEqual(result['schema'], 'YNX_ROUTED_NOTARY_SUBMISSION_V1')
        request = json.loads((self.submit_out / 'request.json').read_text())
        self.assertEqual(request['applications'], [self.app_name, self.host_name])
        self.assertEqual(request['providerExecutableSHA256'], self.provider_pin)
        self.assertEqual(request['routedExecutables'], self.route_pins)
        accepted = self._status()
        self.assertTrue(accepted['appleAccepted'])
        self.assertIn('finalize-routed', accepted['nextFinalizeArgv'])
        self.assertFalse(accepted['installed'] or accepted['launched'] or accepted['platformIsolationAdmitted'])
        self.assertEqual([a[2] for a in self.calls], ['submit', 'info', 'log'])
        self.assertEqual(self.archive.read_bytes(), self.initial_archive)

    def test_changed_host_provider_proof_or_helper_binding_never_uploads(self):
        entries = [self.host / 'Contents/MacOS/YNXFilterHost',
                   self.host / self.provider_relative / 'Contents/MacOS/YNXPrivacyFilter',
                   self.app / 'Contents/Helpers/YNX Nym Route.app/Contents/Helpers/YNX Nym Probe.app/Contents/MacOS/YNXBrowserNative',
                   self.app / 'Contents/Helpers/YNX Tor Route.app/Contents/MacOS/YNXBrowserNative']
        for index, path in enumerate(entries):
            with self.subTest(path=path.name):
                old = path.read_bytes(); path.write_bytes(b'changed inert component')
                self._archive(); self.submit_out = self.root / ('bad-pair-' + str(index))
                with self._apple_scope(), self.assertRaises(ValueError):
                    self._submit()
                self.assertFalse(self.calls)
                self.assertFalse((self.submit_out / 'request.json').exists())
                path.write_bytes(old)
        self._archive()

    def test_actual_nested_signature_refusal_prevents_submission(self):
        with self._apple_scope(deny=(self.app_name, 'deep')), self.assertRaises(subprocess.CalledProcessError):
            self._submit()
        self.assertFalse(self.calls)
        self.assertFalse((self.submit_out / 'request.json').exists())

    def test_route_runtime_files_and_start_gate_match_the_signing_receipt(self):
        helper = self.app / 'Contents/Helpers/YNX Tor Route.app'
        for index, target in enumerate((
                self.app / 'Contents/Resources/PrivacyBackends/Tor/manifest.json',
                helper / 'Contents/Resources/PrivacyBackends/Tor/manifest.json',
                helper / 'Contents/Helpers/YNXBackendStartGate')):
            with self.subTest(target=target.relative_to(self.app)):
                original = target.read_bytes()
                target.write_bytes(b'different bytes in the packaged candidate')
                self._archive()
                self.submit_out = self.root / f'changed-component-{index}'
                try:
                    with self._apple_scope(), self.assertRaises(ValueError):
                        self._submit()
                    self.assertFalse(self.calls)
                finally:
                    target.write_bytes(original)

    def test_missing_host_or_third_app_is_rejected_before_submit(self):
        for mode in ['missing', 'extra']:
            with self.subTest(mode=mode):
                stage = self.root / ('bad-stage-' + mode)
                shutil.copytree(self.stage, stage)
                if mode == 'missing': shutil.rmtree(stage / self.host_name)
                else: (stage / 'unexpected.app').mkdir()
                self.archive.unlink()
                subprocess.run(['/usr/bin/ditto', '-c', '-k', '--sequesterRsrc', str(stage), str(self.archive)], check=True)
                self.receipt['distributionArchive']['sha256'] = self._sha(self.archive)
                self.submit_out = self.root / ('bad-roots-' + mode)
                with self._apple_scope(), self.assertRaises(ValueError): self._submit()
                self.assertFalse(self.calls)

    def test_standard_command_cannot_submit_routed_pair(self):
        value = json.dumps(self.receipt).encode()
        (self.source / 'YNX Browser.package.json').write_bytes(value)
        with self._apple_scope(), self.assertRaisesRegex(ValueError, 'for this command'):
            self.module['submit_standard'](self.source, hashlib.sha256(value).hexdigest(), self.raw,
                                           'existing-owner-profile', self.submit_out)
        self.assertFalse(self.submit_out.exists())
        self.assertFalse(self.calls)

    def test_routed_unknown_response_never_replays_and_cannot_query_an_invented_id(self):
        self.bad_response = True
        with self._apple_scope(): result = self._submit()
        self.assertEqual(result['state'], 'UNKNOWN')
        self.assertFalse(result['appleAccepted'])
        with self.assertRaisesRegex(ValueError, 'Missing Apple submission identifier'): self._status()
        self.assertEqual([a[2] for a in self.calls], ['submit'])
        with self._apple_scope(), self.assertRaises(FileExistsError): self._submit()
        self.assertEqual(len(self.calls), 1)

    def test_saved_companion_metadata_tamper_refuses_status_before_apple(self):
        with self._apple_scope(): self._submit()
        path = self.submit_out / 'request.json'
        value = json.loads(path.read_text()); value['providerExecutableSHA256'] = '0' * 64
        path.write_text(json.dumps(value))
        submission = self.submit_out / 'submission.json'
        value = json.loads(submission.read_text()); value['requestSHA256'] = self._sha(path)
        submission.write_text(json.dumps(value))
        with self.assertRaisesRegex(ValueError, 'companion/helper binding changed'): self._status()
        self.assertEqual([a[2] for a in self.calls], ['submit'])

    def test_submit_routed_cli_uses_same_profile_reference(self):
        result = subprocess.run([sys.executable, '-B', str(SCRIPTS / 'package-macos-reviewed.py'),
                                 'submit-routed', '--help'], capture_output=True, check=True, timeout=10)
        self.assertIn(b'--keychain-profile', result.stdout)
        self.assertNotIn(b'--password', result.stdout)
        self.assertNotIn(b'--route-filter-provider-sha256', result.stdout)



class TorReviewedVendorContract(unittest.TestCase):
    """Actual source contract/export and assembler; Apple outcomes are explicit doubles.

    The byte strings are inert test data, never a signed or executable supply.
    No signing identity, system policy or network is queried by this class.
    """
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='ynx-reviewed-tor-', dir='/private/tmp')
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.browser = self.root / 'browser'
        names = ['scripts/package-macos-native.py', 'scripts/package-macos-reviewed.py',
                 'scripts/privacy_backend_supply.py', 'scripts/nym_build_pins.py',
                 'privacy-routing/tor/build_contract.py', 'privacy-routing/tor/tests/bundled-tor-manifest-v1.json',
                 'privacy-routing/tor/tests/bundled-tor-build-contract.json']
        names += ['native/Sources/YNXBrowserNative/' + name for name in
                  ['BundledTorBackend.swift', 'PrivacyTorPlatform.swift', 'TorProtectedRouteProvider.swift']]
        for name in names:
            target = self.browser / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(SCRIPTS.parent / name, target)
        self.imports = mock.patch.dict(sys.modules)
        self.imports.__enter__()
        self.addCleanup(self.imports.__exit__, None, None, None)
        for name in ['privacy_backend_supply', 'nym_build_pins']:
            sys.modules.pop(name, None)
        self.scripts = self.browser / 'scripts'
        sys.path.insert(0, str(self.scripts)); self.addCleanup(sys.path.remove, str(self.scripts))
        self.module = runpy.run_path(str(self.scripts / 'package-macos-reviewed.py'))
        self.tor = runpy.run_path(str(self.browser / 'privacy-routing/tor/build_contract.py'))
        self.original = self.tor['original_contract']()
        self.team = 'APPTEAM123'
        self.vendor_team = 'VENDOR1234'
        self.gate = b'inert owned gate input, not executed'
        self.signer = object.__new__(self.module['ReviewedSigner'])
        self.signer.team = self.team
        self.signer.gate_sha = hashlib.sha256(self.gate).hexdigest()
        self.signer.browser_sha = '0' * 64
        self.signer.fingerprint = 'F' * 40
        self.app = self.root / 'candidate.app'
        self.payloads = {'arti': b'inert signed-Arti fixture', 'lyrebird': b'inert signed-PT fixture'}

    @staticmethod
    def entry(raw):
        return (raw, 0o755, hashlib.sha256(raw).hexdigest())

    def select_signed(self):
        value = {**self.original, 'schema': 'ynx-bundled-tor-signed-v2',
                 'preSignArtiSHA256': self.tor['ORIGINAL_ARTI'],
                 'preSignLyrebirdSHA256': self.tor['ORIGINAL_PT'],
                 'artiSHA256': hashlib.sha256(self.payloads['arti']).hexdigest(),
                 'lyrebirdSHA256': hashlib.sha256(self.payloads['lyrebird']).hexdigest(),
                 'artiIdentifier': 'org.example.reviewed.arti', 'lyrebirdIdentifier': 'org.example.reviewed.lyrebird',
                 'artiCDHash': 'a' * 40, 'lyrebirdCDHash': 'b' * 40,
                 'signingTeamIdentifier': self.vendor_team,
                 'artiProjectionSHA256': 'c' * 64, 'lyrebirdProjectionSHA256': 'd' * 64,
                 'noticeCoverageSHA256': '3f8d7745e1c04bf8c4bdd6134bd29fbb46cde56bd8ef6509d9ffbc898764b5bd'}
        self.raw = self.tor['encoded'](value)
        overlay = self.root / 'reviewed-source-overlay'
        export = self.tor['export_sources'](overlay, self.raw)
        for relative in export['filesSHA256']:
            target = self.browser / relative
            shutil.copyfile(overlay / relative, target)
        self.contract = value
        self.files = {name: self.entry(raw) for name, raw in self.payloads.items()}
        self.files['manifest.json'] = self.entry(self.raw)
        for name, raw in self.payloads.items():
            path = self.app / 'Contents/Resources/PrivacyBackends/Tor' / name
            path.parent.mkdir(parents=True, exist_ok=True); path.write_bytes(raw)
        return self.files

    def require(self, supplies):
        self.signer.require_inputs({'CFBundleIdentifier': 'com.ynxweb4.browser.macos', 'YNXReviewedTeamIdentifier': self.team},
                                   {'providerExecutableSHA256': 'e' * 64}, supplies, self.gate)

    def test_original_v1_refused_before_output_copy_or_sign(self):
        files = {'manifest.json': self.entry(self.tor['encoded'](self.original))}
        package = self.module['packager']['package']
        executable = self.root / 'inert-source'; executable.write_bytes(self.gate)
        with mock.patch.dict(package.__globals__,
                read_normal_template=lambda: {'CFBundleIdentifier': 'com.ynxweb4.browser.macos', 'YNXReviewedTeamIdentifier': self.team},
                read_supply=lambda *a, **k: files,
                validate_route_filter_provider=lambda *a: {'providerExecutableSHA256': 'e' * 64},
                copy_browser_executable=mock.Mock(side_effect=AssertionError('copied before v1 rejection'))):
            with self.assertRaisesRegex(ValueError, 'signed Tor v2'):
                package(executable, self.app, tor_supply=self.root, spawn_gate_helper=executable,
                        reviewed_signer=self.signer)
        self.assertFalse(self.app.exists())

    def test_signed_tor_uses_contract_vendor_team_identifier_and_cdhash(self):
        self.select_signed()
        self.require({'tor': self.files}) # Vendor Team may legitimately differ from Browser Team.
        self.assertNotEqual(self.team, self.vendor_team)
        calls = []
        def apple(args, **kwargs):
            calls.append(args)
            return subprocess.CompletedProcess(args, 0, stderr='CodeDirectory flags=0x10000(runtime)\nTimestamp=2026-test\n')
        with mock.patch.object(subprocess, 'run', side_effect=apple):
            self.signer.verify_vendors(self.app, {'tor': self.files})
        verifies = [c for c in calls if '--verify' in c]
        self.assertEqual(len(verifies), 2)
        for args in verifies:
            name = Path(args[-1]).name
            self.assertEqual(args[-2], '-R=' + self.tor['requirement'](self.contract, name))
            self.assertIn('--all-architectures', args)
            self.assertIn(self.vendor_team, args[-2])
            self.assertNotIn(self.team, args[-2])

    def test_each_vendor_signature_failure_stops_verification(self):
        self.select_signed()
        for failed in ['arti', 'lyrebird']:
            with self.subTest(vendor=failed):
                def apple(args, **kwargs):
                    if '--verify' in args and Path(args[-1]).name == failed:
                        raise subprocess.CalledProcessError(1, args)
                    return subprocess.CompletedProcess(args, 0, stderr='CodeDirectory flags=0x10000(runtime)\nTimestamp=test\n')
                with mock.patch.object(subprocess, 'run', side_effect=apple), self.assertRaises(subprocess.CalledProcessError):
                    self.signer.verify_vendors(self.app, {'tor': self.files})

    def test_supply_manifest_cannot_override_reviewed_team_identifier_or_cdhash(self):
        self.select_signed()
        for field, replacement in [('signingTeamIdentifier', 'OTHER12345'), ('artiIdentifier', 'org.other.arti'),
                                   ('lyrebirdIdentifier', 'org.other.pt'), ('artiCDHash', 'e' * 40),
                                   ('lyrebirdCDHash', 'f' * 40), ('artiSHA256', 'f' * 64)]:
            with self.subTest(field=field):
                files = {**self.files, 'manifest.json': self.entry(self.tor['encoded']({**self.contract, field: replacement}))}
                with self.assertRaisesRegex(ValueError, 'reviewed source contract'):
                    self.require({'tor': files})

    def test_source_literal_drift_refused_before_vendor_verification(self):
        self.select_signed()
        path = self.browser / 'native/Sources/YNXBrowserNative/TorProtectedRouteProvider.swift'
        path.write_text(path.read_text().replace(self.contract['artiCDHash'], 'f' * 40))
        with self.assertRaisesRegex(ValueError, 'compiled-identity-source'):
            self.require({'tor': self.files})

    def test_staged_vendor_byte_mutation_refused_before_apple_boundary(self):
        self.select_signed()
        for name in ['arti', 'lyrebird']:
            path = self.app / 'Contents/Resources/PrivacyBackends/Tor' / name
            path.write_bytes(b'other signed cohort')
            with self.subTest(vendor=name), mock.patch.object(subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, stderr='CodeDirectory flags=0x10000(runtime)\nTimestamp=test\n')) as apple:
                with self.assertRaisesRegex(ValueError, 'Tor staged executable'):
                    self.signer.verify_vendors(self.app, {'tor': self.files})
                # Verification order is not authority. The changed target must not reach codesign.
                self.assertFalse(any(c.args[0][-1] == str(path) for c in apple.call_args_list))
            path.write_bytes(self.payloads[name])

    def test_nym_only_needs_no_tor_module_or_contract(self):
        shutil.rmtree(self.browser / 'privacy-routing/tor')
        pins = runpy.run_path(str(self.scripts / 'nym_build_pins.py'))
        data = {**pins['BASE'], 'runtimeSHA256': '1' * 64, 'overlayPinSHA256': '2' * 64,
                'buildReceiptSHA256': '3' * 64, 'sourceTreeSHA256': 'a48996f92bf421b14a7f5cbab12fbd37b9bc301f8365e02063b9aaed210f3e66',
                'sourceFileCount': 6612, 'runtimeBytes': 3, 'preSignRuntimeSHA256': pins['PROGRESS_ORIGINAL'],
                'runtimeIdentifier': 'org.example.nym', 'runtimeCDHash': '4' * 40, 'runtimeTeamIdentifier': self.team,
                'successorPatchSHA256': 'bd7e793d89ad0beb0647be9de00be1e147ae462229a3a7fe9be1258502aae761'}
        files = {'manifest.json': self.entry(json.dumps(data).encode()), 'nym-socks5-client': self.entry(b'nym')}
        self.require({'nym': files})
        with mock.patch.object(subprocess, 'run', return_value=subprocess.CompletedProcess([], 0,
                stderr='CodeDirectory flags=0x10000(runtime)\nTimestamp=test\n')):
            self.signer.verify_vendors(self.app, {'nym': files})
        files['manifest.json'] = self.entry(json.dumps({**data, 'runtimeTeamIdentifier': 'OTHER12345'}).encode())
        with self.assertRaisesRegex(ValueError, 'Nym requires'):
            self.require({'nym': files})

    def test_standard_signer_import_help_and_empty_supplies_need_no_tor(self):
        shutil.rmtree(self.browser / 'privacy-routing/tor')
        result = subprocess.run([sys.executable, '-B', str(self.scripts / 'package-macos-reviewed.py'), '--help'],
                                capture_output=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.signer.gate_sha = None
        self.signer.require_inputs({'CFBundleIdentifier': 'com.ynxweb4.browser.macos', 'YNXReviewedTeamIdentifier': self.team}, None, {}, None)
        self.signer.verify_vendors(self.app, {})

    def test_qa_supply_signature_and_v1_requirement_remain_unchanged(self):
        supply = sys.modules['privacy_backend_supply']
        entry = supply._tor_build_contract
        module, raw, data = entry()
        self.assertEqual(data, self.original)
        self.assertEqual(module.requirement(data, 'arti'), 'cdhash H"' + module.ORIGINAL_ARTI_CDHASH + '"')
        self.assertEqual(module.requirement(data, 'lyrebird'), 'cdhash H"' + module.ORIGINAL_PT_CDHASH + '"')
        self.assertFalse(supply.read_supply.__kwdefaults__['require_release_licenses'])



@unittest.skipUnless(sys.platform == 'darwin', 'uses actual private ditto fixtures')
class SingleRouteReviewedDistribution(unittest.TestCase):
    """Real private archive roundtrips; Apple/signature outcomes are explicit doubles."""
    _sha = staticmethod(RoutedDistribution._sha)
    _file = staticmethod(RoutedDistribution._file)
    _plist = staticmethod(RoutedDistribution._plist)
    _review = RoutedDistribution._review
    _archive = RoutedDistribution._archive
    _apple_scope = RoutedDistribution._apple_scope
    _notary = RoutedNotarization._notary
    _submit = RoutedNotarization._submit
    _status = RoutedNotarization._status
    _finalize = RoutedDistribution._finalize

    def setUp(self):
        RoutedNotarization.setUp(self)

    def _select(self, modes, *, declare=True, supplies=None):
        modes = set(modes)
        selected = modes if supplies is None else set(supplies)
        # The original dual fixture has only Tor resources. All payload bytes
        # below are inert comparison DATA, never a runtime or trusted signature.
        if 'nym' in selected:
            raw = b'inert Nym selected backend'
            entry = {'resourcePath': 'NymRuntime', 'filesSHA256': {'manifest.json': hashlib.sha256(raw).hexdigest()}}
            self.receipt['bundledBackends']['nym'] = entry
            for app in [self.app, self.app/'Contents/Helpers/YNX Nym Route.app']:
                self._file(app/'Contents/Resources/NymRuntime/manifest.json', raw)
        if 'tor' not in selected:
            self.receipt['bundledBackends'].pop('tor', None)
            for app in [self.app, self.app/'Contents/Helpers/YNX Tor Route.app']:
                directory = app/'Contents/Resources/PrivacyBackends/Tor'
                if directory.exists(): shutil.rmtree(directory)
        for mode in ['tor', 'nym']:
            helper = self.app/('Contents/Helpers/YNX '+mode.title()+' Route.app')
            if mode not in modes:
                shutil.rmtree(helper)
                for field in ['routedExecutables', 'backendStartGates', 'codeSignatures']:
                    self.receipt[field].pop(mode)
            else:
                path = helper/'Contents/Info.plist'
                info = plistlib.loads(path.read_bytes())
                info['YNXBundledPrivacyBackends'] = {mode:self.receipt['bundledBackends'][mode]} if mode in selected else {}
                self._plist(helper, info)
        if 'nym' not in modes:
            for field in ['nymProofHelper','nymProofResourceConfiguration','nymProofNetworkValidated']:
                self.receipt.pop(field, None)
        info = plistlib.loads((self.app/'Contents/Info.plist').read_bytes())
        info['YNXBundledPrivacyBackends'] = copy.deepcopy(self.receipt['bundledBackends'])
        info['YNXRoutedExecutableSHA256'] = copy.deepcopy(self.receipt['routedExecutables'])
        if declare:
            info['YNXPackagedRouteModes'] = sorted(modes)
            self.receipt['packagedRouteModes'] = sorted(modes)
        self._plist(self.app, info)
        self._archive()

    def _verify(self):
        info = plistlib.loads((self.app/'Contents/Info.plist').read_bytes())
        with self._apple_scope():
            self.module['verify_routed_pair'](self.app, info, self.receipt)

    def _run_full(self, modes):
        self._select(modes)
        original = self.archive.read_bytes()
        with self._apple_scope():
            self.assertEqual(self._submit()['state'], 'SUBMISSION_RECORDED_STATUS_NOT_YET_CHECKED')
            status = self._status()
            self.assertTrue(status['appleAccepted'])
            self._finalize()
        request = json.loads((self.submit_out/'request.json').read_bytes())
        self.assertEqual(set(request['routedExecutables']), set(modes))
        self.assertEqual([x[2] for x in self.calls], ['submit','info','log'])
        self.assertEqual(self.archive.read_bytes(), original)
        delivered = self.root/'consumer-readback'
        subprocess.run(['/usr/bin/ditto','-x','-k',str(self.out/self.archive.name),str(delivered)],check=True)
        app = delivered/self.app_name
        self.assertEqual({p.name for p in (app/'Contents/Helpers').iterdir()},
                         {self.module['ROUTE_HELPERS'][m] for m in modes})
        self.assertEqual(plistlib.loads((app/'Contents/Info.plist').read_bytes())['YNXPackagedRouteModes'], sorted(modes))
        self.assertFalse(json.loads((self.out/'distribution.json').read_bytes())['platformIsolationAdmitted'])

    def test_single_tor_submit_status_finalize_real_roundtrip(self):
        self._run_full(['tor'])

    def test_single_nym_submit_status_finalize_real_roundtrip(self):
        self._run_full(['nym'])

    def test_new_dual_mode_declaration_real_roundtrip(self):
        self._run_full(['tor','nym'])

    def test_legacy_dual_helpers_with_only_tor_supply_remain_strict(self):
        self._verify() # Original fixture: both helpers/proof, only Tor supply, no declaration.
        proof = self.app/'Contents/Helpers/YNX Nym Route.app/Contents/Helpers/YNX Nym Probe.app/Contents/MacOS/YNXBrowserNative'
        proof.write_bytes(b'changed old proof')
        with self.assertRaises(ValueError): self._verify()

    def test_legacy_dual_helpers_with_only_nym_supply(self):
        self._select(['tor','nym'], declare=False, supplies=['nym'])
        self._verify()

    def test_single_helper_without_declaration_and_half_declared_rejected(self):
        self._select(['tor'])
        path = self.app/'Contents/Info.plist'; original = path.read_bytes()
        for edge in ['no-declarations','receipt-only','info-only']:
            with self.subTest(edge=edge):
                info = plistlib.loads(original); self.receipt['packagedRouteModes'] = ['tor']
                if edge != 'receipt-only': self.receipt.pop('packagedRouteModes')
                if edge != 'info-only': info.pop('YNXPackagedRouteModes')
                self._plist(self.app, info)
                with self.assertRaises(ValueError): self._verify()
        path.write_bytes(original)

    def test_mode_declarations_reject_alias_type_order_duplicates_and_unknown(self):
        self._select(['tor','nym'])
        path = self.app/'Contents/Info.plist'; original = path.read_bytes()
        for value in [False, None, 'tor', [], ['tor','nym'], ['nym','nym','tor'], ['unknown'], [1,'tor']]:
            with self.subTest(value=value):
                # plist does not encode None; receipt gets None while Info stays canonical.
                info = plistlib.loads(original)
                if value is not None: info['YNXPackagedRouteModes'] = value
                self._plist(self.app, info); self.receipt['packagedRouteModes'] = value
                with self.assertRaises(ValueError): self._verify()
        self.receipt['packagedRouteModes'] = ['nym','tor']; path.write_bytes(original)
        self.receipt['YNXPackagedRouteModes'] = ['nym','tor']
        with self.assertRaises(ValueError): self._verify()

    def test_single_mode_sets_pins_gates_supplies_signatures_and_main_info_match(self):
        self._select(['tor']); original = copy.deepcopy(self.receipt)
        mutations = [
            ('routedExecutables', {'nym':'a'*64}),
            ('backendStartGates', {'nym':'b'*64}),
            ('backendStartGates', {'tor':'b'*64}),
            ('bundledBackends', {**original['bundledBackends'],'nym':{}}),
            ('codeSignatures', {'ordinary':{},'nym':{}}),
            ('codeSignatures', {'ordinary':{},'tor':{},'nym':{}}),
            ('routedExecutables', {'tor':True}),
        ]
        for field,value in mutations:
            with self.subTest(field=field,value=value):
                self.receipt = {**copy.deepcopy(original), field:value}
                with self.assertRaises((ValueError,OSError)): self._verify()
        self.receipt = original
        info = plistlib.loads((self.app/'Contents/Info.plist').read_bytes())
        info['YNXRoutedExecutableSHA256'] = {'tor':'f'*64}; self._plist(self.app,info)
        with self.assertRaises(ValueError): self._verify()

    def test_extra_missing_and_unreported_physical_helpers_rejected(self):
        self._select(['tor'])
        extra = self.app/'Contents/Helpers/YNX Nym Route.app'; extra.mkdir()
        with self.assertRaises(ValueError): self._verify()
        extra.rmdir()
        unknown = self.app/'Contents/Helpers/unreported.app'; unknown.mkdir()
        with self.assertRaises(ValueError): self._verify()
        unknown.rmdir()
        helper = self.app/'Contents/Helpers/YNX Tor Route.app'; saved = self.root/'retained-tor-helper'
        helper.rename(saved)
        with self.assertRaises((ValueError,OSError)): self._verify()
        saved.rename(helper)
        self._verify()

    def test_without_nym_helper_proof_metadata_and_nested_files_are_rejected(self):
        self._select(['tor'])
        for key in ['nymProofHelper','nymProofResourceConfiguration','nymProofNetworkValidated']:
            self.receipt[key] = None
            with self.subTest(key=key), self.assertRaises(ValueError): self._verify()
            self.receipt.pop(key)
        for app in [self.app,self.app/'Contents/Helpers/YNX Tor Route.app']:
            path = app/'Contents/Info.plist'; raw = path.read_bytes()
            for key in ['YNXNymProofHelper','YNXNymProofHelperSHA256','YNXNymProofOrigin','YNXNymProofResponseSHA256']:
                info = plistlib.loads(raw);info[key] = False;self._plist(app,info)
                with self.subTest(app=app.name,key=key), self.assertRaises(ValueError):self._verify()
            path.write_bytes(raw)
        unexpected = self.app/'Contents/Helpers/YNX Tor Route.app/Contents/Helpers/YNX Nym Probe.app'
        unexpected.mkdir()
        with self.assertRaises(ValueError):self._verify()

    def test_declarations_are_forbidden_in_route_helper_and_proof(self):
        self._select(['nym'])
        nym = self.app/'Contents/Helpers/YNX Nym Route.app'
        for app in [nym,nym/'Contents/Helpers/YNX Nym Probe.app']:
            path=app/'Contents/Info.plist';raw=path.read_bytes()
            for key in ['YNXPackagedRouteModes','packagedRouteModes']:
                info=plistlib.loads(raw);info[key]=False;self._plist(app,info)
                with self.subTest(app=app.name,key=key), self.assertRaises(ValueError):self._verify()
            path.write_bytes(raw)
        self._verify()

    def test_status_rejects_rebound_noncanonical_selection_before_apple_query(self):
        self._select(['tor'])
        with self._apple_scope(): self._submit()
        receipt_path = self.submit_out/'signing-receipt.json'
        signing=json.loads(receipt_path.read_bytes());signing['packagedRouteModes']=['nym']
        receipt_path.write_text(json.dumps(signing))
        request_path=self.submit_out/'request.json';request=json.loads(request_path.read_bytes())
        request['candidateReceiptSHA256']=self._sha(receipt_path);request_path.write_text(json.dumps(request))
        submission_path=self.submit_out/'submission.json';submission=json.loads(submission_path.read_bytes())
        submission['requestSHA256']=self._sha(request_path);submission_path.write_text(json.dumps(submission))
        before=len(self.calls)
        with self.assertRaises(ValueError):self._status()
        self.assertEqual(len(self.calls),before)

    def test_single_route_wrong_companion_provider_cannot_upload_or_finalize(self):
        self._select(['tor'])
        self.receipt['normalRouteFilterProviderBinding']['providerExecutableSHA256'] = 'c' * 64
        with self._apple_scope():
            with self.assertRaises(ValueError): self._submit()
        self.assertFalse(self.calls)
        with self._apple_scope():
            with self.assertRaises(ValueError): self._finalize()
        self.assertFalse(self.out.exists())

    def test_single_route_signature_failure_cannot_upload_or_finalize(self):
        self._select(['tor'])
        with self._apple_scope(deny=(self.app_name,'deep')):
            with self.assertRaises(subprocess.CalledProcessError):self._submit()
        self.assertFalse(self.calls)
        with self._apple_scope(deny=(self.app_name,'deep')):
            with self.assertRaises(subprocess.CalledProcessError):self._finalize()
        self.assertFalse(self.out.exists())


@unittest.skipUnless(sys.platform == 'darwin', 'uses actual private ditto fixtures')
class SingleRouteStandardCompatibility(unittest.TestCase):
    def setUp(self):
        StandardDistribution.setUp(self)

    def test_standard_has_no_declaration_and_keeps_ordinary_signature_set(self):
        self.assertEqual(self.module['require_distribution_roles'](self.receipt,routed=False),set())
        entry=self.module['verify_browser_app']
        app=self.root/'stage'/self.module['STANDARD_APP']
        with mock.patch.dict(entry.__globals__,verify_distribution_code=mock.Mock()):
            entry(app,self.receipt,routed=False)
        for value in [None,False,[],['tor']]:
            with self.subTest(value=value):
                receipt={**self.receipt,'packagedRouteModes':value}
                with self.assertRaises(ValueError):self.module['require_distribution_roles'](receipt,routed=False)

    def test_standard_root_info_cannot_carry_route_declaration(self):
        app=self.root/'stage'/self.module['STANDARD_APP'];path=app/'Contents/Info.plist';raw=path.read_bytes()
        for key in ['YNXPackagedRouteModes','packagedRouteModes']:
            info=plistlib.loads(raw);info[key]=False;path.write_bytes(plistlib.dumps(info))
            with self.subTest(key=key),self.assertRaises(ValueError):
                self.module['verify_browser_app'](app,self.receipt,routed=False)
        path.write_bytes(raw)


if __name__ == '__main__':
    unittest.main()
