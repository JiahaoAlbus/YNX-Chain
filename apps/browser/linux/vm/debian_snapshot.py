"""Freeze only Debian packages with valid signed indexes. Works without SSH keys."""
from pathlib import Path
from email.utils import parsedate_to_datetime
from datetime import datetime, timezone
import argparse, hashlib, json, os, re, subprocess, tempfile, tarfile

BASE = "mirrors.aliyun.com_debian"
SUITES = {BASE + "_dists_trixie": "trixie",
          BASE + "_dists_trixie-updates": "trixie-updates",
          BASE + "-security_dists_trixie-security": "trixie-security"}
RING = "/usr/share/keyrings/debian-archive-keyring.gpg"


def check_file(path):
    if not path.is_file() or path.is_symlink():
        raise ValueError("regular input required")
    with path.open("rb") as io:
        return hashlib.file_digest(io, "sha256").hexdigest()


def indices(root):
    valid = {}
    images = []
    with tempfile.TemporaryDirectory() as tmp:
        for prefix, name in SUITES.items():
            release = root / (prefix + "_InRelease")
            packages = root / (prefix + "_main_binary-arm64_Packages")
            checked = Path(tmp) / name
            subprocess.run(["/usr/bin/sqv", "--keyring", RING, "--cleartext", "--output=" + str(checked),
                            str(release)], check=True, stdout=subprocess.DEVNULL)
            rows = checked.read_text().splitlines()
            if ("Codename: " + name) not in rows:
                raise ValueError("suite mismatch")
            for line in rows:
                if line.startswith("Valid-Until: ") and parsedate_to_datetime(line[13:]) < datetime.now(timezone.utc):
                    raise ValueError("refresh signed indexes")
            f = check_file(packages) + " " + str(packages.stat().st_size) + " main/binary-arm64/Packages"
            if f not in {" ".join(x.split()) for x in rows}:
                raise ValueError("bad Packages digest")
            images.extend((release, packages))
            with packages.open("rb") as data:
                for row in data:
                    if row.startswith(b"Filename: "):
                        current = row.split(maxsplit=1)[1].strip().decode("ascii")
                    if row.startswith(b"SHA256: "):
                        valid[row.split()[1].decode("ascii")] = current
    return images, valid


def eligible(paths, valid):
    out = {}
    for path in paths:
        if not re.fullmatch(r"[a-z0-9][a-z0-9.+-]*_[A-Za-z0-9%:.+~_-]+_(arm64|all)\.deb", path.name):
            raise ValueError("invalid package name " + path.name)
        sha = check_file(path)
        if sha not in valid:
            raise ValueError("unknown Debian package " + path.name)
        expected = valid[sha].rsplit("/", 1)[-1]
        actual = re.sub(r"_[0-9]+(?:%3[aA]|:)", "_", path.name)
        if expected != actual:
            raise ValueError("Debian package name does not match signed index " + path.name)
        out[path] = sha
    return out


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--lists", type=Path, default=Path("/var/lib/apt/lists"))
    parser.add_argument("--cache", type=Path, default=Path("/var/cache/apt/archives"))
    parser.add_argument("--extra", type=Path, nargs="*", default=[])
    parser.add_argument("--output", type=Path)
    a = parser.parse_args()
    lists, valid = indices(a.lists)
    files = eligible([*sorted(a.cache.glob("*.deb")), *a.extra], valid)
    receipts = {f.name: s for f, s in files.items()}
    if len(receipts) != len(files):
        raise ValueError("duplicate package")
    if a.output:
        with tarfile.open(a.output, "x:") as tar:
            for kind, collection in [("lists", lists), ("archives", files)]:
                for path in collection:
                    tar.add(path, kind + "/" + path.name, recursive=False)
        with a.output.with_suffix(".json").open("x") as stream:
            json.dump(receipts, stream, sort_keys=True, indent=2)
    print(json.dumps({"signedSuites": list(SUITES.values()), "packages": len(files),
                      "output": check_file(a.output) if a.output else None}))


if __name__ == "__main__":
    main()
