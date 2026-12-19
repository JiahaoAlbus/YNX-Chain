"""Build the Debian arm64 guest package without importing user configuration."""
from pathlib import Path
import argparse, hashlib, json, os, re, shutil, subprocess, tempfile

ROOT = Path(__file__).resolve().parents[1]
FILES = (
    "guest/broker.py", "guest/proxy.py", "guest/route.py", "guest/install-console.sh",
    "guest/provision-users.sh", "guest/desktop/kiosk.sh", "guest/desktop/sway.conf", "guest/desktop/seat.py",
    "guest/units/seat-autologin.conf", "tor_session.py", "ui/browser.py",
    "search/engines.py", "search/portable-doc-search.js", "search/python-docs.json",
)
UNITS = ("ynx-open@.service", "ynx-open@.socket", "ynx-net@.service", "ynx-net@.socket")
LYREBIRD = {
    "lyrebird": "7c6025f929cb747f73e561df20565b4699ac437ff5e7af0818836df3ae725936",
    "public-bridges.json": "2f7cf039710e96b70ea7d45473b905f9a6ce9a8b65e9f03e2507135ae8c75407",
    "THIRD_PARTY_NOTICES.txt": "171f2d94a942c7b6867b1c708ab412707893f6481591d62bd49c92e1b0a60648",
    "LICENSE": "1432c2716861464ed3b15265834e24f571ada9d512c3c5e716fd70fd6ffb985a",
    "LICENSE-GPL3.txt": "3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986",
}


def digest(file):
    with file.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def copy(src, dst, permissions=0o644):
    if src.is_symlink() or not src.is_file():
        raise ValueError("missing regular input: " + str(src))
    dst.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
    if dst.exists():
        raise FileExistsError(dst)
    shutil.copyfile(src, dst)
    dst.chmod(permissions)
    if digest(dst) != digest(src):
        raise RuntimeError("input changed")


def execute():
    parser = argparse.ArgumentParser()
    parser.add_argument("--version", required=True)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--nym-work", type=Path)
    parser.add_argument("--ui-development", action="store_true",
                        help="only run the UI and network boundary before native clients are built")
    parser.add_argument("--with-bridges", action="store_true")
    parser.add_argument("--https-bridge", type=Path, metavar="REVIEWED_PT_DIR")
    args = parser.parse_args()
    if not re.fullmatch(r"0\.4\.3\+linux[1-9][0-9]*[.][0-9]+", args.version):
        parser.error("an explicit Linux build number is required")
    if args.ui_development == bool(args.nym_work):
        parser.error("select the verified client build or the UI-only development package")
    if subprocess.check_output(["dpkg", "--print-architecture"]).strip() != b"arm64":
        raise SystemExit("Linux arm64 guest required")
    os.umask(0o022)
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    deb = output / ("ynx-browser-guest_" + args.version + "_arm64.deb")
    if deb.exists():
        raise FileExistsError(deb)
    with tempfile.TemporaryDirectory(prefix="ynx-guest-package-") as tmp:
        stage = Path(tmp) / "root"
        base = stage / "usr/lib/ynx-browser"
        for name in FILES:
            copy(ROOT / name, base / name, 0o755 if name.endswith(".sh") else 0o644)
        for name in UNITS:
            copy(ROOT / "guest/units" / name, stage / "usr/lib/systemd/system" / name)
        copy(ROOT / "guest/units/ynx-seat.conf", stage / "usr/lib/tmpfiles.d/ynx-seat.conf")
        deps = ["systemd (>= 257)", "python3 (>= 3.13)", "python3-gi", "python3-gi-cairo",
                "gir1.2-webkit2-4.1", "gir1.2-javascriptcoregtk-4.1", "gir1.2-gtk-3.0",
                "dbus-daemon", "libpam-systemd", "sway", "swaybg", "fonts-noto-cjk", "ca-certificates",
                "fonts-noto-color-emoji", "libgl1-mesa-dri", "polkitd", "tor", "tor-geoipdb",
                "fcitx5", "fcitx5-chinese-addons", "fcitx5-frontend-gtk3"]
        if args.with_bridges:
            deps.append("obfs4proxy")
        manifest = {"version": args.version, "platform": "Debian 13 arm64",
                    "tor": digest(Path("/usr/bin/tor")), "nym": None, "macOSApproval": False}
        if args.with_bridges:
            manifest["obfs4proxy"] = digest(Path("/usr/bin/obfs4proxy"))
        if args.https_bridge:
            for name, wanted in LYREBIRD.items():
                src = args.https_bridge / name
                dst = base / ("lyrebird" if name == "lyrebird" else
                              "tor-https-bridges.json" if name == "public-bridges.json" else
                              "licenses/lyrebird/" + name)
                copy(src, dst, 0o755 if name == "lyrebird" else 0o644)
                if digest(dst) != wanted:
                    raise ValueError("transport supply mismatch: " + name)
            manifest["torTransport"] = {"version": "0.9.0-ynx-362a60bb4e3f",
                                        "method": "meek_lite", "files": LYREBIRD}
        if args.nym_work:
            # A source kit or a macOS receipt cannot substitute for a native ELF.
            receipt = json.loads((args.nym_work / "BUILD-RESULT.json").read_bytes())
            artifact = receipt["artifact"]
            binary = args.nym_work / "target/aarch64-unknown-linux-gnu/release/nym-socks5-client"
            if (receipt["schema"] != "P05_NYM_BFCF_LINUX_BUILD_RESULT_1" or
                    receipt["target"] != "aarch64-unknown-linux-gnu" or receipt["sourceUnchanged"] is not True or
                    receipt["step"]["originalWait"] != 0 or not receipt["step"]["reaped"]
                    or receipt["step"]["remainingProcessGroup"] or receipt["step"]["firstFailure"]
                    or artifact["format"] != "ELF64-aarch64" or artifact["clientVersion"] != "1.1.88" or
                    artifact["sourceTreeSHA256"] != "a48996f92bf421b14a7f5cbab12fbd37b9bc301f8365e02063b9aaed210f3e66"
                    or digest(binary) != artifact["sha256"]):
                raise ValueError("unverified Linux client")
            manifest["nym"] = {k: v for k, v in artifact.items() if k != "path"}
            copy(binary, base / "nym-socks5-client", 0o755)
            copy(ROOT / "nym_session.py", base / "nym_session.py")
            source = ROOT / "nym-runtime-template.json"
            config = json.loads(source.read_bytes())
            config["runtimeSHA256"] = artifact["sha256"]
            (base / "nym-runtime.json").write_text(json.dumps(config, indent=2, sort_keys=True) + "\n")
        (base / "build.json").write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n")
        files = sorted(f for f in base.rglob("*") if f.is_file())
        (base / "MANIFEST.sha256").write_text("".join(
            digest(f) + "  " + str(f.relative_to(base)) + "\n" for f in files))
        meta = stage / "DEBIAN"
        meta.mkdir()
        caption = "Linux integration preview" if args.nym_work else "incomplete internal UI build"
        (meta / "control").write_text(
            "Package: ynx-browser-guest\nVersion: " + args.version + "\n"
            "Architecture: arm64\nMaintainer: YNX Browser\nPriority: optional\nSection: web\n"
            "Depends: " + ", ".join(deps) + "\nDescription: YNX Browser dedicated VM - " + caption + "\n")
        subprocess.run(["dpkg-deb", "--root-owner-group", "-Zzstd", "-z5",
                        "--build", str(stage), str(deb)], check=True)
        print(json.dumps({"file": str(deb), "sha256": digest(deb), **manifest}))


if __name__ == "__main__":
    execute()
