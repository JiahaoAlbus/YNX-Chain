"""Build a fresh, network-disconnected VM on Apple Silicon, with no access keys."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import secrets
import shutil
import subprocess
import time

HERE = Path(__file__).resolve().parent
FIRMWARE = Path("/opt/homebrew/share/qemu")
BASE_SHA512 = "659b0c994ed75fc74aeeb1b199b25c584caac2128726546343165e9b5bf5598f838cd6ed72c0a8114498722b796bb5cb3b39fce2a7c435f7f431b3ba03b10a9d"
NETWORK = """version: 2
ethernets:
  enp0s4:
    dhcp4: false
    dhcp6: false
    accept-ra: true
    addresses:
      - 10.0.2.15/24
    routes:
      - to: 0.0.0.0/0
        via: 10.0.2.2
    nameservers:
      addresses: [10.0.2.3]
"""
INIT = """#cloud-config
disable_root: true
users: []
cloud_init_modules: [seed_random, bootcmd, write-files, growpart, resizefs, disk_setup, mounts, set_hostname, update_hostname, update_etc_hosts, ca-certs, rsyslog, users-groups]
bootcmd:
  - [systemctl, mask, --runtime, --now, serial-getty@ttyAMA0.service, getty@tty1.service]
  - [systemctl, mask, --now, ssh.service, ssh.socket]
runcmd:
  - |
    result=91
    if mkdir -p /mnt/ynx-seed && mount -o ro,nosuid,nodev,noexec /dev/vdb /mnt/ynx-seed; then
      /bin/bash /mnt/ynx-seed/provision.sh </dev/null >/run/ynx-provision.log 2>&1
      result=$?
      tail -n 64 /run/ynx-provision.log >/dev/ttyAMA0
    fi
    printf '\\nYNX-PROVISION-EXIT-%s\\n' "$result" >/dev/ttyAMA0
    sync
    systemctl --no-block poweroff
