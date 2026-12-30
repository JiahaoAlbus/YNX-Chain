"""Prepare or seal an isolated Windows QA package. Does not run an executable."""
from pathlib import Path
import argparse
import hashlib
import importlib.util
import json
import shutil
import struct
import zipfile

HERE = Path(__file__).resolve().parent
VERSION = "0.4.3-windows-qa33"
RUNTIME = "8.0.34"
WEBVIEW = "1.0.3537.50"

# build_qa.py runs this script under Python isolated mode (-I).
spec = importlib.util.spec_from_file_location("ynx_installer_vm", HERE / "route_vm.py")
vm = importlib.util.module_from_spec(spec)
spec.loader.exec_module(vm)


def require(ok, why):
    if not ok:
        raise ValueError(why)


def sha(path):
    result = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(chunk)
    return result.hexdigest()


def write(path, obj):
    with path.open("x", encoding="utf-8", newline="\n") as stream:
        json.dump(obj, stream, indent=2, sort_keys=True)
        stream.write("\n")


def check_media_notice(binary, media):
    # The Windows kit carries instructions and the verified launcher only.
    # Require both filenames from this release in each compiled notice.
    for name in (media["debianInstaller"]["name"], media["archive"]):
        require(name.encode("utf-16le") in binary, "Missing reviewed Linux media option")


def pe(path, rid, gui=False):
    with path.open("rb") as stream:
        header = stream.read(64)
        require(header[:2] == b"MZ", str(path))
        stream.seek(struct.unpack_from("<I", header, 60)[0])
        h = stream.read(100)
    machine = {"win-arm64": 0xAA64, "win-x64": 0x8664}[rid]
    require(h[:4] == b"PE\0\0" and struct.unpack_from("<H", h, 4)[0] == machine, "Wrong PE architecture " + str(path))
    if gui:
        require(struct.unpack_from("<H", h, 92)[0] == 2, "Missing Windows GUI subsystem")
        require(b"asInvoker" in path.read_bytes(), "A current-user manifest is required")


def files(folder):
    entries = {}
    for p in sorted(folder.rglob("*")):
        require(not p.is_symlink() and not getattr(p.lstat(), "st_file_attributes", 0) & 0x1400,
                "Redirected or offline input " + str(p))
        if p.is_file():
            entries[p.relative_to(folder).as_posix()] = p
        else:
            require(p.is_dir(), "Non-regular file " + str(p))
    require(len(entries) == len(set(k.casefold() for k in entries)), "Case-insensitive name collision")
    return entries


def prepare(args):
    pub, rid = args.published, args.rid
    root = args.output.parent
    require(args.packages == root / "feed" and pub == root / "published", "Use the current QA build staging area.")
    kit, archive = vm.receipt(root, rid, args.launcher_sha256)
    pe(pub / "YNXBrowser.exe", rid, True)
    for name in ["WebView2Loader.dll", "coreclr.dll", "PresentationNative_cor3.dll", "hostfxr.dll", "hostpolicy.dll",
                 "runtimes/" + rid + "/native/WebView2Loader.dll"]:
        pe(pub / name, rid)
    main = (pub / "YNXBrowser.dll").read_bytes()
    require("YNX Browser · Windows QA 33".encode("utf-16le") in main and VERSION.encode() in main, "Not Windows QA 33")
    check_media_notice(main, kit["requiredOfflineMedia"])
    vm.binding(root, main, kit)
    runtime = json.loads((pub / "YNXBrowser.runtimeconfig.json").read_text(encoding="utf-8"))
    frameworks = runtime["runtimeOptions"]["includedFrameworks"]
    require({k["name"]: k["version"] for k in frameworks} ==
            {"Microsoft.NETCore.App": RUNTIME, "Microsoft.WindowsDesktop.App": RUNTIME}, "Wrong runtime set")
    dependencies = json.loads((pub / "YNXBrowser.deps.json").read_text(encoding="utf-8"))
    require("Microsoft.Web.WebView2/" + WEBVIEW in dependencies["libraries"] and
            dependencies["runtimeTarget"]["name"].endswith("/" + rid), "Mismatched dependencies")
    output = args.output
    output.mkdir(mode=0o700)
    dist, src = output / "dist", output / "src"
    dist.mkdir()
    src.mkdir()
    for name in ("Install.csproj", "installer.manifest", "Payload.cs", "Program.cs"):
        shutil.copyfile(HERE / name, src / name)
    for name, p in files(pub).items():
        require(name.split("/")[0].lower() != "routevm", "VM files must come from the verified kit.")
        require(p.suffix.lower() in (".dll", ".xml") or name in {
            "YNXBrowser.exe", "createdump.exe", "YNXBrowser.deps.json", "YNXBrowser.runtimeconfig.json"
        }, "Unexpected publication input " + name)
        target = dist / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(p, target)
        require(sha(p) == sha(target), name)
    vm.stage(args.packages, dist, kit, archive)
    shutil.copyfile(HERE / "Readme-Windows.txt", dist / "Readme-Windows.txt")
    notices = dist / "notices"
    notices.mkdir()
    packages = {p.name.lower(): p for p in args.packages.glob("*.nupkg")}
    for n in ["Microsoft.NETCore.App.Host." + rid + "." + RUNTIME,
              "Microsoft.NETCore.App.Runtime." + rid + "." + RUNTIME,
              "Microsoft.WindowsDesktop.App.Runtime." + rid + "." + RUNTIME,
              "Microsoft.Web.WebView2." + WEBVIEW]:
        with zipfile.ZipFile(packages[n.lower() + ".nupkg"]) as z:
            names = [f for f in z.namelist() if f.lower() in ("license", "license.txt", "third-party-notices.txt", "notice.txt")]
            require(bool(names), "Missing notice " + n)
            for entry in names:
                (notices / (n + "-" + entry)).write_bytes(z.read(entry))
    manifest = {"Version": VERSION, "Rid": rid,
                "Files": [{"Path": n, "Bytes": p.stat().st_size, "SHA256": sha(p)} for n, p in files(dist).items()]}
    require(vm.inventory({f["Path"]: f["SHA256"] for f in manifest["Files"]}) == kit["files"],
            "VM staging inventory mismatch")
    write(src / "payload.json", manifest)
    print("Prepared", rid, len(manifest["Files"]), sha(src / "payload.json"))


