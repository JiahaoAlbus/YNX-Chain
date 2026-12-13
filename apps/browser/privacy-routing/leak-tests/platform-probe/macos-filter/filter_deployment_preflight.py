#!/usr/bin/env python3
"""Read-only Build 77 filter deployment diagnostics. Never generates a request.

Run without arguments to diagnose missing inputs. For a comparison supply the
original signer's public --team-id, --host-sha256 and --provider-sha256 (signed
executable digests). --apps-dir selects a staging directory, never an install.
Exit 2 means invalid input, 3 incomplete or conflicting static evidence, and
75 a static match still requiring the signed Host and independent measurements.
No exit status grants activation, a network operation, or route admission.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
from xml.parsers.expat import ExpatError

sys.dont_write_bytecode = True
import reviewed_signing as review

APPLICATIONS = Path("/Applications")
HOST_NAME = "YNX Route Filter Host.app"
BROWSER_ID = "com.ynxweb4.browser.macos"
VERSION = "0.1"
INVENTORY_TOOL = "/usr/bin/systemextensionsctl"


def inventory_status(raw, team, build):
    """Only the target metadata may leave this parser. Never trust a partial list."""
    lines = [line.strip() for line in raw.decode("utf-8", "strict").splitlines() if line.strip()]
    count = re.fullmatch(r"([0-9]{1,6}) extension\(s\)", lines[0]) if lines else None
    if not count:
        return "UNKNOWN_FORMAT"
    section, header, rows, found = None, False, 0, []
    for line in lines[1:]:
        if line.startswith("--- "):
            section, header = line.split()[1], False
        elif line.split() == "enabled active teamID bundleID (version) name [state]".split():
            header = True
        else:
            row = re.fullmatch(r"((?:\*\s+){0,2})([A-Z0-9]{10})\s+(\S+)\s+"
                               r"\(([^/()\s]+)/([^/()\s]+)\)\s+.+\s+\[([^\[\]]+)\]", line)
            if not section or not header or not row:
                return "UNKNOWN_FORMAT"
            rows += 1
            if row[3] == review.PROVIDER:
                found.append((section, row))
    if rows != int(count[1]):
        return "UNKNOWN_INCOMPLETE_LIST"
    if not found:
        return "NOT_LISTED"
    if len(found) != 1:
        return "CONFLICT_MULTIPLE"
    section, row = found[0]
    if section != "com.apple.system_extension.network_extension":
        return "CONFLICT_EXTENSION_CLASS"
    if (row[4], row[5]) != (VERSION, build):
        return "CONFLICT_VERSION"
    if not team:
        return "UNKNOWN_REVIEWED_TEAM_REQUIRED"
    if row[2] != team:
        return "CONFLICT_TEAM"
    if row[1].count("*") != 2 or row[6] != "activated enabled":
        return "NOT_CONFIRMED_ACTIVE_ENABLED"
    return "ACTIVE_ENABLED_METADATA_ONLY"


def local_inventory(team, build):
    # No status changes, process inspection, privileged requests or raw inventory logs.
    try:
        result = subprocess.run([INVENTORY_TOOL, "list"], stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                env={"LC_ALL": "C", "PATH": "/usr/bin:/bin"}, timeout=8)
        if result.returncode != 0:
            return "UNKNOWN_SYSTEM_TOOL_REFUSED"
        if len(result.stdout) > review.LIMIT:
            return "UNKNOWN_OUTPUT_LIMIT"
        return inventory_status(result.stdout, team, build)
    except subprocess.TimeoutExpired:
        return "UNKNOWN_SYSTEM_TOOL_TIMEOUT"
    except (OSError, UnicodeError):
        return "UNKNOWN_SYSTEM_TOOL_OR_ENCODING"


def read_input(path, limit=review.LIMIT):
    # Reject redirected directories as well as linked files before reading any input.
    for directory in reversed(path.parents):
        review.require(stat.S_ISDIR(directory.lstat().st_mode), "nonlocal-directory")
    return review.read_regular(path, maximum=limit)


def digest(path):
    return hashlib.sha256(read_input(path, review.EXECUTABLE_LIMIT)).hexdigest()


def inspect_component(layout, team, pin, build, snapshots, checksums):
    bundle, identifier, executable, kind, _ = layout
    info_path = bundle / "Contents/Info.plist"
    profile_path = bundle / "Contents/embedded.provisionprofile"
    binary = bundle / "Contents/MacOS" / executable
    result = {key: "NOT_CHECKED" for key in (
        "metadata", "version", "normalBuild", "executable", "profile",
        "developerID", "signedEntitlements", "profileSigner")}
    result["pin"] = "NOT_CHECKED" if pin else "MISSING_REVIEWED_PIN"
    stage = "metadata"
    try:
        snapshots[info_path] = read_input(info_path)
        info = review.plist(snapshots[info_path])
        review.require(info.get("CFBundleIdentifier") == identifier and
                       info.get("CFBundleExecutable") == executable and
                       info.get("CFBundlePackageType") == kind, "wrong-component")
        result["metadata"] = "MATCH"
        stage = "version"
        review.require(info.get("CFBundleVersion") == build and
                       info.get("CFBundleShortVersionString") == VERSION, "wrong-version")
        result["version"] = "MATCH"
        stage = "normalBuild"
        if identifier == review.HOST:
            review.require(review.strict_equal(info.get("YNXRouteFilterSetupVersion"), 1), "wrong-setup")
        else:
            review.require(info.get("YNXSyntheticAcceptanceCompiled") is False and
                           "YNXSyntheticProviderSelfFaultTesting" not in info, "wrong-provider")
        result["normalBuild"] = "MATCH"
        stage = "executable"
        checksums[binary] = digest(binary)
        result["executable"] = "READ"
        result["executableSHA256"] = checksums[binary]
        if pin:
            result["pin"] = "MATCH" if checksums[binary] == pin else "MISMATCH"
        if team:
            stage = "metadata"
            review.require(info.get("YNXReviewedTeamIdentifier") == team, "wrong-team")
        stage = "profile"
        try:
            snapshots[profile_path] = read_input(profile_path)
        except FileNotFoundError:
            result["profile"] = "MISSING"
            # Signature diagnostics still work without a profile. Neither the
            # profile's App ID prefix nor its allowed signers may be inferred.
            if team:
                stage = "developerID"
                review.tool(["/usr/bin/codesign", "--verify", "--strict", "--all-architectures",
                             "-R" + review.developer_id_requirement(team, identifier), str(bundle)])
                result["developerID"] = "MATCH"
            return result
        if not team:
            result["profile"] = "PRESENT_UNCHECKED_TEAM_MISSING"
            return result
        component = review.materialize_review(
            bundle, identifier, executable, kind, team, review.required_entitlements(identifier),
            {p: snapshots[p] for p in (info_path, profile_path)})
        result["profile"] = "COMPATIBLE_PLIST"
        stage = "developerID"
        try:
            # This helper only extracts public signer certificates into temporary
            # storage. It never signs, selects a key or changes the bundle.
            with tempfile.TemporaryDirectory(prefix="ynx-filter-public-cert-", dir="/tmp") as scratch:
                review.verify_signed(component, Path(scratch), developer_id=True)
        except review.Refused as exc:
            if str(exc) in ("signed-entitlements-mismatch", "signer-not-in-corresponding-profile"):
                result["developerID"] = "MATCH"
                stage = "signedEntitlements"
                if str(exc) == "signer-not-in-corresponding-profile":
                    result["signedEntitlements"] = "MATCH"
                    stage = "profileSigner"
            raise
        result.update(developerID="MATCH", signedEntitlements="MATCH", profileSigner="MATCH")
    except FileNotFoundError:
        missing = stage == "metadata" and info_path not in snapshots or stage == "executable"
        result[stage] = "MISSING" if missing else "UNKNOWN"
    except review.Refused as exc:
        if str(exc) == "provider-network-extension-template-mismatch":
            stage = "metadata"
        result[stage] = "REJECTED"
    except (OSError, ValueError, TypeError, OverflowError, RecursionError, ExpatError):
        result[stage] = "UNKNOWN"
    return result


def inspect_browser(apps, team, pins, build, snapshots):
    app = apps / "YNX Browser.app"
    path = app / "Contents/Info.plist"
    try:
        snapshots[path] = read_input(path)
        info = review.plist(snapshots[path])
        if info.get("CFBundleIdentifier") != BROWSER_ID or info.get("CFBundleVersion") != build:
            return "WRONG_BROWSER_OR_BUILD"
        if info.get("YNXStandardBrowserOnly", False) is not False or not info.get("YNXRouteFilterSetup"):
            return "SETUP_NOT_SUPPLIED"
        if not team or not all(pins.values()):
            return "MISSING_REVIEWED_INPUT"
        if info.get("YNXReviewedTeamIdentifier") != team or not review.strict_equal(info["YNXRouteFilterSetup"], pins):
            return "BINDING_MISMATCH"
        rule = ('=anchor apple generic and identifier "' + BROWSER_ID +
                '" and certificate leaf[subject.OU] = "' + team +
                '" and certificate 1[field.1.2.840.113635.100.6.2.6] exists'
                ' and certificate leaf[field.1.2.840.113635.100.6.1.13] exists')
        review.tool(["/usr/bin/codesign", "--verify", "--strict", "--all-architectures", "-R" + rule, str(app)])
        return "STATIC_BINDING_MATCH"
    except FileNotFoundError:
        return "MISSING" if path not in snapshots else "UNKNOWN"
    except review.Refused:
        return "REJECTED"
    except (OSError, ValueError, TypeError, OverflowError, RecursionError, ExpatError):
        return "UNKNOWN"


def inspect(apps=APPLICATIONS, team=None, host_pin=None, provider_pin=None, build="77"):
    pins = {"hostSHA256": host_pin, "providerSHA256": provider_pin}
    review.require(apps.is_absolute() and ".." not in apps.parts, "absolute-directory-required")
    review.require(re.fullmatch(r"[1-9][0-9]{0,3}", build), "invalid-build")
    review.require(team is None or re.fullmatch(r"[A-Z0-9]{10}", team), "invalid-team")
    review.require(all(pin is None or re.fullmatch(r"[0-9a-f]{64}", pin) for pin in pins.values()), "invalid-pin")
    snapshots, checksums = {}, {}
    host = apps / HOST_NAME
    report = {
        "schema": "P05_NE_DEPLOYMENT_DIAGNOSTIC_V1", "build": build,
        "scope": "APPLICATIONS" if apps == APPLICATIONS else "STAGING_ONLY",
        "reviewedTeamSupplied": team is not None, "staticReview": "INCOMPLETE_OR_CONFLICTING",
        "profileScope": "PLIST_COMPATIBILITY_ONLY_SYSTEM_CMS_DER_POLICY_REMAINS_AUTHORITATIVE",
        "notarization": "NOT_CHECKED", "sameBinaryEnabled": "UNKNOWN_SIGNED_HOST_PROPERTIES_REQUIRED",
        "neFilterConfiguration": "UNKNOWN_SIGNED_HOST_PREFERENCES_REQUIRED",
        "signedHostReadbackRequired": [
            "registered-host-and-single-enabled-provider-codehash-and-sha256",
            "alreadyConfigured-enabled-firewall-sockets-only-no-foreign-settings-or-DNS-override"],
        "runtimeRequired": ["provider-settings-applied-current-generation-and-live-control",
                            "same-artifact-owner-capture-current-retire-within-five-seconds"],
        "authorization": "INDEPENDENT_APPROVAL_REQUIRED_OBSERVATION_NEVER_GRANTS_ACCESS",
        "wholeWindowEvidenceRequired": [
            "owned-browser-and-webkit-attribution-standard-unaffected",
            "dns-ipv4-ipv6-webrtc-stun-proxy-loss-and-flow-retirement"],
        "networkAcceptance": "NOT_RUN", "requestGenerated": False, "activationRequested": False,
        "measurementAuthorized": False, "networkAuthorized": False, "productionRouteAdmission": False,
    }
    report["browser"] = inspect_browser(apps, team, pins, build, snapshots)
    for layout in review.bundle_layout(host):
        key = "host" if layout[1] == review.HOST else "provider"
        report[key] = inspect_component(layout, team, pins[key + "SHA256"], build, snapshots, checksums)
    report["systemInventory"] = local_inventory(team, build)
    if report["browser"] == "STATIC_BINDING_MATCH" and all(
            report[key]["profileSigner"] == report[key]["pin"] == "MATCH" for key in ("host", "provider")):
        try:
            review.tool(["/usr/bin/codesign", "--verify", "--strict", "--deep", "--all-architectures", str(host)])
            if (all(read_input(path) == raw for path, raw in snapshots.items()) and
                    all(digest(path) == expected for path, expected in checksums.items())):
                report["staticReview"] = "STATIC_MATCH_ONLY"
            else:
                report["staticReview"] = "INPUT_CHANGED"
        except (review.Refused, OSError):
            report["staticReview"] = "FINAL_RECHECK_REFUSED"
    return report


class Parser(argparse.ArgumentParser):
    def error(self, message):
        self.exit(2, "Invalid input. Only public review parameters are accepted.\n")


def main():
    parser = Parser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--apps-dir", type=Path, default=APPLICATIONS)
    parser.add_argument("--build-number", default="77")
    parser.add_argument("--team-id")
    parser.add_argument("--host-sha256")
    parser.add_argument("--provider-sha256")
    args = parser.parse_args()
    try:
        report = inspect(args.apps_dir, args.team_id, args.host_sha256, args.provider_sha256, args.build_number)
    except review.Refused:
        parser.error("invalid input")
    except OSError:
        print('{"staticReview":"UNAVAILABLE","productionRouteAdmission":false}')
        return 3
    print(json.dumps(report, sort_keys=True))
    return 75 if report["staticReview"] == "STATIC_MATCH_ONLY" else 3


if __name__ == "__main__":
    sys.exit(main())
