#!/usr/bin/env python3
"""Create or verify the private, commit-pinned source snapshot for the normal Browser build."""
import argparse
import ctypes
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import runpy
import stat
import subprocess
import tempfile

review = runpy.run_path(str(Path(__file__).resolve().with_name("prepare-route-approver.py")))
digest, snapshot, refused = review["digest"], review["snapshot"], review["Refused"]
ROOT = Path("apps/browser")
SOURCE = ROOT / "native/Sources/YNXBrowserCore/RouteApprovalChannel.swift"
PLIST = ROOT / "native/AppBundle/Info.plist"
BUILD = ROOT / "scripts/build-macos-app.sh"
ROOTS = tuple(str(ROOT / name) for name in ("native", "scripts", "privacy-routing"))
TEAM = "YNXReviewedTeamIdentifier"
STAGE_SCHEMA = "YNX_APPROVER_BUILD_SOURCE_2"
RELEASE_SCHEMA = "YNX_ROUTE_RELEASE_INPUTS_1"
RELEASE_FIELDS = {
    "repository": "repository", "sourceCommit": "source_commit", "sourceSHA256": "source_sha256",
    "buildNumber": "build_number", "teamID": "team_id", "issuerExecutable": "issuer_executable",
    "issuerSHA256": "issuer_sha256", "publicKey": "public_key", "publicKeySHA256": "public_key_sha256",
    "reviewPublicKeySHA256": "review_public_key_sha256",
}


def git(repo, *args):
    return ["/usr/bin/git", "--no-replace-objects", "-C", str(repo), *args]


def tree_files(repo, commit):
    if not re.fullmatch(r"(?:[0-9a-f]{40}|[0-9a-f]{64})", commit):
        raise refused("Supply a full reviewed commit ID")
    if subprocess.check_output(git(repo, "cat-file", "-t", commit)).strip() != b"commit":
        raise refused("The fixed Git object is not a commit")
    raw = subprocess.check_output(git(repo, "ls-tree", "-rz", commit, "--", *ROOTS))
    files = {}
    for line in raw.split(b"\0"):
        if not line:
            continue
        entry, path = line.split(b"\t", 1)
        mode, kind, oid = entry.decode("ascii").split()
        name = Path(path.decode("utf-8"))
        if (mode not in ("100644", "100755") or kind != "blob" or name.is_absolute()
                or {"..", ".git", ".build", ".swiftpm"} & set(name.parts)):
            raise refused("Unexpected link, build cache or non-source entry in pinned source tree")
        files[name] = (mode, oid)
    if not all(p in files for p in (SOURCE, PLIST, BUILD, ROOT / "native/Package.swift")):
        raise refused("Commit lacks the normal Browser build inputs")
    return files


def checkout(repo, commit, destination):
    files = tree_files(repo, commit)
    expected = {}
    # cat-file reads the named blobs without clean/smudge filters, checkout hooks,
    # Git LFS expansion, export substitutions, working tree files or build caches.
    with subprocess.Popen(git(repo, "cat-file", "--batch"), stdin=subprocess.PIPE, stdout=subprocess.PIPE) as reader:
        try:
            for name, (mode, oid) in files.items():
                reader.stdin.write(oid.encode() + b"\n")
                reader.stdin.flush()
                header = reader.stdout.readline().split()
                if len(header) != 3 or header[:2] != [oid.encode(), b"blob"]:
                    raise refused("Unreadable pinned source blob")
                target = destination / name
                target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                hashed = hashlib.sha256()
                object_hash = hashlib.new("sha1" if len(oid) == 40 else "sha256", b"blob " + header[2] + b"\0")
                with target.open("xb") as out:
                    remaining = int(header[2])
                    while remaining:
                        chunk = reader.stdout.read(min(remaining, 1024 * 1024))
                        if not chunk:
                            raise refused("Truncated source blob")
                        remaining -= len(chunk)
                        out.write(chunk)
                        object_hash.update(chunk)
                        hashed.update(chunk)
                if object_hash.hexdigest() != oid:
                    raise refused("Source bytes differ from their Git object ID")
                expected[str(name)] = {"sha256": hashed.hexdigest(), "executable": mode == "100755"}
                if reader.stdout.read(1) != b"\n":
                    raise refused("Truncated Git stream")
                target.chmod(0o700 if mode == "100755" else 0o600)
        finally:
            reader.stdin.close()
        if reader.wait() != 0:
            raise refused("Cannot finish reading the fixed commit")
    return expected


