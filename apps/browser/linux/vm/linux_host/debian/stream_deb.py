#!/usr/bin/env python3
"""Low-space Debian packaging of the existing uncompressed VM QA format.

No installation or download. Use a verified two-pass input instead of staging
a second copy of the disks. The reference packager remains build.py on Debian.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import sys
import tarfile
import tempfile

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent))
import build
import release as r


def _layout(files):
    """Sorted GNU tar order, no extension, links, other metadata or hooks."""
    entries = {Path("."): (0o755, None)}
    for name, (mode, data) in files.items():
        r.require(not name.is_absolute() and ".." not in name.parts and
                  all(part and part.isascii() for part in name.parts), "Invalid fixed pathname.")
        for parent in name.parents:
            entries.setdefault(parent, (0o755, None))
        r.require(name not in entries, "Duplicate runtime path.")
        entries[name] = (mode, data)
    layout = []
    for name, (mode, data) in sorted(entries.items(), key=lambda row: row[0].parts):
        info = tarfile.TarInfo("./" + name.as_posix() if name.parts else ".")
        info.mode, info.mtime = mode, build.EPOCH
        info.uname = info.gname = "root"
        if data is None:
            info.type = tarfile.DIRTYPE
        else:
            info.size = len(data) if isinstance(data, bytes) else data[1]
        r.require(len(info.tobuf(tarfile.GNU_FORMAT)) == 512, "Extended tar records are not allowed.")
        layout.append((info, data))
    return layout


def _ar(out, name, size):
    header = f"{name:<16}{build.EPOCH:<12}{0:<6}{0:<6}{'100644':<8}{size:<10}" + chr(96) + "\n"
    r.require(len(header) == 60 and size > 0 and not size % 2, "Unsupported ar member.")
    out.write(header.encode("ascii"))


def _tar(out, name, layout, source):
    total = 1024 + sum(512 + info.size + (-info.size % 512) for info, _ in layout)
    total += -total % tarfile.RECORDSIZE
    _ar(out, name, total)
    start = out.tell()
    for info, data in layout:
        out.write(info.tobuf(tarfile.GNU_FORMAT))
        if data is None:
            continue
        if isinstance(data, bytes):
            out.write(data)
        else:
            offset, left, expected = data
            source.seek(offset)
            digest = hashlib.sha256()
            while left:
                buf = source.read(min(1 << 20, left))
                r.require(buf, "Archive truncated during export.")
                digest.update(buf)
                out.write(buf)
                left -= len(buf)
            r.require(digest.hexdigest() == expected, "Disk changed during export.")
        out.write(bytes(-info.size % 512))
    padding = total - (out.tell() - start)
    r.require(1024 <= padding < 1024 + tarfile.RECORDSIZE, "Tar accounting mismatch.")
    out.write(bytes(padding))


def encode(source, out):
    """Write to an unpublished stream. Only a successful return permits export."""
    before = build.regular(source)
    index = {}
    report = build.scan(source, index=index)
    r.require(report["archiveSHA256"] == r.ARCHIVE_SHA256 and report["diskBodiesVerified"]
              and index.keys() == r.PACKAGED, "Unverified publisher inputs.")
    files = {build.PREFIX / leaf: (0o444, data) for leaf, data in index.items()}
    for name, path in build.RUNTIME.items():
        f = build.HERE / name
        r.require(build.regular(f).st_size <= 256 * 1024 and path not in files, "Invalid runtime file.")
        files[path] = (0o755 if name == r.PACKAGE else 0o644, f.read_bytes())
    layout = _layout(files)
    kib = sum(1 if info.isdir() else (info.size + 1023) // 1024 for info, _ in layout) - 1
    control = _layout({Path("control"): (0o644, build.control(kib))})
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK
    with os.fdopen(os.open(source, flags), "rb", buffering=0) as stream:
        def unchanged():
            for st in (os.fstat(stream.fileno()), build.regular(source)):
                r.require(os.path.samestat(before, st) and before.st_size == st.st_size
                          and before.st_mtime_ns == st.st_mtime_ns and before.st_ctime_ns == st.st_ctime_ns,
                          "Archive changed between reads.")
        unchanged()
        out.write(b"!<arch>\n")
        _ar(out, "debian-binary", 4)
        out.write(b"2.0\n")
        _tar(out, "control.tar", control, stream)
        _tar(out, "data.tar", layout, stream)
        unchanged()
    return report


class _Output:
    def __init__(self, fp):
        self.fp, self.size, self.digest = fp, 0, hashlib.sha256()

    def tell(self):
        return self.size

    def write(self, data):
        r.require(self.fp.write(data) == len(data), "Short package write.")
        self.size += len(data)
        self.digest.update(data)


def package(source, out):
    r.require(out.parent.resolve(strict=True) == out.parent and out.parent.stat().st_uid == os.getuid()
              and not out.parent.stat().st_mode & 0o022, "Choose a canonical private build parent.")
    r.require(shutil.disk_usage(out.parent).free > r.ARCHIVE_BYTES + (64 << 20), "Insufficient space for output.")
    out.mkdir(mode=0o700)
    with tempfile.TemporaryDirectory(prefix=".writing-", dir=out) as folder:
        proposed = Path(folder) / build.DEB
        with proposed.open("xb") as fp:
            sink = _Output(fp)
            report = encode(source, sink)
            fp.flush()
            os.fsync(fp.fileno())
        with proposed.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        r.require(build.regular(proposed).st_size == sink.tell() and digest == sink.digest.hexdigest(),
                  "Stored package differs from stream.")
        report.update(file=build.DEB, sha256=digest, bytes=sink.tell(), built=True,
                      installed=False, sourceDateEpoch=build.EPOCH, architecture="all", dependencies=build.DEPS)
        proposed.chmod(0o644)
        os.link(proposed, out / build.DEB)
    build.write(out / "PACKAGE.json", (json.dumps(report, indent=2, sort_keys=True) + "\n").encode())
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    os.umask(0o077)
    try:
        print(json.dumps(package(args.archive.absolute(), args.output.absolute()), sort_keys=True))
    except (OSError, tarfile.TarError, KeyError, ValueError) as exc:
        sys.exit("YNX Browser VM packaging stopped. " + str(exc))
