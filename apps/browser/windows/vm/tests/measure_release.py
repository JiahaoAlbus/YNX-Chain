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
NEXT = "81.40.1.1"
ROW_HASHES = ("applicationDebSHA256", "templateSHA256", "archiveSHA256", "sourceBuildRecordSHA256",
              "imageSHA256", "toolReleaseSHA256", "offlineManifestSHA256")


def unique(fields):
    obj = dict(fields)
    kit.require(len(obj) == len(fields), "Duplicate key in release record.")
    return obj


def digest(value):
    return isinstance(value, str) and re.fullmatch(r"[0-9a-f]{64}", value) and len(set(value)) > 1


def record(path):
    source = kit.plain(path)
    kit.require(0 < source.stat().st_size <= 1 << 20, "Missing or oversized release record.")
    with source.open("rb") as reader:
        raw = reader.read((1 << 20) + 1)
    kit.require(0 < len(raw) <= 1 << 20, "Release record changed during read.")
    return raw, json.loads(raw, object_pairs_hook=unique)


def release_inputs(package_path, release, archive_sha):
    # Measuring a successor does not add it to the executable or the build's
    # trusted catalog. Only the next explicitly named release may be staged.
    kit.require((release in kit.SUPPORTED_GUESTS or release == NEXT) and digest(archive_sha),
                "Supply an exact release and independently reviewed archive SHA-256.")
    _, source = record(package_path)
    guest = kit.SUPPORTED_GUESTS.get(release, "81.40")
    archive_name = f"YNX-Browser-Linux-Offline-{release}.tar"
    kit.require(source["schema"] == "ynx-linux-offline-package-v1" and source["archive"] == archive_name and
                source["archiveSHA256"] == archive_sha and source["guestVersion"] == guest and
                source["compression"] == "none" and source["personalProfilesIncluded"] is False and
                type(source["bytes"]) is int and 0 < source["bytes"] <= 16 << 30 and source["bytes"] % 512 == 0,
                "The producer receipt does not identify the reviewed uncompressed package.")
    original = kit.manifest(kit.HERE / "supply.json", kit.SUPPLY_SHA)
    kit.reviewed_guests(original)
    return original, source, guest


def verify_row(original, source, guest, release, row):
    old = original["releases"]
    seed = old["81.19.1.1"]
    kit.require(row.keys() == seed.keys() and row["version"] == release and row["guestVersion"] == guest and
                row["guestArchitecture"] == "aarch64" and type(row["profileSchema"]) is int and
                row["profileSchema"] == 1 and row["templateSHA256"] == seed["templateSHA256"] and
                all(row[k] == source[k] for k in ("archive", "archiveSHA256", "bytes", "offlineManifestSHA256",
                                                  "toolReleaseSHA256", "imageSHA256", "templateSHA256")) and
                all(digest(row[k]) for k in ROW_HASHES) and
                all(type(row[k]) is int for k in ("bytes", "imageBytes", "templateBytes",
                                                  "releaseBytes", "offlineManifestBytes")) and
                row["templateBytes"] == seed["templateBytes"] and 104 <= row["imageBytes"] < row["bytes"] and
                0 < row["releaseBytes"] <= 1 << 20 and 0 < row["offlineManifestBytes"] <= 1 << 20 and
                row["imageBytes"] + row["templateBytes"] + row["releaseBytes"] + row["offlineManifestBytes"] < row["bytes"],
                "Unexpected release row or package identity.")
    if release in old:
        # This receipt describes only the tar. A formerly approved .deb is
        # neither replaced nor implied by measuring the tar a second time.
        kit.require(row == {k: v for k, v in old[release].items() if k != "debianInstaller"},
                    "A reviewed release cannot be replaced under its existing version.")
    else:
        kit.require(release == NEXT and all(row[key] != prior[key] for prior in old.values()
                                            for key in ROW_HASHES if key != "templateSHA256"),
                    "Successor reuses a different sealed guest identity.")


def read_records(row, records):
    metadata = json.loads(records["tools/release.json"], object_pairs_hook=unique)
    summary = json.loads(records["OFFLINE.json"], object_pairs_hook=unique)
    offline.validate_records(row, metadata, summary)
    kit.require(metadata["sourceRecordType"] == "ynx-sealed-image-v1", "Wrong publisher source type.")


def candidate(package_path, build_path, release, archive_sha):
    original, source, guest = release_inputs(package_path, release, archive_sha)
    build_bytes, build = record(build_path)
    seed = original["releases"]["81.19.1.1"]
    kit.require(source["templateSHA256"] == seed["templateSHA256"] and build["imageSHA256"] == source["imageSHA256"],
                "Guest build identity or original profile seed differs.")
    row = {key: source[key] for key in ("guestVersion", "archive", "archiveSHA256", "bytes", "offlineManifestSHA256",
                                        "toolReleaseSHA256", "imageSHA256", "templateSHA256")}
    records, sizes, _, _ = offline.measure(package_path.parent / row["archive"], row)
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
    verify_row(original, source, guest, release, row)
    read_records(row, records)
    return row


