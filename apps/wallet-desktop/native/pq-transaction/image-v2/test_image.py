"""Public checks using supplied history only, with no addon or signing invocation."""
from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
import json
import os
import sys
import unittest

from core import API, BASE, CAB, EXTRA, TX_API, canonical, digest, verify
from image import ADDON, ENTRY, CONSENT, LEGACY, PLAN, artifact_roles, includes, inspect, plan, receipt_match

class ImageContract(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.inputs=tuple(Path(p) for p in ARGS[:4])
        cls.graph=plan(*cls.inputs)

    def test_exact_originals(self):
        row=json.loads((self.inputs[1]/'SOURCE.json').read_bytes())
        self.assertEqual(set(row['exports']),API)
        self.assertEqual(len(row['exports']),17)
        for symbol in TX_API:self.assertEqual(row['exports'][symbol],BASE)
        for symbol,commit in EXTRA.items():self.assertEqual(row['exports'][symbol],commit)
        self.assertEqual(row['files'][CAB+'tx_core.go']['commit'],BASE)
        self.assertEqual(row['files'][CAB+'tx_original.go']['commit'],BASE)
        self.assertEqual(digest(canonical(self.graph)),PLAN)
        self.assertEqual(len(self.graph['translationUnits']),59)
        self.assertEqual(len(self.graph['quotedIncludes']),382)
        v4=[edge for edge in self.graph['quotedIncludes'] if edge[1]=='original-product-device-v4-query-source.inc.mm']
        self.assertEqual(len({x[2] for x in v4}),2)
        for src,dep,found in v4:self.assertEqual(Path(src).parent,Path(found).parent)
        with self.assertRaisesRegex(ValueError,'V2_HEADER_MISSING'):
            includes({'native/app.mm':b'#include "tx_original.h"'},{'native/tx_batch.h':'abc'})

    def test_incomplete_source_graph(self):
        with TemporaryDirectory() as tmp:
            root=Path(tmp).resolve()
            p=root/'owner.go'
            p.write_bytes(b'source')
            (root/'SOURCE.json').write_bytes(b'public')
            verify(root,{'owner.go':b'source'},b'public')
            p.write_bytes(b'altered')
            with self.assertRaisesRegex(ValueError,'CORE_DIFFERS'):verify(root,{'owner.go':b'source'},b'public')
            (root/'foreign.go').write_bytes(b'public')
            with self.assertRaisesRegex(ValueError,'CORE_UNTRACKED'):verify(root,{'owner.go':b'source'},b'public')

    def test_unbound_or_mixed_delivery_rejected(self):
        roles=artifact_roles(self.graph)
        self.assertEqual(len(roles),62)
        row={'version':2,'planSHA256':PLAN,'sha256':{}}
        with self.assertRaisesRegex(ValueError,'V2_RECEIPT_SHAPE'):receipt_match(self.graph,canonical(row))
        row['sha256']={k:LEGACY.get(v,LEGACY['image']) for k,v in roles.items()}
        with self.assertRaisesRegex(ValueError,'V2_RECEIPT_LEGACY'):receipt_match(self.graph,canonical(row))
        row['sha256']['second.a']=LEGACY['archive']
        with self.assertRaisesRegex(ValueError,'V2_RECEIPT_SHAPE'):receipt_match(self.graph,canonical(row))
        drift=deepcopy(self.graph)
        drift['swiftConditions']=['YNX_ACCOUNT_INITIAL_NATIVE_V1']
        with self.assertRaisesRegex(ValueError,'V2_RECEIPT_BINDING'):receipt_match(drift,canonical(row))

    def test_legacy_go_dep(self):
        arc=self.inputs[2]/'packages/wallet-auth/native/vendor/link/libynx_artifact_release.a'
        got=inspect('archive',arc,LEGACY['archive'])
        self.assertEqual(set(got['missingDefinitions']),TX_API|{'YNXAuthSourceStatementVerifyV2'})
        self.assertFalse(got['structurallyCompatible'])

    def test_legacy_owner_is_v1(self):
        obj=self.inputs[2]/'apps/wallet-desktop/native/original-auth-common.arm64.PQ.o'
        got=inspect('custody',obj,LEGACY['custody'])
        self.assertIn('V1_SIGN_REFERENCE',got['rejected'])
        self.assertTrue(TX_API.issubset(got['missingImports']))
        self.assertFalse(got['structurallyCompatible'])

    def test_known_installed_qa(self):
        obj=Path(ARGS[4])/'Contents/Resources/apps/wallet-desktop/native'/ADDON
        got=inspect('image',obj,LEGACY['image'])
        self.assertFalse(got['structurallyCompatible'])
        self.assertEqual(set(got['missingMethods']),CONSENT|{x for x in ENTRY if 'V2' in x})
        self.assertEqual(len(got['missingDefinitions']),13)
        self.assertFalse(got['executed'])
        with self.assertRaisesRegex(ValueError,'V2_INPUT_PIN'):inspect('image',obj,LEGACY['archive'])

if __name__=='__main__':
    ARGS=sys.argv[1:]
    if len(ARGS)!=5:sys.exit('test_image.py REPO CORE SUPPLIER HEADERS QA13_APP')
    unittest.main(argv=[sys.argv[0]],verbosity=2)
