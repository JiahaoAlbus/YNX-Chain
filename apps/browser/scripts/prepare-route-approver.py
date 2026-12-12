#!/usr/bin/env python3
"""Prepare a pinned RouteApprovalChannel.swift for an authorized macOS release build."""
import argparse
from contextlib import contextmanager
import ctypes
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import stat
import subprocess
import sys
import tempfile

IDENTIFIER = "com.ynxweb4.browser.routeapproval"
SOURCE_NAME = "RouteApprovalChannel.swift"
EMPTY = b"    private static let reviewed: [ReviewedApprover] = []\n"
DIR_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC


class Refused(ValueError):
    pass


@contextmanager
def directory_fd(directory):
    path = Path(directory).absolute()
    if ".." in path.parts:
        raise Refused("Parent traversal is not a reviewed path")
    fd = os.open("/", DIR_FLAGS)
    try:
        for component in path.parts[1:]:
            child = os.open(component, DIR_FLAGS, dir_fd=fd)
            os.close(fd)
            fd = child
        yield fd
    finally:
        os.close(fd)


def stamp(info):
    return (info.st_dev, info.st_ino, info.st_mode, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def snapshot(path, expected, *, limit=None, destination=None):
    if not re.fullmatch(r"[0-9a-f]{64}", expected):
        raise Refused("Expected a lowercase reviewed SHA-256")
    content = bytearray()
    hashed = hashlib.sha256()
    count = 0
    with directory_fd(path.parent) as parent:
        flags = os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW | os.O_CLOEXEC
        with os.fdopen(os.open(path.name, flags, dir_fd=parent), "rb") as src:
            info = os.fstat(src.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_size == 0 or (limit is not None and info.st_size > limit):
                raise Refused("Expected a nonempty regular file within the input size limit")
            for chunk in iter(lambda: src.read(1024 * 1024), b""):
                count += len(chunk)
                if count > info.st_size:
                    raise Refused("Input grew during review")
                hashed.update(chunk)
                if destination is None:
                    content.extend(chunk)
                else:
                    destination.write(chunk)
            if count != info.st_size or stamp(os.fstat(src.fileno())) != stamp(info):
                raise Refused("Input changed during review")
            if hashed.hexdigest() != expected:
                raise Refused(f"Reviewed SHA-256 mismatch for {path.name}")
    return bytes(content), stamp(info)


def unchanged(path, original):
    with directory_fd(path.parent) as parent:
        if stamp(os.stat(path.name, dir_fd=parent, follow_symlinks=False)) != original:
            raise Refused(f"Reviewed input was replaced or changed: {path.name}")


def system_tool(argv, reason):
    # No signing, launching the issuer, identities lookup or access to its private key.
    result = subprocess.run(argv, check=False, stdin=subprocess.DEVNULL, capture_output=True,
                            timeout=40, env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"})
    if result.returncode != 0:
        raise Refused(f"{reason} (exit {result.returncode})")
    return result


def inspect_issuer(path, team, requested_arch):
    if not re.fullmatch(r"[A-Z0-9]{10}", team):
        raise Refused("Expected the reviewed ten-character Apple Team ID")
    requirement = (f'anchor apple generic and identifier "{IDENTIFIER}" and certificate leaf[subject.OU] = "{team}"'
                   ' and certificate 1[field.1.2.840.113635.100.6.2.6] exists'
                   ' and certificate leaf[field.1.2.840.113635.100.6.1.13] exists')
    system_tool(["/usr/bin/codesign", "--verify", "--strict", "--all-architectures", "-R=" + requirement, str(path)],
                "Issuer signature, Developer ID, Team or signing identifier rejected")
    arches = system_tool(["/usr/bin/lipo", "-archs", str(path)], "Cannot inspect issuer architectures").stdout.decode().split()
    if not arches or len(set(arches)) != len(arches) or not all(re.fullmatch(r"[A-Za-z0-9_.]+", a) for a in arches):
        raise Refused("Unexpected issuer architectures")
    headers = system_tool(["/usr/bin/otool", "-arch", "all", "-hv", str(path)], "Cannot inspect Mach headers").stdout
    rows = [line.split() for line in headers.splitlines() if line.lstrip().startswith((b"MH_MAGIC", b"MH_CIGAM"))]
    if len(rows) != len(arches) or any(len(row) < 5 or row[4] != b"EXECUTE" for row in rows):
        raise Refused("Each issuer slice must be a Mach-O executable")
    if requested_arch is None and len(arches) != 1:
        raise Refused("Select the installed issuer architecture for this single-CDHash binding")
    arch = requested_arch or arches[0]
    if arch not in arches:
        raise Refused("Selected architecture is absent from the issuer")
    display = system_tool(["/usr/bin/codesign", "--display", "--verbose=4", "--architecture", arch, str(path)],
                          "Cannot read verified issuer CodeDirectory").stderr.decode("utf-8")
    def field(name):
        matches = re.findall("^" + name + r"=([^\r\n]+)$", display, flags=re.MULTILINE)
        if len(matches) != 1:
            raise Refused(f"Missing or ambiguous signature field {name}")
        return matches[0]

    code_hash = field("CDHash")
    if (field("TeamIdentifier") != team or field("Identifier") != IDENTIFIER
            or not re.fullmatch(r"[0-9a-f]{40}", code_hash)):
        raise Refused("Verified issuer display identity disagrees with the reviewed binding")
    return arch, code_hash


def validate_public_key(key):
    if len(key) != 32 or key == bytes(32):
        raise Refused("Expected a nonzero, raw 32-byte Ed25519 public key")


def prepare_source(source, team, code_hash, key):
    validate_public_key(key)
    if not re.fullmatch(r"[A-Z0-9]{10}", team) or not re.fullmatch(r"[0-9a-f]{40}", code_hash):
        raise Refused("Invalid reviewed signature fields")
    marker = b"    private static let reviewed: [ReviewedApprover]"
    if source.splitlines(keepends=True).count(EMPTY) != 1 or source.count(marker) != 1:
        raise Refused("Expected exactly one empty ReviewedApprover table in the pinned source")
    key_bytes = ", ".join(f"0x{b:02x}" for b in key)
    item = (f'    private static let reviewed: [ReviewedApprover] = [\n'
            f'        .init(team: "{team}", identifier: "{IDENTIFIER}",\n'
            f'              codeHash: "{code_hash}", publicKey: Data([{key_bytes}]))\n    ]\n')
    return source.replace(EMPTY, item.encode("ascii"), 1)


def publish(parent, name, source, manifest):
    # Publish the source and its exact manifest together. RENAME_EXCL never replaces
    # an existing destination, including an empty directory or a dangling symlink.
    temporary = ".route-review-" + secrets.token_hex(16)
    os.mkdir(temporary, 0o700, dir_fd=parent)
    stage = os.open(temporary, DIR_FLAGS, dir_fd=parent)
    installed = False
    created = []
    try:
        for filename, data in ((SOURCE_NAME, source), ("binding.json", manifest)):
            flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
            with os.fdopen(os.open(filename, flags, 0o600, dir_fd=stage), "wb") as f:
                created.append(filename)
                f.write(data)
                f.flush()
                os.fsync(f.fileno())
        rename = ctypes.CDLL(None, use_errno=True).renameatx_np
        rename.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
        rename.restype = ctypes.c_int
        if rename(parent, os.fsencode(temporary), parent, os.fsencode(name), 0x4) != 0:
            error = ctypes.get_errno()
            raise OSError(error, os.strerror(error))
        installed = True
    finally:
        if not installed:
            for filename in created:
                os.unlink(filename, dir_fd=stage)
        os.close(stage)
        if not installed:
            os.rmdir(temporary, dir_fd=parent)


def prepare(args):
    if sys.platform != "darwin":
        raise Refused("macOS signature verification is required")
    if args.source.name != SOURCE_NAME:
        raise Refused(f"Expected the original {SOURCE_NAME}")
    if not re.fullmatch(r"[A-Z0-9]{10}", args.team_id):
        raise Refused("Expected the reviewed ten-character Apple Team ID")
    out = args.output_directory.absolute()
    if not out.name or out.name == "..":
        raise Refused("A fresh output directory is required")
    with directory_fd(out.parent) as parent:
        try:
            os.stat(out.name, dir_fd=parent, follow_symlinks=False)
        except FileNotFoundError:
            pass
        else:
            raise Refused("Output already exists")
        source, source_id = snapshot(args.source, args.source_sha256, limit=4 * 1024 * 1024)
        key, key_id = snapshot(args.public_key, args.public_key_sha256, limit=32)
        validate_public_key(key)
        with tempfile.TemporaryDirectory(prefix="ynx-review-issuer-") as private:
            copy = Path(private) / "issuer"
            with copy.open("xb") as output:
                _, issuer_id = snapshot(args.issuer_executable, args.issuer_sha256, destination=output)
            if not issuer_id[2] & 0o111:
                raise Refused("The reviewed issuer input is not executable")
            copy.chmod(0o500)
            before = stamp(copy.stat())
            arch, code_hash = inspect_issuer(copy, args.team_id, args.architecture)
            if stamp(copy.lstat()) != before:
                raise Refused("Issuer snapshot changed during signature verification")
        generated = prepare_source(source, args.team_id, code_hash, key)
        manifest = {
            "schema": "YNX_REVIEWED_ROUTE_APPROVER_1", "sourceName": SOURCE_NAME,
            "sourceSHA256": args.source_sha256, "generatedSourceSHA256": digest(generated),
            "issuerSHA256": args.issuer_sha256, "issuerArchitecture": arch,
            "teamID": args.team_id, "identifier": IDENTIFIER, "codeDirectoryHash": code_hash,
            "approvalPublicKeySHA256": args.public_key_sha256,
        }
        for path, identity in [(args.source, source_id), (args.public_key, key_id), (args.issuer_executable, issuer_id)]:
            unchanged(path, identity)
        with directory_fd(out.parent) as current:
            if not os.path.samestat(os.fstat(current), os.fstat(parent)):
                raise Refused("Output parent changed during review")
        publish(parent, out.name, generated, (json.dumps(manifest, indent=2) + "\n").encode())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("source", "issuer-executable", "public-key", "output-directory"):
        parser.add_argument("--" + name, type=Path, required=True)
    for name in ("source-sha256", "issuer-sha256", "public-key-sha256", "team-id"):
        parser.add_argument("--" + name, required=True)
    parser.add_argument("--architecture", help="Issuer slice on the destination Mac, required for universal binaries")
    try:
        prepare(parser.parse_args())
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        parser.exit(1, f"Review refused: {error}\n")


if __name__ == "__main__":
    main()
