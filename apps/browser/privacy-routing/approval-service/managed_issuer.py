#!/usr/bin/env python3
"""Local administrator for the original signed suite. Never signs, approves or transmits."""
import argparse
import contextlib
import fcntl
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import plistlib
import re
import subprocess
import sys
import time
from types import SimpleNamespace
import uuid

# Both scripts are reviewed and deployed together in an administrator-owned folder.
spec = importlib.util.spec_from_file_location("managed_scope_install", Path(__file__).with_name("managed_scope_install.py"))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
require = m.require
BATCHES = m.MANAGED / "batches"
MANAGER = m.MANAGED / "ynx-managed-decision-key"
BROWSER = Path("/Applications/YNX Browser.app")
HOST = Path("/Applications/YNX Route Filter Host.app")
PROVIDER = HOST / "Contents/Library/SystemExtensions" / (m.PROVIDER_ID + ".systemextension")
PACKAGE = "YNX-Browser-Routed.pkg"
HASHES = {"installerSHA256", "compileSHA256", "candidateReceiptSHA256", "providerSHA256",
          "stageSHA256", "issuerSHA256", "launchDaemonSHA256"}


def job(team):
    require(re.fullmatch("[A-Z0-9]{10}", team), "invalid-team")
    label = team + "." + m.SERVICE_ID
    raw = plistlib.dumps({"Label": label, "ProgramArguments": [str(m.SERVICE)], "UserName": "root",
                          "MachServices": {label: True}, "ProcessType": "Background",
                          "ThrottleInterval": 10, "Umask": 0o077})
    return Path("/Library/LaunchDaemons") / (label + ".plist"), raw


def parse_receipt(raw, sha, team):
    require(m.valid_hash(sha) and m.digest(raw) == sha, "unreviewed-receipt")
    r = json.loads(raw.decode("ascii"))
    path, data = job(team)
    require(type(r) is dict and (json.dumps(r, indent=2, sort_keys=True) + "\n").encode() == raw
            and set(r) == HASHES | {"teamID", "buildNumber", "sourceCommit", "codeDirectoryHash",
                "programPath", "launchDaemonPath", "routes", "installed", "notarized", "activated", "privacyApproved"}
            and all(m.valid_hash(r[k]) for k in HASHES) and r["teamID"] == team
            and type(r["buildNumber"]) is int and 1 <= r["buildNumber"] <= 9999
            and re.fullmatch(r"[a-f0-9]{40}", r["codeDirectoryHash"])
            and re.fullmatch(r"[a-f0-9]{40}(?:[a-f0-9]{24})?", r["sourceCommit"])
            and r["routes"] in (["tor"], ["nym"], ["nym", "tor"])
            and r["programPath"] == str(m.SERVICE) and r["launchDaemonPath"] == str(path)
            and r["launchDaemonSHA256"] == m.digest(data)
            and all(r[k] is False for k in ("installed", "notarized", "activated", "privacyApproved")),
            "not-original-suite-receipt")
    return r


def receipt(team, sha):
    require(m.valid_hash(sha), "bad-receipt-address")
    with m.directory(BATCHES / sha) as fd:
        return parse_receipt(m.read_at(fd, "installer.json", 65536), sha, team)


def release_keys(r, stage_raw, binding_raw):
    def unique(pairs):
        require(len(dict(pairs)) == len(pairs), "ambiguous-keys")
        return dict(pairs)
    require(m.digest(stage_raw) == r["stageSHA256"], "stage-digest")
    stage = json.loads(stage_raw, object_pairs_hook=unique)
    require(stage["schema"] == "YNX_APPROVER_BUILD_SOURCE_2" and stage["buildNumber"] == r["buildNumber"]
            and stage["teamID"] == r["teamID"] and stage["sourceCommit"] == r["sourceCommit"]
            and m.digest(binding_raw) == stage["bindingSHA256"], "different-stage")
    bound = json.loads(binding_raw, object_pairs_hook=unique)
    online, offline = bound["approvalPublicKeySHA256"], stage["issuerReviewPublicKeySHA256"]
    require(bound["schema"] == "YNX_REVIEWED_ROUTE_APPROVER_1" and bound["identifier"] == m.SERVICE_ID
            and bound["teamID"] == r["teamID"] and bound["issuerSHA256"] == r["issuerSHA256"]
            and bound["codeDirectoryHash"] == r["codeDirectoryHash"]
            and m.valid_hash(online) and m.valid_hash(offline) and online != offline, "unbound-keys")
    return online, offline


