"""Reviewed same-content volume rebind only; no SSL capability, vendor or socket."""
import copy
import hashlib
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('normal_fresh_route_ca180_rebound', HERE / 'normal_fresh_route_ca180_rebound.py')
route = importlib.util.module_from_spec(spec)
spec.loader.exec_module(route)


class CA180ReboundTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tool = route.load_dependencies()['ddg_tool']

    def test_exact_accepted_seven_components(self):
        self.assertEqual(len(self.tool.modern_component_metadata(verify_hashes=True)), 7)

    def test_external_decision_hash_required(self):
        with patch.object(self.tool, 'DECISION_SHA', '0' * 64):
            with self.assertRaisesRegex(RuntimeError, 'modern-TLS-review-file-pin'):
                self.tool._bound_manifest()

    def test_exact_manifest_binding_required(self):
        with patch.object(self.tool, 'TLS_INPUTS_SHA', '0' * 64):
            with self.assertRaisesRegex(RuntimeError, 'modern-TLS-QA-acceptance-binding'):
                self.tool._bound_manifest()

    def test_review_flags_and_manifest_locator_cannot_be_substituted(self):
        original = self.tool._fixed_json
        accepted = original(self.tool.DECISION, self.tool.DECISION_SHA)
        for field in ('acceptedAsNewQATLSCohort', 'NoProductionAuthority', 'acceptedManifest'):
            with self.subTest(field=field):
                wrong = copy.deepcopy(accepted)
                wrong[field] = False if field != 'acceptedManifest' else {'path': 'other', 'sha256': self.tool.TLS_INPUTS_SHA}
                with patch.object(self.tool, '_fixed_json', return_value=wrong):
                    with self.assertRaisesRegex(RuntimeError, 'modern-TLS-QA-acceptance-binding'):
                        self.tool._bound_manifest()

    def test_old_review_and_failure_are_not_rebound(self):
        spec = importlib.util.spec_from_file_location('unchanged_old_tls_inputs', HERE.parent / 'qa-glue/modern_tls_ca180_inputs.py')
        old = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(old)
        self.assertEqual(old.TLS_INPUTS_SHA, '1956928c79626bc4ef60dbc6597af3fd7f4da4ba574e1c2fc5463efb48a57e24')
        with self.assertRaisesRegex(RuntimeError, 'modern-TLS-component-changed'):
            old.modern_component_metadata(verify_hashes=True)

    def test_only_fixed_input_pins_changed(self):
        helper = HERE.parent / 'qa-glue/modern_tls_ca180_inputs.py'
        old = helper.read_bytes()
        self.assertEqual(hashlib.sha256(old).hexdigest(), '58396c4b5fd65044de9002931feff0db386601d919e4365412809816ffbd3f06')
        expected = old.decode()
        expected = expected.replace("TLS_INPUTS = SECURITY/'BFCF_QA_TLS_INPUTS_CA180_ACCEPTED_20261130.json'", "TLS_INPUTS = SECURITY/'nym-ca180-volume-rebind-20261206.22o9nt38/BFCF_QA_TLS_INPUTS_CA180_DEVICE_REBOUND_20261206.json'")
        expected = expected.replace('1956928c79626bc4ef60dbc6597af3fd7f4da4ba574e1c2fc5463efb48a57e24', self.tool.TLS_INPUTS_SHA)
        expected = expected.replace("DECISION = SECURITY/'nym-bfcf-public-ca-supply-decision-20261130-v3.json'", "DECISION = SECURITY/'nym-ca180-volume-rebind-20261206.22o9nt38/QA-DECISION.json'")
        expected = expected.replace('6dfd64900931d8bd14dbc3f30078bdf55e125896bd9f4cfd283998889879dc2e', self.tool.DECISION_SHA)
        self.assertEqual(Path(self.tool.__file__).read_text(), expected)
        old_runner = (HERE / 'normal_fresh_route_ca180.py').read_bytes()
        self.assertEqual(hashlib.sha256(old_runner).hexdigest(), '7eeba14fc92a430fb427133f3460db82c452ff8cf51eda5b25a139d9c1387d85')
        expected = old_runner.decode().replace('r2-20261107/security/BFCF_QA_TLS_INPUTS_CA180_ACCEPTED_20261130.json', 'r2-20261107/security/nym-ca180-volume-rebind-20261206.22o9nt38/BFCF_QA_TLS_INPUTS_CA180_DEVICE_REBOUND_20261206.json')
        expected = expected.replace('1956928c79626bc4ef60dbc6597af3fd7f4da4ba574e1c2fc5463efb48a57e24', self.tool.TLS_INPUTS_SHA)
        expected = expected.replace("'ddg_tool': (NYM/'qa-glue/modern_tls_ca180_inputs.py', '58396c4b5fd65044de9002931feff0db386601d919e4365412809816ffbd3f06')", "'ddg_tool': (NYM/'qa-glue/modern_tls_ca180_rebound_inputs.py', '6b3c820be52066abaa62fda40d0581d69ecfa3194540710fbf6f092db9db1041')")
        self.assertEqual(Path(route.__file__).read_text(), expected)


if __name__ == '__main__':
    unittest.main()