"""


def sha(item, method="sha256"):
    with item.open("rb") as f:
        return hashlib.file_digest(f, method).hexdigest()


def run(argv, **kw):
    return subprocess.run(argv, check=True, **kw)


def guest_devices():
    return ["-device", "virtio-rng-pci", "-device", "virtio-gpu-pci,xres=1440,yres=900",
            "-device", "qemu-xhci", "-device", "usb-kbd", "-device", "usb-tablet"]


def build():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", type=Path, required=True)
    parser.add_argument("--debian", type=Path, required=True)
    parser.add_argument("--snapshot-sha256", required=True)
    parser.add_argument("--deb", type=Path, required=True)
    parser.add_argument("--app-sha256", required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--prepare-only", action="store_true")
    parser.add_argument("--resume", action="store_true")
    options = parser.parse_args()
    if platform.system() != "Darwin" or platform.machine() != "arm64" or not FIRMWARE.is_dir():
        raise SystemExit("Apple Silicon with Homebrew QEMU required")
    os.umask(0o077)
    base, debian, deb = (p.resolve(strict=True) for p in (options.base, options.debian, options.deb))
    if sha(base, "sha512") != BASE_SHA512:
        raise ValueError("base does not match the reviewed Debian arm64 cloud image")
    inputs = {"debian.tar": debian / "debian.tar", "debian.sources": debian / "debian.sources",
              "debian_snapshot.py": HERE / "debian_snapshot.py", "ynx-browser.deb": deb,
              "profiles.py": HERE / "profiles.py", "provision.sh": HERE / "provision.sh"}
    hashes = {name: sha(src) for name, src in inputs.items()}
    if hashes["debian.tar"] != options.snapshot_sha256 or hashes["ynx-browser.deb"] != options.app_sha256:
        raise ValueError("package inputs changed")
    root = options.output.absolute()
    if not options.resume:
        root.mkdir(mode=0o700)
    if root.is_symlink() or root.stat().st_uid != os.getuid() or root.stat().st_mode & 0o077:
        raise ValueError("owner-only work area required")
    os.chdir(root)
    if not options.resume:
        seed = Path("seed")
        seed.mkdir()
        (seed / "meta-data").write_text("instance-id: ynx-" + secrets.token_hex(7) + "\nlocal-hostname: ynx-image\n")
        (seed / "user-data").write_text(INIT)
        (seed / "network-config").write_text(NETWORK)
        (seed / "IMAGE.sha256").write_text("".join(f"{v}  {k}\n" for k, v in hashes.items()))
        # Include only this explicit file set. Never include a developer VM.
        files = {p.name: p for p in seed.iterdir()} | inputs
        run(["mkisofs", "-quiet", "-output", "seed.iso", "-volid", "cidata", "-joliet",
             "-rock", "-graft-points", *(name + "=" + str(src) for name, src in files.items())])
        run(["qemu-img", "create", "-f", "qcow2", "-F", "qcow2", "-b", base, "system.qcow2", "12G"])
        shutil.copyfile(FIRMWARE / "edk2-arm-vars.fd", "vars.fd")
        Path("inputs.json").write_text(json.dumps({"baseSHA512": BASE_SHA512, "files": hashes,
                                                   "iso": sha(Path("seed.iso"))}, indent=2) + "\n")
    else:
        context = json.loads(Path("inputs.json").read_bytes())
        if (context["files"] != hashes or context["iso"] != sha(Path("seed.iso")) or
                context["baseSHA512"] != BASE_SHA512):
            raise ValueError("resume inputs mismatch")
    if options.prepare_only:
        return
    if any(Path(name).exists() for name in ("started", "provision.log", "image.qcow2", "vm.pid")):
        raise RuntimeError("never reuse a booted or failed image")
    Path("started").touch(exist_ok=False)
    run(["qemu-system-aarch64", "-name", "YNX Offline Image", "-machine", "virt,accel=hvf,highmem=on",
         "-cpu", "host", "-m", "1536", "-smp", "2", "-no-reboot",
         "-drive", "if=pflash,format=raw,readonly=on,file=" + str(FIRMWARE / "edk2-aarch64-code.fd"),
         "-drive", "if=pflash,format=raw,file=vars.fd",
         "-drive", "if=virtio,file=system.qcow2,format=qcow2,discard=unmap,detect-zeroes=unmap",
         "-drive", "if=virtio,file=seed.iso,format=raw,readonly=on", *guest_devices(),
         "-netdev", "user,id=usernet,ipv4=on,ipv6=on,restrict=on",
         "-device", "virtio-net-pci,netdev=usernet", "-display", "none", "-monitor", "none",
         "-pidfile", "vm.pid", "-serial", "file:provision.log"], timeout=900)
    output = Path("provision.log").read_bytes().splitlines()
    for marker in (b"YNX-IMAGE-SEALED", b"YNX-PROVISION-EXIT-0"):
        if not any(line.strip() == marker for line in output):
            raise RuntimeError("incomplete or failed provisioning, see provision.log")
    run(["qemu-img", "check", "-f", "qcow2", "system.qcow2"])
    run(["qemu-img", "convert", "-m", "2", "-c", "-f", "qcow2", "-O", "qcow2",
         "-o", "compression_type=zstd", "system.qcow2", "image.qcow2"])
    run(["qemu-img", "check", "-f", "qcow2", "image.qcow2"])
    info = json.loads(subprocess.check_output(["qemu-img", "info", "--output=json", "image.qcow2"]))
    if "backing-filename" in info or info["format"] != "qcow2":
        raise RuntimeError("incomplete image")
    result = {"imageSHA256": sha(Path("image.qcow2")), "debSHA256": hashes["ynx-browser.deb"],
              "info": info, "buildTime": int(time.time())}
    Path("image.json").write_text(json.dumps(result, indent=2) + "\n")
    print(json.dumps(result))


if __name__ == "__main__":
    build()

