"""Offline checks only. Windows additionally tests a read lease on its own scratch file.
No guest, launcher, UI, external process or network is used.
"""
import contextlib
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("host_proof", Path(__file__).with_name("host_proof.py"))
proof = importlib.util.module_from_spec(spec)
spec.loader.exec_module(proof)
kit = proof.kit


def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()


class ProofChecks(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        catalog = kit.reviewed_guests(kit.manifest(kit.HERE / "supply.json", kit.SUPPLY_SHA))
        self.release = max(catalog)
        self.pin = catalog[self.release]
        self.inputs = {k: digest(k) for k in ("vmSHA256", "imgSHA256", "firmwareCodeSHA256", "firmwareVarsSHA256")}
        self.argv = ["--kit", str(self.root), "--sha256", digest("zip"), "--expect-release", self.release,
                     "--rid", "win-x64", "--output", str(self.root / "attempt"),
                     "--bundle", str(self.root / "sealed.tar"), "--qemu-dir", str(self.root),
                     "--firmware-code", str(self.root / "code.fd"), "--firmware-vars", str(self.root / "vars.fd"),
                     "--allow-tcg", "--reviewed-runtime"]
        self.args = proof.options(self.argv)
        self.tools = dict(host="X64", firmware="edk2-arm", version="11.1.0", **self.inputs)
        self.private = "external-user-value-must-not-be-recorded"
        self.calls = []

    @unittest.skipUnless(sys.platform == "win32", "Requires Windows file sharing semantics")
    def test_windows_local_read_lease(self):
        file = self.root / "proof-input.txt"
        file.write_bytes(b"scratch")
        with proof.held(file) as path:
            self.assertEqual(kit.sha(path), digest("scratch"))
            with self.assertRaises(PermissionError):
                with file.open("r+b"):
                    self.fail("Writer obtained a held input")
            with self.assertRaises(PermissionError):
                file.rename(self.root / "swapped.txt")
        with file.open("r+b") as writable:
            writable.write(b"retired")
        self.assertEqual(kit.sha(file), digest("retired"))

    def test_explicit_single_choice(self):
        for altered in (self.argv[:-1], self.argv[:-2] + self.argv[-1:],
                        self.argv + ["--archives", self.private], self.argv + ["--expect-release", self.release],
                        self.argv + ["--guest", self.private], self.argv + ["--allow-t"]):
            messages = io.StringIO()
            with contextlib.redirect_stderr(messages), self.assertRaises(SystemExit) as stopped:
                proof.options(altered)
            self.assertEqual(stopped.exception.code, 2)
            self.assertNotIn(self.private, messages.getvalue())

    def test_host_and_pair_digests_are_bound(self):
        proof.compare_tools(self.tools, self.args.rid, self.inputs)
        for key in (*self.inputs, "host", "version", "firmware"):
            with self.assertRaises(ValueError):
                proof.compare_tools(dict(self.tools, **{key: self.private}), self.args.rid, self.inputs)
        invalid = self.root / "duplicate.json"
        invalid.write_text('{"vmSHA256":1,"vmSHA256":2}', encoding="utf-8")
        with self.assertRaises(ValueError):
            proof.read(invalid)

    def fixture(self, exe, work, args, timeout):
        # Feed the existing desktop validator local, synthetic observations.
        # No mock process is started, even on Windows.
        self.calls.append(args)
        self.assertIsNone(timeout)
        self.assertEqual(args[0], "desktop")
        self.assertEqual(args[-4:], ["--bundle", self.args.bundle, "--expect-release", self.release])
        self.assertIn("--allow-tcg", args)
        folder = work / "offline-guest"
        folder.mkdir()
        pin = self.pin
        if self.case in ("failure", "unrecognized", "conflict"):
            phase = self.private if self.case == "unrecognized" else "boot"
            kit.write(folder / "desktop-failed.json", dict(accepted=False, guestRelease=self.release,
                      imageSHA256=pin["imageSHA256"], phase=phase, exitObserved=False, emergencyStop=True))
            if self.case != "conflict":
                raise ValueError(self.private)
        if self.case == "changed-release":
            self.tools["version"] = "10.0.0"
        if self.case == "changed-tool":
            self.tools["imgSHA256"] = digest("other")
        if self.case != "missing-tools":
            kit.write(folder / "tools.json", self.tools)
        frames = {}
        for i, name in enumerate(proof.installed.desktop_frames(pin["guestVersion"])):
            if self.case == "no-startup" and name == "startup-picker":
                continue
            value = name.encode()
            (folder / (name + ".ppm")).write_bytes(value)
            frames[name] = dict(firstObservedMs=i * 3, confirmedMs=i * 3 + 1, guestPpmSHA256=digest(name))
        if self.case == "frame":
            (folder / "first-standard.ppm").write_bytes(b"changed")
        payload = dict(schema="ynx-vm-guest-desktop-v1", guest=pin["guestVersion"], guestRelease=self.release,
                       imageSHA256=pin["imageSHA256"], templateSHA256=pin["templateSHA256"],
                       architecture=self.tools["host"], systemPciSlot=7, systemBootIndex=1, frames=frames,
                       exitCode=0, durationMs=12, shutdownObserved=True, hostDisplay=False, guestNetwork=False,
                       productionProfile=False, torTested=False, nymTested=False)
        mutations = {"exit-bool": {"exitCode": False}, "network": {"guestNetwork": True}, "early": {"durationMs": 6},
                     "old": {"guestRelease": "81.19.1.1"}, "unknown": {"shutdownObserved": False},
                     "host": {"architecture": "Other"}, "profile": {"productionProfile": True}}
        kit.write(folder / "desktop.json", {**payload, **mutations.get(self.case, {})})

    def check(self, case, expect=False, *, medium=None):
        self.case = case
        self.args.output = self.root / case
        stdout, stderr = io.StringIO(), io.StringIO()
        sha = kit.sha
        size, expected_hash = medium or (self.pin["bytes"], self.pin["archiveSHA256"])
        media = SimpleNamespace(stat=lambda: SimpleNamespace(st_size=size), suffix=self.args.bundle.suffix)

        def supplied(path):
            if path is media:
                return digest("wrong TAR") if case == "tar" else expected_hash
            return sha(path)

        def runtime(args, context):
            if case == "no-runtime":
                raise OSError(self.private)
            return self.inputs

        self.calls.clear()
        with contextlib.ExitStack() as stack:
            for module, name, function in [
                (proof, "host", lambda rid: None), (proof, "runtime", runtime),
                (proof, "held", lambda path: contextlib.nullcontext(media)), (kit, "sha", supplied),
                (proof.installed, "metadata", lambda *a: (None, {})),
                (proof.installed, "install", lambda *a: None),
                (proof.installed, "self_check", lambda *a: print(self.private)),
                (proof.installed, "invoke", self.fixture),
            ]:
                stack.enter_context(patch.object(module, name, function))
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                code = proof.run(self.args)
        self.assertEqual(code, 0 if expect else 1)
        for stream in (stdout, stderr):
            self.assertNotIn(self.private, stream.getvalue())
            self.assertNotIn(self.root.name, stream.getvalue())
        result = json.loads(stdout.getvalue())
        self.assertIs(result["accepted"], expect)
        for field in ("torTested", "nymTested", "privacyRoutesVerified"):
            self.assertIs(result[field], False)
        if case != "occupied":
            self.assertEqual(result, proof.read(self.args.output / "host-proof.json"))
        return result

    def test_success_only_after_guest_receipt_and_tool_binding(self):
        for rid, host in proof.ARCH.items():
            self.args.rid = rid
            self.tools["host"] = host
            self.args.runtime_pins = self.root / (rid + ".json")
            kit.write(self.args.runtime_pins, self.tools)
            result = self.check(rid, True)
            self.assertEqual(len(self.calls), 1)
            self.assertEqual(result["frameChecks"], 4)
            self.assertIs(result["runtimePinsChecked"], True)
            self.assertIs(result["shutdownObserved"], True)
            self.assertIs(result["sourceArchivesChecked"], False)
            self.assertEqual(result["archiveFormat"], "tar")
            self.assertEqual(result["archiveSHA256"], self.pin["archiveSHA256"])
            self.assertEqual(result["archiveBytes"], self.pin["bytes"])

    def test_selected_debian_wrapper_only(self):
        catalog = kit.reviewed_guests(kit.manifest(kit.HERE / "supply.json", kit.SUPPLY_SHA))
        for release in ("81.33.1.1", "81.34.1.1", "81.35.1.1", "81.36.1.1", "81.37.1.1", "81.38.1.1", "81.39.1.1", "81.40.1.1"):
            self.pin = catalog[release]
            self.args.expect_guest = self.release = release
            package = self.pin["debianInstaller"]
            self.args.bundle = self.root / package["name"]
            medium = (package["bytes"], package["sha256"])
            result = self.check("deb-" + release, True, medium=medium)
            self.assertEqual(len(self.calls), 1)
            self.assertEqual(result["guestRelease"], release)
            self.assertEqual(result["archiveFormat"], "deb")
            self.assertEqual(result["archiveSHA256"], package["sha256"])
            self.assertEqual(result["archiveBytes"], package["bytes"])
            self.assertIs(result["guestNetwork"], False)
            other = catalog["81.33.1.1" if release == "81.34.1.1" else "81.34.1.1"]["debianInstaller"]
            for label, bad in {
                    "different-release": (other["bytes"], other["sha256"]),
                    "truncated": (package["bytes"] - 1, package["sha256"]),
                    "inner-app": (package["bytes"], self.pin["applicationDebSHA256"]),
                    "tar-as-deb": (self.pin["bytes"], self.pin["archiveSHA256"]),
                    "wrong-digest": (package["bytes"], digest("modified"))}.items():
                with self.subTest(release=release, label=label):
                    refused = self.check(label + release, medium=bad)
                    self.assertEqual(refused["stage"], "offline-archive")
                    self.assertNotIn("archiveSHA256", refused)
                    self.assertEqual(self.calls, [])
            self.args.bundle = self.root / self.pin["archive"]
            self.assertEqual(self.check("deb-as-tar-" + release, medium=medium)["stage"], "offline-archive")
            self.assertEqual(self.calls, [])
        self.args.expect_guest = self.release = "81.32.1.1"
        self.pin = catalog[self.release]
        self.args.bundle = self.root / "old.deb"
        self.assertEqual(self.check("unsupported")["stage"], "offline-archive")
        self.assertEqual(self.calls, [])

    def test_refuse_before_launch(self):
        (self.root / "occupied").mkdir()
        for case in ("occupied", "no-runtime", "tar"):
            self.check(case)
            self.assertEqual(self.calls, [])
        self.assertEqual(list((self.root / "occupied").iterdir()), [])
        self.args.runtime_pins = self.root / "pins.json"
        kit.write(self.args.runtime_pins, dict(self.tools, vmSHA256=digest("other")))
        self.assertEqual(self.check("pins")["stage"], "approved-runtime-pins")
        self.assertEqual(self.calls, [])

    def test_failure_observations_are_specific_to_the_selected_guest(self):
        catalog = kit.reviewed_guests(kit.manifest(kit.HERE / "supply.json", kit.SUPPLY_SHA))
        for version in ("81.25.1.1", "81.29.1.1", "81.30.1.1", "81.31.1.1", "81.32.1.1", "81.33.1.1", "81.34.1.1", "81.35.1.1", "81.36.1.1", "81.37.1.1", "81.38.1.1", "81.39.1.1", "81.40.1.1"):
            with self.subTest(release=version):
                folder = self.root / version
                folder.mkdir()
                pin = catalog[version]
                kit.write(folder / "desktop-failed.json", dict(accepted=False, guestRelease=version,
                          imageSHA256=pin["imageSHA256"], phase="startup-picker", exitObserved=False))
                observed = proof.failure_phase(folder, pin)
                if version == "81.25.1.1":
                    self.assertEqual(observed, {"guestExitObserved": None})
                else:
                    self.assertEqual(observed["guestStage"], "startup-picker")
                    self.assertIs(observed["guestExitObserved"], False)
                if version != self.release:
                    self.assertEqual(proof.failure_phase(folder, self.pin), {"guestExitObserved": None})

    def test_inconsistent_version_or_unknown_exit(self):
        self.args.runtime_pins = self.root / "pins.json"
        kit.write(self.args.runtime_pins, self.tools)
        self.assertEqual(self.check("changed-release")["stage"], "bind-observations")
        kit.write(self.root / "desktop-failed.json", dict(accepted=False, guestRelease=self.release,
                  imageSHA256=self.pin["imageSHA256"], phase="process-exit", exitObserved="unknown"))
        bad = proof.failure_phase(self.root, self.pin)
        self.assertIsNone(bad["guestExitObserved"])
        self.assertIsNone(bad["emergencyStopRequested"])

    def test_no_partial_success_or_retry(self):
        for case in ("changed-tool", "missing-tools", "frame", "no-startup", "network", "early", "old", "exit-bool",
                     "unknown", "host", "profile", "conflict", "failure", "unrecognized"):
            with self.subTest(case=case):
                receipt = self.check(case)
                self.assertEqual(len(self.calls), 1)
                if case == "failure":
                    self.assertEqual(receipt["guestStage"], "boot")
                    self.assertIs(receipt["guestExitObserved"], False)
                if case == "unrecognized":
                    self.assertNotIn("guestStage", receipt)
                    self.assertIsNone(receipt["guestExitObserved"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