def verify_peer_info(info, team, decision, reviewer):
    if (not isinstance(info, dict) or info.get("CFBundleIdentifier") != review["IDENTIFIER"]
            or info.get(TEAM) != team or info.get("YNXDecisionPublicKeySHA256") != decision
            or not re.fullmatch(r"[0-9a-f]{64}", reviewer) or reviewer == decision
            or info.get("YNXReviewPublicKeySHA256") != reviewer):
        raise refused("Embedded issuer Team, identifier, decision or separate review key disagrees")


def embedded_issuer(args, work):
    binary = work / "issuer.macho"
    with binary.open("xb") as stream:
        _, stamp = snapshot(args.issuer_executable, args.issuer_sha256, destination=stream)
    run = review["system_tool"]
    archs = run(["/usr/bin/lipo", "-archs", str(binary)], "Cannot inspect issuer slices").stdout.decode().split()
    if not archs or any(not re.fullmatch(r"[A-Za-z0-9_.]+", arch) for arch in archs):
        raise refused("Invalid issuer architecture list")
    for index, arch in enumerate(archs):
        thin = binary
        if len(archs) > 1:
            thin = work / ("slice-" + str(index))
            run(["/usr/bin/lipo", str(binary), "-thin", arch, "-output", str(thin)], "Cannot read issuer slice")
        headers = run(["/usr/bin/otool", "-l", str(thin)], "Cannot inspect issuer load commands").stdout
        sections = re.findall(rb"(?m)^Section\n\s*sectname __info_plist\n\s*segname __TEXT\n"
                              rb"\s*addr 0x[0-9a-fA-F]+\n\s*size (0x[0-9a-fA-F]+)\n\s*offset ([0-9]+)$", headers)
        if len(sections) != 1:
            raise refused("Expected exactly one __TEXT,__info_plist in each issuer architecture")
        length, offset = int(sections[0][0], 16), int(sections[0][1])
        if not 0 < length <= 4 * 1024 * 1024 or offset + length > thin.stat().st_size:
            raise refused("Invalid issuer property-list section bounds")
        with thin.open("rb") as stream:
            stream.seek(offset)
            raw = stream.read(length)
        info = plistlib.loads(raw if raw.startswith(b"bplist00") else raw.rstrip(b"\0"))
        verify_peer_info(info, args.team_id, args.public_key_sha256, args.review_public_key_sha256)
        if info.get("CFBundleVersion") != str(args.build_number):
            raise refused("Signed approval service build does not match the Browser build")
    return stamp


def positive_build_number(value):
    if not re.fullmatch(r"[1-9][0-9]*", value):
        raise argparse.ArgumentTypeError("supply the positive decimal build number approved for this release")
    return int(value)


def bind_template(raw, team, build_number):
    if not re.fullmatch(r"[A-Z0-9]{10}", team):
        raise refused("Invalid approved Team")
    if type(build_number) is not int or build_number < 1:
        raise refused("Expected an explicit positive release build number")
    info = plistlib.loads(raw)
    if (not isinstance(info, dict) or info.get("CFBundleIdentifier") != "com.ynxweb4.browser.macos"
            or info.get("CFBundleExecutable") != "YNXBrowserNative"
            or any(k.startswith(("YNXPublic", "YNXInteractive")) for k in info)):
        raise refused("Expected the normal Browser template")
    if TEAM in info and info[TEAM] != team:
        raise refused("A different Team is already present in the pinned normal template")
    if TEAM in info and info.get("CFBundleVersion") == str(build_number):
        return raw
    info[TEAM] = team
    info["CFBundleVersion"] = str(build_number)
    return plistlib.dumps(info, fmt=plistlib.FMT_XML, sort_keys=False)


def verify_build_identity(source, manifest):
    number = manifest.get("buildNumber")
    raw, _ = snapshot(source / PLIST, manifest["templateOutputSHA256"], limit=4 * 1024 * 1024)
    if (manifest["templateOutputSHA256"] != manifest["files"][str(PLIST)]["sha256"]
            or bind_template(raw, manifest["teamID"], number) != raw):
        raise refused("Staged template does not match the approved Team and build number")


