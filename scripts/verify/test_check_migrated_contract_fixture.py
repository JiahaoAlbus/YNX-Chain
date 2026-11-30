#!/usr/bin/env python3
import json
from pathlib import Path
import tempfile
import unittest

from scripts.verify.check_migrated_contract_fixture import ARTIFACT, SOURCE, check_fixture


class MigratedContractFixture(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.build_path = "artifacts/build-info/fixture-08_24.json"
        self.artifact = {
            "contractName": "SampleEVMWriteCounter",
            "sourceName": SOURCE,
            "buildInfoId": "fixture-08_24",
            "abi": [{"type": "function", "name": "count"}],
            "bytecode": "0x6000",
            "deployedBytecode": "0x00",
        }
        self.content = "contract SampleEVMWriteCounter {}\n"
        self.info = {
            "solcVersion": "0.8.24",
            "input": {
                "sources": {f"project/{SOURCE}": {"content": self.content}},
                "settings": {"optimizer": {"enabled": True, "runs": 200}},
            },
        }
        self.write(SOURCE, self.content)
        self.write(ARTIFACT, json.dumps(self.artifact))

    def write(self, name, value):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(value, encoding="utf-8")

    def test_requires_referenced_build_info(self):
        self.write("artifacts/build-info/other.json", json.dumps(self.info))
        with self.assertRaisesRegex(FileNotFoundError, "fixture-08_24"):
            check_fixture(self.root)

    def test_accepts_pinned_compiler_and_original_source(self):
        self.write(self.build_path, json.dumps(self.info))
        self.assertEqual(check_fixture(self.root), self.build_path)

    def test_rejects_incomplete_executable_artifact(self):
        self.write(self.build_path, json.dumps(self.info))
        for field, invalid in (
            ("abi", None),
            ("abi", []),
            ("abi", ["count"]),
            ("bytecode", "0x"),
            ("bytecode", "0xxyz0"),
            ("deployedBytecode", None),
            ("deployedBytecode", "0xabc"),
        ):
            with self.subTest(field=field, invalid=invalid):
                self.write(ARTIFACT, json.dumps({**self.artifact, field: invalid}))
                with self.assertRaisesRegex(ValueError, field):
                    check_fixture(self.root)

    def test_rejects_conflicting_compiled_source(self):
        self.info["input"]["sources"][SOURCE] = {"content": "contract Another {}"}
        self.write(self.build_path, json.dumps(self.info))
        with self.assertRaisesRegex(ValueError, "conflicting copies"):
            check_fixture(self.root)

    def test_rejects_changed_source_or_compiler(self):
        self.write(self.build_path, json.dumps(self.info))
        self.write(SOURCE, "contract Another {}")
        with self.assertRaisesRegex(ValueError, "does not match the checkout source"):
            check_fixture(self.root)
        self.write(SOURCE, self.content)
        self.info["input"]["settings"]["optimizer"]["runs"] = 100
        self.write(self.build_path, json.dumps(self.info))
        with self.assertRaisesRegex(ValueError, "differs from the pinned compiler settings"):
            check_fixture(self.root)
