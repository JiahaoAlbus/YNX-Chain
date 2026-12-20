"""Read the original uncompressed QA release once, without unpacking it.

This optional release check is independent of the Windows install path. Use a
known local build, never a user profile. No Python or Linux tools run from it.
"""
import hashlib
import importlib.util
import json
from pathlib import Path
import sys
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


def check(path):
    catalog = kit.manifest(kit.HERE / "supply.json", kit.SUPPLY_SHA)
    pins = catalog["offline"]
    root = pins["archive"].removesuffix(".tar")
    selected = {
        "tools/release.json": "toolReleaseSHA256",
        "OFFLINE.json": "offlineManifestSHA256",
        "payload/Browser.qcow2": "imageSHA256",
        "payload/EmptyProfiles.qcow2": "templateSHA256",
    }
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
                kit.require(item.isfile() and 0 < item.size <= pins["bytes"], "Invalid guest item.")
                digest = hashlib.sha256()
                with tar.extractfile(item) as stream:
                    if leaf.endswith(".json"):
                        kit.require(item.size <= 65536, "Unexpected manifest size.")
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
    kit.require(digests == {key: pins[key] for key in selected.values()}, "Missing or changed guest inputs.")
    release = json.loads(records["tools/release.json"])
    summary = json.loads(records["OFFLINE.json"])
    kit.require(release["guest"] == catalog["guest"] and release["version"] == summary["version"] and
                release["applicationDebSHA256"] == pins["applicationDebSHA256"] and
                release["imageSHA256"] == pins["imageSHA256"] and release["templateSHA256"] == pins["templateSHA256"] and
                release["profileSchema"] == 1 and release["guestArchitecture"] == "aarch64" and
                summary["releaseSHA256"] == pins["toolReleaseSHA256"] and summary["personalProfilesIncluded"] is False,
                "Guest release contract mismatch.")
    return dict(archiveSHA256=raw.sha.hexdigest(), bytes=raw.bytes, guest=release["guest"],
                memberCount=len(seen), **digests, installed=False, guestStarted=False)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("Supply one absolute path to the original local offline tar.")
    print(json.dumps(check(Path(sys.argv[1])), sort_keys=True))
