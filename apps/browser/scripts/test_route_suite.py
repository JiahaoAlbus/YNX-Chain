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
