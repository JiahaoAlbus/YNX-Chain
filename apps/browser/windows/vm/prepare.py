"""Offline Windows VM kit. Never installs, invokes or downloads QEMU.

"verify" checks previously obtained public archives. "aavmf" only materializes
the two standard Arm firmware files from the pinned Debian package. "package"
uses the existing QA6 verified, pinned local .NET feed and no other source.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import re
from pathlib import Path
import shutil
import stat
import struct
import subprocess
import sys
import tarfile
from xml.sax.saxutils import quoteattr
import zipfile
from xml.etree import ElementTree

HERE = Path(__file__).resolve().parent
SUPPLY_SHA = "bfba5033defed83e23d984cc7b9deff1469dc270bacde3441a8b84cc3e8a4728"
NUGET_SHA = "b7cffc8d4d34db26dd1e3c81bf8ed211122df892b26542306e8506b9ea66df89"
SDK = "8.0.428"
VERSION = "0.4.3-windows-vm-qa31"
MACHINE = {"win-x64": 0x8664, "win-arm64": 0xAA64}
SUPPORTED_GUESTS = {"81.19.1.1": "81.19", "81.19.1.3": "81.19",
                    "81.20.1.1": "81.20", "81.21.1.1": "81.21", "81.23.1.1": "81.23", "81.24.1.1": "81.24",
                    "81.25.1.1": "81.25", "81.27.1.1": "81.27", "81.28.1.1": "81.28", "81.29.1.1": "81.29",
                    "81.30.1.1": "81.30", "81.31.1.1": "81.31", "81.32.1.1": "81.32",
                    "81.33.1.1": "81.33", "81.34.1.1": "81.34", "81.35.1.1": "81.35", "81.36.1.1": "81.36", "81.37.1.1": "81.37", "81.38.1.1": "81.38", "81.39.1.1": "81.39", "81.40.1.1": "81.40"}
PROGRAM = ("YNXBrowser.VM.csproj", "vm.manifest", "GuestProcess.cs", "HeadlessProbe.cs", "HostPulse.cs",
           "DiskNames.cs", "DesktopProbe.cs", "OfflineMedia.cs", "Setup.cs", "GuestRelease.cs",
           "Models.cs", "Program.cs", "SetupFlow.cs", "NativeSetupDialogs.cs", "Qemu.cs", "QemuSupply.cs", "RuntimeInputs.cs", "Storage.cs")
EXTRAS = ("README.md", "SUPPLY.md", "supply.json")
FLASH = 64 << 20


def require(ok, message):
    if not ok:
        raise ValueError(message)


def plain(path, directory=False):
    require(path.is_absolute() and ".." not in path.parts, "Supply absolute local paths.")
    if os.name == "nt":
        require(len(path.drive) == 2 and path.drive[1] == ":" and
                not any(":" in part for part in path.parts[1:]), "No shares or alternate streams.")
        import ctypes
        require(ctypes.windll.kernel32.GetDriveTypeW(str(path.anchor)) == 3, "Use local fixed storage.")
    for item in [*reversed(path.parents), path]:
        meta = item.lstat()
        require(not stat.S_ISLNK(meta.st_mode) and
                not (getattr(meta, "st_file_attributes", 0) & 0x1400), "Links and offline files are unsupported.")
        if item != path or directory:
            require(stat.S_ISDIR(meta.st_mode), "Expected local directory.")
        else:
            require(stat.S_ISREG(meta.st_mode) and meta.st_nlink == 1, "Expected a regular input file.")
    return path


def fresh(path):
    plain(path.parent, True)
    require(path.name not in ("", ".", "..") and not any(c in path.name for c in ':*"<>?|'),
            "Invalid output name.")
    path.mkdir(mode=0o700)
    return plain(path, True)


def sha(path, algorithm="sha256"):
    digest = hashlib.new(algorithm)
    with plain(path).open("rb") as src:
        for chunk in iter(lambda: src.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def write(path, value):
    with path.open("x", encoding="utf-8", newline="\n") as out:
        print(json.dumps(value, indent=2, sort_keys=True), file=out)


def manifest(path, pin):
    # Git on Windows can check text files out with CRLF.
    raw = plain(path).read_bytes().replace(b"\r\n", b"\n")
    require(hashlib.sha256(raw).hexdigest() == pin, "Unexpected package manifest. Review the source update.")
    return json.loads(raw)


def reviewed_guests(supply):
    """Validate the pinned, compiled catalog. No caller-provided catalog is loaded."""
    releases = supply["releases"]
    supported = SUPPORTED_GUESTS
    require(supply["schema"] == "ynx-windows-vm-public-inputs-v3" and
            releases.keys() == supported.keys() and
            supply["guest"] == releases[max(releases)]["guestVersion"], "Expected exact reviewed guest set including 81.40.1.1. No disk was installed.")
    require(releases["81.19.1.1"]["archiveSHA256"] ==
            "e5c675caa032d602ab5c30058dccd22a0fbc7f71954fbb1b53d46284cbf07f73",
            "Existing 81.19 archive identity changed.")
    guest_identities = {}
    for release, item in releases.items():
        guest = supported[release]
        if release == "81.40.1.1":
            require(item.get("debianInstaller") == {"name": "ynx-browser-vm-qa_81.40.1.1-1_all.deb", "bytes": 794368192, "sha256": "dd4c72e4e1e2a9a150f1c16556a3dd79d54dac3f9a654efe7f61eea768021294", "dataTarOffset": 10432},
                    "Unknown or incomplete Debian installer.")
        elif release == "81.39.1.1":
            require(item.get("debianInstaller") == {"name": "ynx-browser-vm-qa_81.39.1.1-1_all.deb", "bytes": 796928192, "sha256": "5455249eb5eff5c6d3707357bd8e8d9649aac53152f6dfc1598beb7df1e59932", "dataTarOffset": 10432},
                    "Unknown or incomplete Debian installer.")
        elif release == "81.38.1.1":
            require(item.get("debianInstaller") == {"name": "ynx-browser-vm-qa_81.38.1.1-1_all.deb", "bytes": 794634432, "sha256": "1a155726a53c7ee29dcc50226c9a8f010c2033550b1c20d93c82889a7af46ba5", "dataTarOffset": 10432},
                    "Unknown or incomplete Debian installer.")
        elif release == "81.37.1.1":
            require(item.get("debianInstaller") == {"name": "ynx-browser-vm-qa_81.37.1.1-1_all.deb", "bytes": 795279552, "sha256": "1fa793537b3d58535c02d255afc6ce46f0b10b26ceb81b9ed1c9986dfd46cc84", "dataTarOffset": 10432},
                    "Unknown or incomplete Debian installer.")
        elif release == "81.36.1.1":
            require(item.get("debianInstaller") == {"name": "ynx-browser-vm-qa_81.36.1.1-1_all.deb", "bytes": 795146432, "sha256": "af919563a361386e48810291bbdfa3828f28cdc79849f22d0750f8a1e04955c8", "dataTarOffset": 10432},
                    "Unknown or incomplete Debian installer.")
        elif release == "81.35.1.1":
            require(item.get("debianInstaller") == {"name": "ynx-browser-vm-qa_81.35.1.1-1_all.deb", "bytes": 795545792, "sha256": "6776bcd552feb9d6f4eb97e8389345d210cdf8784e8b144a2faf2e5598e9f8ab", "dataTarOffset": 10432},
                    "Unknown or incomplete Debian installer.")
        elif release == "81.34.1.1":
            require(item.get("debianInstaller") == {"name": "ynx-browser-vm-qa_81.34.1.1-1_all.deb", "bytes": 794890432, "sha256": "46b0b2a327611262cf2437b3460abc359e71e7de7ab33604e815b5a083e1df99", "dataTarOffset": 10432},
                    "Unknown or incomplete Debian installer.")
        elif release == "81.33.1.1":
            require(item.get("debianInstaller") == {
                "name": "ynx-browser-vm-qa_81.33.1.1-1_all.deb",
                "bytes": 795146432,
                "sha256": "1bb482985d50f156aa028b2a0d67374f1a68542344967dd86d8c2b4e16405755",
                "dataTarOffset": 10432,
            }, "Unknown or incomplete Debian installer.")
        else:
            require("debianInstaller" not in item, "Debian installer not reviewed for this release.")
        if "debianInstaller" in item:
            installer = item["debianInstaller"]
            require(type(installer["bytes"]) is int and type(installer["dataTarOffset"]) is int,
                    "Invalid Debian size or offset type.")
        require(item["version"] == release and item["guestVersion"] == guest and
                item["archive"] == "YNX-Browser-Linux-Offline-" + item["version"] + ".tar" and
                item["guestArchitecture"] == "aarch64" and item["profileSchema"] == 1 and
                item["templateSHA256"] == "8fef20aeef87467e67b710fcbc3476300db4dbca6a7f742962e46b78497b1c9b" and
                item["templateBytes"] == 4653056, "Guest would change the existing profile contract.")
        for key in ("applicationDebSHA256", "imageSHA256", "templateSHA256", "offlineManifestSHA256",
                    "sourceBuildRecordSHA256", "toolReleaseSHA256", "archiveSHA256"):
            require(re.fullmatch(r"[0-9a-f]{64}", item[key]) and len(set(item[key])) > 1, "Incomplete guest pin.")
        require(104 <= item["imageBytes"] < item["bytes"] <= (16 << 30) and item["bytes"] % 512 == 0 and
                0 < item["releaseBytes"] <= (1 << 20) and 0 < item["offlineManifestBytes"] <= (1 << 20) and
                item["imageBytes"] + item["templateBytes"] + item["releaseBytes"] + item["offlineManifestBytes"] <
                item["bytes"], "Unexpected offline media geometry.")
        identity = tuple(item[k] for k in ("imageSHA256", "imageBytes", "applicationDebSHA256", "sourceBuildRecordSHA256"))
        require(guest_identities.setdefault(guest, identity) == identity, "Inconsistent guest identity.")
    # Two packaging revisions of one guest may share its system disk, app and build record.
    # A different sealed guest must have a distinct identity for each of those components.
    for key in ("imageSHA256", "applicationDebSHA256", "sourceBuildRecordSHA256"):
        require(len({media[key] for media in releases.values()}) == len(guest_identities),
                "Inconsistent sealed guest identity.")
    for key in ("archiveSHA256", "toolReleaseSHA256", "offlineManifestSHA256"):
        require(len({media[key] for media in releases.values()}) == len(releases), "Ambiguous guest identity.")
    return releases


def resolve_release(releases, requested):
    """A short guest version only identifies its media when unambiguous."""
    choices = [key for key, item in releases.items() if requested in (None, key, item["guestVersion"])]
    require(len(choices) == 1, "Choose one reviewed full release number.")
    return choices[0]


def archives(provider, rid, folder):
    data = manifest(HERE / "supply.json", SUPPLY_SHA)
    require(data["schema"] == "ynx-windows-vm-public-inputs-v3", "Invalid archive list.")
    origin = data[provider]
    selected = [origin["package"]] if provider == "debian" else origin["packages"][rid]
    hashes = {}
    plain(folder, True)
    for package in selected:
        name = package["name"]
        require(name == Path(name).name and name not in hashes, "Invalid archive input.")
        actual = {}
        for algorithm in ("sha256", "sha512"):
            if algorithm in package:
                actual[algorithm] = sha(folder / name, algorithm)
                require(actual[algorithm] == package[algorithm], "Archive digest mismatch for " + name)
        hashes[name] = actual
    return dict(provider=provider, rid=rid, version=origin["version"], archives=hashes,
                signatureChecked=False, runtimeVerified=False, installed=False)


def deb_data(raw):
    require(raw.startswith(b"!<arch>\n"), "Not a Debian archive.")
    stream = io.BytesIO(raw[8:])
    while header := stream.read(60):
        require(len(header) == 60 and header.endswith(b"\x60\n"), "Invalid ar header.")
        size = int(header[48:58].decode("ascii").strip())
        require(0 <= size <= len(raw), "Invalid ar size.")
        name = header[:16].decode("ascii").strip().rstrip("/")
        data = stream.read(size)
        require(len(data) == size, "Incomplete ar member.")
        if size % 2:
            stream.read(1)
        if name in ("data.tar.xz", "data.tar.gz", "data.tar"):
            return io.BytesIO(data)
    raise ValueError("Unsupported Debian compression.")


def firmware(folder, dest):
    receipt = archives("debian", "all", folder)
    name = next(iter(receipt["archives"]))
    src = plain(folder / name)
    require(src.stat().st_size <= 128 << 20, "Oversize firmware package.")
    raw = src.read_bytes()
    require(hashlib.sha256(raw).hexdigest() == receipt["archives"][name]["sha256"],
            "The package changed before reading.")
    fresh(dest)
    with tarfile.open(fileobj=deb_data(raw), mode="r:*") as archive:
        prefix = "usr/share/AAVMF/"
        files = {entry.name.removeprefix("./"): entry for entry in archive.getmembers()}
        for base in ("AAVMF_CODE.fd", "AAVMF_VARS.fd"):
            entry = files[prefix + base]
            if entry.issym() or entry.islnk():
                # Follow only a same-directory alias selected by the signed
                # package. No arbitrary archive paths reach the filesystem.
                alias = entry.linkname.removeprefix("./").removeprefix(prefix)
                require(base == "AAVMF_CODE.fd" and alias == "AAVMF_CODE.secboot.fd",
                        "Unsupported standard firmware alias.")
                entry = files[prefix + alias]
            require(entry.isfile() and entry.size == FLASH, "Expected a standard 64 MiB raw flash image.")
            stream = archive.extractfile(entry)
            require(stream is not None, "Missing firmware file.")
            with stream, (dest / base).open("xb") as sink:
                shutil.copyfileobj(stream, sink)
            require((dest / base).stat().st_size == FLASH, "Incomplete firmware copy.")
    receipt["firmware"] = {name: sha(dest / name) for name in ("AAVMF_CODE.fd", "AAVMF_VARS.fd")}
    write(dest / "firmware.json", receipt)


def pe_arch(path):
    with plain(path).open("rb") as data:
        require(data.read(2) == b"MZ", "Missing Windows image header.")
        data.seek(60)
        offset, = struct.unpack("<I", data.read(4))
        require(64 <= offset <= (1 << 20), "Unexpected Windows image offset.")
        data.seek(offset)
        require(data.read(4) == b"PE\0\0", "Invalid Windows image header.")
        return struct.unpack("<H", data.read(2))[0]


def runtime_files(pack, rid):
    expected = {}
    notices = {}
    with zipfile.ZipFile(plain(pack)) as package:
        for item in ElementTree.fromstring(package.read("data/RuntimeList.xml")):
            path = item.attrib["Path"]
            name = Path(path).name
            require(path.startswith("runtimes/" + rid + "/") and name not in expected and
                    (name.endswith(".dll") or name == "createdump.exe"), "Unexpected runtime asset.")
            expected[name] = hashlib.sha256(package.read(path)).hexdigest()
        for name in ("LICENSE.TXT", "THIRD-PARTY-NOTICES.TXT"):
            notices[name] = package.read(name)
    return expected, notices


def bundle(published, dest, rid, runtime):
    expected, notices = runtime_files(runtime, rid)
    for name, raw in notices.items():
        with (published / name).open("xb") as stream:
            stream.write(raw)
    local = {"YNXBrowser.VM" + suffix for suffix in (".exe", ".dll", ".deps.json", ".runtimeconfig.json")}
    local.update(EXTRAS)
    local.update(notices)
    files = {}
    # The source is a new, private dotnet publish directory, never the
    # browser profile, QEMU directory, user Downloads or a supplied archive.
    for path in sorted(published.rglob("*")):
        if path.is_dir():
            plain(path, True)
            continue
        name = path.relative_to(published).as_posix()
        files[name] = sha(path)
        require(name in local or files[name] == expected.get(name), "Unrecognized or changed runtime payload.")
    require(set(files) == set(expected) | local, "Unexpected .NET publication file set.")
    require(b"asInvoker" in (published / "YNXBrowser.VM.exe").read_bytes(), "Missing current-user manifest.")
    require(VERSION.encode() in (published / "YNXBrowser.VM.dll").read_bytes(), "Wrong QA launcher version.")
    deps = json.loads((published / "YNXBrowser.VM.deps.json").read_bytes())
    require(deps["runtimeTarget"]["name"].endswith("/" + rid), "Wrong runtime identifier.")
    require(pe_arch(published / "YNXBrowser.VM.exe") == MACHINE[rid], "Wrong launcher architecture.")
    require(pe_arch(published / "coreclr.dll") == MACHINE[rid], "Wrong runtime architecture.")
    config = json.loads((published / "YNXBrowser.VM.runtimeconfig.json").read_bytes())
    require(config["runtimeOptions"]["includedFrameworks"] == [
        {"name": "Microsoft.NETCore.App", "version": "8.0.34"}], "Unexpected .NET runtime.")
    require({"YNXBrowser.VM.dll", "coreclr.dll", "hostfxr.dll", "hostpolicy.dll", *EXTRAS} <= files.keys(),
            "Missing launcher components.")
    target = dest / f"YNX-Browser-VM-{VERSION}-{rid}.zip"
    with zipfile.ZipFile(target, "x", compression=zipfile.ZIP_DEFLATED, compresslevel=1) as z:
        for name in files:
            z.write(published / name, name)
    with zipfile.ZipFile(target) as z:
        require(z.namelist() == list(files), "Archive entry list mismatch.")
        for name, expected in files.items():
            require(hashlib.sha256(z.read(name)).hexdigest() == expected, "Archive readback failed.")
    return dict(launcher=VERSION, rid=rid, filename=target.name, sha256=sha(target), files=files,
                sealedGuestIncluded=False, qemuIncluded=False, signedByPublisher=False,
                windowsGuestBootVerified=False, privacyRoutesVerified=False)


def package(feed, rid, output):
    supply = manifest(HERE / "supply.json", SUPPLY_SHA)
    releases = reviewed_guests(supply)
    pins = manifest(HERE.parent / "installer/nuget-versions.json", NUGET_SHA)
    plain(feed, True)
    source = fresh(output)
    dest, src, packages = (fresh(source / sub) for sub in ("kit", "src", "feed"))
    hashes = {}
    # The Windows SDK restores this pack for a RID-specific self-contained
    # build even when the launcher uses no desktop framework assemblies.
    # Reuse the signed, pinned QA6 feed. The published file list is unchanged.
    for key in ("Microsoft.NETCore.App.Host.", "Microsoft.NETCore.App.Runtime.",
                "Microsoft.AspNetCore.App.Runtime.", "Microsoft.WindowsDesktop.App.Runtime."):
        package_id = key + rid
        pin = pins[package_id]
        require(pin["version"] == "8.0.34", "Unexpected .NET version.")
        name = f"{package_id}.{pin['version']}.nupkg"
        shutil.copyfile(plain(feed / name), packages / name)
        hashes[name] = sha(packages / name, "sha512")
        require(hashes[name] == pin["sha512"], "QA6 local feed hash mismatch.")
    write(source / "global.json", {"sdk": {"version": SDK, "rollForward": "disable"}})
    env = dict(os.environ, DOTNET_NOLOGO="1", DOTNET_CLI_TELEMETRY_OPTOUT="1", DOTNET_SKIP_FIRST_TIME_EXPERIENCE="1",
               DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE="1",
               DOTNET_GENERATE_ASPNET_CERTIFICATE="false", DOTNET_CLI_HOME=str(source / "home"),
               NUGET_PACKAGES=str(source / "nuget"), DOTNET_PROCESSOR_COUNT="2")
    config = source / "NuGet.Config"
    config.write_text("<configuration><packageSources><clear/><add key=" +
                      '"QA6" value=' + quoteattr(str(packages)) + "/></packageSources></configuration>", encoding="utf-8")
    require(subprocess.check_output(["dotnet", "--version"], env=env, cwd=source, text=True).strip() == SDK,
            "Expected the QA6 pinned .NET SDK.")
    # The original QA6 feed has already passed the normal NuGet signature
    # validation. Verify the staged copies using normal platform trust.
    subprocess.run(["dotnet", "nuget", "verify", "--all", *map(str, sorted(packages.glob("*.nupkg")))],
                   env=env, cwd=source, check=True)
    for name in (*PROGRAM, "supply.json"):
        shutil.copyfile(plain(HERE / name), src / name)
    manifest(src / "supply.json", SUPPLY_SHA)
    project = str(src / "YNXBrowser.VM.csproj")
    pub = source / "published"
    flags = ["-p:RuntimeIdentifier=" + rid, "-p:SelfContained=true", "-p:UseSharedCompilation=false",
             "-p:ContinuousIntegrationBuild=true", "-p:DebugType=None", "-p:DebugSymbols=false",
             "-p:NuGetAudit=false", "-nr:false", "-m:1", "--disable-build-servers"]
    for args in (["restore", project, "--configfile", str(config)],
                 ["publish", project, "-c", "Release", "--no-restore", "-o", str(pub)]):
        subprocess.run(["dotnet", *args, *flags], env=env, cwd=source, check=True)
    for name in EXTRAS:
        shutil.copyfile(plain((src if name == "supply.json" else HERE) / name), pub / name)
    receipt = bundle(pub, dest, rid, packages / f"Microsoft.NETCore.App.Runtime.{rid}.8.0.34.nupkg")
    receipt.update(guest=supply["guest"], requiredOfflineMedia=releases[max(releases)],
                   supportedGuestMedia=releases,
                   toolSource=supply["winget"]["packages"][rid][0],
                   hostStatus="experimental" if rid == "win-arm64" else "primary QA target",
                   sdk=SDK, nupkg=hashes, inputs={name: sha((src if name in PROGRAM else pub) / name)
                                              for name in (*PROGRAM, *EXTRAS)}, preparerSHA256=sha(HERE / "prepare.py"))
    write(dest / "PACKAGE.json", receipt)
    print("Launcher only", receipt["filename"], receipt["sha256"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    check = commands.add_parser("verify")
    check.add_argument("--provider", required=True, choices=("winget", "msys2"))
    check.add_argument("--rid", required=True, choices=MACHINE)
    check.add_argument("--input", required=True, type=Path)
    check.add_argument("--output", required=True, type=Path)
    efi = commands.add_parser("aavmf")
    efi.add_argument("--input", required=True, type=Path)
    efi.add_argument("--output", required=True, type=Path)
    build = commands.add_parser("package")
    build.add_argument("--feed", required=True, type=Path)
    build.add_argument("--rid", required=True, choices=MACHINE)
    build.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    if args.command == "verify":
        result = archives(args.provider, args.rid, args.input)
        write(fresh(args.output) / "archives.json", result)
        print("Archive digests matched. No installation or runtime validation performed.")
    elif args.command == "aavmf":
        firmware(args.input, args.output)
        print("Standard AAVMF pair materialized. No installation or runtime validation performed.")
    else:
        package(args.feed, args.rid, args.output)


if __name__ == "__main__":
    try:
        main()
    except (OSError, subprocess.CalledProcessError, KeyError, ValueError, tarfile.TarError, struct.error) as error:
        detail = str(error) if isinstance(error, ValueError) else type(error).__name__
        sys.exit("Preparation failed. " + detail)
