"""Read the original uncompressed QA release once, without unpacking it.

This optional release check is independent of the Windows install path. Use a
known local build, never a user profile. No Python or Linux tools run from it.
"""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import tarfile

spec = importlib.util.spec_from_file_location("ynx_vm_prepare", Path(__file__).resolve().parents[1] / "prepare.py")
kit = importlib.util.module_from_spec(spec)
spec.loader.exec_module(kit)


class Measured:
    def __init__(self, file):
        self.file = file
        self.sha = hashlib.sha256()
        self.bytes = 0

    def read(self, size):
        data = self.file.read(size)
        self.sha.update(data)
        self.bytes += len(data)
        return data


def measure(path, pins):
    """Read only the four Windows inputs; also hash every byte of the original tar."""
    root = pins["archive"].removesuffix(".tar")
    selected = {
        "tools/release.json": "toolReleaseSHA256",
        "OFFLINE.json": "offlineManifestSHA256",
        "payload/Browser.qcow2": "imageSHA256",
        "payload/EmptyProfiles.qcow2": "templateSHA256",
    }
    size_keys = {"tools/release.json": "releaseBytes", "OFFLINE.json": "offlineManifestBytes",
                 "payload/Browser.qcow2": "imageBytes", "payload/EmptyProfiles.qcow2": "templateBytes"}
    sizes = {}
    kit.require(kit.plain(path).stat().st_size == pins["bytes"], "Unexpected package size.")
    seen, digests, records = set(), {}, {}
    with path.open("rb") as source:
        raw = Measured(source)
        with tarfile.open(mode="r|", fileobj=raw, bufsize=1 << 20) as tar:
            for item in tar:
                kit.require(len(seen) < 64 and item.name not in seen and (item.isfile() or item.isdir()) and
                            (item.name == root or item.name.startswith(root + "/")), "Unexpected member.")
                seen.add(item.name)
                leaf = item.name.removeprefix(root + "/")
                if leaf not in selected:
                    continue
                size_key = size_keys[leaf]
                kit.require(item.isfile() and 0 < item.size < pins["bytes"] and
                            (size_key not in pins or item.size == pins[size_key]), "Invalid guest item.")
                sizes[size_key] = item.size
                digest = hashlib.sha256()
                with tar.extractfile(item) as stream:
                    if leaf.endswith(".json"):
                        kit.require(item.size <= 1048576, "Unexpected manifest size.")
                        records[leaf] = stream.read()
                        digest.update(records[leaf])
                    else:
                        while chunk := stream.read(1 << 20):
                            digest.update(chunk)
                digests[selected[leaf]] = digest.hexdigest()
        while raw.read(1 << 20):
            pass
    kit.require(raw.bytes == pins["bytes"] and raw.sha.hexdigest() == pins["archiveSHA256"],
                "Original tar digest mismatch.")
    kit.require(digests.keys() == set(selected.values()) and
                all(digests[k] == pins[k] for k in digests), "Missing or changed guest inputs.")
    return records, sizes, digests, len(seen)


def validate_records(pins, release, summary):
    # Keep the read-only release check aligned with the native OfflineMedia import.
    entries = summary["files"]
    kit.require(release["schema"] == "ynx-linux-host-v1" and summary["schema"] == "ynx-linux-offline-v1" and
                release["guest"] == pins["guestVersion"] and release["version"] == summary["version"] == pins["version"] and
                release["sourceBuildRecordSHA256"] == pins["sourceBuildRecordSHA256"] and
                release["applicationDebSHA256"] == pins["applicationDebSHA256"] and
                release["imageSHA256"] == entries["payload/Browser.qcow2"] == pins["imageSHA256"] and
                release["templateSHA256"] == entries["payload/EmptyProfiles.qcow2"] == pins["templateSHA256"] and
                type(release["profileSchema"]) is int and type(summary["profileSchema"]) is int and
                release["profileSchema"] == summary["profileSchema"] == pins["profileSchema"] and
                release["guestArchitecture"] == summary["guestArchitecture"] == pins["guestArchitecture"] and
                summary["releaseSHA256"] == entries["tools/release.json"] == pins["toolReleaseSHA256"] and
                summary["personalProfilesIncluded"] is False,
                "Guest release contract mismatch.")


def check(path, guest=None):
    catalog = kit.manifest(kit.HERE / "supply.json", kit.SUPPLY_SHA)
    releases = kit.reviewed_guests(catalog)
    expected = kit.resolve_release(releases, guest)
    pins = releases[expected]
    records, _, digests, count = measure(path, pins)
    release = json.loads(records["tools/release.json"])
    summary = json.loads(records["OFFLINE.json"])
    validate_records(pins, release, summary)
    return dict(archiveSHA256=pins["archiveSHA256"], bytes=pins["bytes"], guest=release["guest"],
                guestRelease=expected, memberCount=count, **digests, installed=False, guestStarted=False)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--guest")
    parser.add_argument("bundle", type=Path)
    args = parser.parse_args()
    print(json.dumps(check(args.bundle, args.guest), sort_keys=True))
