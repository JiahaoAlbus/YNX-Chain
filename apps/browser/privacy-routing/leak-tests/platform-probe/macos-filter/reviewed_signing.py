#!/usr/bin/env python3
"""Original-owner signing recipe checks. Never installs, activates, or grants a route.

Provisioning plist fields are compatibility diagnostics, not a replacement for Apple's
CMS/DER/profile policy. Use system security/codesign, and leave runtime approval to macOS.
See Apple TN3125 and Creating distribution-signed code for macOS.
"""
import argparse
from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import shlex
import stat
import subprocess
import tempfile

HOST = "com.ynxweb4.browser.routefilter.host"
PROVIDER = "com.ynxweb4.browser.routefilter.provider"
NE = "com.apple.developer.networking.networkextension"
INSTALL = "com.apple.developer.system-extension.install"
TEAM = "com.apple.developer.team-identifier"
APP_ID = "com.apple.application-identifier"
FILTER = "content-filter-provider-systemextension"
LIMIT = 4 * 1024 * 1024
EXECUTABLE_LIMIT = 64 * 1024 * 1024


class Refused(Exception):
    pass


def require(condition, reason):
    if not condition:
        raise Refused(reason)


def read_regular(path, maximum=LIMIT):
    """No FIFO wait or unbounded growth; reject replacement of this exact input."""
    fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        before = os.fstat(fd)
        require(stat.S_ISREG(before.st_mode) and 0 < before.st_size <= maximum, "input-not-bounded-regular-file")
        data = bytearray()
        while len(data) <= maximum:
            chunk = os.read(fd, min(65536, maximum + 1 - len(data)))
            if not chunk:
                break
            data.extend(chunk)
        after = os.fstat(fd)
        current = os.stat(path, follow_symlinks=False)
        stamp = lambda value: (value.st_dev, value.st_ino, value.st_size, value.st_mtime_ns, value.st_ctime_ns)
        require(len(data) == before.st_size and len(data) <= maximum and stamp(before) == stamp(after) == stamp(current), "input-changed-during-read")
        return bytes(data)
    finally:
        os.close(fd)


def plist(data):
    try:
        value = plistlib.loads(data)
    except (ValueError, TypeError, plistlib.InvalidFileException, OverflowError):
        raise Refused("invalid-plist") from None
    require(type(value) is dict, "plist-root-not-dictionary")
    return value


def tool(argv, data=None):
    # Only system tools, no shell, identity/keychain enumeration, or target execution.
    process = subprocess.Popen(argv, stdin=subprocess.PIPE if data is not None else subprocess.DEVNULL,
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        stdout, _ = process.communicate(input=data, timeout=20)
    except subprocess.TimeoutExpired:
        process.kill()
        process.communicate()
        raise Refused("system-tool-timeout") from None
    require(process.returncode == 0, "system-tool-rejected")
    require(len(stdout) <= LIMIT, "system-tool-output-limit")
    return stdout


def decode_profile(raw):
    # Do not accept a plain plist as an authenticated profile. The standard CMS decoder
    # must succeed. Its plist view still does not substitute for modern macOS DER policy.
    return plist(tool(["/usr/bin/security", "cms", "-D"], raw))


def required_entitlements(identifier):
    require(identifier in (HOST, PROVIDER), "unexpected-bundle-identifier")
    values = {NE: [FILTER]}
    if identifier == HOST:
        values[INSTALL] = True
    return values


def strict_equal(left, right):
    if type(left) is not type(right):
        return False
    if type(left) is dict:
        return left.keys() == right.keys() and all(strict_equal(left[k], right[k]) for k in left)
    if type(left) is list:
        return len(left) == len(right) and all(strict_equal(a, b) for a, b in zip(left, right))
    return left == right


def validate_profile(profile, team, identifier, requested, now=None):
    require(type(team) is str and re.fullmatch(r"[A-Z0-9]{10}", team) is not None, "reviewed-team-required")
    require(strict_equal(requested, required_entitlements(identifier)), "unexpected-requested-entitlements")
    entitlements = profile.get("Entitlements")
    require(type(entitlements) is dict, "profile-entitlements-missing")
    teams = profile.get("TeamIdentifier")
    require(type(teams) is list and all(type(t) is str for t in teams) and team in teams and entitlements.get(TEAM) == team, "profile-team-mismatch")
    now = now or datetime.now(timezone.utc)
    def utc(value):
        require(type(value) is datetime, "profile-validity-missing")
        return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)
    require(utc(profile.get("CreationDate")) <= now < utc(profile.get("ExpirationDate")), "profile-not-current")
    if "Platform" in profile:
        require(type(profile["Platform"]) is list and "OSX" in profile["Platform"], "profile-not-macos")
    prefixes = profile.get("ApplicationIdentifierPrefix")
    require(type(prefixes) is list and prefixes and all(type(p) is str and re.fullmatch(r"[A-Z0-9]{10}", p) for p in prefixes), "profile-app-prefix-missing")
    allowed = entitlements.get(APP_ID)
    require(type(allowed) is str and ("*" not in allowed or allowed.endswith(".*") and allowed.count("*") == 1), "profile-app-identifier-invalid")
    candidates = {p + "." + identifier for p in prefixes if (p + "." + identifier == allowed or allowed.endswith(".*") and (p + "." + identifier).startswith(allowed[:-1]))}
    require(len(candidates) == 1, "profile-app-identifier-mismatch")
    app_id = candidates.pop()
    if "application-identifier" in entitlements:
        require(entitlements["application-identifier"] == allowed, "profile-app-identifier-conflict")
    for key, value in requested.items():
        authorized = entitlements.get(key)
        if type(value) is list:
            require(type(authorized) is list and all(type(v) is str for v in authorized) and set(value) <= set(authorized), "profile-entitlement-mismatch")
        else:
            require(strict_equal(value, authorized), "profile-entitlement-mismatch")
    certs = profile.get("DeveloperCertificates")
    require(type(certs) is list and certs and all(type(c) is bytes and 0 < len(c) <= LIMIT for c in certs), "profile-developer-certificates-missing")
    # App ID prefixes can differ from Team IDs. Derive the exact App ID from the
    # corresponding profile, rather than silently treating TEAM.bundle as universal.
    return dict(requested, **{TEAM: team, APP_ID: app_id})


