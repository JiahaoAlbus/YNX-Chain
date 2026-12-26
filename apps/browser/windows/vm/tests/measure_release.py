"""Derive one candidate Windows catalog row from a reviewed Linux package. Read-only."""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import re

folder = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("ynx_offline", folder / "check_offline.py")
offline = importlib.util.module_from_spec(spec)
spec.loader.exec_module(offline)
kit = offline.kit


def record(path):
    source = kit.plain(path)
    kit.require(0 < source.stat().st_size <= 1 << 20, "Missing or oversized release record.")
    with source.open("rb") as reader:
        raw = reader.read((1 << 20) + 1)
    kit.require(0 < len(raw) <= 1 << 20, "Release record changed during read.")
    return raw, json.loads(raw)


def candidate(package_path, build_path, release, archive_sha):
    kit.require(release in kit.SUPPORTED_GUESTS and re.fullmatch(r"[0-9a-f]{64}", archive_sha),
                "Supply an exact release and independently reviewed archive SHA-256.")
    _, source = record(package_path)
    guest = kit.SUPPORTED_GUESTS[release]
    archive_name = f"YNX-Browser-Linux-Offline-{release}.tar"
    kit.require(source["schema"] == "ynx-linux-offline-package-v1" and source["archive"] == archive_name and
                source["archiveSHA256"] == archive_sha and source["guestVersion"] == guest and
                source["compression"] == "none" and source["personalProfilesIncluded"] is False and
                type(source["bytes"]) is int and 0 < source["bytes"] <= 16 << 30 and source["bytes"] % 512 == 0,
                "The producer receipt does not identify the reviewed uncompressed package.")
    build_bytes, build = record(build_path)
    original = kit.manifest(kit.HERE / "supply.json", kit.SUPPLY_SHA)
    seed = original["releases"]["81.19.1.1"]
    kit.require(source["templateSHA256"] == seed["templateSHA256"] and build["imageSHA256"] == source["imageSHA256"],
                "Guest build identity or original profile seed differs.")
    row = {key: source[key] for key in ("guestVersion", "archive", "archiveSHA256", "bytes", "offlineManifestSHA256",
                                        "toolReleaseSHA256", "imageSHA256", "templateSHA256")}
    records, sizes, _, _ = offline.measure(package_path.parent / archive_name, row)
    metadata = json.loads(records["tools/release.json"])
    summary = json.loads(records["OFFLINE.json"])
    build_sha = hashlib.sha256(build_bytes).hexdigest()
    kit.require(metadata["schema"] == "ynx-linux-host-v1" and summary["schema"] == "ynx-linux-offline-v1" and
                metadata["version"] == summary["version"] == release and metadata["guest"] == guest and
                metadata["profileSchema"] == summary["profileSchema"] == 1 and
                metadata["guestArchitecture"] == summary["guestArchitecture"] == "aarch64" and
                metadata["sourceRecordType"] == "ynx-sealed-image-v1" and
                metadata["sourceBuildRecordSHA256"] == build_sha and metadata["applicationDebSHA256"] == build["debSHA256"] and
                metadata["imageSHA256"] == source["imageSHA256"] and metadata["templateSHA256"] == seed["templateSHA256"] and
                summary["releaseSHA256"] == row["toolReleaseSHA256"] and summary["personalProfilesIncluded"] is False and
                sizes["templateBytes"] == seed["templateBytes"], "Sealed image, release or offline record mismatch.")
    row.update(applicationDebSHA256=build["debSHA256"], version=release, guestArchitecture="aarch64",
               profileSchema=1, sourceBuildRecordSHA256=build_sha, **sizes)
    if release in original["releases"]:
        kit.require(row == original["releases"][release], "A reviewed release cannot be replaced under its existing version.")
    proposed = {**original, "guest": guest, "releases": {**original["releases"], release: row}}
    kit.reviewed_guests(proposed)
    return row


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--package", required=True, type=Path, help="Producer PACKAGE.json alongside the original tar")
    parser.add_argument("--build-record", required=True, type=Path, help="Original sealed image.json")
    parser.add_argument("--release", required=True)
    parser.add_argument("--archive-sha256", required=True)
    args = parser.parse_args()
    print(json.dumps(candidate(args.package, args.build_record, args.release, args.archive_sha256), indent=2))