def pins_for(r, sha):
    with m.directory(BATCHES / sha) as fd:
        return release_keys(r, m.read_at(fd, "stage.json", 16 << 20), m.read_at(fd, "binding.json", 65536))


def package_digest(folder):
    with m.directory(folder) as fd:
        s = os.stat(PACKAGE, dir_fd=fd, follow_symlinks=False)
        m.validate_meta(s)
        require(0 < s.st_size <= 4 << 30, "invalid-package-length")
        item = os.open(PACKAGE, m.READ, dir_fd=fd)
        try:
            m.no_acl(item)
            require(m.stamp(s) == m.stamp(os.fstat(item)), "package-race")
            h = hashlib.sha256()
            left = s.st_size
            while left:
                data = os.read(item, min(left, 1 << 20))
                require(data, "short-package")
                h.update(data)
                left -= len(data)
            require(not os.read(item, 1) and m.stamp(s) == m.stamp(os.fstat(item)) ==
                    m.stamp(os.stat(PACKAGE, dir_fd=fd, follow_symlinks=False)), "package-changed")
            return h.hexdigest()
        finally:
            os.close(item)


def verify_package(r, sha):
    path = BATCHES / sha / PACKAGE
    require(package_digest(path.parent) == r["installerSHA256"], "wrong-package")
    info, _ = m.run(["/usr/sbin/pkgutil", "--check-signature", path])
    pattern = rb"^\s*1\.\s+Developer ID Installer: .+\(" + r["teamID"].encode() + rb"\)\s*$"
    require(len(re.findall(pattern, info, re.M)) == 1, "installer-team")
    # The original receipt says notarized=false. Require actual system acceptance.
    _, verdict = m.run(["/usr/sbin/spctl", "--assess", "--type", "install", "--verbose=4", path])
    require(b"source=Notarized Developer ID" in verdict, "no-notarization")
    require(package_digest(path.parent) == r["installerSHA256"], "package-changed")
    return path


def issuer(r):
    return SimpleNamespace(team=r["teamID"], service_sha256=r["issuerSHA256"])


def verify_installed(r):
    team = r["teamID"]
    path, data = job(team)
    with m.directory(path.parent) as fd:
        require(m.read_at(fd, path.name, 65536, public=True) == data, "job-changed")
    require(m.daemon_identity(issuer(r)) == r["codeDirectoryHash"], "wrong-daemon")
    for bundle, identity in ((BROWSER, "com.ynxweb4.browser.macos"),
                             (HOST, "com.ynxweb4.browser.routefilter.host"), (PROVIDER, m.PROVIDER_ID)):
        with m.directory(bundle / "Contents") as fd:
            plist = plistlib.loads(m.read_at(fd, "Info.plist", 1 << 20, public=True))
        require(plist["CFBundleIdentifier"] == identity and plist["CFBundleVersion"] == str(r["buildNumber"])
                and plist["YNXReviewedTeamIdentifier"] == team, "different-installation")
        m.run(["/usr/bin/codesign", "--verify", "--strict", "--all-architectures",
               m.requirement(team, identity), bundle])
    require(plist["YNXSyntheticAcceptanceCompiled"] is False and "YNXSyntheticProviderSelfFaultTesting" not in plist
            and m.hash_binary(PROVIDER / "Contents/MacOS/YNXPrivacyFilter") == r["providerSHA256"], "wrong-filter")
    pins = plist["YNXNetworkMeasurementPins"]
    require(set(pins) == {"service", "review", "decision"} and pins["service"] == r["codeDirectoryHash"]
            and all(type(pins[k]) is bytes and len(pins[k]) == 32 and any(pins[k]) for k in ("review", "decision"))
            and pins["review"] != pins["decision"], "wrong-pins")
    for mode in r["routes"]:
        leaf = BROWSER / "Contents/Helpers" / ("YNX " + mode.capitalize() + " Route.app")
        m.run(["/usr/bin/codesign", "--verify", "--strict", "--all-architectures",
               m.requirement(team, "com.ynxweb4.browser.route." + mode), leaf])
    return m.digest(pins["decision"]), m.digest(pins["review"])