def finish(args):
    output, rid = args.output, args.rid
    dist, src, installer = output / "dist", output / "src", args.published
    manifest = json.loads((src / "payload.json").read_text(encoding="utf-8"))
    require(manifest["Rid"] == rid and manifest["Version"] == VERSION, "Wrong package")
    expected = {f["Path"]: f["SHA256"] for f in manifest["Files"]}
    require(expected == {n: sha(p) for n, p in files(dist).items()}, "QA browser payload drift")
    kit, _ = vm.receipt(output.parent, rid, args.launcher_sha256)
    binding = vm.binding(output.parent, (dist / "YNXBrowser.dll").read_bytes(), kit)
    require(vm.inventory(expected) == kit["files"], "VM payload drift")
    pe(installer / "Install-YNXBrowserQA.exe", rid, True)
    setup = (installer / "Install-YNXBrowserQA.dll").read_bytes()
    check_media_notice(setup, kit["requiredOfflineMedia"])
    require((src / "payload.json").read_bytes() in setup, "The installer does not embed this payload")
    require(VERSION.encode("utf-16le") in setup and
            "YNX Browser · Windows QA 33".encode("utf-16le") in setup and
            "YNX Browser Windows QA 33 (".encode("utf-16le") in setup,
            "Installer edition or Start menu shortcut does not match QA 33")
    setup_files = {"Install-YNXBrowserQA" + ext for ext in (".exe", ".dll", ".deps.json", ".runtimeconfig.json")}
    entries = files(installer)
    require(setup_files <= entries.keys(), "Incomplete installer")
    for name, p in entries.items():
        if name in setup_files:
            shutil.copyfile(p, dist / name)
            expected[name] = sha(p)
        else:
            require(name in expected and sha(p) == expected[name], "Runtime mismatch " + name)
    archive = output / ("YNX-Browser-" + VERSION + "-" + rid + ".zip")
    with zipfile.ZipFile(archive, "x", compression=zipfile.ZIP_DEFLATED, compresslevel=5) as z:
        for name, p in files(dist).items():
            z.write(p, name)
    with zipfile.ZipFile(archive) as z:
        require(list(sorted(expected)) == sorted(z.namelist()), "Wrong ZIP file list")
        for name, digest in expected.items():
            require(hashlib.sha256(z.read(name)).hexdigest() == digest, "Archive verification failed " + name)
    info = {"archive": archive.name, "sha256": sha(archive), "bytes": archive.stat().st_size,
            "version": VERSION, "rid": rid, "installerPayloadSHA256": sha(src / "payload.json"),
            "files": expected, "routeVM": binding, "signedByYNX": False, "windowsExecution": "NOT_VERIFIED_BY_PACKAGER"}
    write(output / "PACKAGE.json", info)
    print(rid, archive.name, info["sha256"], info["bytes"], len(expected))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("step", choices=("prepare", "finish"))
    parser.add_argument("--rid", choices=("win-arm64", "win-x64"), required=True)
    parser.add_argument("--published", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--launcher-sha256", required=True)
    parser.add_argument("--packages", type=Path)
    arguments = parser.parse_args()
    (prepare if arguments.step == "prepare" else finish)(arguments)
