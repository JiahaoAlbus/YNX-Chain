"""Bind the same-run, same-RID VM kit to the Windows browser and its setup."""
from __future__ import annotations

import hashlib
import importlib.util
import json
from pathlib import Path
import re
import stat
import subprocess
import sys
import zipfile

HERE = Path(__file__).resolve().parent
PINS = "RouteVM.Pins.json"
VERSION = "0.4.3-windows-vm-qa23"
PREFIX = "RouteVM/"
APP = {"YNXBrowser.VM" + ext for ext in (".exe", ".dll", ".deps.json", ".runtimeconfig.json")}

# Do not search the working directory or import a copy from a package output.
spec = importlib.util.spec_from_file_location("ynx_vm_prepare", HERE.parent / "vm/prepare.py")
kit = importlib.util.module_from_spec(spec)
spec.loader.exec_module(kit)
require = kit.require


def filename(rid):
    require(rid in kit.MACHINE and kit.VERSION == VERSION and kit.SDK == "8.0.428", "Wrong VM build inputs.")
    return f"YNX-Browser-VM-{VERSION}-{rid}.zip"


def build(root, rid, env):
    name = filename(rid)
    # prepare.py also insists on a newly created location. Bind the digest
    # printed by that process, independently of the sibling JSON and ZIP.
    proc = subprocess.run([sys.executable, "-IB", kit.HERE / "prepare.py", "package",
                           "--feed", root / "feed", "--rid", rid, "--output", root / "launcher"],
                          env=env, cwd=root, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    sys.stdout.buffer.write(proc.stdout)
    sys.stdout.buffer.flush()
    proc.check_returncode()
    prefix = ("Launcher only " + name + " ").encode("ascii")
    reports = [line[len(prefix):] for line in proc.stdout.splitlines() if line.startswith(prefix)]
    require(len(reports) == 1 and re.fullmatch(b"[0-9a-f]{64}", reports[0]), "Missing VM build digest.")
    return reports[0].decode("ascii")


def unique(pairs):
    obj = dict(pairs)
    require(len(obj) == len(pairs), "Duplicate VM receipt field.")
    return obj


def same_record(a, b):
    # Python equality treats 1, True and 1.0 as equal. Do not reinterpret
    # a release's schema, byte counts or embedded data offset.
    return json.dumps(a, sort_keys=True, allow_nan=False) == json.dumps(b, sort_keys=True, allow_nan=False)


def pins(info):
    return {key: info[key] for key in ("launcher", "rid", "files")}


def inventory(files):
    return {name[len(PREFIX):]: digest for name, digest in files.items() if name.startswith(PREFIX)}


def receipt(root, rid, approved):
    folder = kit.plain(root / "launcher/kit", True)
    name = filename(rid)
    require({f.name for f in folder.iterdir()} == {name, "PACKAGE.json"}, "Unexpected VM kit files.")
    path = kit.plain(folder / "PACKAGE.json")
    require(path.stat().st_size <= 1 << 20, "Oversized VM receipt.")
    info = json.loads(path.read_bytes(), object_pairs_hook=unique)
    archive = kit.plain(folder / name)
    require(re.fullmatch("[0-9a-f]{64}", approved) and info["sha256"] == approved and
            info["filename"] == name and info["rid"] == rid and info["launcher"] == VERSION and
            info["sdk"] == kit.SDK and archive.stat().st_size <= 200 << 20 and kit.sha(archive) == approved,
            "VM kit identity mismatch.")
    require(all(info[k] is False for k in ("signedByPublisher", "qemuIncluded", "sealedGuestIncluded",
                                          "windowsGuestBootVerified", "privacyRoutesVerified")),
            "Unexpected VM kit contents or verification claims.")
    supply = kit.manifest(kit.HERE / "supply.json", kit.SUPPLY_SHA)
    releases = kit.reviewed_guests(supply)
    require(info["guest"] == supply["guest"] and same_record(info["supportedGuestMedia"], releases) and
            same_record(info["requiredOfflineMedia"], releases[max(releases)]) and
            info["toolSource"] == supply["winget"]["packages"][rid][0] and
            info["hostStatus"] == ("experimental" if rid == "win-arm64" else "primary QA target"),
            "VM guest or host requirements changed.")
    feed = kit.manifest(HERE / "nuget-versions.json", kit.NUGET_SHA)
    packages = {key + ".8.0.34.nupkg": val["sha512"] for key, val in feed.items() if key.endswith("." + rid)}
    inputs = {n: kit.sha(kit.HERE / n) for n in (*kit.PROGRAM, *kit.EXTRAS)}
    require(len(packages) == 4 and info["nupkg"] == packages and info["inputs"] == inputs and
            info["preparerSHA256"] == kit.sha(kit.HERE / "prepare.py"), "VM build sources do not match.")
    files = info["files"]
    require(isinstance(files, dict) and len(files) == 191 and APP <= files.keys() and
            all(re.fullmatch("[0-9a-f]{64}", digest) for digest in files.values()) and
            all(files.get(key) == inputs[key] for key in kit.EXTRAS), "Incomplete VM payload.")
    return info, archive


def unpack(z, expected, target, *, flat):
    """Validate all names and bounds before writing, never use extractall."""
    rows = z.infolist()
    require(len(rows) == len(expected) == len({name.casefold() for name in expected}) and
            {row.filename for row in rows} == expected.keys(), "Archive inventory mismatch.")
    require(sum(row.file_size for row in rows) <= (240 if flat else 768) << 20, "Oversized payload.")
    for row in rows:
        name = row.filename
        require(row.orig_filename == name and len(name) <= 190 and (not flat or "/" not in name)
                and stat.S_IFMT(row.external_attr >> 16) in (0, stat.S_IFREG)
                and not row.external_attr & 0x1410 and not row.flag_bits & 1
                and row.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
                and re.fullmatch("[0-9a-f]{64}", expected[name]), "Invalid ZIP member.")
        for part in name.split("/"):
            require(re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_.-]*", part) and ".." not in part and
                    not part.endswith(".") and
                    not re.fullmatch("CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9]", part.split(".")[0].upper()),
                    "Unsafe ZIP path.")
    kit.plain(target, True)
    for row in rows:
        parent = target
        for part in row.filename.split("/")[:-1]:
            parent /= part
            parent.mkdir(exist_ok=True)
            kit.plain(parent, True)
        dest = target / row.filename
        digest = hashlib.sha256()
        with z.open(row) as src, dest.open("xb") as out:
            for chunk in iter(lambda: src.read(1 << 20), b""):
                digest.update(chunk)
                out.write(chunk)
        require(digest.hexdigest() == expected[row.filename] and kit.plain(dest).stat().st_size == row.file_size,
                "Extracted ZIP member changed.")