@dataclass
class BundleReview:
    bundle: Path
    identifier: str
    team: str
    profile: dict
    effective: dict
    snapshots: dict

    def unchanged(self):
        require(all(read_regular(path) == raw for path, raw in self.snapshots.items()), "signing-input-replaced")


def bundle_layout(app):
    extension = app / "Contents/Library/SystemExtensions" / (PROVIDER + ".systemextension")
    return (
        (extension, PROVIDER, "YNXPrivacyFilter", "SYSX", "provider.entitlements.plist"),
        (app, HOST, "YNXFilterHost", "APPL", "host.entitlements.plist"),
    )


def materialize_review(bundle, identifier, executable, kind, team, requested, snapshots):
    info_path, profile_path = bundle / "Contents/Info.plist", bundle / "Contents/embedded.provisionprofile"
    info = plist(snapshots[info_path])
    require(info.get("CFBundleIdentifier") == identifier and info.get("CFBundleExecutable") == executable and info.get("CFBundlePackageType") == kind and info.get("YNXReviewedTeamIdentifier") == team, "bundle-template-identity-mismatch")
    if identifier == PROVIDER:
        require(info.get("NetworkExtension") == {"NEProviderClasses": {"com.apple.networkextension.filter-data": "DataProvider"}, "NEMachServiceName": team + "." + PROVIDER}, "provider-network-extension-template-mismatch")
    profile = decode_profile(snapshots[profile_path])
    effective = validate_profile(profile, team, identifier, requested)
    return BundleReview(bundle, identifier, team, profile, effective, snapshots)


def prepare_inputs(output, team):
    require(output.is_absolute(), "absolute-build-output-required")
    require(re.fullmatch(r"[A-Z0-9]{10}", team) is not None, "reviewed-team-required")
    reviews = []
    for bundle, identifier, executable, kind, template in bundle_layout(output / "YNX Route Filter Host.app"):
        paths = [bundle / "Contents/Info.plist", bundle / "Contents/embedded.provisionprofile", output / template]
        snapshots = {path: read_regular(path) for path in paths}
        reviews.append(materialize_review(bundle, identifier, executable, kind, team, plist(snapshots[paths[2]]), snapshots))
    return reviews


def requirement(team, identifier):
    require(re.fullmatch(r"[A-Z0-9]{10}", team) is not None and identifier in (HOST, PROVIDER), "invalid-code-requirement-input")
    return '=anchor apple generic and identifier "' + identifier + '" and certificate leaf[subject.OU] = "' + team + '"'


