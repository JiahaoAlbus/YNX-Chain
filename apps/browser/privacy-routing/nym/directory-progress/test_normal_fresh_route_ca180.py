"""CA180 successor only: fixed current inputs and DATA boundary; no socket/vendor."""
import copy
import ast
import time
import types
import importlib.util
import json
from pathlib import Path
import unittest

HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('normal_fresh_route_ca180',HERE/'normal_fresh_route_ca180.py')
route=importlib.util.module_from_spec(spec);spec.loader.exec_module(route)

class CA180Tests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tool=route.load_dependencies()['ddg_tool']
        cls.manifest=cls.tool._bound_manifest()
        p=cls.tool.SECURITY/'nym-bfcf-ca-current-material-20261130.5434d1ci/CURRENT-CAPABILITY.json'
        cls.actual=json.loads(p.read_text())['capability']

    def test_actual_accepted_seven_metadata_and_hashes(self):
        self.assertEqual(len(self.tool.modern_component_metadata(verify_hashes=True)),7)

    def test_decision_external_digest_required(self):
        original=self.tool.DECISION_SHA
        try:
            self.tool.DECISION_SHA='0'*64
            with self.assertRaisesRegex(RuntimeError,'modern-TLS-review-file-pin'):self.tool._bound_manifest()
        finally:self.tool.DECISION_SHA=original

    def test_manifest_must_match_external_decision(self):
        original=self.tool.TLS_INPUTS_SHA
        try:
            self.tool.TLS_INPUTS_SHA='0'*64
            with self.assertRaisesRegex(RuntimeError,'modern-TLS-QA-acceptance-binding'):self.tool._bound_manifest()
        finally:self.tool.TLS_INPUTS_SHA=original

    def test_actual_180_observation_accepted(self):
        self.tool._require_capability(self.actual,self.manifest)

    def test_old_192_rejected(self):
        actual=copy.deepcopy(self.actual);actual['CAStats']={'x509':192,'crl':0,'x509_ca':192}
        with self.assertRaisesRegex(RuntimeError,'modern-TLS-actual-default-capability'):
            self.tool._require_capability(actual,self.manifest)

    def test_disabled_hostname_or_verification_rejected(self):
        for key in ['defaultHostnameVerification','defaultCertRequired']:
            with self.subTest(key=key):
                actual=copy.deepcopy(self.actual);actual[key]=False
                with self.assertRaises(RuntimeError):self.tool._require_capability(actual,self.manifest)

    def test_wrong_default_path_rejected(self):
        actual=copy.deepcopy(self.actual);actual['defaultPaths']['cafile']='/tmp/other.pem'
        with self.assertRaises(RuntimeError):self.tool._require_capability(actual,self.manifest)

    def test_owned_caller_wiring_without_spawning(self):
        actual=self.actual;tool=self.tool
        class Exp:
            stage='RFC-modern-TLS-HTTP-once'
            calls=[]
            def run(self,label,argv,**kwargs):
                self.calls.append((label,argv,kwargs));return json.dumps(actual).encode()
        exp=Exp();tool.require_owned_capability(exp)
        self.assertEqual(exp.stage,'RFC-modern-TLS-HTTP-once')
        self.assertEqual(exp.calls,[('modern-TLS-default-capabilities',[tool.MODERN_PROBE,'-I','-B','-c',tool.CAPABILITY_CODE],{'seconds':5,'limit':16384})])

    def test_malformed_actual_output_rejected(self):
        class Exp:
            stage='RFC-modern-TLS-HTTP-once'
            def run(self,*args,**kwargs):return b'[]'
        with self.assertRaises(RuntimeError):self.tool.require_owned_capability(Exp())

    def test_tls_sampling_error_latches_original_monitor(self):
        deps=route.load_dependencies();r2=deps['normal_r2'];glue=deps['owned_lifecycle']
        calls=[]
        class TLS:
            def modern_component_metadata(self):
                calls.append('TLS-metadata')
                raise RuntimeError('modern-TLS-component-changed')
        # Compile the actual execute.sample body, rather than mirroring its wiring.
        tree=ast.parse(Path(route.__file__).read_text())
        execute=next(x for x in tree.body if isinstance(x,ast.FunctionDef) and x.name=='execute')
        sample=next(x for x in execute.body if isinstance(x,ast.FunctionDef) and x.name=='sample')
        env={'original_sample':lambda:calls.append('original-resource-sample'),'deps':{'ddg_tool':TLS()}}
        exec(compile(ast.Module(body=[sample],type_ignores=[]),route.__file__,'exec'),env)
        cls=glue.configure(r2,deps['normal_guard'],types.SimpleNamespace(facts=lambda:{}),route.BINARY)
        exp=object.__new__(cls);exp.stage='RFC-stage';exp.resourceFailure=None
        exp.monitorDone=types.SimpleNamespace(wait=lambda _:False);exp.end=time.monotonic()+1
        exp.sample_resources=env['sample']
        cls.monitor(exp)
        self.assertEqual(calls,['original-resource-sample','TLS-metadata'])
        self.assertEqual(exp.resourceFailure['message'],'modern-TLS-component-changed')
        self.assertEqual(exp.resourceFailure['stage'],'RFC-stage')
        with self.assertRaisesRegex(r2.Failed,'modern-TLS-component-changed'):r2.Experiment.check(exp)

if __name__=='__main__':unittest.main()
