"""Pure metadata and offline payload tests; no credentials, launches or installation."""
import plistlib
from pathlib import Path
import runpy
import tempfile
import unittest

suite = runpy.run_path(str(Path(__file__).with_name("build-route-suite.py")))


class SuiteTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.s = dict(buildNumber=75, teamID='TESTTEAM00', sourceCommit='a'*40)
        self.b = dict(issuerSHA256='b'*64)
        self.compiled = dict(**self.s, **self.b, schema=suite['SCHEMA'], browserSHA256='d'*64,
                             gateSHA256='e'*64, stageSHA256='c'*64)
        pins = {'tor':'1'*64, 'nym':'2'*64}
        self.signed = dict(schema='YNX_NATIVE_DEVELOPER_ID_CANDIDATE_V1',
            signing='Developer ID Application', reviewedTeamIdentifier=self.s['teamID'],
            inputExecutableSHA256='d'*64, inputStartGateSHA256='e'*64,
            distributionArchive=dict(file=suite['signer']['ROUTED_ARCHIVE']),
            codeSignatures={'ordinary':{}, 'tor':{}, 'nym':{}}, routedExecutables=pins, backendStartGates=pins,
            bundledBackends={'nym':{}, 'tor':{}}, packagedRouteModes=['nym','tor'],
            routeFilterSetup={'hostSHA256':'f'*64}, nymProofResourceConfiguration={'origin':'https://example.invalid'})

    def test_metadata_only(self):
        def validate(c, s):
            return suite['check_pair'](self.s,self.b,'c'*64,c,s)
        self.assertEqual(validate(self.compiled, self.signed), ['nym','tor'])
        for k in self.compiled:
            with self.subTest(field=k), self.assertRaises(ValueError):
                validate(dict(self.compiled, **{k:None}), self.signed)
        for k in ('schema','signing','inputExecutableSHA256','inputStartGateSHA256',
                  'reviewedTeamIdentifier','routeFilterSetup','nymProofResourceConfiguration','bundledBackends'):
            with self.subTest(receipt=k), self.assertRaises(ValueError):
                validate(self.compiled, dict(self.signed, **{k:None}))

    def test_same_provider_and_approval_pins_after_expansion(self):
        host = self.root/suite['HOST']
        path = host/suite['signer']['EMBEDDED_PROVIDER']/'Contents/Info.plist'
        path.parent.mkdir(parents=True)
        pins = dict(review=b'r'*32, decision=b'd'*32, service='a'*40)
        binding = dict(codeDirectoryHash=pins['service'], approvalPublicKeySHA256=suite['digest'](pins['decision']))
        stage = dict(issuerReviewPublicKeySHA256=suite['digest'](pins['review']))
        def check(values):
            path.write_bytes(plistlib.dumps(dict(YNXNetworkMeasurementPins=values)))
            suite['check_measurement_binding'](host, stage, binding)
        check(pins)
        for mixed in [{}, dict(pins, service='b'*40), dict(pins, review=b'x'*32),
                      dict(pins, decision=b'y'*32), dict(pins, decision='x'*32),
                      dict(pins, extra='unexpected'), dict(pins, review=b'd'*32)]:
            with self.assertRaises(ValueError):
                check(mixed)
        stage['issuerReviewPublicKeySHA256'] = binding['approvalPublicKeySHA256']
        with self.assertRaises(ValueError):
            check(dict(pins, review=b'd'*32))

    def test_version_mismatch_in_each_app(self):
        app = self.root/suite['APP']
        host = self.root/suite['HOST']
        entries = [(p/'Contents/Info.plist') for p in (app,host,host/suite['signer']['EMBEDDED_PROVIDER'])]
        for file in entries:
            file.parent.mkdir(parents=True,exist_ok=True)
            file.write_bytes(plistlib.dumps({'CFBundleVersion':'75'}))
        suite['check_build'](app,host,75)
        for file in entries:
            raw = file.read_bytes()
            file.write_bytes(plistlib.dumps({'CFBundleVersion':'1'}))
            with self.subTest(file=file), self.assertRaises(ValueError):
                suite['check_build'](app,host,75)
            file.write_bytes(raw)

    def test_selection_is_restricted_to_the_signed_vendor_contracts(self):
        root = 'apps/browser/'
        tor = [root+'native/Sources/YNXBrowserNative/'+n for n in
               ('BundledTorBackend.swift','PrivacyTorPlatform.swift','TorProtectedRouteProvider.swift')]
        tor.append(root+'privacy-routing/tor/tests/bundled-tor-build-contract.json')
        nym = [root+'native/Sources/YNXBrowserCore/BundledNymBuildPins.swift',
               root+'privacy-routing/nym/bundled-supply-manifest.json',
               root+'privacy-routing/nym/bundled-supply-schema.json']
        issuer = str(suite['stage']['SOURCE'])
        patch = root+'privacy-routing/nym/successor.patch'
        originals = {n:'a'*64 for n in tor+nym+[issuer]}
        stage = dict(self.s,files={k:dict(sha256=v,executable=False) for k,v in originals.items()})
        for modes in ({'tor'}, {'nym'}, {'nym','tor'}):
            with self.subTest(modes=modes):
                pins = originals.copy()
                if 'tor' in modes:
                    pins.update({k:'b'*64 for k in tor})
                if 'nym' in modes:
                    pins.update({k:'d'*64 for k in nym+[patch]})
                sel = dict(schema='YNX_NYM_NORMAL_BUILD_SELECTION_V1',
                   status='READY_FOR_ORIGINAL_NORMAL_BUILD_NOT_BUILT', baseManifest=dict(sha256='c'*64),
                   currentSignatureVerified=True, normalSupplyReadback=True, normalSourceContractReadback=True,
                   productionEligibility=False, selectedModes=list(modes), fileSHA256=pins,
                   torSelection=dict(teamIdentifier=self.s['teamID'],receiptSHA256='e'*64,resourcesSHA256={'arti':'f'*64}),
                   torReceipt=dict(sha256='e'*64), intakeReceipt=dict(sha256='f'*64),
                   resourcesSHA256={'successor.patch':'d'*64},formalAssembly=dict(requiredApplicationTeam=self.s['teamID']))
                def combine(s):
                    return suite['selected_stage'](stage,s,'c'*64,modes)
                updated = combine(sel)
                self.assertEqual(updated['files'][issuer],stage['files'][issuer])
                self.assertEqual(set(updated['backendSelection']['resources']),modes)
                bad = [dict(sel,fileSHA256={**pins,issuer:'9'*64}), dict(sel,currentSignatureVerified=False),
                       dict(sel,baseManifest=dict(sha256='1'*64)),dict(sel,productionEligibility=True),
                       dict(sel,fileSHA256={**pins,root+'scripts/x.py':'2'*64})]
                if 'tor' in modes:
                    bad += [dict(sel,torSelection=dict(sel['torSelection'],teamIdentifier='OTHER'))]
                if 'nym' in modes:
                    bad += [dict(sel,formalAssembly=dict(requiredApplicationTeam='OTHER')),
                            dict(sel,fileSHA256={**pins,patch:'9'*64})]
                for change in bad:
                    with self.assertRaises(ValueError):
                        combine(change)
                if len(modes)==2:
                    for mode in modes:
                        values = updated['backendSelection']['resources'][mode].copy()
                        self.signed['bundledBackends'][mode] = dict(filesSHA256=values)
                    suite['check_pair'](updated,self.b,'c'*64,self.compiled,self.signed)
                    self.signed['bundledBackends']['tor']['filesSHA256']['arti']='0'*64
                    with self.assertRaisesRegex(ValueError, 'different backend bytes'):
                        suite['check_pair'](updated,self.b,'c'*64,self.compiled,self.signed)

    def test_exact_job_and_payload_copy_without_signing(self):
        original = self.root/'inert'
        original.write_bytes(b'non executable test data')
        original.chmod(0o700)
        payload = self.root/'payload'
        job, contents = suite['delivery']['launchd_job'](self.s['teamID'])
        program = suite['delivery']['EXECUTABLE']
        suite['stage_service'](payload,self.s['teamID'],original,suite['digest'](original.read_bytes()))
        suite['normalize_payload'](payload)
        self.assertEqual((payload/job.relative_to('/')).read_bytes(),contents)
        self.assertEqual((payload/program.relative_to('/')).read_bytes(),original.read_bytes())
        self.assertEqual(plistlib.loads(contents)['ProgramArguments'],[str(program)])
        (payload/'link').symlink_to(original)
        with self.assertRaises(ValueError):
            suite['normalize_payload'](payload)
        self.assertEqual(original.stat().st_mode & 0o777,0o700)

    def test_changed_or_writable_issuer(self):
        file = self.root/'invalid'
        file.write_bytes(b'not an issuer')
        file.chmod(0o777)
        for tag, expected in [('wrong','0'*64), ('writable',suite['digest'](file.read_bytes()))]:
            with self.subTest(tag=tag), self.assertRaises(ValueError):
                suite['stage_service'](self.root/tag,self.s['teamID'],file,expected)


if __name__ == '__main__':
    unittest.main()
