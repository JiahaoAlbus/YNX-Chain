#!/usr/bin/python3
"""Inspect an existing QA tar, or package only its verified runtime on Debian."""
import argparse
from contextlib import nullcontext
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile

HERE = Path(__file__).resolve().parent
if __name__ == "__main__":
    sys.path.insert(0, str(HERE))
import release as r

# Fixed public source timestamp. Never use filesystem timestamps or the clock.
EPOCH = 1797731926
PREFIX = r.BASE.relative_to("/")
DESKTOP = "com.ynxweb4.BrowserVM.QA.desktop"
DEB = f"{r.PACKAGE}_{r.DEB_VERSION}_all.deb"
DIRS = {"", "payload", "tools", "tools/tests", "tools/tests/fixtures"}
RUNTIME = {
    "menu.py": PREFIX / "menu.py",
    "release.py": PREFIX / "release.py",
    "ynx-browser-vm-qa": Path("usr/bin") / r.PACKAGE,
    DESKTOP: Path("usr/share/applications") / DESKTOP,
    "README.md": Path("usr/share/doc") / r.PACKAGE / "README.md",
}
DEPS = ("qemu-system-arm", "qemu-system-gui", "qemu-utils", "qemu-efi-aarch64",
        "python3 (>= 3.11)", "python3-gi", "gir1.2-gtk-3.0")


def regular(path):
    s = path.lstat()
    r.require(stat.S_ISREG(s.st_mode) and s.st_nlink == 1, "Expected a regular, single-link input.")
    return s


def write(path, data, mode=0o644):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("xb") as out:
        out.write(data)
        os.fchmod(out.fileno(), mode)


def qcow_header(data):
    # The original launcher additionally performs qemu-img info and check.
    r.require(data[:4] == b"QFI\xfb" and int.from_bytes(data[4:8], "big") in (2, 3)
              and not any(data[8:20]) and not any(data[32:36]) and
              not any(data[60:72]) and int.from_bytes(data[24:32], "big") > 0,
              "Unexpected standalone qcow2 header.")


def scan(source, stage=None, *, index=None):
    """Read only fixed members. An export index requires the same full scan as disk staging."""
    r.require(index is None or (stage is None and not index), "Choose one fresh packaging target.")
    whole = stage is not None or index is not None
    offsets = {}
    before = regular(source)
    r.require(before.st_size == r.ARCHIVE_BYTES, "Wrong archive length.")
    count = 0
    seen = set()
    small = {}
    total = hashlib.sha256()
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK
    with os.fdopen(os.open(source, flags), "rb", buffering=0) as stream:
        r.require(os.path.samestat(before, os.fstat(stream.fileno())), "Archive changed during open.")

        def read(size):
            nonlocal count
            r.require(0 <= size <= 1 << 20 and (whole or count + size <= 1 << 20), "Read outside inspection budget.")
            data = stream.read(size)
            r.require(len(data) == size, "Truncated publisher archive.")
            total.update(data)
            count += size
            return data

        allowed = DIRS | r.SMALL | r.DISKS.keys()
        for _ in range(len(allowed)):
            # Reject extension records, symlinks, hard links and special entries.
            item = tarfile.TarInfo.frombuf(read(512), "ascii", "strict")
            leaf = "" if item.name == r.ARCHIVE_ROOT else item.name.removeprefix(r.ARCHIVE_ROOT + "/")
            r.require((item.name == r.ARCHIVE_ROOT or item.name.startswith(r.ARCHIVE_ROOT + "/"))
                      and leaf in allowed and leaf not in seen and not item.linkname and
                      item.uid == item.gid == item.mtime == 0, "Unknown, duplicated or linked tar item.")
            seen.add(leaf)
            if leaf in DIRS:
                r.require(item.type == tarfile.DIRTYPE and item.size == 0, "Expected a directory.")
                continue
            r.require(item.type == tarfile.REGTYPE and item.size > 0, "Expected a regular tar item.")
            if leaf in r.DISKS:
                size, expected = r.DISKS[leaf]
                r.require(item.size == size, "Unexpected payload size.")
                header = read(104)
                qcow_header(header)
                if whole:
                    if stage is not None:
                        target = stage / PREFIX / leaf
                        target.parent.mkdir(parents=True, exist_ok=True)
                        sink = target.open("xb")
                    else:
                        offsets[leaf] = (stream.tell() - len(header), size, expected)
                        sink = nullcontext()
                    current = hashlib.sha256(header)
                    with sink as output:
                        if output is not None:
                            output.write(header)
                        left = size - len(header)
                        while left:
                            block = read(min(1 << 20, left))
                            current.update(block)
                            if output is not None:
                                output.write(block)
                            left -= len(block)
                        if output is not None:
                            os.fchmod(output.fileno(), 0o444)
                    r.require(current.hexdigest() == expected, "Unapproved disk digest.")
                else:
                    stream.seek(size - len(header), os.SEEK_CUR)
            else:
                r.require(item.size <= 128 * 1024, "Oversized small file.")
                small[leaf] = read(item.size)
            r.require(not any(read(-item.size % 512)), "Unexpected tar padding.")
        left = r.ARCHIVE_BYTES - stream.tell()
        r.require(seen == allowed and 1024 <= left < 11 * 1024 and not any(read(left)), "Invalid tar trailer.")
        after = os.fstat(stream.fileno())
        for field in ("st_size", "st_ctime_ns", "st_mtime_ns"):
            r.require(getattr(before, field) == getattr(after, field), "Archive changed while reading.")
    meta = r.records(small)
    # Exercise exactly what the installed menu can validate without the
    # original wrapper, tools for package creation, fixtures or tar file.
    r.records({name: small[name] for name in r.PACKAGED - r.DISKS.keys()})
    if whole:
        r.require(count == r.ARCHIVE_BYTES and total.hexdigest() == r.ARCHIVE_SHA256, "Unapproved tar digest.")
        if index is not None:
            index.update(offsets)
            index.update({k: small[k] for k in r.PACKAGED - r.DISKS.keys()})
        else:
            for leaf in sorted(r.PACKAGED - r.DISKS.keys()):
                write(stage / PREFIX / leaf, small[leaf], 0o444)
    return {"release": meta["version"], "members": len(seen), "sourceBytesRead": count,
            "archiveSHA256": total.hexdigest() if whole else None, "diskBodiesVerified": whole,
            "guest": meta["guest"], "guestBootTested": False, "releaseSHA256": r.RELEASE_SHA256,
            "guestApplicationDebSHA256": r.DEB_SHA256, "systemImagePin": r.IMAGE_SHA256,
            "emptyProfilesPin": r.TEMPLATE_SHA256}


