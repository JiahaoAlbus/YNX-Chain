"""An unsigned build input can be inspected but never become a signed supply."""
import json
from pathlib import Path
import tempfile
import unittest

import nym_build_pins as pins


INVENTORY = b'''{
  "artifactClass": "YNX_NYM_OVERLAY_NOT_OFFICIAL_ORIGINAL",
  "buildReceiptSHA256": "9cf7ec654763d03d5f3ab68494e3a97197aaaa3683af3b9d67d2aa59630b9ed5",
  "cargoLockSHA256": "29275bf9e41f6d6acad87f4737b5640e89ada39e0d7752a9211d04fec7871558",
  "clientVersion": "1.1.88",
  "distribution": "presign-inactive",
  "license": "Apache-2.0",
  "licenseSHA256": "c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4",
  "overlayPatchSHA256": "382895ca68660776a0d92ad99e448c4289c8234e8075d24fb4c199cdbb6e69a3",
  "overlayPinSHA256": "5207df0c25ad4e9da6c5e3693fda1583469770d9357a1fcf9cd5b77fb8d520fd",
  "preSignRuntimeSHA256": "bfcf8838bf48e452917d543554c5366c750c10ccd4bd2619b5d038a10bf0a928",
  "runtimeBytes": 22476176,
  "runtimeCDHash": "8ce7fa5d0c9ac7944cec977ec7c83575748379d7",
  "runtimeContract": "ynx-protected-numeric-v2",
  "runtimeFile": "nym-socks5-client",
  "runtimeIdentifier": "nym_socks5_client-2d93f5f5e2100c75",
  "runtimeSHA256": "bfcf8838bf48e452917d543554c5366c750c10ccd4bd2619b5d038a10bf0a928",
  "schema": "YNX_BUNDLED_NYM_SUPPLY_V2",
  "sourceArchiveSHA256": "a8f1d3f61247487feedbb8a4408e123ab2198091ac36829be598a2ab8e342485",
  "sourceCommit": "f92749c5f45bf1fdaacb824f9796bca2d641c6f9",
  "sourceFileCount": 6612,
  "sourceTreeSHA256": "a48996f92bf421b14a7f5cbab12fbd37b9bc301f8365e02063b9aaed210f3e66",
  "successorPatchSHA256": "bd7e793d89ad0beb0647be9de00be1e147ae462229a3a7fe9be1258502aae761"
}
'''


class PreSignInventoryTests(unittest.TestCase):
    def test_pinned_input_does_not_create_a_release_identity(self):
        data = pins.read_source_contract(INVENTORY)
        self.assertEqual(data['runtimeSHA256'], pins.PROGRESS_ORIGINAL)
        self.assertEqual(data['distribution'], 'presign-inactive')
        self.assertNotIn('runtimeTeamIdentifier', data)
        self.assertIn('team: String? = nil', pins.swift_pins(INVENTORY, data))
        self.assertEqual(pins.resource_pins(data)['successor.patch'], data['successorPatchSHA256'])
        with self.assertRaises(ValueError):
            pins.read_contract(INVENTORY)
        with tempfile.TemporaryDirectory() as folder:
            out = Path(folder) / 'release'
            with self.assertRaises(ValueError):
                pins.export_sources(out, INVENTORY)
            self.assertFalse(out.exists())

    def test_cannot_relabel_as_signed_or_modify_inventory(self):
        data = json.loads(INVENTORY)
        variants = [INVENTORY + b' ', INVENTORY.replace(b'presign-inactive', b'production')]
        for field in data:
            variant = dict(data)
            del variant[field]
            variants.append(json.dumps(variant).encode())
        del data['distribution']
        data['runtimeTeamIdentifier'] = '0000000000'
        variants.append(json.dumps(data).encode())
        for index, body in enumerate(variants):
            with self.subTest(index=index), self.assertRaises(ValueError):
                pins.read_source_contract(body)


if __name__ == '__main__':
    unittest.main()
