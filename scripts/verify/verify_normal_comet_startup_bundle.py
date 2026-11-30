#!/usr/bin/env python3
"""Check the archive and read its Go build metadata without running the binaries."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tarfile
import tempfile

if __package__:
    from .chain_query_detach_check import validate
else:
    from chain_query_detach_check import validate


BINARIES = ("ynx-comet", "ynx-consensus-tx", "ynx-bft-gatewayd")
IDENTITY_FILES = ("source.txt", "target.json", "SHA256SUMS")
COMET_EVENTS = "ynx-comet-process-recovery.jsonl"
COMET_PROCESS_TESTS = {
    "TestBootstrapCometProcessCommitsAndColdRestarts": (
        "native",
        "account-pq-whole",
        "account-pq-whole/wallet-authorization-after-registration",
        "account-pq-whole/wallet-authorization-after-whole",
        "account-pq-whole/wallet-authorization-unavailable",
        "account-pq-whole/wallet-authorization-cold-restart",
    ),
    "TestBootstrapCometProcessReadBoundAbsentWholeOwner": (),
}
LIMITS = {
    **dict.fromkeys(BINARIES, 128 << 20),
    **dict.fromkeys(IDENTITY_FILES, 4096),
    "buildinfo.txt": 1 << 20,
    COMET_EVENTS: 8 << 20,
    "ynx-consensus-tx-events.jsonl": 8 << 20,
}


def sha256_stream(stream, destination=None):
    digest = hashlib.sha256()
    for block in iter(lambda: stream.read(1 << 20), b""):
        digest.update(block)
        if destination is not None:
            destination.write(block)
    return digest.hexdigest()


def verify_comet_process_events(raw):
    try:
        validate(raw, "github.com/JiahaoAlbus/YNX-Chain/cmd/ynx-comet", COMET_PROCESS_TESTS)
    except ValueError as error:
        raise ValueError(f"Comet process evidence: {error}") from error


def inspect_bundle(path, directory, *, expected_archive_sha256=None):
    digests, contents = {}, {}
    with path.open("rb") as source:
        archive_digest = sha256_stream(source)
        if expected_archive_sha256 is not None and archive_digest != expected_archive_sha256:
            raise ValueError(f"archive SHA-256 mismatch: expected {expected_archive_sha256}, archive has {archive_digest}")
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
                    if name in IDENTITY_FILES or name == COMET_EVENTS:
                        contents[name] = payload.read()
                        digests[name] = hashlib.sha256(contents[name]).hexdigest()
                    elif name in BINARIES:
                        with (directory / name).open("xb") as candidate:
                            digests[name] = sha256_stream(payload, candidate)
                    else:
                        digests[name] = sha256_stream(payload)
    if digests.keys() != LIMITS.keys():
        raise ValueError("incomplete archive")

    manifest = {}
    for line in contents["SHA256SUMS"].decode("ascii").splitlines():
        entry = re.fullmatch(r"([0-9a-f]{64})  ([a-zA-Z0-9._-]+)", line)
        if not entry or entry[2] in manifest:
            raise ValueError("invalid checksum manifest")
        manifest[entry[2]] = entry[1]
    digests.pop("SHA256SUMS")
    if manifest != digests:
        raise ValueError("archive member checksums differ from the manifest")

    source = re.fullmatch(rb"commit ([0-9a-f]{40})\ntree ([0-9a-f]{40})\n", contents["source.txt"])
    if not source:
        raise ValueError("invalid source commit or tree record")
    target = json.loads(contents["target.json"])
    if (not isinstance(target, dict) or target.keys() != {"GOOS", "GOARCH", "CGO_ENABLED"}
            or not all(isinstance(value, str) and value for value in target.values())
            or target["CGO_ENABLED"] not in {"0", "1"}):
        raise ValueError("invalid Go build target")
    verify_comet_process_events(contents[COMET_EVENTS])
    return {
        "schema": "ynx-normal-comet-startup-bundle/v2",
        "scope": "single-validator-loopback-integration",
        "commit": source[1].decode("ascii"),
        "tree": source[2].decode("ascii"),
        "target": target,
        "archiveSHA256": archive_digest,
        "binarySHA256": {name: digests[name] for name in BINARIES},
    }


def verify_binary_builds(directory, commit, target):
    build_versions = {}
    for name in BINARIES:
        try:
            result = subprocess.run(
                ["go", "version", "-m", "-json", name],
                cwd=directory, env={**os.environ, "GOTOOLCHAIN": "local"},
                check=True, capture_output=True, text=True, timeout=20,
            )
        except subprocess.SubprocessError as error:
            raise ValueError(f"could not read embedded Go metadata from {name}: {error}") from error
        info = json.loads(result.stdout)
        if info.get("Path") != f"github.com/JiahaoAlbus/YNX-Chain/cmd/{name}" or not info.get("GoVersion"):
            raise ValueError(f"wrong Go package or missing toolchain metadata in {name}")
        settings = {setting["Key"]: setting.get("Value", "") for setting in info.get("Settings", [])}
        for key, expected in {"vcs": "git", "vcs.revision": commit, "vcs.modified": "false", **target}.items():
            actual = settings.get(key)
            if actual != expected:
                raise ValueError(f"{name} embedded {key} mismatch: expected {expected}, found {actual or 'missing'}")
        build_versions[name] = info["GoVersion"]
    if len(set(build_versions.values())) != 1:
        raise ValueError("bundle binaries use different Go toolchains")
    return build_versions[BINARIES[0]]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle", type=Path)
    parser.add_argument("--commit", required=True, help="expected Git commit")
    parser.add_argument("--tree", required=True, help="expected Git tree")
    parser.add_argument("--goos", required=True, help="expected Go operating system")
    parser.add_argument("--goarch", required=True, help="expected Go architecture")
    parser.add_argument("--archive-sha256", help="independently recorded archive SHA-256")
    parser.add_argument("--verification-receipt", type=Path,
                        help="CI JSON receipt to compare byte for byte with the recomputed result")
    args = parser.parse_args()
    try:
        with tempfile.TemporaryDirectory(prefix="ynx-comet-buildinfo-") as scratch:
            directory = Path(scratch)
            bundle = inspect_bundle(args.bundle, directory, expected_archive_sha256=args.archive_sha256)
            expected = {
                "commit": (bundle["commit"], args.commit),
                "tree": (bundle["tree"], args.tree),
                "GOOS": (bundle["target"]["GOOS"], args.goos),
                "GOARCH": (bundle["target"]["GOARCH"], args.goarch),
            }
            for field, (actual, wanted) in expected.items():
                if actual != wanted:
                    raise ValueError(f"{field} mismatch: expected {wanted}, archive has {actual}")
            bundle["goVersion"] = verify_binary_builds(directory, args.commit, bundle["target"])
        summary = json.dumps(bundle, sort_keys=True)
        if args.verification_receipt is not None:
            expected_receipt = (summary + "\n").encode("ascii")
            with args.verification_receipt.open("rb") as receipt:
                if receipt.read(len(expected_receipt) + 1) != expected_receipt:
                    raise ValueError("verification receipt differs from the verified archive")
    except (OSError, EOFError, ValueError, tarfile.TarError) as error:
        parser.exit(1, f"{error}\n")
    print(summary)


if __name__ == "__main__":
    main()
