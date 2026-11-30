#!/usr/bin/env python3
"""Check the exact Chain single-validator integration archive without extracting it."""

import argparse
import hashlib
import json
from pathlib import Path
import re
import tarfile


BINARIES = ("ynx-comet", "ynx-consensus-tx")
IDENTITY_FILES = ("source.txt", "target.json", "SHA256SUMS")
LIMITS = {
    **dict.fromkeys(BINARIES, 128 << 20),
    **dict.fromkeys(IDENTITY_FILES, 4096),
    "buildinfo.txt": 1 << 20,
    "ynx-comet-process-recovery.jsonl": 8 << 20,
    "ynx-consensus-tx-events.jsonl": 8 << 20,
}


def sha256_stream(stream):
    digest = hashlib.sha256()
    for block in iter(lambda: stream.read(1 << 20), b""):
        digest.update(block)
    return digest.hexdigest()


def inspect_bundle(path):
    digests, identity = {}, {}
    with path.open("rb") as source:
        archive_digest = sha256_stream(source)
        source.seek(0)
        with tarfile.open(fileobj=source, mode="r|gz") as archive:
            for member in archive:
                name = member.name
                if name not in LIMITS or name in digests or not member.isreg():
                    raise ValueError(f"unexpected archive member {name!r}")
                if not 0 < member.size <= LIMITS[name]:
                    raise ValueError(f"invalid size for {name}")
                if name in BINARIES and not member.mode & 0o111:
                    raise ValueError(f"missing executable mode for {name}")
                with archive.extractfile(member) as payload:
                    if name in IDENTITY_FILES:
                        identity[name] = payload.read()
                        digests[name] = hashlib.sha256(identity[name]).hexdigest()
                    else:
                        digests[name] = sha256_stream(payload)
    if digests.keys() != LIMITS.keys():
        raise ValueError("incomplete archive")

    manifest = {}
    for line in identity["SHA256SUMS"].decode("ascii").splitlines():
        entry = re.fullmatch(r"([0-9a-f]{64})  ([a-zA-Z0-9._-]+)", line)
        if not entry or entry[2] in manifest:
            raise ValueError("invalid checksum manifest")
        manifest[entry[2]] = entry[1]
    digests.pop("SHA256SUMS")
    if manifest != digests:
        raise ValueError("archive member checksums differ from the manifest")

    source = re.fullmatch(rb"commit ([0-9a-f]{40})\ntree ([0-9a-f]{40})\n", identity["source.txt"])
    if not source:
        raise ValueError("invalid source commit or tree record")
    target = json.loads(identity["target.json"])
    if (not isinstance(target, dict) or target.keys() != {"GOOS", "GOARCH", "CGO_ENABLED"}
            or not all(isinstance(value, str) and value for value in target.values())
            or target["CGO_ENABLED"] not in {"0", "1"}):
        raise ValueError("invalid Go build target")
    return {
        "schema": "ynx-normal-comet-startup-bundle/v1",
        "scope": "single-validator-loopback-integration",
        "commit": source[1].decode("ascii"),
        "tree": source[2].decode("ascii"),
        "target": target,
        "archiveSHA256": archive_digest,
        "binarySHA256": {name: digests[name] for name in BINARIES},
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle", type=Path)
    parser.add_argument("--commit", required=True, help="expected Git commit")
    parser.add_argument("--tree", required=True, help="expected Git tree")
    parser.add_argument("--goos", required=True, help="expected Go operating system")
    parser.add_argument("--goarch", required=True, help="expected Go architecture")
    parser.add_argument("--archive-sha256", help="independently recorded archive SHA-256")
    args = parser.parse_args()
    try:
        bundle = inspect_bundle(args.bundle)
        expected = {
            "commit": (bundle["commit"], args.commit),
            "tree": (bundle["tree"], args.tree),
            "GOOS": (bundle["target"]["GOOS"], args.goos),
            "GOARCH": (bundle["target"]["GOARCH"], args.goarch),
        }
        if args.archive_sha256 is not None:
            expected["archive SHA-256"] = (bundle["archiveSHA256"], args.archive_sha256)
        for field, (actual, wanted) in expected.items():
            if actual != wanted:
                raise ValueError(f"{field} mismatch: expected {wanted}, archive has {actual}")
    except (OSError, EOFError, ValueError, tarfile.TarError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(bundle, sort_keys=True))


if __name__ == "__main__":
    main()