def measured_tar(package_path, release, archive_sha, row_path, row_sha, *, already_read=False):
    original, source, guest = release_inputs(package_path, release, archive_sha)
    raw, row = record(row_path)
    kit.require(digest(row_sha) and hashlib.sha256(raw).hexdigest() == row_sha,
                "The reviewed publisher measurement has changed.")
    verify_row(original, source, guest, release, row)
    if not already_read:
        records, _, _, _ = offline.measure(package_path.parent / row["archive"], row)
        read_records(row, records)
    return row


def debian_source(info, row, approved):
    name = f"ynx-browser-vm-qa_{row['version']}-1_all.deb"
    kit.require((row["version"] in ("81.33.1.1", "81.34.1.1", "81.35.1.1", "81.36.1.1", "81.37.1.1", "81.38.1.1", "81.39.1.1", NEXT)) and digest(approved) and info["sha256"] == approved and
                approved not in {row[key] for key in ROW_HASHES} and info["file"] == name and
                info["architecture"] == "all" and info["built"] is True and info["diskBodiesVerified"] is True and
                type(info["bytes"]) is int and 0 < info["bytes"] <= 16 << 30 and info["bytes"] != row["bytes"] and
                type(info["sourceBytesRead"]) is int and info["sourceBytesRead"] == row["bytes"] and
                info["release"] == row["version"] and info["guest"] == row["guestVersion"] and
                info["guestApplicationDebSHA256"] == row["applicationDebSHA256"] and
                info["archiveSHA256"] == row["archiveSHA256"] and info["releaseSHA256"] == row["toolReleaseSHA256"] and
                info["systemImagePin"] == row["imageSHA256"] and info["emptyProfilesPin"] == row["templateSHA256"],
                "The Debian receipt does not identify this same sealed guest and tar.")
    return dict(name=name, bytes=info["bytes"], sha256=approved, dataTarOffset=None)


def pair(row, deb_package, approved):
    _, info = record(deb_package)
    wrapper = debian_source(info, row, approved)
    pins = {"debianInstaller": wrapper, **row}
    offsets = []
    records, _, _, _ = offline.measure(deb_package.parent / wrapper["name"], pins, report_installer_offset=offsets.append)
    read_records(row, records)
    wrapper["dataTarOffset"], = offsets
    original = kit.reviewed_guests(kit.manifest(kit.HERE / "supply.json", kit.SUPPLY_SHA))
    if row["version"] in original:
        kit.require(pins == original[row["version"]], "Unexpected change to the existing approved media pair.")
    else:
        kit.require(all(wrapper["sha256"] not in (prior["archiveSHA256"], prior.get("debianInstaller", {}).get("sha256"))
                        for prior in original.values()), "Reused wrapper identity.")
    return pins


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--package", required=True, type=Path, help="Producer PACKAGE.json alongside the original tar")
    inputs = parser.add_mutually_exclusive_group(required=True)
    inputs.add_argument("--build-record", type=Path, help="Original sealed image.json")
    inputs.add_argument("--tar-row", type=Path, help="Previously measured Windows release row")
    parser.add_argument("--tar-row-sha256", help="Independent SHA-256 of the approved tar measurement")
    parser.add_argument("--already-measured-tar", action="store_true",
                        help="Reuse the exact independently approved measurement without reading the tar again")
    parser.add_argument("--deb-package", type=Path, help="Matching desktop .deb producer PACKAGE.json")
    parser.add_argument("--deb-sha256", help="Independently reviewed .deb SHA-256")
    parser.add_argument("--release", required=True)
    parser.add_argument("--archive-sha256", required=True)
    args = parser.parse_args()
    if bool(args.tar_row) != bool(args.tar_row_sha256) or (args.already_measured_tar and not args.tar_row):
        parser.error("A previously measured tar requires both --tar-row and --tar-row-sha256.")
    if bool(args.deb_package) != bool(args.deb_sha256):
        parser.error("Use both --deb-package and --deb-sha256 to measure a media pair.")
    row = (measured_tar(args.package, args.release, args.archive_sha256, args.tar_row, args.tar_row_sha256,
                        already_read=args.already_measured_tar) if args.tar_row else
           candidate(args.package, args.build_record, args.release, args.archive_sha256))
    if args.deb_package:
        row = pair(row, args.deb_package, args.deb_sha256)
    print(json.dumps(row, indent=2))
