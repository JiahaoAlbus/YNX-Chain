"""Build the Debian arm64 guest package without importing user configuration."""
from pathlib import Path
import argparse, hashlib, json, os, re, shutil, subprocess, tempfile

ROOT = Path(__file__).resolve().parents[1]
NYM_BASE_RECEIPT = "5f8c250db82131833f04105d7c7215b6c61448183280e1fcbda10351ff5e3b8b"
NYM_OBSERVATION_INPUTS = "90a9986e936aa434036c2a2c3ff7d1c9fb0cdbcf6b70d3501ab3ba2db1df6011"
NYM_TEMPLATE_HASH = "2435403c25247ede61582e0ba5e52a4925fa273bcab183ff8f705cbf9a316e76"
FILES = (
    "guest/broker.py", "guest/proxy.py", "guest/route.py", "guest/install-console.sh",
    "guest/provision-users.sh", "guest/desktop/kiosk.sh", "guest/desktop/sway.conf", "guest/desktop/seat.py",
    "guest/units/seat-autologin.conf", "guest/host_link.py", "guest/chain.py", "tor_session.py", "ui/browser.py",
    "ui/reduced.py", "ui/browser.css", "ui/chrome-icons.json", "ui/LICENSE.lucide",
    "search/engines.py", "search/portable-doc-search.js", "search/python-docs.json",
)
UNITS = ("ynx-open@.service", "ynx-open@.socket", "ynx-net@.service", "ynx-net@.socket",
         "ynx-host-link.service")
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


def nym_input(root, expected):
    """Require the controller, firmware and actual native build to match."""
    receipt_path = root / "BUILD-RESULT.json"
    receipt = json.loads(receipt_path.read_bytes())
    binary = root / "nym-socks5-client"
    runtime = root / "nym-runtime.json"
    template = ROOT / "nym-runtime-template.json"
    if (any(p.is_symlink() for p in (receipt_path, binary, runtime, template))
            or not expected or not re.fullmatch("[0-9a-f]{64}", expected)
            or digest(receipt_path) != expected or digest(template) != NYM_TEMPLATE_HASH):
        raise ValueError("reviewed Nym input digests required")
    config = json.loads(template.read_bytes())
    def passed(step):
        return (type(step["originalWait"]) is int and step["originalWait"] == 0
                and step["reaped"] is True and step["firstFailure"] is None
                and not step["remainingProcessGroup"])
    steps = [receipt["step"], *receipt["localControls"], *receipt["identityChecks"]]
    artifact = receipt["artifact"]
    if (receipt["schema"] != "P05_NYM_LINUX_DIRECTORY_RECOVERY_BUILD_RESULT_1"
            or receipt["baseBuildResultSHA256"] != NYM_BASE_RECEIPT
            or receipt["successorManifestSHA256"] != NYM_OBSERVATION_INPUTS
            or receipt["sourceUnchanged"] is not True or receipt["originalArtifactUnchanged"] is not True
            or len(receipt["localControls"]) != 2 or len(receipt["identityChecks"]) != 2
            or not all(map(passed, steps)) or not artifact
            or any(receipt[k] != config[k] for k in ("sourceTreeSHA256", "sourceFiles", "cargoLockSHA256"))
            or any(artifact[k] != config[k] for k in ("sourceTreeSHA256", "clientVersion", "runtimeContract"))
            or binary.stat().st_size != artifact["bytes"] or digest(binary) != artifact["sha256"]
            or digest(runtime) != receipt["runtimeConfiguration"]["sha256"]):
        raise ValueError("unverified Nym build")
    with binary.open("rb") as f:
        header = f.read(64)
    if len(header) != 64 or header[:6] != b"\x7fELF\x02\x01" or header[18:20] != b"\xb7\x00":
        raise ValueError("expected a native aarch64 Linux Nym executable")
    config["runtimeSHA256"] = artifact["sha256"]
    if config != json.loads(runtime.read_bytes()):
        raise ValueError("Nym runtime/source mismatch")
    public = {k: artifact[k] for k in ("sha256", "bytes", "clientVersion", "sourceTreeSHA256", "runtimeContract")}
    public.update(receiptSHA256=expected, inputsSHA256=NYM_OBSERVATION_INPUTS, format="ELF64-aarch64")
    return binary, config, public


def execute():
    parser = argparse.ArgumentParser()
    parser.add_argument("--version", required=True)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--nym-work", type=Path)
    parser.add_argument("--nym-receipt-sha256")
    parser.add_argument("--nym-described-binary", action="store_true",
                        help="Use the official Described binary representation for standalone Nym only")
    parser.add_argument("--ui-development", action="store_true",
                        help="only run the UI and network boundary before native clients are built")
    parser.add_argument("--with-bridges", action="store_true")
    parser.add_argument("--https-bridge", type=Path, metavar="REVIEWED_PT_DIR")
    parser.add_argument("--experimental-chain", action="store_true",
                        help="include the isolated combined-mode trial with its separate Nym client")
    args = parser.parse_args()
    if args.nym_described_binary and not args.nym_work:
        parser.error("binary directory option requires a verified Nym client")
    if args.experimental_chain and (not args.nym_work or not args.https_bridge):
        parser.error("combined trial requires both verified transports")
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
        copy(ROOT / "guest/units/ynx-tor-public.conf", stage / "usr/lib/tmpfiles.d/ynx-tor-public.conf")
        copy(ROOT / "guest/units/ynx-net@tor.service.d/public-directory.conf",
             stage / "usr/lib/systemd/system/ynx-net@tor.service.d/public-directory.conf")
        deps = ["systemd (>= 257)", "python3 (>= 3.13)", "python3-gi", "python3-gi-cairo",
                "gir1.2-webkit2-4.1 (>= 2.40)", "gir1.2-javascriptcoregtk-4.1", "gir1.2-gtk-3.0",
                "dbus-daemon", "libpam-systemd", "sway", "swaybg", "fonts-noto-cjk", "ca-certificates",
                "fonts-noto-color-emoji", "libgl1-mesa-dri", "polkitd", "tor", "tor-geoipdb",
                "fcitx5", "fcitx5-chinese-addons", "fcitx5-frontend-gtk3"]
        if args.with_bridges:
            deps.append("obfs4proxy")
        manifest = {"version": args.version, "platform": "Debian 13 arm64",
                    "tor": digest(Path("/usr/bin/tor")), "nym": None, "macOSApproval": False}
        if args.experimental_chain:
            for name in ("ynx-uplink.socket", "ynx-uplink.service", "ynx-net@chain.service.d/route.conf"):
                copy(ROOT / "guest/units" / name, stage / "usr/lib/systemd/system" / name)
            copy(ROOT / "guest/uplink.py", base / "guest/uplink.py")
            (base / "experimental-chain").write_bytes(b"ynx-chain-trial-v1\n")
            manifest["experimentalChain"] = "nym-to-tor-bridge"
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
            binary, config, manifest["nym"] = nym_input(args.nym_work, args.nym_receipt_sha256)
            if args.nym_described_binary:
                (base / "nym-described-binary").write_bytes(b"bincode\n")
                manifest["standaloneNymDescribed"] = "bincode"
            copy(binary, base / "nym-socks5-client", 0o755)
            if digest(base / "nym-socks5-client") != config["runtimeSHA256"]:
                raise ValueError("Nym executable changed while packaging")
            copy(ROOT / "nym_session.py", base / "nym_session.py")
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