def check_stage(source, expected, *, after_build=False):
    # SwiftPM can pick up an extra .swift source without touching an existing
    # file. Check names as well as hashes. Only the normal build cache is ignored.
    seen = set()
    for base, dirs, names in os.walk(source, followlinks=False):
        here = Path(base)
        if any((here / d).is_symlink() for d in dirs):
            raise refused("Unexpected symlink in staged source")
        if here == source / ROOT / "native" and ".build" in dirs:
            if not after_build:
                raise refused("A pre-build source stage must have a fresh SwiftPM cache")
            dirs.remove(".build")
        for name in names:
            path = here / name
            rel = str(path.relative_to(source))
            info = path.lstat()
            if (rel not in expected or not stat.S_ISREG(info.st_mode) or digest(path.read_bytes()) != expected[rel]["sha256"]
                    or bool(info.st_mode & 0o111) != expected[rel]["executable"]):
                raise refused(f"Unexpected staged file, mode or digest: {rel}")
            seen.add(rel)
    if seen != set(expected):
        raise refused("Missing staged source file")


def unique_fields(pairs):
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise refused("Duplicate release manifest field")
    return fields


def load_release_manifest(args):
    raw, stamp = snapshot(args.manifest, args.manifest_sha256, limit=65536)
    fields = json.loads(raw, object_pairs_hook=unique_fields)
    if not isinstance(fields, dict) or fields.pop("schema", None) != RELEASE_SCHEMA:
        raise refused("Unexpected release input schema")
    architecture = fields.pop("architecture", None)
    if architecture is not None and (not isinstance(architecture, str) or not re.fullmatch(r"[A-Za-z0-9_.]+", architecture)):
        raise refused("Invalid issuer architecture")
    if fields.keys() != RELEASE_FIELDS.keys():
        raise refused("Missing or unknown release input field")
    values = {name: fields[key] for key, name in RELEASE_FIELDS.items()}
    if type(values["build_number"]) is not int or values["build_number"] < 1:
        raise refused("Expected an explicit positive release build number")
    if any(not isinstance(value, str) or not value for key, value in values.items() if key != "build_number"):
        raise refused("Expected nonempty release input strings")
    for key in ("repository", "issuer_executable", "public_key"):
        path = Path(values[key])
        if not path.is_absolute() or path != path.resolve(strict=True):
            raise refused("Release input paths must be absolute and contain no symlinks or parent traversal")
        values[key] = path
    return argparse.Namespace(**values, architecture=architecture), stamp


def load_prepared(args):
    binding_file = args.prepared_directory / "binding.json"
    channel_file = args.prepared_directory / review["SOURCE_NAME"]
    binding, binding_id = snapshot(binding_file, args.binding_sha256, limit=65536)
    record = json.loads(binding)
    generated, generated_id = snapshot(channel_file, record["generatedSourceSHA256"], limit=4 * 1024 * 1024)
    if (record["schema"] != "YNX_REVIEWED_ROUTE_APPROVER_1" or record["teamID"] != args.team_id
            or record["identifier"] != review["IDENTIFIER"] or record["issuerSHA256"] != args.issuer_sha256
            or record["approvalPublicKeySHA256"] != args.public_key_sha256):
        raise refused("Reviewed manifest does not match the independently supplied peer, Team and key")
    args.source_sha256 = record["sourceSHA256"]
    args.architecture = record["issuerArchitecture"]
    return (binding, generated), [(binding_file, binding_id), (channel_file, generated_id)]


