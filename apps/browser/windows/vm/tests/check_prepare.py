"""Read QA6's existing runtime package and run negative offline preparation checks."""
from pathlib import Path
from types import SimpleNamespace
import importlib.util
import re
import io
import zipfile
import sys


def require(ok, what):
    if not ok:
        raise RuntimeError(what)


def rejected(action):
    try:
        action()
    except (ValueError, FileNotFoundError, FileExistsError):
        return
    raise RuntimeError("Invalid preparation unexpectedly accepted")


def main():
    if len(sys.argv) != 4:
        raise ValueError("Supply NEW_ABSOLUTE_OUTPUT, EXISTING_QA6_FEED and RID.")
    source = Path(__file__).resolve().parents[1]
    spec = importlib.util.spec_from_file_location("ynx_vm_kit", source / "prepare.py")
    kit = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(kit)
    output = kit.fresh(Path(sys.argv[1]))
    feed = kit.plain(Path(sys.argv[2]), True)
    rid = sys.argv[3]
    require(rid in kit.MACHINE, "Unsupported architecture")
    pins = kit.manifest(source.parent / "installer/nuget-versions.json", kit.NUGET_SHA)
    dist = kit.manifest(source / "supply.json", kit.SUPPLY_SHA)
    require(dist.get("guest") == "81.19" and
            f'const string Version = "{dist["guest"]}";' in (source / "Models.cs").read_text(encoding="utf-8"),
            "The launcher and its reviewed guest metadata disagree.")
    require(kit.SUPPLY_SHA in (source / "QemuSupply.cs").read_text(encoding="utf-8"),
            "Native and packaging supply checks disagree.")
    media = dist["offline"]
    code = (source / "OfflineMedia.cs").read_text(encoding="utf-8")
    guest = (source / "Models.cs").read_text(encoding="utf-8")
    require(set(kit.PROGRAM) == {p.name for p in source.glob("*.cs")} | {"YNXBrowser.VM.csproj", "vm.manifest"},
            "The publication list must contain the entire reviewed VM program.")
    require(kit.VERSION in (source / "YNXBrowser.VM.csproj").read_text(encoding="utf-8"),
            "VM package and application versions differ.")
    require(media["archive"] == "YNX-Browser-Linux-Offline-81.19.1.1.tar" and
            'const string Release = "81.19.1.1"' in code and
            f'const long Bytes = {media["bytes"]};' in code and
            all(media[k] in code for k in ("archiveSHA256", "toolReleaseSHA256", "offlineManifestSHA256")) and
            all(media[k] in guest for k in ("imageSHA256", "templateSHA256", "applicationDebSHA256")),
            "VM and publisher's original offline media disagree.")
    for key in ("winget", "msys2"):
        provider = dist[key]
        require(set(provider["packages"]) == set(kit.MACHINE), "Incomplete architecture coverage")
        for arch, entries in provider["packages"].items():
            require(len(entries) == (1 if key == "winget" else 2), "Missing package")
            require(all(re.fullmatch(r"[a-f0-9]{64}", e["sha256"]) and
                        e["url"].endswith("/" + e["name"]) and e["url"].startswith("https://") for e in entries),
                    "Bad supply record")
            if key == "winget":
                require(re.fullmatch(r"[a-f0-9]{128}", entries[0]["sha512"]), "Missing publisher checksum")
            else:
                repo = "ucrt64" if arch == "win-x64" else "clangarm64"
                require(all("/" + repo + "/" in e["url"] for e in entries), "Wrong MSYS2 prefix")
        name = provider["packages"][rid][0]["name"]
        rejected(lambda: kit.archives(key, rid, output))
        (output / name).write_bytes(b"incorrect archive")
        rejected(lambda: kit.archives(key, rid, output))
    rejected(lambda: kit.fresh(output))
    rejected(lambda: kit.deb_data(b"wrong"))
    rejected(lambda: kit.pe_arch(output / name))
    deb = dist["debian"]["package"]
    (output / deb["name"]).write_bytes(b"not firmware")
    rejected(lambda: kit.firmware(output, output / "bad"))
    require(not (output / "bad").exists(), "Materialized invalid firmware")
    payload = b"member"
    header = b"data.tar.xz/".ljust(16) + b" " * 32 + b"6".ljust(10) + b"\x60\n"
    require(kit.deb_data(b"!<arch>\n" + header + payload).read() == payload, "ar framing")
    for name in (*kit.PROGRAM, *kit.EXTRAS):
        require(kit.plain(source / name).is_file(), "Incomplete VM source")
    name = "Microsoft.NETCore.App.Runtime." + rid
    record = pins[name]
    pack = feed / (name + "." + record["version"] + ".nupkg")
    require(kit.sha(pack, "sha512") == record["sha512"], "Unexpected .NET runtime input")
    expected, notices = kit.runtime_files(pack, rid)
    require(len(expected) == 182 and
            {"createdump.exe", "coreclr.dll", "hostpolicy.dll", "hostfxr.dll"} <= expected.keys(),
            "Unexpected .NET runtime inventory")
    require(len(notices) == 2 and all(notices.values()), "Missing .NET notices")
    installer_spec = importlib.util.spec_from_file_location("ynx_installed", source / "tests/installed.py")
    installed = importlib.util.module_from_spec(installer_spec)
    installer_spec.loader.exec_module(installed)
    def accepts(**options):
        state = dict(desktop=False, allow_tcg=False, bundle=None, record=None, image=None, template=None,
                     qemu_dir=None, firmware_code=None, firmware_vars=None)
        state.update(options)
        return installed.valid_inputs(SimpleNamespace(**state))
    tcg = dict(desktop=True, allow_tcg=True, qemu_dir="q")
    require(accepts() and accepts(**tcg, bundle="t") and
            accepts(**tcg, record="r", image="i", template="e", firmware_code="c", firmware_vars="v"),
            "Both explicit guest acceptance routes must be usable.")
    require(not any((accepts(bundle="t"), accepts(**tcg), accepts(**tcg, bundle="t", record="r"),
                     accepts(**tcg, image="i"), accepts(**tcg, bundle="t", firmware_vars="v"),
                     accepts(desktop=True, qemu_dir="q", bundle="t"))), "Unauthorized guest inputs accepted.")
    # Validate the entry policy with names from this actual runtime.
    # No executables, images or installable ZIP files are created.
    names = {**expected, **{n: "0" * 64 for n in (*notices, *kit.EXTRAS,
             "YNXBrowser.VM.exe", "YNXBrowser.VM.dll", "YNXBrowser.VM.deps.json", "YNXBrowser.VM.runtimeconfig.json")}}
    def policy(entries):
        with zipfile.ZipFile(io.BytesIO(), "w") as sample:
            for entry in entries:
                sample.writestr(entry, b"")
            return len(installed.entry_names(sample, entries))
    require(policy(names) == 191, "Unexpected VM archive shape")
    for wrong in ("../hidden.dll", "COM1.dll", "other.exe", "unexpected.tmp", "evil:payload.dll"):
        broken = names.copy()
        broken[wrong] = broken.pop("System.Console.dll")
        rejected(lambda: policy(broken))
    rejected(lambda: policy({"unexpected.exe": "0" * 64}))
    print(f"PASS {rid} local .NET runtime {len(expected)} files. Package manifest and rejection checks passed. No QEMU invoked.")


if __name__ == "__main__":
    main()