def verify_key(r, opts, pins):
    m.verify_binary(MANAGER, opts.team, opts.tool_sha256, m.SERVICE_ID + ".managed-key")
    out, _ = m.run([MANAGER, "verify", opts.team, opts.tool_sha256, pins[0], r["issuerSHA256"],
                    pins[1], str(r["buildNumber"])])
    require(out == b"ACTIVE_METADATA_AND_ACL_VERIFIED\n", "key-not-bound")


def missing(path):
    try:
        with m.directory(path.parent) as fd:
            os.stat(path.name, dir_fd=fd, follow_symlinks=False)
    except FileNotFoundError:
        return
    raise m.Refused("occupied-slot")


def no_open_scopes():
    for mode in ("tor", "nym"):
        for suffix in (".evidence.json", ".measurement.json", ".network-measurement.json"):
            missing(m.BASE / (mode + suffix))


def unloaded(label):
    m.root_only()
    result = subprocess.run(["/bin/launchctl", "print", "system/" + label], cwd="/",
                            env={"LC_ALL": "C", "PATH": "/usr/bin:/bin"}, stdin=subprocess.DEVNULL,
                            stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=10)
    require(result.returncode == 113 and b"Could not find service" in result.stderr
            and label.encode() in result.stderr, "job-loaded-or-unknown")


def disabled(label):
    raw, _ = m.run(["/bin/launchctl", "print-disabled", "system"])
    pattern = rb'^\s*"' + re.escape(label.encode()) + rb'"\s*=>\s*(?:disabled|true)\s*;?\s*$'
    require(len(re.findall(pattern, raw, re.M)) == 1, "disable-unconfirmed")


def confirm(opts):
    require(sys.stdin.isatty() and sys.stderr.isatty(), "interactive-administrator-required")
    request = "AUTHORIZE " + opts.action + " " + (opts.receipt or "P05")
    print("Confirm reviewed local maintenance by typing " + request, file=sys.stderr)
    require(input() == request, "confirmation-mismatch")


def prepare():
    # No repair, chmod, chown or replacement of an existing directory.
    for path in (m.BASE.parent, m.BASE, m.MANAGED, m.BASE / "consumed", BATCHES):
        with m.directory(path.parent) as fd:
            try:
                os.mkdir(path.name, 0o700, dir_fd=fd)
            except FileExistsError:
                pass
            else:
                os.fsync(fd)
        with m.directory(path) as fd:
            m.validate_meta(os.fstat(fd), directory=True, private=path != m.BASE.parent)


def pre_install(opts, r, label):
    unloaded(label)
    require(pins_for(r, opts.receipt)[0] == opts.decision_sha256, "wrong-pending-generation")
    if opts.expect == "absent":
        for item in (BROWSER, HOST, m.SERVICE, job(opts.team)[0]):
            missing(item)
    else:
        previous = receipt(opts.team, opts.expect)
        require(previous["buildNumber"] < r["buildNumber"], "not-an-upgrade")
        verify_installed(previous)
        disabled(label)
    # Never replace the old daemon while its key is live or unaccounted for.
    m.verify_binary(MANAGER, opts.team, opts.tool_sha256, m.SERVICE_ID + ".managed-key")
    out, _ = m.run([MANAGER, "ready", opts.team, opts.tool_sha256, opts.decision_sha256, "-", "-", "-"])
    require(out == b"PENDING_NO_AUTOMATIC_READER\n", "old-active-or-different-pending")


