#!/usr/bin/env python3
"""Build the arm64 route approval daemon. Does not sign, install, activate or issue."""
import argparse
import hashlib
import json
import os
import plistlib
from pathlib import Path
import re
import stat
import subprocess
import tempfile

IDENTIFIER = "com.ynxweb4.browser.routeapproval"
SOURCE = Path(__file__).resolve().parent
SWIFT = ("ApprovalMain.swift", "ApprovalSession.swift", "ApprovalSource.swift", "Evidence.swift", "Peer.swift",
         "MeasurementScope.swift", "MeasurementSession.swift")
INPUTS = (*SWIFT, "PeerIdentity.h", "PeerIdentity.m", "build-approval.py", "EvidenceIntake.swift")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def public(path, expected):
    if not path.is_absolute() or path.resolve(strict=True) != path:
        raise ValueError("Expected the canonical absolute path to the approved public key")
    fd = os.open(path, os.O_RDONLY | os.O_CLOEXEC | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as f:
        s = os.fstat(fd)
        if not stat.S_ISREG(s.st_mode) or s.st_size != 32:
            raise ValueError("Expected exactly 32 raw public key bytes")
        data = f.read(33)
    if len(data) != 32 or not any(data) or digest(data) != expected:
        raise ValueError("Invalid or unreviewed public key")
    return data


def build(args):
    team = args.team_id
    if not re.fullmatch(r"[1-9][0-9]{0,3}", args.build_number):
        raise ValueError("Expected the Browser's positive decimal CFBundleVersion")
    pins = (args.decision_public_key, args.decision_sha256, args.review_public_key, args.review_sha256)
    if args.disabled:
        if team or any(p is not None for p in pins):
            raise ValueError("No authority inputs in a disabled build")
    else:
        if not all(pins) or not re.fullmatch(r"[A-Z0-9]{10}", team):
            raise ValueError("Require a reviewed team and both independent public pins")
        online = public(*pins[:2])
        offline = public(*pins[2:])
        if online == offline:
            raise ValueError("Online and offline keys must differ")
    out = args.output
    if not out.is_absolute() or out.parent.resolve(strict=True) != out.parent:
        raise ValueError("Use a new output directory under a canonical parent")
    snapshot = {k: (SOURCE / k).read_bytes() for k in INPUTS}
    out.mkdir(mode=0o700)
    info = {"CFBundleIdentifier": IDENTIFIER, "CFBundleExecutable": IDENTIFIER,
            "CFBundleVersion": args.build_number, "CFBundleShortVersionString": "1.0", "LSMinimumSystemVersion": "15.0"}
    extra = []
    if not args.disabled:
        info.update(YNXReviewedTeamIdentifier=team, YNXDecisionPublicKeySHA256=args.decision_sha256,
                    YNXReviewPublicKeySHA256=args.review_sha256)
        pinfile = out / "ReleasePins.swift"
        pinfile.write_text("import Foundation\nextension ApprovalPins {\n"
                           f'    static let releaseBuildNumber = "{args.build_number}"\n'
                           f'    static let releasePins = Self(team: "{team}", '
                           f'decisionPublicKey: Data({list(online)}), reviewPublicKey: Data({list(offline)}))\n'
                           "}\n", encoding="utf-8")
        extra = ["-D", "YNX_APPROVAL_RELEASE", str(pinfile)]
    metadata = out / "Info.plist"
    metadata.write_bytes(plistlib.dumps(info))
    exe = out / IDENTIFIER
    with tempfile.TemporaryDirectory(dir=out) as tmp:
        temp = Path(tmp)
        for name, data in snapshot.items():
            (temp / name).write_bytes(data)
        # Keep the offline request/verification program separate from the
        # privileged daemon. Both are built against exactly the same public pins.
        subprocess.run(["/usr/bin/xcrun", "swiftc", "-j1", "-swift-version", "6", "-parse-as-library",
                        "-target", "arm64-apple-macosx15.0", "-module-name", "YNXEvidenceIntake",
                        "-DYNX_OFFLINE_EVIDENCE_INTAKE", "Evidence.swift", "EvidenceIntake.swift", "MeasurementScope.swift",
                        *extra, "-framework", "Security", "-framework", "IOKit",
                        "-o", str(out / "evidence-intake")], check=True, cwd=temp)
        subprocess.run(["/usr/bin/xcrun", "clang", "-arch", "arm64", "-mmacosx-version-min=15.0",
                        "-fobjc-arc", "-Werror", "-c", "PeerIdentity.m", "-o", "peer.o"], check=True, cwd=temp)
        subprocess.run(["/usr/bin/xcrun", "swiftc", "-j1", "-swift-version", "6", "-parse-as-library",
                        "-target", "arm64-apple-macosx15.0", "-module-name", "YNXRouteApproval",
                        "-import-objc-header", "PeerIdentity.h", *SWIFT, *extra, "peer.o", "-lbsm",
                        "-framework", "Security", "-framework", "IOKit", "-Xlinker", "-sectcreate",
                        "-Xlinker", "__TEXT", "-Xlinker", "__info_plist", "-Xlinker", str(metadata),
                        "-o", str(exe)], cwd=temp, check=True)
    if not args.disabled:
        label = team + "." + IDENTIFIER
        job = {"Label": label, "ProgramArguments": ["/Library/PrivilegedHelperTools/" + IDENTIFIER],
               "UserName": "root", "MachServices": {label: True}, "ProcessType": "Background",
               "ThrottleInterval": 10, "Umask": 0o077}
        (out / (label + ".plist")).write_bytes(plistlib.dumps(job))
    manifest = {"inputs": {k: digest(v) for k, v in snapshot.items()},
                "outputs": {f.name: digest(f.read_bytes()) for f in sorted(out.iterdir())},
                "identity": info, "state": "DISABLED" if args.disabled else "AWAITING_DEVELOPER_ID",
                "installed": False, "activation": False, "approval": False}
    (out / "build.json").write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n")
    print(manifest["state"], manifest["outputs"][IDENTIFIER])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--build-number", default="1", help="Same build number as the Browser and filter")
    arm = parser.add_mutually_exclusive_group(required=True)
    arm.add_argument("--disabled", action="store_true")
    arm.add_argument("--team-id")
    for role in ("review", "decision"):
        parser.add_argument("--" + role + "-public-key", type=Path)
        parser.add_argument("--" + role + "-sha256")
    try:
        build(parser.parse_args())
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        parser.exit(1, str(error) + "\n")