def developer_id_requirement(team, identifier):
    # Apple's TN3127 Developer ID Application requirement, with the same exact
    # Team and identifier constraints. The system evaluates certificate trust.
    return (requirement(team, identifier)
            + " and certificate 1[field.1.2.840.113635.100.6.2.6] exists"
            + " and certificate leaf[field.1.2.840.113635.100.6.1.13] exists")


def verify_signed(review, scratch, *, developer_id=False):
    review.unchanged()
    code_requirement = developer_id_requirement if developer_id else requirement
    tool(["/usr/bin/codesign", "--verify", "--strict", "--all-architectures", "-R" + code_requirement(review.team, review.identifier), str(review.bundle)])
    actual = plist(tool(["/usr/bin/codesign", "--display", "--entitlements", "-", "--xml", str(review.bundle)]))
    require(strict_equal(actual, review.effective), "signed-entitlements-mismatch")
    prefix = scratch / (review.identifier + "-cert-")
    tool(["/usr/bin/codesign", "--display", "--extract-certificates", str(prefix), str(review.bundle)])
    leaf = read_regular(Path(str(prefix) + "0"))
    require(leaf in review.profile["DeveloperCertificates"], "signer-not-in-corresponding-profile")
    review.unchanged()


def verify_packaged_host(host_app, team, expected_provider_sha256):
    """Read-only review of a copied normal Host + embedded Provider, without build templates.

    Stable digest fields permit source/copy comparison. Only system CMS/codesign
    and the existing entitlement/profile correspondence checks are reused; no
    signing, Gatekeeper assessment, installation or activation takes place.
    """
    try:
        return _verify_packaged_host(host_app, team, expected_provider_sha256)
    except OSError:
        raise Refused("packaged-host-file-or-tool-unavailable") from None


def _verify_packaged_host(host_app, team, expected_provider_sha256):
    require(isinstance(host_app, (Path, str)), "absolute-host-app-required")
    app = Path(host_app)
    require(app.is_absolute(), "absolute-host-app-required")
    require(type(team) is str and re.fullmatch(r"[A-Z0-9]{10}", team) is not None, "reviewed-team-required")
    require(type(expected_provider_sha256) is str and re.fullmatch(r"[a-f0-9]{64}", expected_provider_sha256) is not None, "reviewed-provider-sha256-required")
    # Resolve parent aliases such as /tmp, but do not accept a linked bundle or
    # linked internal bundle directories in place of a self-contained copy.
    require(not app.is_symlink(), "host-app-is-symlink")
    app = app.resolve(strict=True)
    layout = bundle_layout(app)
    directories = {app, app / "Contents", app / "Contents/Library", app / "Contents/Library/SystemExtensions"}
    for bundle, _, _, _, _ in layout:
        directories.update((bundle, bundle / "Contents", bundle / "Contents/MacOS"))

    def directories_current():
        require(all(stat.S_ISDIR(path.lstat().st_mode) for path in directories), "bundle-directory-not-local")

    directories_current()
    executable_paths = {identifier: bundle / "Contents/MacOS" / executable
                        for bundle, identifier, executable, _, _ in layout}

    def executable_digests():
        return {identifier: hashlib.sha256(read_regular(path, maximum=EXECUTABLE_LIMIT)).hexdigest()
                for identifier, path in executable_paths.items()}

    digests = executable_digests()
    require(digests[PROVIDER] == expected_provider_sha256, "provider-executable-sha256-mismatch")
    reviews = []
    for bundle, identifier, executable, kind, _ in layout:
        paths = (bundle / "Contents/Info.plist", bundle / "Contents/embedded.provisionprofile")
        snapshots = {path: read_regular(path) for path in paths}
        if identifier == PROVIDER:
            info = plist(snapshots[paths[0]])
            require(info.get("YNXSyntheticAcceptanceCompiled") is False
                    and "YNXSyntheticProviderSelfFaultTesting" not in info, "normal-provider-build-required")
        reviews.append(materialize_review(bundle, identifier, executable, kind, team,
                                          required_entitlements(identifier), snapshots))
    with tempfile.TemporaryDirectory(prefix="reviewed-host-verification-") as directory:
        scratch = Path(directory)
        for review in reviews:  # Inner provider and host must independently match.
            verify_signed(review, scratch, developer_id=True)
        tool(["/usr/bin/codesign", "--verify", "--strict", "--deep", "--all-architectures", str(app)])
        for review in reviews:
            review.unchanged()
    directories_current()
    require(executable_digests() == digests, "packaged-executable-replaced")
    return {"schema": "P05_NE_PACKAGED_HOST_REVIEW_V1", "team": team,
            "hostIdentifier": HOST, "providerIdentifier": PROVIDER,
            "hostExecutableSHA256": digests[HOST], "providerExecutableSHA256": digests[PROVIDER],
            "codeSignaturesChecked": True, "signingClass": "Developer ID Application",
            "syntheticAcceptanceCompiled": False, "localSigningPerformed": False,
            "profileView": "PLIST_COMPATIBILITY_ONLY_SYSTEM_CMS_DER_POLICY_REMAINS_AUTHORITATIVE",
            "installed": False, "activated": False, "notarization": "NOT_CHECKED",
            "productionRouteAdmission": False}