def install(opts, r, label, package):
    m.root_only()
    service = "system/" + label
    # Keep the job disabled even across a reboot before the key is bound.
    m.run(["/bin/launchctl", "disable", service])
    disabled(label)
    require(package_digest(package.parent) == r["installerSHA256"], "late-package-change")
    # Do not impose the short timeout for read-only probes on Installer.
    proc = subprocess.run(["/usr/sbin/installer", "-pkg", package, "-target", "/"], cwd="/",
                          env={"LC_ALL": "C", "PATH": "/usr/bin:/bin"}, stdin=subprocess.DEVNULL,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    require(proc.returncode == 0, "installer-failed")
    unloaded(label)
    disabled(label)
    require(verify_installed(r) == pins_for(r, opts.receipt), "different-installed-pins")
    return "INSTALL_VERIFIED_JOB_DISABLED"


def hold_pause(managed):
    if not m.marker_exists(managed, m.PAUSE):
        m.create_at(managed, m.PAUSE, m.PAUSE_VALUE)


def deployment_barrier(managed, action):
    if action in ("verify", "stop"):
        return
    blockers = set(m.barriers(managed, "tor")) | set(m.barriers(managed, "nym"))
    if action in ("install", "start") and m.PAUSE in blockers:
        require(m.read_at(managed, m.PAUSE) == m.PAUSE_VALUE, "unknown-pause")
        blockers.remove(m.PAUSE)
    require(action in ("install", "start", "restart") and not blockers, "unresolved-transition")


def stop_identity(r, label):
    # No dependency on the browser, filter, keychain, grants or staged
    # installation finishing. Only the exact signed daemon may be stopped.
    path, data = job(r["teamID"])
    with m.directory(path.parent) as fd:
        require(m.read_at(fd, path.name, 65536, public=True) == data, "job-changed")
    require(m.daemon_identity(issuer(r)) == r["codeDirectoryHash"], "wrong-daemon")
    m.root_only()
    state = subprocess.run(["/bin/launchctl", "print", "system/" + label],
                           env={"LC_ALL":"C", "PATH":"/usr/bin:/bin"}, cwd="/",
                           stdin=subprocess.DEVNULL, capture_output=True, timeout=10)
    if state.returncode == 113:
        require(b"Could not find service" in state.stderr and label.encode() in state.stderr, "unknown-job")
        return "absent"
    require(state.returncode == 0 and re.findall(rb"^\s*program = (.+)$", state.stdout, re.M) ==
            [os.fsencode(m.SERVICE)], "foreign-job")
    if re.search(rb"^\s*pid = ", state.stdout, re.M):
        return m.service_generation(issuer(r), r["codeDirectoryHash"])
    return "loaded"


def protect_stop(opts, r, label, managed, progress):
    before = stop_identity(r, label)
    confirm(opts)
    require(stop_identity(r, label) == before, "job-changed")
    tx = "stop-" + uuid.uuid4().hex
    progress.update(state="UNKNOWN", transaction=tx)
    # Never repurpose, overwrite or consume the interrupted installer's record.
    m.create_at(managed, tx + ".request", opts.receipt.encode())
    request = json.dumps(dict(operation="stop", receipt=opts.receipt, transaction=tx), sort_keys=True).encode()
    owned = m.begin_protection(managed, m.ISSUER_PENDING, request)
    hold_pause(managed)
    target = "system/" + label
    m.run(["/bin/launchctl", "disable", target])
    disabled(label)
    current = stop_identity(r, label)
    if current != "absent":
        require(current == before, "different-job-after-disable")
        m.run(["/bin/launchctl", "bootout", target])
    unloaded(label)
    disabled(label)
    result = "DISABLED_UNLOADED_KEY_UNCHANGED"
    m.create_at(managed, tx + ".result", result.encode())
    m.finish_protection(managed, owned, managed, tx + ".completed.json")
    return result


def lifecycle(opts, r, label, previous):
    target = "system/" + label
    if opts.action == "start":
        m.run(["/bin/launchctl", "enable", target])
        m.run(["/bin/launchctl", "bootstrap", "system", job(opts.team)[0]])
        m.run(["/bin/launchctl", "kickstart", target])
    else:
        require(opts.action == "restart" and previous is not None, "restart-precondition")
        m.run(["/bin/launchctl", "kickstart", "-k", target])
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        try:
            pid = m.service_generation(issuer(r), r["codeDirectoryHash"])
        except m.Refused as error:
            if str(error) != "service-not-running":
                raise
        else:
            if pid != previous:
                verify_key(r, opts, verify_installed(r))
                require(m.service_generation(issuer(r), r["codeDirectoryHash"]) == pid, "unstable-job")
                return "RUNNING_SIGNED_PROCESS_ONLY"
        time.sleep(0.25)
    raise m.Refused("generation-unconfirmed")


def execute(opts, progress):
    m.root_only()
    os.umask(0o077)
    if opts.action == "prepare":
        confirm(opts)
        progress["state"] = "UNKNOWN"
        prepare()
        return "DIRECTORIES_CHECKED"
    with m.directory(m.MANAGED) as managed:
        if opts.action != "verify":
            fcntl.flock(managed, fcntl.LOCK_EX | fcntl.LOCK_NB)
        r = receipt(opts.team, opts.receipt)
        label = opts.team + "." + m.SERVICE_ID
        if opts.action == "verify":
            require(verify_installed(r) == pins_for(r, opts.receipt), "different-installed-pins")
            return "INSTALLED_FILES_VERIFIED"
        if opts.action == "stop":
            return protect_stop(opts, r, label, managed, progress)
        deployment_barrier(managed, opts.action)
        no_open_scopes()
        previous = None
        if opts.action == "install":
            package = verify_package(r, opts.receipt)
            pre_install(opts, r, label)
        else:
            pins = verify_installed(r)
            require(pins == pins_for(r, opts.receipt), "different-installed-pins")
            verify_key(r, opts, pins)
            if opts.action == "start":
                unloaded(label)
                disabled(label)
            else:
                previous = m.service_generation(issuer(r), r["codeDirectoryHash"])
        confirm(opts)
        m.check_parent(m.MANAGED, managed)
        deployment_barrier(managed, opts.action)
        no_open_scopes()
        require(receipt(opts.team, opts.receipt) == r, "receipt-changed")
        if opts.action == "install":
            pre_install(opts, r, label)
        else:
            require(verify_installed(r) == pins, "installation-changed")
            verify_key(r, opts, pins)
            if opts.action == "start":
                unloaded(label)
                disabled(label)
            else:
                require(previous == m.service_generation(issuer(r), r["codeDirectoryHash"]), "old-job-changed")
        # Any partial lifecycle mutation is reconciled externally, never replayed.
        tx = "issuer-" + uuid.uuid4().hex
        progress.update(state="UNKNOWN", transaction=tx)
        raw = json.dumps(dict(operation=opts.action, receipt=opts.receipt, previous=opts.expect,
                              transaction=tx), sort_keys=True).encode()
        m.create_at(managed, "issuer-transition.json", raw)
        if opts.action == "install":
            hold_pause(managed)
            result = install(opts, r, label, package)
        else:
            result = lifecycle(opts, r, label, previous)
        require(m.read_at(managed, "issuer-transition.json") == raw, "changed-transition")
        m.create_at(managed, tx + ".result", result.encode())
        if opts.action == "start" and m.marker_exists(managed, m.PAUSE):
            require(m.read_at(managed, m.PAUSE) == m.PAUSE_VALUE, "changed-pause")
            m.move(managed, m.PAUSE, managed, tx + ".prior-pause", m.EXCL)
        m.move(managed, "issuer-transition.json", managed, tx + ".json", m.EXCL)
        return result


def options(argv):
    p = m.Options(description=__doc__, allow_abbrev=False)
    p.add_argument("action", choices=("prepare", "install", "verify", "start", "stop", "restart"))
    for field in ("team", "receipt", "expect", "tool-sha256", "decision-sha256", "authorize"):
        p.add_argument("--" + field)
    p.add_argument("--idle-confirmed", action="store_true")
    opts = p.parse_args(argv)
    if opts.action == "verify":
        require(not opts.authorize, "read-only")
    else:
        require(opts.authorize == opts.action and (opts.idle_confirmed or opts.action == "stop"),
                "explicit-maintenance-required")
    if opts.action != "prepare":
        job(opts.team or "")
        require(m.valid_hash(opts.receipt), "missing-reviewed-receipt")
    if opts.action in ("install", "start", "restart"):
        require(m.valid_hash(opts.tool_sha256), "missing-steward-hash")
    if opts.action == "install":
        require(m.valid_hash(opts.decision_sha256) and (opts.expect == "absent" or m.valid_hash(opts.expect)),
                "missing-installation-preimage")
    else:
        require(opts.expect is None and opts.decision_sha256 is None, "unexpected-replacement")
    return opts


def main(argv):
    progress = {"state": "REFUSED"}
    try:
        result = execute(options(argv), progress)
        print(json.dumps({"state": result, "qualification": False, "keyUseProved": False}))
        return 0
    except (Exception, KeyboardInterrupt) as error:
        progress["reason"] = str(error) if isinstance(error, m.Refused) else "operation-incomplete"
        print(json.dumps(progress), file=sys.stderr)
        return 2 if progress["state"] == "UNKNOWN" else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