def binding(root, main, info):
    path = kit.plain(root / "browser" / PINS)
    require(path.stat().st_size <= 65536, "Oversized VM pins.")
    raw = path.read_bytes()
    require(json.loads(raw, object_pairs_hook=unique) == pins(info) and raw in main and
            b"YNXBrowser.Windows.RouteVM.Pins.json" in main, "Wrong or missing VM pins in the browser.")
    # receipt() already compared these to the exact pinned catalog. Preserve
    # the external-media requirement in both browser records without packing it.
    return dict(launcher=VERSION, rid=info["rid"], archive=info["filename"], sha256=info["sha256"],
                pinsSHA256=hashlib.sha256(raw).hexdigest(), requiredOfflineMedia=info["requiredOfflineMedia"])


def check_runtime(feed, info):
    rid, files = info["rid"], info["files"]
    # A kit manifest must not be able to add an arbitrary DLL. Reuse the
    # exact runtime asset inventory and notices from the verified QA feed.
    runtime = feed / f"Microsoft.NETCore.App.Runtime.{rid}.8.0.34.nupkg"
    require(kit.sha(runtime, "sha512") == info["nupkg"][runtime.name], "Runtime package changed.")
    expected, notices = kit.runtime_files(runtime, rid)
    expected.update({n: hashlib.sha256(raw).hexdigest() for n, raw in notices.items()})
    expected.update({n: info["inputs"][n] for n in kit.EXTRAS})
    require({n: h for n, h in files.items() if n not in APP} == expected, "Unexpected VM component.")


def stage(feed, dist, info, archive):
    check_runtime(feed, info)
    rid, files = info["rid"], info["files"]
    folder = kit.fresh(dist / "RouteVM")
    with kit.plain(archive).open("rb") as src:
        digest = hashlib.sha256()
        for chunk in iter(lambda: src.read(1 << 20), b""):
            digest.update(chunk)
        require(digest.hexdigest() == info["sha256"], "VM archive changed before extraction.")
        src.seek(0)
        with zipfile.ZipFile(src) as z:
            unpack(z, files, folder, flat=True)
    require(kit.pe_arch(folder / "YNXBrowser.VM.exe") == kit.MACHINE[rid] == kit.pe_arch(folder / "coreclr.dll"),
            "Wrong VM architecture.")
