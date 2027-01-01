"""Offline staging and original launcher lifecycle checks. No VM, GUI or disk image."""
import configparser
import io
import json
import os
from pathlib import Path
import stat
import sys
import tarfile
import tempfile
import unittest
from unittest import mock

HERE = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(HERE), str(HERE.parent)]
import build
import common
import launcher
import menu
import release as r
import stream_deb


class LinuxMenu(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.work = Path(self.temp.name).resolve()
        self.root = self.work / "state"
        self.base = self.work / "package"
        self.package = self.base / "tools"
        self.package.mkdir(parents=True)
        (self.base / "payload").mkdir()
        self.template = self.base / "payload/EmptyProfiles.qcow2"
        self.image = self.base / "payload/Browser.qcow2"
        self.template.write_bytes(b"test seed, no guest or profile")
        self.profile = self.root / menu.PROFILE
        self.selection = self.root / "selection.json"
        self.approved = {}
        self.patch(r, "BASE", self.base)
        self.patch(r, "APPROVED", self.approved)
        self.patch(r, "TEMPLATE_SHA256", common.digest(self.template))
        # Exercise the actual trusted installer and lock with tiny files.
        # Raw qcow inspection and execution are not part of these tests.
        self.patch(launcher, "check_qcow", lambda *_: None)
        self.patch(launcher.shutil, "disk_usage", lambda _: mock.Mock(free=5 * menu.GIB))
        self.patch(launcher.subprocess, "Popen", mock.Mock(side_effect=AssertionError("unexpected process")))
        self.create_release(r.VERSION)

    def patch(self, module, prop, value):
        patch = mock.patch.object(module, prop, value)
        patch.start()
        self.addCleanup(patch.stop)

    def create_release(self, version):
        self.image.write_bytes(("test disk " + version).encode())
        files = {}
        for name in common.FILES:
            entry = self.package / name
            entry.write_bytes((HERE.parent / name).read_bytes())
            files[name] = common.digest(entry)
        common.atomic_json(self.package / "release.json", {
            "version": version, "files": files, "schema": "ynx-linux-host-v1",
            "imageSHA256": common.digest(self.image), "templateSHA256": common.digest(self.template),
            "guestArchitecture": "aarch64", "profileSchema": 1,
        })
        self.approved[version] = common.digest(self.package / "release.json")

    def install(self):
        original = launcher.gate
        result = menu.install(launcher, self.root, menu.plan(launcher, self.root), "unused")
        self.assertIs(original, launcher.gate)
        return result

    def older(self, version="81.19.1.3"):
        self.create_release(version)
        launcher.install(self.package, self.image, self.template, self.root, "unused")
        self.create_release(r.VERSION)
        self.profile.write_bytes(b"existing profile")
        self.profile.chmod(0o600)

    def test_upgrade_8120_offers_explicit_switch_preserving_old_system_and_profile(self):
        self.check_preserved_upgrade("81.20.1.1")

    def test_upgrade_8121_offers_explicit_switch_preserving_old_system_and_profile(self):
        self.check_preserved_upgrade("81.21.1.1")

    def test_upgrade_8123_offers_explicit_switch_preserving_old_system_and_profile(self):
        self.check_preserved_upgrade("81.23.1.1")

    def test_upgrade_8124_offers_explicit_switch_preserving_old_system_and_profile(self):
        self.check_preserved_upgrade("81.24.1.1")

    def test_upgrade_8125_offers_explicit_switch_preserving_old_system_and_profile(self):
        self.check_preserved_upgrade("81.25.1.1")

    def test_upgrade_8126_offers_explicit_switch_preserving_old_system_and_profile(self):
        self.check_preserved_upgrade("81.26.1.1")

    def test_upgrade_8127_offers_explicit_switch_preserving_old_system_and_profile(self):
        self.check_preserved_upgrade("81.27.1.1")

    def test_upgrade_8128_offers_explicit_switch_preserving_old_system_and_profile(self):
        self.check_preserved_upgrade("81.28.1.1")

    def test_upgrade_8129_offers_explicit_switch_preserving_old_system_and_profile(self):
        self.check_preserved_upgrade("81.29.1.1")

    def test_upgrade_8130_offers_explicit_switch_preserving_old_system_and_profile(self):
        self.check_preserved_upgrade("81.30.1.1")

    def test_upgrade_8131_offers_explicit_switch_preserving_old_system_and_profile(self):
        self.check_preserved_upgrade("81.31.1.1")

    def test_upgrade_8132_offers_explicit_switch_preserving_old_system_and_profile(self):
        self.check_preserved_upgrade("81.32.1.1")

    def test_upgrade_8133_offers_explicit_switch_preserving_old_system_and_profile(self):
        self.check_preserved_upgrade("81.33.1.1")

    def test_upgrade_8134_offers_explicit_switch_preserving_old_system_and_profile(self):
        self.check_preserved_upgrade("81.34.1.1")

    def test_upgrade_8135_offers_explicit_switch_preserving_old_system_and_profile(self):
        self.check_preserved_upgrade("81.35.1.1")

    def test_upgrade_8136_offers_explicit_switch_preserving_old_system_and_profile(self):
        self.check_preserved_upgrade("81.36.1.1")

    def test_upgrade_8137_offers_explicit_switch_preserving_old_system_and_profile(self):
        self.check_preserved_upgrade("81.37.1.1")

    def test_upgrade_8138_offers_explicit_switch_preserving_old_system_and_profile(self):
        self.check_preserved_upgrade("81.38.1.1")

    def test_upgrade_8139_offers_explicit_switch_preserving_old_system_and_profile(self):
        self.check_preserved_upgrade("81.39.1.1")

    def check_preserved_upgrade(self, version):
        self.older(version)
        plan = menu.plan(launcher, self.root)
        self.assertEqual(plan.action, "upgrade")
        before = self.profile.stat()
        old = self.root / "releases" / version / "Browser.qcow2"
        self.assertEqual(self.install().current, r.VERSION)
        self.assertTrue(os.path.samestat(before, self.profile.stat()))
        self.assertEqual(self.profile.read_bytes(), b"existing profile")
        self.assertEqual(old.read_bytes(), ("test disk " + version).encode())
        self.assertEqual(common.read_json(self.selection)["previous"], version)

    def test_first_install_then_select_and_resume_after_interruption(self):
        self.assertEqual(menu.plan(launcher, self.root).action, "install")
        self.assertFalse(self.root.exists())
        self.assertEqual(self.install().current, r.VERSION)
        self.assertFalse(self.profile.exists())
        self.selection.rename(self.work / "interrupted")
        self.assertEqual(menu.plan(launcher, self.root).action, "resume")
        self.assertEqual(self.install().action, "start")
        self.assertFalse(self.profile.exists())
        with self.assertRaises(ValueError):
            self.install()

    def test_upgrade_retain_profile_and_previous(self):
        self.older()
        old = self.root / "releases/81.19.1.3/Browser.qcow2"
        self.assertEqual(menu.plan(launcher, self.root).action, "upgrade")
        before = self.profile.stat()
        self.install()
        self.assertTrue(os.path.samestat(before, self.profile.stat()))
        self.assertEqual(self.profile.read_bytes(), b"existing profile")
        self.assertEqual(old.read_bytes(), b"test disk 81.19.1.3")
        self.assertEqual(common.read_json(self.selection), {
            "current": r.VERSION, "previous": "81.19.1.3", "profileSchema": 1})

    def publish_then_interrupt(self):
        self.older()
        current = self.selection.read_bytes()
        original = launcher.atomic_json

        def interrupt(path, value):
            if path == self.selection:
                raise OSError("interrupted after publishing")
            return original(path, value)

        with mock.patch.object(launcher, "atomic_json", side_effect=interrupt):
            with self.assertRaisesRegex(OSError, "after publishing"):
                self.install()
        target = self.root / "releases" / r.VERSION
        self.assertTrue(target.is_dir())
        self.assertEqual(self.selection.read_bytes(), current)
        return target, current

    def test_continue_complete_upgrade_only_after_consent(self):
        target, current = self.publish_then_interrupt()
        before = (target / "Browser.qcow2").stat()
        profile = self.profile.stat()
        with self.assertRaisesRegex(ValueError, "未被选中"):
            menu.plan(launcher, self.root)
        review = menu.plan(launcher, self.root, offer_recovery=True)
        self.assertEqual(review.action, "resume_upgrade")
        with mock.patch.object(menu, "confirm", return_value=False):
            self.assertEqual(menu.run(launcher, self.root, (), True, None, None), 0)
        self.assertEqual(self.selection.read_bytes(), current)
        with mock.patch.object(launcher, "copy_verified", side_effect=AssertionError("recopy")):
            result = menu.install(launcher, self.root, review, "unused")
        self.assertEqual(result.action, "start")
        self.assertTrue(os.path.samestat(before, (target / "Browser.qcow2").stat()))
        self.assertTrue(os.path.samestat(profile, self.profile.stat()))
        self.assertEqual(self.profile.read_bytes(), b"existing profile")
        self.assertEqual(common.read_json(self.selection), {
            "current": r.VERSION, "previous": "81.19.1.3", "profileSchema": 1})
        launcher.rollback(self.root)
        with self.assertRaisesRegex(ValueError, "回退"):
            menu.plan(launcher, self.root, offer_recovery=True)
        self.assertEqual(common.read_json(self.selection)["current"], "81.19.1.3")

    def test_interrupted_upgrade_rechecks_media_before_selection(self):
        target, current = self.publish_then_interrupt()
        disk = target / "Browser.qcow2"
        disk.chmod(0o600)
        unchanged = disk.read_bytes()
        disk.write_bytes(b"X" * len(unchanged))
        review = menu.plan(launcher, self.root, offer_recovery=True)
        with self.assertRaisesRegex(ValueError, "摘要"):
            menu.install(launcher, self.root, review, "unused")
        disk.write_bytes(unchanged)
        review = menu.plan(launcher, self.root, offer_recovery=True)
        self.template.write_bytes(b"different")
        with self.assertRaisesRegex(ValueError, "摘要"):
            menu.install(launcher, self.root, review, "unused")
        self.assertEqual(self.selection.read_bytes(), current)
        self.assertEqual(self.profile.read_bytes(), b"existing profile")

    def test_interrupted_upgrade_rejects_late_changes_and_lock(self):
        target, current = self.publish_then_interrupt()
        review = menu.plan(launcher, self.root, offer_recovery=True)
        with common.gate(self.root):
            with self.assertRaises(RuntimeError):
                menu.install(launcher, self.root, review, "unused")
        inspected = []
        def during_check(path, _tool):
            inspected.append(path)
            if path == target / "EmptyProfiles.qcow2":
                self.profile.write_bytes(b"new work")
        with mock.patch.object(launcher, "check_qcow", side_effect=during_check):
            with self.assertRaisesRegex(ValueError, "确认"):
                menu.install(launcher, self.root, review, "unused")
        self.assertEqual(len(inspected), 4)
        self.assertEqual(self.selection.read_bytes(), current)
        self.assertEqual(self.profile.read_bytes(), b"new work")
        newer = menu.plan(launcher, self.root, offer_recovery=True)
        moving = target / "EmptyProfiles.qcow2"
        moving.rename(self.work / "earlier")
        moving.write_bytes(self.template.read_bytes())
        with self.assertRaisesRegex(ValueError, "确认"):
            menu.install(launcher, self.root, newer, "unused")
        self.assertEqual(self.selection.read_bytes(), current)
        marker = self.root / "active.json"
        marker.write_bytes(b"indeterminate")
        with self.assertRaises(ValueError):
            menu.plan(launcher, self.root, offer_recovery=True)
        self.assertEqual(marker.read_bytes(), b"indeterminate")

    def test_change_between_consent_and_install_rejected_in_original_gate(self):
        self.older()
        earlier = menu.plan(launcher, self.root)
        self.profile.write_bytes(b"changed after confirmation")
        with self.assertRaisesRegex(ValueError, "确认"):
            menu.install(launcher, self.root, earlier, "unused")
        self.assertEqual(common.read_json(self.selection)["current"], "81.19.1.3")
        self.assertFalse((self.root / "releases" / r.VERSION).exists())
        self.assertIs(launcher.gate, common.gate)

    def test_held_gate_and_unknown_active_preserved(self):
        self.older()
        with common.gate(self.root):
            with self.assertRaises(RuntimeError):
                self.install()
        active = self.root / "active.json"
        active.write_bytes(b"unknown")
        with self.assertRaisesRegex(ValueError, "关机"):
            menu.plan(launcher, self.root)
        self.assertEqual(active.read_bytes(), b"unknown")
        self.assertIs(launcher.gate, common.gate)

    def test_no_downgrade_relabel_or_unknown_selection(self):
        self.install()
        for key in ("99.1.1.1", "../81.20.1.1", "81.20.01.1", "latest", "81.19.1.2"):
            common.atomic_json(self.selection, {"current": key, "previous": None, "profileSchema": 1})
            with self.assertRaises(ValueError):
                menu.plan(launcher, self.root)
        self.selection.write_text('{"current": "99", "current": "81.20.1.1", "previous": null, "profileSchema": 1}')
        with self.assertRaises(ValueError):
            menu.plan(launcher, self.root)

    def test_selector_cannot_pass_old_code_as_new(self):
        self.older()
        old = self.root / "releases/81.19.1.3"
        old.rename(old.parent / r.VERSION)
        common.atomic_json(self.selection, {"current": r.VERSION, "previous": None, "profileSchema": 1})
        with self.assertRaisesRegex(ValueError, "发行记录"):
            menu.plan(launcher, self.root)

    def test_never_replace_missing_profile_after_use(self):
        self.install()
        (self.root / "sessions").mkdir()
        with self.assertRaisesRegex(ValueError, "资料盘"):
            menu.plan(launcher, self.root)
        self.assertFalse(self.profile.exists())

    def test_foreign_and_linked_profiles_fail_closed(self):
        self.install()
        self.profile.symlink_to(self.template)
        with self.assertRaises(ValueError):
            menu.plan(launcher, self.root)
        self.assertTrue(self.profile.is_symlink())

    def test_no_selection_with_old_data(self):
        self.older()
        self.selection.rename(self.work / "selection.json")
        with self.assertRaises(ValueError):
            menu.plan(launcher, self.root)

    def test_refuse_unverified_install_on_disk(self):
        self.install()
        tool = self.root / "releases" / r.VERSION / "launcher.py"
        tool.chmod(0o600)
        tool.write_text("raise AssertionError('user code must never execute')")
        with self.assertRaises(ValueError):
            menu.plan(launcher, self.root)

    def test_cancel_before_any_state(self):
        with mock.patch.object(menu, "confirm", return_value=False):
            self.assertEqual(menu.run(launcher, self.root, (), True, None, None), 0)
        self.assertFalse(self.root.exists())

    def test_start_guard_is_inside_real_lease_and_restores_gate(self):
        selected = self.install()

        def local_check(root, *args):
            self.assertTrue(args[-1])
            with launcher.gate(root) as fd:
                self.assertTrue(stat.S_ISREG(os.fstat(fd).st_mode))
                with self.assertRaises(RuntimeError):
                    with common.gate(root):
                        self.fail("duplicate lease")
                return {"exitCode": 0}
        with mock.patch.object(launcher, "launch", side_effect=local_check):
            self.assertEqual(menu.start(launcher, self.root, selected, (), True), {"exitCode": 0})
            (self.root / "active.json").write_text("{}")
            with self.assertRaises(ValueError):
                menu.start(launcher, self.root, selected, (), True)
        self.assertIs(launcher.gate, common.gate)

    def test_preflight_never_authorizes_emulation(self):
        api = mock.Mock()
        self.assertTrue(menu.needs_tcg(api, "x86_64"))
        with self.assertRaises(ValueError):
            menu.needs_tcg(api, "riscv64")
        api.acceleration.assert_not_called()
        api.acceleration.return_value = ("kvm", "host")
        self.assertFalse(menu.needs_tcg(api, "aarch64"))
        api.acceleration.assert_called_once_with("aarch64", False)
        api.acceleration.side_effect = RuntimeError("KVM unavailable")
        self.assertTrue(menu.needs_tcg(api, "arm64"))
        api.acceleration.assert_called_with("arm64", False)

    def test_unselected_profile_of_another_schema_is_not_a_fresh_install(self):
        self.root.mkdir(mode=0o700)
        alternate = self.root / "Profiles-v2.qcow2"
        alternate.write_bytes(b"retain")
        with self.assertRaisesRegex(ValueError, "资料盘"):
            menu.plan(launcher, self.root)
        self.assertEqual(alternate.read_bytes(), b"retain")
        self.assertFalse(self.profile.exists())

    def test_tcg_requires_separate_affirmative_action(self):
        selected = menu.Plan("start", r.VERSION, "", (1,))
        gtk = mock.Mock()
        gtk.ResponseType.OK = 1
        gtk.ResponseType.CANCEL = 2
        dialog = gtk.MessageDialog.return_value
        dialog.run.return_value = gtk.ResponseType.CANCEL
        self.assertFalse(menu.confirm(gtk, selected, True))
        self.assertIn("TCG", dialog.format_secondary_text.call_args.args[0])
        dialog.set_default_response.assert_called_with(gtk.ResponseType.CANCEL)
        dialog.run.return_value = gtk.ResponseType.OK
        self.assertTrue(menu.confirm(gtk, selected, True))
        self.assertEqual(dialog.run.call_count, 2)
        self.assertTrue(menu.confirm(gtk, selected, False))
        self.assertEqual(dialog.run.call_count, 2)

    def test_continue_upgrade_discloses_consequences_and_cancel_is_default(self):
        gtk = mock.Mock()
        dialog = gtk.MessageDialog.return_value
        dialog.run.return_value = gtk.ResponseType.CANCEL
        pending = menu.Plan("resume_upgrade", "81.19.1.3", "selection", (1,))
        self.assertFalse(menu.confirm(gtk, pending, True))
        text = dialog.format_secondary_text.call_args.args[0]
        for token in ("81.19.1.3", "尚未启用", "保留", "取消", "TCG", "几分钟"):
            self.assertIn(token, text)
        self.assertNotIn(menu.ROOT_NAME, text)
        self.assertIn(menu.ROOT_NAME, gtk.Label.call_args.kwargs["label"])
        self.assertIn("同意模拟", dialog.add_button.call_args.args[0])
        dialog.set_default_response.assert_called_once_with(gtk.ResponseType.CANCEL)

    def abandoned(self):
        self.install()
        self.profile.write_bytes(b"preserve this user's disk")
        self.profile.chmod(0o600)
        prev = self.root / "sessions/Session-abcde123"
        prev.parent.mkdir(mode=0o700)
        prev.mkdir(mode=0o700)
        common.atomic_json(prev / "session.json", {
            "version": r.VERSION, "profileSchema": 1, "imageSHA256": common.digest(self.image)})
        original = prev / "System.qcow2"
        original.write_bytes(b"unknown previous operation")
        original.chmod(0o600)
        active = self.root / "active.json"
        common.atomic_json(active, {"version": r.VERSION, "session": prev.name, "pid": 782,
                                    "runtime": f"/run/user/{os.getuid()}/ynx-vm-{os.getuid()}/run-abcde123"})
        self.patch(menu, "absent_process", lambda _: True)
        self.patch(menu, "previous_boot", lambda _: True)
        self.patch(launcher, "check_qcow", lambda *_: {"dirty-flag": False, "virtual-size": 4 * menu.GIB})
        return active, prev

    def test_preserves_record_and_same_disk_after_confirmed_reboot(self):
        active, prev = self.abandoned()
        before = active.read_bytes(), self.selection.read_bytes(), self.profile.stat().st_ino
        with self.assertRaisesRegex(ValueError, "关机"):
            menu.plan(launcher, self.root)
        initial = menu.plan(launcher, self.root, offer_recovery=True)
        self.assertIsNotNone(initial.interrupted)
        ready = menu.preserve_interrupted(launcher, self.root, initial, "unused")
        self.assertEqual(ready, menu.plan(launcher, self.root))
        self.assertIsNone(ready.interrupted)
        self.assertFalse(active.exists())
        saved, = prev.glob("interrupted-*/active.json")
        self.assertEqual((saved.read_bytes(), self.selection.read_bytes(), self.profile.stat().st_ino), before)
        self.assertEqual((prev / "System.qcow2").read_bytes(), b"unknown previous operation")
        self.assertEqual(self.profile.read_bytes(), b"preserve this user's disk")

    def test_cancel_preserves_active_even_with_kvm(self):
        active, _ = self.abandoned()
        before = active.read_bytes()
        gtk = mock.Mock()
        dialog = gtk.MessageDialog.return_value
        dialog.run.return_value = gtk.ResponseType.CANCEL
        self.assertEqual(menu.run(launcher, self.root, (), False, gtk, None), 0)
        self.assertEqual(active.read_bytes(), before)
        dialog.set_default_response.assert_called_once_with(gtk.ResponseType.CANCEL)
        self.assertIn("中断", dialog.format_secondary_text.call_args.args[0])

    def test_live_or_unconfirmed_holders_are_preserved(self):
        active, _ = self.abandoned()
        before = active.read_bytes()
        for guard in ("previous_boot", "absent_process"):
            with mock.patch.object(menu, guard, return_value=False), self.assertRaises(ValueError):
                menu.plan(launcher, self.root, offer_recovery=True)
        initial = menu.plan(launcher, self.root, offer_recovery=True)
        with common.gate(self.root), self.assertRaises(RuntimeError):
            menu.preserve_interrupted(launcher, self.root, initial, "unused")
        with mock.patch.object(launcher, "check_qcow", return_value={"dirty-flag": True}), self.assertRaises(ValueError):
            menu.preserve_interrupted(launcher, self.root, initial, "unused")
        self.assertEqual(active.read_bytes(), before)
        self.profile.write_bytes(b"modified after consent")
        with self.assertRaises(ValueError):
            menu.preserve_interrupted(launcher, self.root, initial, "unused")
        self.assertEqual(active.read_bytes(), before)

    def test_never_archive_unknown_or_swapped_markers(self):
        active, prev = self.abandoned()
        initial = menu.plan(launcher, self.root, offer_recovery=True)
        data = json.loads(active.read_bytes())
        for diff in ({"pid": True}, {"version": "0.1.1.1"}, {"session": "../data"},
                     {"runtime": "/tmp/untrusted"}, {"test": "not recognized"}):
            common.atomic_json(active, data | diff)
            with self.assertRaises(ValueError):
                menu.plan(launcher, self.root, offer_recovery=True)
        common.atomic_json(active, data)
        with self.assertRaises(ValueError):
            menu.preserve_interrupted(launcher, self.root, initial, "unused")
        self.assertTrue(active.is_file())
        self.assertFalse(list(prev.glob("interrupted-*")))


class DebianLayout(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.work = Path(self.temp.name).resolve()

    def test_no_publish_without_approval(self):
        archive = self.work / "unexpected"
        archive.write_bytes(b"incorrect")
        with self.assertRaises(ValueError):
            build.scan(archive)
        alias = self.work / "link"
        alias.symlink_to(archive)
        with self.assertRaises(ValueError):
            build.scan(alias)

    def test_tiny_archive_streams_only_approved_files_and_requires_both_digests(self):
        # Exercise byte accounting, disk copying and allowlisting with synthetic
        # headers, never with an actual VM disk. No dpkg or subprocess here.
        fake = {name: name.encode() for name in r.SMALL}
        for leaf in r.DISKS:
            header = bytearray(104)
            header[:4] = b"QFI\xfb"
            header[7] = 3
            header[26] = 1
            fake[leaf] = bytes(header) + leaf.encode()
        disks = {name: (len(fake[name]), r.sha(fake[name])) for name in r.DISKS}
        archive = self.work / "tiny.tar"
        with tarfile.open(archive, "x:", format=tarfile.USTAR_FORMAT) as out:
            for name in sorted(build.DIRS | fake.keys()):
                entry = tarfile.TarInfo(r.ARCHIVE_ROOT + ("/" + name if name else ""))
                if name in build.DIRS:
                    entry.type = tarfile.DIRTYPE
                    out.addfile(entry)
                else:
                    entry.type = tarfile.REGTYPE
                    entry.size = len(fake[name])
                    out.addfile(entry, io.BytesIO(fake[name]))
        data = archive.read_bytes()
        with (mock.patch.object(r, "ARCHIVE_BYTES", len(data)),
              mock.patch.object(r, "ARCHIVE_SHA256", r.sha(data)),
              mock.patch.object(r, "DISKS", disks),
              mock.patch.object(r, "records", return_value={"version": "test", "guest": "test"}) as records):
            dry = build.scan(archive)
            self.assertIsNone(dry["archiveSHA256"])
            self.assertLess(dry["sourceBytesRead"], len(data))
            stage = self.work / "stage"
            real = build.scan(archive, stage)
            self.assertEqual(real["sourceBytesRead"], len(data))
            self.assertEqual(real["archiveSHA256"], r.sha(data))
            self.assertEqual(real["members"], 19)
            self.assertEqual(set(records.call_args.args[0]), r.PACKAGED - disks.keys())
            start = stage / build.PREFIX
            saved = {str(p.relative_to(start)): p.read_bytes() for p in start.rglob("*") if p.is_file()}
            self.assertEqual(saved, {name: fake[name] for name in r.PACKAGED})
            # Low-space export uses one output file and no on-disk copies of the
            # images. It has to agree with the staged runtime, including permissions.
            result = stream_deb.package(archive, self.work / "stream")
            target = self.work / "stream" / build.DEB
            self.assertEqual(result["sha256"], r.sha(target.read_bytes()))
            self.assertTrue(result["diskBodiesVerified"])
            self.assertFalse(result["installed"] or result["guestBootTested"])
            self.assertEqual({f.name for f in target.parent.iterdir()}, {build.DEB, "PACKAGE.json"})
            self.assertEqual(archive.read_bytes(), data)
            layout = {}
            with target.open("rb") as src:
                self.assertEqual(src.read(8), b"!<arch>\n")
                for member in ("debian-binary", "control.tar", "data.tar"):
                    hdr = src.read(60)
                    self.assertEqual(hdr[:16].strip().decode("ascii"), member)
                    block = src.read(int(hdr[48:58]))
                    if member == "debian-binary":
                        self.assertEqual(block, b"2.0\n")
                        continue
                    with tarfile.open(fileobj=io.BytesIO(block), mode="r:") as tar:
                        root = "DEBIAN/" if member == "control.tar" else ""
                        for entry in tar:
                            self.assertEqual((entry.uid, entry.gid, entry.mtime), (0, 0, build.EPOCH))
                            if entry.isdir():
                                self.assertEqual(entry.mode, 0o755)
                                continue
                            self.assertTrue(entry.isfile() and not entry.linkname)
                            name = root + entry.name.removeprefix("./")
                            self.assertNotIn(name, layout)
                            layout[name] = (tar.extractfile(entry).read(), entry.mode)
                self.assertFalse(src.read())
            build.package_layout(stage)
            reference = {str(f.relative_to(stage)): (f.read_bytes(), stat.S_IMODE(f.stat().st_mode))
                         for f in stage.rglob("*") if f.is_file()}
            self.assertEqual(layout, reference)
            with self.assertRaises(FileExistsError):
                stream_deb.package(archive, target.parent)
            self.assertEqual(result["sha256"], r.sha(target.read_bytes()))
            if sys.platform == "linux" and Path("/usr/bin/dpkg-deb").is_file():
                checked = build.build(archive, self.work / "dpkg")
                self.assertEqual(result, checked)
                self.assertEqual(target.read_bytes(), (self.work / "dpkg" / build.DEB).read_bytes())
            # The second read must not export data that changed after the scan.
            original = stream_deb._ar
            with mock.patch.object(stream_deb, "_ar") as ar:
                def changed(out, name, size):
                    if name == "data.tar":
                        with archive.open("r+b") as fp:
                            fp.seek(data.index(fake["payload/Browser.qcow2"]))
                            fp.write(b"X")
                    return original(out, name, size)
                ar.side_effect = changed
                with self.assertRaisesRegex(ValueError, "Disk changed"):
                    stream_deb.package(archive, self.work / "raced")
                self.assertFalse(list((self.work / "raced").iterdir()))
            archive.write_bytes(data)
            with mock.patch.object(r, "ARCHIVE_SHA256", r.sha(b"different tar")):
                with self.assertRaisesRegex(ValueError, "tar digest"):
                    build.scan(archive, self.work / "bad-tar")
            key = "payload/Browser.qcow2"
            disks[key] = (len(fake[key]), r.sha(b"different image"))
            with self.assertRaisesRegex(ValueError, "disk digest"):
                build.scan(archive, self.work / "bad-disk")

    def test_reproducible_packaging_layout_and_no_privileged_hooks(self):
        def layout(label):
            folder = self.work / label
            for f in r.PACKAGED:
                build.write(folder / build.PREFIX / f, f.encode(), 0o444)
            build.package_layout(folder)
            return {str(p.relative_to(folder)): (r.sha(p.read_bytes()), stat.S_IMODE(p.stat().st_mode),
                                               int(p.stat().st_mtime)) for p in folder.rglob("*") if p.is_file()}
        files = layout("a")
        self.assertEqual(files, layout("b"))
        self.assertEqual([p for p in files if p.startswith("DEBIAN/")], ["DEBIAN/control"])
        self.assertEqual(files["usr/bin/ynx-browser-vm-qa"][1], 0o755)
        self.assertTrue(all(mode in (0o444, 0o644, 0o755) and mtime == build.EPOCH
                            for _, mode, mtime in files.values()))
        self.assertFalse(any(p.endswith(("offline.py", "/ynx-browser", "service")) for p in files))
        control = (self.work / "a/DEBIAN/control").read_text()
        self.assertIn("Architecture: all", control)
        for pkg in build.DEPS:
            self.assertIn(pkg, control)

    def test_desktop_only_own_launcher_no_mime_registration(self):
        doc = configparser.ConfigParser(interpolation=None)
        doc.read(HERE / build.DESKTOP, encoding="utf-8")
        entry = doc["Desktop Entry"]
        self.assertNotEqual(launcher.MENU_NAME, build.DESKTOP)
        self.assertEqual(entry["Exec"], "/usr/bin/ynx-browser-vm-qa")
        self.assertEqual(entry["TryExec"], entry["Exec"])
        self.assertFalse(any(k in entry for k in ("MimeType", "Actions", "DBusActivatable")))
        self.assertNotIn("%", entry["Exec"])

    def test_only_pinned_standalone_disk_headers(self):
        header = bytearray(104)
        header[0:4] = b"QFI\xfb"
        header[7] = 3
        header[26] = 1
        build.qcow_header(header)
        header[19] = 1
        with self.assertRaises(ValueError):
            build.qcow_header(header)

    def test_no_unknown_release_or_unsafe_member_names(self):
        with self.assertRaises(ValueError):
            r.records({name: b"unknown" for name in r.SMALL})
        for name, kind in (("tools/common.py", tarfile.SYMTYPE), ("../outside", tarfile.REGTYPE)):
            archive = self.work / ("bad" + kind.decode())
            entry = tarfile.TarInfo(r.ARCHIVE_ROOT + "/" + name)
            entry.type = kind
            entry.size = 1
            archive.write_bytes(entry.tobuf() + bytes(1024))
            with mock.patch.object(r, "ARCHIVE_BYTES", archive.stat().st_size):
                with self.assertRaises(ValueError):
                    build.scan(archive)


if __name__ == "__main__":
    os.umask(0o077)
    unittest.main()
