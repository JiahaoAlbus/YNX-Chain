"""Read QA6's existing runtime package and run negative offline preparation checks."""
from copy import deepcopy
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
    release_code = (source / "GuestRelease.cs").read_text(encoding="utf-8")
    require(kit.SUPPLY_SHA in release_code, "Native and packaging supply checks disagree.")
    releases = kit.reviewed_guests(dist)
    require(releases["81.19.1.1"]["archive"] == "YNX-Browser-Linux-Offline-81.19.1.1.tar" and
            releases["81.19.1.1"]["archiveSHA256"] in release_code and
            releases["81.19.1.1"]["templateSHA256"] in (source / "Models.cs").read_text(encoding="utf-8"),
            "Original release and profile contract changed.")
    require(kit.resolve_release(releases, "81.19.1.3") == "81.19.1.3", "Exact media selection failed.")
    for request in (None, "81.19", "81.19.1.2", "latest", "../81.19"):
        rejected(lambda: kit.resolve_release(releases, request))
    require(kit.resolve_release(releases, "81.20") == kit.resolve_release(releases, "81.20.1.1") == "81.20.1.1",
            "New archive must have an unambiguous release.")
    require(releases["81.20.1.1"]["archiveSHA256"] ==
            "c2827e96ef3b34fe09d9d106418f31fe3c597c58aa3ca7163436ae9a3eb2af0f", "New package identity changed.")
    require(kit.resolve_release(releases, "81.21") == kit.resolve_release(releases, "81.21.1.1") == "81.21.1.1",
            "81.21 must resolve only its exact reviewed original release.")
    rejected(lambda: kit.resolve_release(releases, "81.21.1.2"))
    require(kit.resolve_release(releases, "81.23") == kit.resolve_release(releases, "81.23.1.1") == "81.23.1.1",
            "81.23 must resolve only its exact reviewed original release.")
    rejected(lambda: kit.resolve_release(releases, "81.23.1.2"))
    require(kit.resolve_release(releases, "81.24") == kit.resolve_release(releases, "81.24.1.1") == "81.24.1.1",
            "81.24 must resolve only its exact reviewed original release.")
    rejected(lambda: kit.resolve_release(releases, "81.24.1.2"))
    missing_8124 = deepcopy(dist)
    del missing_8124["releases"]["81.24.1.1"]
    missing_8124["guest"] = "81.23"
    rejected(lambda: kit.reviewed_guests(missing_8124))
    mixed_8124 = deepcopy(dist)
    mixed_8124["releases"]["81.24.1.1"]["imageSHA256"] = releases["81.23.1.1"]["imageSHA256"]
    rejected(lambda: kit.reviewed_guests(mixed_8124))
    require(kit.resolve_release(releases, "81.25") == kit.resolve_release(releases, "81.25.1.1") == "81.25.1.1",
            "81.25 must resolve only its exact reviewed original release.")
    rejected(lambda: kit.resolve_release(releases, "81.25.1.2"))
    missing_8125 = deepcopy(dist)
    del missing_8125["releases"]["81.25.1.1"]
    missing_8125["guest"] = "81.24"
    rejected(lambda: kit.reviewed_guests(missing_8125))
    mixed_8125 = deepcopy(dist)
    mixed_8125["releases"]["81.25.1.1"]["imageSHA256"] = releases["81.24.1.1"]["imageSHA256"]
    rejected(lambda: kit.reviewed_guests(mixed_8125))
    require(kit.resolve_release(releases, "81.27") == kit.resolve_release(releases, "81.27.1.1") == "81.27.1.1",
            "81.27 must resolve only its exact reviewed original release.")
    rejected(lambda: kit.resolve_release(releases, "81.27.1.2"))
    missing_8127 = deepcopy(dist)
    del missing_8127["releases"]["81.27.1.1"]
    missing_8127["guest"] = "81.25"
    rejected(lambda: kit.reviewed_guests(missing_8127))
    mixed_8127 = deepcopy(dist)
    mixed_8127["releases"]["81.27.1.1"]["imageSHA256"] = releases["81.25.1.1"]["imageSHA256"]
    rejected(lambda: kit.reviewed_guests(mixed_8127))
    require(kit.resolve_release(releases, "81.28") == kit.resolve_release(releases, "81.28.1.1") == "81.28.1.1",
            "81.28 must resolve only its exact reviewed original release.")
    rejected(lambda: kit.resolve_release(releases, "81.28.1.2"))
    missing_8128 = deepcopy(dist)
    del missing_8128["releases"]["81.28.1.1"]
    missing_8128["guest"] = "81.27"
    rejected(lambda: kit.reviewed_guests(missing_8128))
    mixed_8128 = deepcopy(dist)
    mixed_8128["releases"]["81.28.1.1"]["imageSHA256"] = releases["81.27.1.1"]["imageSHA256"]
    rejected(lambda: kit.reviewed_guests(mixed_8128))
    require(kit.resolve_release(releases, "81.29") == kit.resolve_release(releases, "81.29.1.1") == "81.29.1.1",
            "81.29 must resolve only its exact reviewed original release.")
    rejected(lambda: kit.resolve_release(releases, "81.29.1.2"))
    missing_8129 = deepcopy(dist)
    del missing_8129["releases"]["81.29.1.1"]
    missing_8129["guest"] = "81.28"
    rejected(lambda: kit.reviewed_guests(missing_8129))
    mixed_8129 = deepcopy(dist)
    mixed_8129["releases"]["81.29.1.1"]["imageSHA256"] = releases["81.28.1.1"]["imageSHA256"]
    rejected(lambda: kit.reviewed_guests(mixed_8129))
    require(kit.resolve_release(releases, "81.30") == kit.resolve_release(releases, "81.30.1.1") == "81.30.1.1",
            "81.30 must resolve only its exact reviewed original release.")
    rejected(lambda: kit.resolve_release(releases, "81.30.1.2"))
    missing_8130 = deepcopy(dist)
    del missing_8130["releases"]["81.30.1.1"]
    missing_8130["guest"] = "81.29"
    rejected(lambda: kit.reviewed_guests(missing_8130))
    mixed_8130 = deepcopy(dist)
    mixed_8130["releases"]["81.30.1.1"]["imageSHA256"] = releases["81.29.1.1"]["imageSHA256"]
    rejected(lambda: kit.reviewed_guests(mixed_8130))
    require(kit.resolve_release(releases, "81.31") == kit.resolve_release(releases, "81.31.1.1") == "81.31.1.1",
            "81.31 must resolve only its exact reviewed original release.")
    rejected(lambda: kit.resolve_release(releases, "81.31.1.2"))
    missing_8131 = deepcopy(dist)
    del missing_8131["releases"]["81.31.1.1"]
    missing_8131["guest"] = "81.30"
    rejected(lambda: kit.reviewed_guests(missing_8131))
    mixed_8131 = deepcopy(dist)
    mixed_8131["releases"]["81.31.1.1"]["imageSHA256"] = releases["81.30.1.1"]["imageSHA256"]
    rejected(lambda: kit.reviewed_guests(mixed_8131))
    require(kit.resolve_release(releases, "81.32") == kit.resolve_release(releases, "81.32.1.1") == "81.32.1.1",
            "81.32 must resolve only its exact reviewed original release.")
    rejected(lambda: kit.resolve_release(releases, "81.32.1.2"))
    missing_8132 = deepcopy(dist)
    del missing_8132["releases"]["81.32.1.1"]
    missing_8132["guest"] = "81.31"
    rejected(lambda: kit.reviewed_guests(missing_8132))
    mixed_8132 = deepcopy(dist)
    mixed_8132["releases"]["81.32.1.1"]["imageSHA256"] = releases["81.31.1.1"]["imageSHA256"]
    rejected(lambda: kit.reviewed_guests(mixed_8132))
    require(kit.resolve_release(releases, "81.33") == kit.resolve_release(releases, "81.33.1.1") == "81.33.1.1",
            "81.33 must resolve only its exact reviewed original release.")
    rejected(lambda: kit.resolve_release(releases, "81.33.1.2"))
    missing_8133 = deepcopy(dist)
    del missing_8133["releases"]["81.33.1.1"]
    missing_8133["guest"] = "81.32"
    rejected(lambda: kit.reviewed_guests(missing_8133))
    mixed_8133 = deepcopy(dist)
    mixed_8133["releases"]["81.33.1.1"]["imageSHA256"] = releases["81.32.1.1"]["imageSHA256"]
    rejected(lambda: kit.reviewed_guests(mixed_8133))
    require(kit.resolve_release(releases, "81.34") == kit.resolve_release(releases, "81.34.1.1") == "81.34.1.1",
            "81.34 must resolve only its exact reviewed original release.")
    rejected(lambda: kit.resolve_release(releases, "81.34.1.2"))
    missing_8134 = deepcopy(dist)
    del missing_8134["releases"]["81.34.1.1"]
    missing_8134["guest"] = "81.33"
    rejected(lambda: kit.reviewed_guests(missing_8134))
    mixed_8134 = deepcopy(dist)
    mixed_8134["releases"]["81.34.1.1"]["imageSHA256"] = releases["81.33.1.1"]["imageSHA256"]
    rejected(lambda: kit.reviewed_guests(mixed_8134))
    require(kit.resolve_release(releases, "81.35") == kit.resolve_release(releases, "81.35.1.1") == "81.35.1.1",
            "81.35 must resolve only its exact reviewed original release.")
    rejected(lambda: kit.resolve_release(releases, "81.35.1.2"))
    missing_8135 = deepcopy(dist)
    del missing_8135["releases"]["81.35.1.1"]
    missing_8135["guest"] = "81.34"
    rejected(lambda: kit.reviewed_guests(missing_8135))
    mixed_8135 = deepcopy(dist)
    mixed_8135["releases"]["81.35.1.1"]["imageSHA256"] = releases["81.34.1.1"]["imageSHA256"]
    rejected(lambda: kit.reviewed_guests(mixed_8135))
    require(kit.resolve_release(releases, "81.36") == kit.resolve_release(releases, "81.36.1.1") == "81.36.1.1",
            "81.36 must resolve only its exact reviewed original release.")
    rejected(lambda: kit.resolve_release(releases, "81.36.1.2"))
    missing_8136 = deepcopy(dist)
    del missing_8136["releases"]["81.36.1.1"]
    missing_8136["guest"] = "81.35"
    rejected(lambda: kit.reviewed_guests(missing_8136))
    mixed_8136 = deepcopy(dist)
    mixed_8136["releases"]["81.36.1.1"]["imageSHA256"] = releases["81.35.1.1"]["imageSHA256"]
    rejected(lambda: kit.reviewed_guests(mixed_8136))
    require(kit.resolve_release(releases, "81.37") == kit.resolve_release(releases, "81.37.1.1") == "81.37.1.1",
            "81.37 must resolve only its exact reviewed original release.")
    rejected(lambda: kit.resolve_release(releases, "81.37.1.2"))
    missing_8137 = deepcopy(dist)
    del missing_8137["releases"]["81.37.1.1"]
    missing_8137["guest"] = "81.36"
    rejected(lambda: kit.reviewed_guests(missing_8137))
    mixed_8137 = deepcopy(dist)
    mixed_8137["releases"]["81.37.1.1"]["imageSHA256"] = releases["81.36.1.1"]["imageSHA256"]
    rejected(lambda: kit.reviewed_guests(mixed_8137))
    require(kit.resolve_release(releases, "81.38") == kit.resolve_release(releases, "81.38.1.1") == "81.38.1.1",
            "81.38 must resolve only its exact reviewed original release.")
    rejected(lambda: kit.resolve_release(releases, "81.38.1.2"))
    missing_8138 = deepcopy(dist)
    del missing_8138["releases"]["81.38.1.1"]
    missing_8138["guest"] = "81.37"
    rejected(lambda: kit.reviewed_guests(missing_8138))
    mixed_8138 = deepcopy(dist)
    mixed_8138["releases"]["81.38.1.1"]["imageSHA256"] = releases["81.37.1.1"]["imageSHA256"]
    rejected(lambda: kit.reviewed_guests(mixed_8138))
    require(kit.resolve_release(releases, "81.39") == kit.resolve_release(releases, "81.39.1.1") == "81.39.1.1",
            "81.39 must resolve only its exact reviewed original release.")
    rejected(lambda: kit.resolve_release(releases, "81.39.1.2"))
    missing_8139 = deepcopy(dist)
    del missing_8139["releases"]["81.39.1.1"]
    missing_8139["guest"] = "81.38"
    rejected(lambda: kit.reviewed_guests(missing_8139))
    mixed_8139 = deepcopy(dist)
    mixed_8139["releases"]["81.39.1.1"]["imageSHA256"] = releases["81.38.1.1"]["imageSHA256"]
    rejected(lambda: kit.reviewed_guests(mixed_8139))
    require(kit.resolve_release(releases, "81.40") == kit.resolve_release(releases, "81.40.1.1") == "81.40.1.1",
            "81.40 must resolve only its exact reviewed original release.")
    rejected(lambda: kit.resolve_release(releases, "81.40.1.2"))
    missing_8140 = deepcopy(dist)
    del missing_8140["releases"]["81.40.1.1"]
    missing_8140["guest"] = "81.39"
    rejected(lambda: kit.reviewed_guests(missing_8140))
    mixed_8140 = deepcopy(dist)
    mixed_8140["releases"]["81.40.1.1"]["imageSHA256"] = releases["81.39.1.1"]["imageSHA256"]
    rejected(lambda: kit.reviewed_guests(mixed_8140))
    missing_newest = deepcopy(dist)
    del missing_newest["releases"]["81.23.1.1"]
    missing_newest["guest"] = "81.21"
    rejected(lambda: kit.reviewed_guests(missing_newest))
    mixed_newest = deepcopy(dist)
    mixed_newest["releases"]["81.23.1.1"]["imageSHA256"] = releases["81.21.1.1"]["imageSHA256"]
    rejected(lambda: kit.reviewed_guests(mixed_newest))
    absent = deepcopy(dist)
    del absent["releases"]["81.21.1.1"]
    absent["guest"] = "81.20"
    rejected(lambda: kit.reviewed_guests(absent))
    mixed = deepcopy(dist)
    mixed["releases"]["81.21.1.1"]["imageSHA256"] = releases["81.20.1.1"]["imageSHA256"]
    rejected(lambda: kit.reviewed_guests(mixed))
    rejected(lambda: kit.resolve_release(releases, "81.20.1.2"))
    wrong = deepcopy(dist)
    del wrong["releases"]["81.20.1.1"]
    wrong["guest"] = "81.19"
    rejected(lambda: kit.reviewed_guests(wrong))
    wrong = deepcopy(dist)
    wrong["releases"]["81.20.1.1"]["imageSHA256"] = releases["81.19.1.1"]["imageSHA256"]
    rejected(lambda: kit.reviewed_guests(wrong))
    for key in ("imageSHA256", "applicationDebSHA256", "sourceBuildRecordSHA256"):
        wrong = deepcopy(dist)
        wrong["releases"]["81.19.1.3"][key] = releases["81.19.1.1"]["templateSHA256"]
        rejected(lambda: kit.reviewed_guests(wrong))
    for key in ("archiveSHA256", "toolReleaseSHA256"):
        wrong = deepcopy(dist)
        wrong["releases"]["81.19.1.3"][key] = releases["81.19.1.1"][key]
        rejected(lambda: kit.reviewed_guests(wrong))
    for name, value in (("profileSchema", 2), ("imageSHA256", "untrusted"), ("guestArchitecture", "x64"),
                        ("templateSHA256", releases["81.19.1.1"]["imageSHA256"]), ("bytes", -1)):
        wrong = deepcopy(dist)
        wrong["releases"]["81.19.1.1"][name] = value
        rejected(lambda: kit.reviewed_guests(wrong))
    wrong = deepcopy(dist)
    wrong["guest"] = "unreviewed"
    rejected(lambda: kit.reviewed_guests(wrong))
    require(set(kit.PROGRAM) == {p.name for p in source.glob("*.cs")} | {"YNXBrowser.VM.csproj", "vm.manifest"},
            "The publication list must contain the entire reviewed VM program.")
    require(kit.VERSION in (source / "YNXBrowser.VM.csproj").read_text(encoding="utf-8"),
            "VM package and application versions differ.")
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