def run(args):
    out = args.output_directory.absolute()
    if out.parent.resolve(strict=True) != out.parent or out.is_symlink():
        raise refused("A real, nonsymlink output path is required")
    if args.action == "verify":
        data, _ = snapshot(out / "stage.json", args.stage_sha256, limit=16 * 1024 * 1024)
        manifest = json.loads(data)
        if manifest["schema"] != STAGE_SCHEMA:
            raise refused("Expected a release staging receipt with an explicitly approved build number")
        if (out / "source").is_symlink() or not (out / "source").is_dir():
            raise refused("Missing staged source directory")
        snapshot(out / "binding.json", manifest["bindingSHA256"], limit=65536)
        check_stage(out / "source", manifest["files"], after_build=args.after_build)
        verify_build_identity(out / "source", manifest)
        return
    if out.exists():
        raise refused("Output already exists")
    release_sha = None
    previous = None
    if args.action == "release-manifest":
        release_sha = args.manifest_sha256
        manifest_file = args.manifest
        args, manifest_id = load_release_manifest(args)
        input_stamps = [(manifest_file, manifest_id)]
    else:
        if out.is_relative_to(args.prepared_directory.resolve()):
            raise refused("Cannot stage inside the prepared input")
        previous, input_stamps = load_prepared(args)
    if out.is_relative_to(args.repository.resolve()):
        raise refused("Cannot stage inside the source repository")
    _, public_key_id = snapshot(args.public_key, args.public_key_sha256, limit=32)
    with tempfile.TemporaryDirectory(dir=out.parent, prefix=".stage-review-") as tmp:
        work = Path(tmp)
        ready = work / "ready"
        ready.mkdir(mode=0o700)
        source = ready / "source"
        expected = checkout(args.repository, args.source_commit, source)
        template = source / PLIST
        original_plist = template.read_bytes()
        if (expected[str(PLIST)]["sha256"] != digest(original_plist)
                or expected[str(SOURCE)]["sha256"] != args.source_sha256):
            raise refused("Reviewed original source or template differs from pinned commit")
        sealed_plist = bind_template(original_plist, args.team_id, args.build_number)
        # Both entry points prepare once against the exact committed Swift preimage.
        args.source = source / SOURCE
        args.output_directory = work / "reproduced"
        review["prepare"](args)
        issuer_id = embedded_issuer(args, work)
        binding = (args.output_directory / "binding.json").read_bytes()
        generated = (args.output_directory / review["SOURCE_NAME"]).read_bytes()
        if previous is not None and previous != (binding, generated):
            raise refused("Reviewed source or manifest cannot be reproduced from the fixed commit")
        (source / SOURCE).write_bytes(generated)
        template.write_bytes(sealed_plist)
        expected[str(SOURCE)]["sha256"] = digest(generated)
        expected[str(PLIST)]["sha256"] = digest(sealed_plist)
        manifest = {"schema": STAGE_SCHEMA, "sourceCommit": args.source_commit, "buildNumber": args.build_number,
                    "bindingSHA256": digest(binding), "templateInputSHA256": digest(original_plist),
                    "templateOutputSHA256": digest(sealed_plist), "teamID": args.team_id,
                    "issuerReviewPublicKeySHA256": args.review_public_key_sha256, "files": expected}
        if release_sha is not None:
            manifest["releaseManifestSHA256"] = release_sha
        (ready / "binding.json").write_bytes(binding)
        receipt = (json.dumps(manifest, sort_keys=True, indent=2) + "\n").encode()
        (ready / "stage.json").write_bytes(receipt)
        check_stage(source, expected)
        verify_build_identity(source, manifest)
        for path, input_id in input_stamps:
            review["unchanged"](path, input_id)
        review["unchanged"](args.issuer_executable, issuer_id)
        review["unchanged"](args.public_key, public_key_id)
        rename = ctypes.CDLL(None, use_errno=True).renamex_np
        rename.argtypes = (ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint)
        if rename(os.fsencode(ready), os.fsencode(out), 4) != 0:  # RENAME_EXCL
            error = ctypes.get_errno()
            raise OSError(error, os.strerror(error))
        print("stageSHA256", digest(receipt))


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    commands = cli.add_subparsers(dest="action", required=True)
    stage = commands.add_parser("stage")
    stage.add_argument("--build-number", required=True, type=positive_build_number, help="Build number approved for this release")
    for key in ("repository", "prepared-directory", "issuer-executable", "public-key", "output-directory"):
        stage.add_argument("--" + key, type=Path, required=True)
    for key in ("source-commit", "binding-sha256", "team-id", "issuer-sha256", "public-key-sha256", "review-public-key-sha256"):
        stage.add_argument("--" + key, required=True)
    release = commands.add_parser("release-manifest", help="Prepare and stage from one reviewed JSON document",
                                  description=f"JSON schema {RELEASE_SCHEMA}. Required fields: "
                                  + ", ".join(RELEASE_FIELDS) + ". Optional: architecture. Use absolute "
                                  "paths, a JSON integer buildNumber and the SHA-256 of the reviewed manifest bytes.")
    release.add_argument("--manifest", type=Path, required=True)
    release.add_argument("--manifest-sha256", required=True, help="Independently reviewed lowercase SHA-256")
    release.add_argument("--output-directory", type=Path, required=True)
    verify = commands.add_parser("verify")
    verify.add_argument("--output-directory", type=Path, required=True)
    verify.add_argument("--stage-sha256", required=True)
    verify.add_argument("--after-build", action="store_true", help="Allow the SwiftPM build-cache directory")
    try:
        run(cli.parse_args())
    except (KeyError, OSError, ValueError, subprocess.SubprocessError, plistlib.InvalidFileException) as e:
        cli.exit(1, f"Staging refused: {e}\n")


if __name__ == "__main__":
    main()
