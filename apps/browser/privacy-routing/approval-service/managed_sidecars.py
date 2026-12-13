#!/usr/bin/env python3
"""Prepare or inspect one offline sidecar. Does not sign, install, or launch it."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import stat
import struct
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
SERVICE = "com.ynxweb4.browser.routeapproval"
ROLES = {"manager": ("ynx-managed-decision-key", SERVICE + ".managed-key"),
         "intake": ("evidence-intake", SERVICE + ".evidence-intake")}


class Refused(Exception):
    pass


def require(ok, reason):
    if not ok:
        raise Refused(reason)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def valid(value):
    return isinstance(value, str) and bool(re.fullmatch("[a-f0-9]{64}", value)) and value != "0"*64


def raw_json(data):
    return (json.dumps(data, sort_keys=True, indent=2) + "\n").encode()


def decode(data):
    def unique(items):
        require(len(dict(items)) == len(items), "ambiguous-json")
        return dict(items)
    result = json.loads(data, object_pairs_hook=unique)
    require(type(result) is dict, "invalid-receipt")
    return result


def snapshot(path, pin, *, limit=134217728, executable=False):
    require(valid(pin) and path.is_absolute() and path.resolve(strict=True) == path, "bad-input")
    fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_CLOEXEC | os.O_NOFOLLOW)
    with os.fdopen(fd, "rb") as file:
        meta = os.fstat(fd)
        require(stat.S_ISREG(meta.st_mode) and meta.st_nlink == 1 and not meta.st_mode & 0o7022 and
                (not executable or meta.st_mode & 0o100) and 0 < meta.st_size <= limit, "unsafe-input")
        raw = file.read(meta.st_size+1)
        for st in (os.fstat(fd), path.lstat()):
            require((meta.st_dev, meta.st_ino, meta.st_ctime_ns, meta.st_size) ==
                    (st.st_dev, st.st_ino, st.st_ctime_ns, st.st_size), "input-changed")
    require(len(raw) == meta.st_size and sha(raw) == pin, "digest-mismatch")
    return raw


def write_new(path, raw, executable=False):
    fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_WRONLY | os.O_CLOEXEC,
                 0o700 if executable else 0o600)
    with os.fdopen(fd, "wb") as f:
        require(f.write(raw) == len(raw), "short-write")
        f.flush()
        os.fsync(fd)


def image_hash(raw):
    # arm64 macOS linker outputs a signature slot. Ignore only the signed
    # tail and the exact size fields which codesign is expected to change.
    # Never strip a binary or accept changes to instructions/dylibs/offsets.
    require(32 <= len(raw) <= 134217728, "image-size")
    magic, arch, _, kind, count, size, _, _ = struct.unpack_from("<8I", raw)
    require((magic, arch, kind) == (0xfeedfacf, 0x0100000c, 2) and 2 <= count <= 512 and
            16 <= size <= len(raw)-32, "arm64-executable-required")
    pos, last = 32, 32 + size
    link = signature = None
    for _ in range(count):
        require(pos + 8 <= last, "truncated-load-command")
        cmd, length = struct.unpack_from("<II", raw, pos)
        require(length >= 8 and length % 8 == 0 and pos + length <= last, "invalid-load-command")
        if cmd == 0x1d:
            require(signature is None and length == 16, "ambiguous-code-signature")
            signature = pos
        if cmd == 0x19:
            require(length >= 72, "truncated-segment")
            if raw[pos+8:pos+24].rstrip(b"\0") == b"__LINKEDIT":
                require(link is None and length == 72, "ambiguous-linkedit")
                link = pos
        pos += length
    require(pos == last and link is not None and signature is not None, "missing-signature-slot")
    offset, amount = struct.unpack_from("<II", raw, signature+8)
    vmsize, fileoff, filesize = struct.unpack_from("<QQQ", raw, link+32)
    require(last <= fileoff <= offset < len(raw) and offset + amount == len(raw)
            and fileoff + filesize == len(raw) and filesize <= vmsize <= filesize + 65536,
            "invalid-linkedit-tail")
    image = bytearray(raw[:offset])
    for start, length in ((signature+12, 4), (link+32, 8), (link+48, 8)):
        image[start:start+length] = bytes(length)
    return sha(image)


def run(argv, work):
    result = subprocess.run(argv, stdin=subprocess.DEVNULL, capture_output=True, cwd=work, timeout=120,
                            env={"PATH":"/usr/bin:/bin", "LC_ALL":"C", "TMPDIR":str(work)})
    require(result.returncode == 0, "external-tool-refused")
    return result


def verify_signed(binary, team, role, work):
    ident = ROLES[role][1]
    rule = ('anchor apple generic and identifier "' + ident + '" and certificate leaf[subject.OU] = "' +
            team + '" and certificate 1[field.1.2.840.113635.100.6.2.6] exists'
            ' and certificate leaf[field.1.2.840.113635.100.6.1.13] exists')
    run(["/usr/bin/codesign", "--verify", "--strict", "--all-architectures", "-R=" + rule, binary], work)
    display = run(["/usr/bin/codesign", "--display", "--verbose=4", binary], work).stderr.decode()
    require(re.findall("^TeamIdentifier=(.+)$", display, re.M) == [team]
            and re.findall("^Identifier=(.+)$", display, re.M) == [ident]
            and re.search(r"flags=0x[0-9a-f]+\(runtime\)", display)
            and re.search(r"^Timestamp=.+$", display, re.M), "wrong-signature")
    codes = re.findall("^CDHash=([0-9a-f]{40})$", display, re.M)
    require(len(codes) == 1, "ambiguous-signature")
    entitlements = run(["/usr/bin/codesign", "--display", "--entitlements", "-", binary], work).stdout
    require(not entitlements or plistlib.loads(entitlements) == {}, "unexpected-entitlements")
    return codes[0]


def intake_metadata(raw, team):
    build = decode(raw)
    info = build["identity"]
    require(build["state"] == "AWAITING_DEVELOPER_ID" and info["CFBundleIdentifier"] == SERVICE
            and info["YNXReviewedTeamIdentifier"] == team
            and re.fullmatch(r"[1-9][0-9]{0,3}", info["CFBundleVersion"])
            and all(build[k] is False for k in ("installed", "activation", "approval"))
            and all(valid(build["inputs"][k]) for k in ("Evidence.swift","MeasurementScope.swift","EvidenceIntake.swift"))
            and all(valid(build["outputs"][k]) for k in ("ReleasePins.swift", "evidence-intake", SERVICE)),
            "not-a-release-build")
    decision, review = info["YNXDecisionPublicKeySHA256"], info["YNXReviewPublicKeySHA256"]
    require(valid(decision) and valid(review) and decision != review, "missing-independent-pins")
    return dict(buildNumber=info["CFBundleVersion"], decisionSHA256=decision, reviewSHA256=review,
                buildReceiptSHA256=sha(raw), pinsSourceSHA256=build["outputs"]["ReleasePins.swift"],
                intakeSHA256=build["outputs"]["evidence-intake"])


def prepare(opts, work):
    if opts.action == "prepare-manager":
        role = "manager"
        source = "ManagedDecisionKey.swift"
        raw = snapshot(HERE/source, opts.source_sha256, limit=1 << 20)
        write_new(work/source, raw)
        meta = dict(sourceSHA256=sha(raw))
        output = work/ROLES[role][0]
        run(["/usr/bin/xcrun", "swiftc", "-j1", "-parse-as-library", "-swift-version", "6",
             "-target", "arm64-apple-macosx15.0", "-module-cache-path", work/"cache", source,
             "-framework", "Security", "-framework", "CryptoKit", "-o", output], work)
        data = output.read_bytes()
    else:
        role = "intake"
        manifest = snapshot(opts.approval_build/"build.json", opts.build_sha256, limit=1 << 20)
        meta = intake_metadata(manifest, opts.team)
        data = snapshot(opts.approval_build/"evidence-intake", meta["intakeSHA256"], executable=True)
    name, ident = ROLES[role]
    receipt = dict(schema="P05_SIDECAR_INPUT_1", role=role, identifier=ident, team=opts.team, file=name,
                   unsignedSHA256=sha(data), codeImageSHA256=image_hash(data), inputs=meta, signedByReleaseOwner=False)
    return receipt, data


def receive(opts, work):
    raw = snapshot(opts.prepared/"sidecar.json", opts.receipt_sha256, limit=65536)
    prior = decode(raw)
    role = prior["role"]
    name, ident = ROLES[role]
    require(prior["schema"] == "P05_SIDECAR_INPUT_1" and prior["file"] == name and prior["identifier"] == ident
            and prior["team"] == opts.team and prior["signedByReleaseOwner"] is False
            and raw == raw_json(prior), "wrong-sidecar")
    baseline = snapshot(opts.prepared/name, prior["unsignedSHA256"], executable=True)
    signed = snapshot(opts.signed, opts.signed_sha256, executable=True)
    require(sha(baseline) != sha(signed) and image_hash(baseline) == prior["codeImageSHA256"] == image_hash(signed),
            "different-executable")
    write_new(work/name, signed, True)
    code = verify_signed(work/name, opts.team, role, work)
    require(snapshot(work/name, opts.signed_sha256, executable=True) == signed, "signature-check-race")
    return dict(schema="P05_SIDECAR_RECEIVED_1", inputReceiptSHA256=sha(raw), file=name, role=role,
                identifier=ident, signedSHA256=sha(signed), codeDirectoryHash=code,
                codeImageSHA256=image_hash(signed), installed=False, notarizationChecked=False), signed


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise Refused("invalid-command")


def main(argv):
    try:
        parser = Parser(description=__doc__, allow_abbrev=False)
        cmds = parser.add_subparsers(dest="action", required=True)
        for action in ("prepare-manager", "prepare-intake", "receive"):
            c = cmds.add_parser(action, allow_abbrev=False)
            c.add_argument("--output", type=Path, required=True)
            c.add_argument("--team", required=True)
            if action == "prepare-manager":
                c.add_argument("--source-sha256", required=True)
            elif action == "prepare-intake":
                c.add_argument("--approval-build", type=Path, required=True)
                c.add_argument("--build-sha256", required=True)
            else:
                c.add_argument("--prepared", type=Path, required=True)
                c.add_argument("--receipt-sha256", required=True)
                c.add_argument("--signed", type=Path, required=True)
                c.add_argument("--signed-sha256", required=True)
        opts = parser.parse_args(argv)
        require(sys.platform == "darwin" and os.getuid() == os.geteuid() != 0 and
                re.fullmatch("[A-Z0-9]{10}",opts.team), "unprivileged-release-only")
        out = opts.output
        require(out.is_absolute() and out.parent.resolve(strict=True) == out.parent and
                out.parent.stat().st_uid == os.getuid() and not out.parent.stat().st_mode & 0o077
                and out.name not in ("", ".", ".."), "private-canonical-output-parent-required")
        out.mkdir(mode=0o700)
        with tempfile.TemporaryDirectory(dir=out) as tmp:
            info, data = (receive if opts.action == "receive" else prepare)(opts,Path(tmp))
        write_new(out/info["file"],data,True)
        raw = raw_json(info)
        write_new(out/"sidecar.json",raw)
        print(json.dumps({"state":info["schema"],"receiptSHA256":sha(raw),"fileSHA256":sha(data)}))
        return 0
    except Exception as exc:
        print(str(exc) if isinstance(exc,Refused) else "sidecar-refused",file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