def run_reviewed(output, team, mode="check", identity=None):
    require(mode in ("check", "verify", "sign"), "invalid-review-mode")
    reviews = prepare_inputs(output, team)  # Both profiles checked before any signing.
    if mode == "sign":
        require(type(identity) is str and identity.strip() and identity != "-" and not any(ord(c) < 32 for c in identity), "authorized-identity-required")
    if mode != "check":
        with tempfile.TemporaryDirectory(prefix="reviewed-signing-", dir=output) as directory:
            scratch = Path(directory)
            for review in reviews:  # Provider first; verify its identity before signing host.
                if mode == "sign":
                    for item in reviews:
                        item.unchanged()
                    entitlements = scratch / (review.identifier + ".entitlements.plist")
                    entitlements.write_bytes(plistlib.dumps(review.effective))
                    tool(["/usr/bin/codesign", "--force", "--timestamp", "--options", "runtime", "--sign", identity,
                          "--entitlements", str(entitlements), str(review.bundle)])
                verify_signed(review, scratch)
            tool(["/usr/bin/codesign", "--verify", "--strict", "--deep", "--all-architectures", str(reviews[-1].bundle)])
            for review in reviews:
                review.unchanged()
    return {"schema": "P05_NE_SIGNING_REVIEW_V1", "mode": mode, "localSigningPerformed": mode == "sign",
            "codeSignaturesChecked": mode != "check", "profileView": "PLIST_COMPATIBILITY_ONLY_SYSTEM_CMS_DER_POLICY_REMAINS_AUTHORITATIVE",
            "team": team, "identifiers": [item.identifier for item in reviews], "installed": False, "activated": False,
            "notarization": "NOT_CHECKED", "productionRouteAdmission": False}


def write_recipe(output, team):
    """Build-time generation only. This function never invokes signing or verification."""
    copied = output / "reviewed-signing.py"
    copied.write_bytes(Path(__file__).read_bytes())
    recipe = '#!/bin/sh\nset -eu\n: "${IDENTITY:?Original signing owner must provide an authorized Apple identity and matching profiles}"\n'
    # The release owner may unpack this directory on another volume or Mac.
    recipe += 'CDPATH= cd -P -- "$(/usr/bin/dirname -- "$0")"\n'
    recipe += 'exec /usr/bin/python3 "$PWD/reviewed-signing.py" --sign --output "$PWD" --team-id ' + shlex.quote(team) + ' --identity "$IDENTITY"\n'
    target = output / "sign-reviewed.sh"
    target.write_text(recipe)
    target.chmod(0o700)
    return {"validationSourceSHA256": hashlib.sha256(copied.read_bytes()).hexdigest(), "recipeSHA256": hashlib.sha256(target.read_bytes()).hexdigest()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--team-id", required=True)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--sign", action="store_true")
    mode.add_argument("--verify-only", action="store_true")
    mode.add_argument("--verify-packaged-host", type=Path)
    parser.add_argument("--provider-sha256")
    parser.add_argument("--identity")
    args = parser.parse_args()
    if args.verify_packaged_host is not None:
        if args.output is not None or args.identity is not None:
            parser.error("Packaged-host verification takes no build output or signing identity")
    elif args.output is None or args.provider_sha256 is not None:
        parser.error("Recipe review requires --output; --provider-sha256 belongs to --verify-packaged-host")
    try:
        result = (verify_packaged_host(args.verify_packaged_host, args.team_id, args.provider_sha256)
                  if args.verify_packaged_host is not None else
                  run_reviewed(args.output, args.team_id, "sign" if args.sign else "verify" if args.verify_only else "check", args.identity))
    except (Refused, OSError) as error:
        print(json.dumps({"schema": "P05_NE_SIGNING_REVIEW_V1", "refused": str(error) if isinstance(error, Refused) else "file-or-tool-unavailable", "productionRouteAdmission": False}))
        return 78
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
