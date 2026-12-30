"""Read the original uncompressed QA release once, without unpacking it.

This optional release check is independent of the Windows install path. Use a
known local build, never a user profile. No Python or Linux tools run from it.
"""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import re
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


def envelope(path, pins):
    if path.suffix.lower() == ".deb":
        wrapper = pins.get("debianInstaller")
        kit.require(wrapper is not None, "No Debian installer reviewed for the requested guest.")
        return wrapper["bytes"], wrapper["sha256"], wrapper["dataTarOffset"], "./usr/lib/ynx-browser-vm-qa"
    return pins["bytes"], pins["archiveSHA256"], 0, pins["archive"].removesuffix(".tar")


def debian_offset(stream, size):
    """Parse only the outer ar framing. Never extract or run the control archive."""
    kit.require(stream.read(8) == b"!<arch>\n", "Missing Debian file signature.")
    for expected in (rb"debian-binary", rb"control\.tar(?:\.gz|\.xz|\.zst)?", rb"data\.tar"):
        header = stream.read(60)
        kit.require(len(header) == 60 and header.endswith(b"\x60\n") and
                    re.fullmatch(expected, header[:16].rstrip(b" ")) and
                    re.fullmatch(rb"[1-9][0-9]* *", header[48:58]), "Invalid Debian member.")
        length = int(header[48:58])
        if header[:16] == b"data.tar        ":
            kit.require(stream.bytes <= 1 << 20 and length == size - stream.bytes and length % 512 == 0,
                        "Expected a single final uncompressed Debian data archive.")
            return stream.bytes
        kit.require(stream.bytes + length + length % 2 <= 1 << 20, "Oversized Debian metadata.")
        contents = stream.read(length)
        kit.require(len(contents) == length and (not length % 2 or stream.read(1) == b"\n") and
                    (header[:16] != b"debian-binary   " or contents == b"2.0\n"), "Invalid Debian framing.")
    raise ValueError("Missing Debian data archive.")


def check_disk_header(header, system):
    # Match Guest.ValidateHeader before adding new installation candidates.
    def get(pos, length=4):
        return int.from_bytes(header[pos:pos + length], "big")
    kit.require(len(header) == 104 and get(0) == 0x514649fb and get(4) in (2, 3) and
                get(8, 8) == get(16) == get(32) == get(60) == 0 and
                (get(4) == 2 or not (get(72, 8) & ~8)) and
                (get(24, 8) == 12 << 30 if system else get(24, 8) > 0),
                "Unexpected guest disk header.")


def measure(path, pins, *, report_installer_offset=None):
    """Read only the four Windows inputs and hash the complete original wrapper."""
    size, digest_pin, offset, root = envelope(path, pins)
    selected = {
        "tools/release.json": "toolReleaseSHA256",
        "OFFLINE.json": "offlineManifestSHA256",
        "payload/Browser.qcow2": "imageSHA256",
        "payload/EmptyProfiles.qcow2": "templateSHA256",
    }
    size_keys = {"tools/release.json": "releaseBytes", "OFFLINE.json": "offlineManifestBytes",
                 "payload/Browser.qcow2": "imageBytes", "payload/EmptyProfiles.qcow2": "templateBytes"}
    sizes = {}
    kit.require(kit.plain(path).stat().st_size == size, "Unexpected package size.")
    seen, digests, records = set(), {}, {}
    with path.open("rb") as source:
        raw = Measured(source)
        if path.suffix.lower() == ".deb":
            actual = debian_offset(raw, size)
            kit.require(actual == offset or (offset is None and report_installer_offset is not None),
                        "Unexpected Debian data offset.")
            offset = actual
        with tarfile.open(mode="r|", fileobj=raw, bufsize=1 << 20) as tar:
            for item in tar:
                relative = item.name[2:] if offset and item.name.startswith("./") else item.name
                kit.require(len(seen) < 64 and item.name not in seen and item.type in (tarfile.REGTYPE, tarfile.DIRTYPE) and
                            not item.issparse() and "\\" not in item.name and ":" not in item.name and
                            ((offset and item.name == "." and item.isdir()) or
                             not any(part in ("", ".", "..") for part in relative.split("/"))) and
                            (item.name == root or item.name.startswith(root + "/") or
                             (offset and (item.name == "." or item.name.startswith("./")) and
                              ".." not in item.name.split("/"))), "Unexpected member.")
                seen.add(item.name)
                if not item.name.startswith(root + "/"):
                    continue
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
                        header = stream.read(104)
                        check_disk_header(header, leaf == "payload/Browser.qcow2")
                        digest.update(header)
                        while chunk := stream.read(1 << 20):
                            digest.update(chunk)
                digests[selected[leaf]] = digest.hexdigest()
        while raw.read(1 << 20):
            pass
    kit.require(raw.bytes == size and raw.sha.hexdigest() == digest_pin,
                "Original file digest mismatch.")
    kit.require(digests.keys() == set(selected.values()) and
                all(digests[k] == pins[k] for k in digests), "Missing or changed guest inputs.")
    if offset and report_installer_offset is not None:
        report_installer_offset(offset)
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
    size, digest, _, _ = envelope(path, pins)
    return dict(archiveSHA256=digest, bytes=size, guest=release["guest"],
                guestRelease=expected, memberCount=count, **digests, installed=False, guestStarted=False)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--guest")
    parser.add_argument("bundle", type=Path)
    args = parser.parse_args()
    print(json.dumps(check(args.bundle, args.guest), sort_keys=True))