def control(installed_kib):
    return (f"Package: {r.PACKAGE}\nVersion: {r.DEB_VERSION}\nArchitecture: all\n"
            "Section: web\nPriority: optional\nMaintainer: YNX Browser QA\n"
            f"Installed-Size: {installed_kib}\nDepends: {', '.join(DEPS)}\n"
            "Description: YNX Browser VM for Debian 13 desktops (local QA)\n"
            " Sealed Debian ARM64 guest with a per-user launcher for arm64 and amd64.\n"
            " Includes the guest disks. CPU emulation requires explicit consent.\n").encode("ascii")


def package_layout(stage):
    for name, destination in RUNTIME.items():
        path = HERE / name
        r.require(regular(path).st_size <= 256 * 1024, "Oversize runtime file.")
        data = path.read_bytes()
        write(stage / destination, data, 0o755 if name == r.PACKAGE else 0o644)
    payload = {p for p in stage.rglob("*") if p.is_file()}
    expected = {stage / PREFIX / leaf for leaf in r.PACKAGED} | {stage / p for p in RUNTIME.values()}
    r.require(payload == expected, "Package runtime allowlist mismatch.")
    kib = sum((regular(p).st_size + 1023) // 1024 for p in payload)
    kib += sum(1 for p in stage.rglob("*") if p.is_dir())
    write(stage / "DEBIAN/control", control(kib))
    for p in [*stage.rglob("*"), stage]:
        if p.is_dir():
            p.chmod(0o755)
        os.utime(p, (EPOCH, EPOCH), follow_symlinks=False)


def build(source, out):
    r.require(sys.platform == "linux", "Use Debian 13 dpkg-deb for package creation.")
    r.require(out.parent.resolve(strict=True) == out.parent and out.parent.stat().st_uid == os.getuid()
              and not out.parent.stat().st_mode & 0o022, "Choose a canonical private build parent.")
    r.require(shutil.disk_usage(out.parent).free > 3 * r.ARCHIVE_BYTES + (256 << 20),
              "Allow space for staging, a dpkg temporary file and the uncompressed Debian package.")
    out.mkdir(mode=0o700)
    # Only this invocation's private staging tree is temporary. No user profile
    # or original installation is opened, no installer hook is generated.
    with tempfile.TemporaryDirectory(prefix=".packing-", dir=out) as name:
        tmp = Path(name)
        stage = tmp / "root"
        stage.mkdir()
        report = scan(source, stage)
        package_layout(stage)
        env = {"PATH": "/usr/bin:/bin", "LC_ALL": "C", "TZ": "UTC", "TMPDIR": name,
               "SOURCE_DATE_EPOCH": str(EPOCH)}
        proposed = tmp / DEB
        subprocess.run(["/usr/bin/dpkg-deb", "--root-owner-group", "--uniform-compression",
                        "-Znone", "--build", str(stage), str(proposed)], env=env,
                       stdin=subprocess.DEVNULL, check=True)
        with proposed.open("rb") as stream:
            report.update(file=DEB, sha256=hashlib.file_digest(stream, "sha256").hexdigest(),
                          bytes=stream.seek(0, os.SEEK_END), built=True, installed=False,
                          sourceDateEpoch=EPOCH, architecture="all", dependencies=DEPS)
        proposed.chmod(0o644)
        os.link(proposed, out / DEB)
    write(out / "PACKAGE.json", (json.dumps(report, indent=2, sort_keys=True) + "\n").encode())
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="operation", required=True)
    for op in ("inspect", "build"):
        command = sub.add_parser(op)
        command.add_argument("--archive", type=Path, required=True)
        if op == "build":
            command.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    os.umask(0o077)
    if args.operation == "inspect":
        report = scan(args.archive.absolute())
    else:
        report = build(args.archive.absolute(), args.output.absolute())
    print(json.dumps(report, sort_keys=True))


if __name__ == "__main__":
    try:
        main()
    except (OSError, tarfile.TarError, KeyError, ValueError, subprocess.SubprocessError) as exc:
        sys.exit("YNX Browser VM packaging stopped. " + str(exc))
