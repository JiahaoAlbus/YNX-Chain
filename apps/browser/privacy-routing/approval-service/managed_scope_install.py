#!/usr/bin/env python3
"""Local managed handoff for signed network measurement scopes only.

No credential access, signing, key provisioning, activation, or service control.
The privileged entry point must run from an administrator-protected distribution.
"""
import argparse
import base64
import contextlib
import ctypes
import errno
import fcntl
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import stat
import subprocess
import sys
import time
import uuid

BASE = Path("/Library/Application Support/YNX/RouteApproval")
MANAGED = BASE / "managed"
INTAKE = MANAGED / "evidence-intake"
ISSUER_PENDING = "issuer-transition.json"
KEY_PENDING = "key-transition.json"
PAUSE = "issuer-paused.json"
PAUSE_VALUE = b"P05_PAUSED_V1"
SERVICE_ID = "com.ynxweb4.browser.routeapproval"
SERVICE = Path("/Library/PrivilegedHelperTools") / SERVICE_ID
PROVIDER_ID = "com.ynxweb4.browser.routefilter.provider"
READ = os.O_RDONLY | os.O_NONBLOCK | os.O_CLOEXEC | os.O_NOFOLLOW
DIRECTORY = READ | os.O_DIRECTORY
EXCL, SWAP = 4, 2  # Darwin renameatx_np
TRANSITIONS = {
    "nym-directory-only": {"nym-profile-init"},
    "nym-profile-init": {"nym-gateway-list"},
    "nym-gateway-list": {"nym-gateway-add", "nym-gateway-switch", "nym-runtime-proof"},
    "nym-gateway-add": {"nym-gateway-list"},
    "nym-gateway-switch": {"nym-gateway-list"},
}
STATIC = {"schema", "mode", "buildNumber", "deviceBinding", "bindingSHA256", "parentCodeHash",
          "componentSHA256", "decisionPublicKeySHA256", "reviewPublicKeySHA256",
          "host", "surface", "responseSHA256"}
FIELDS = STATIC | {"issuedAt", "expiresAt", "purpose", "scopeID", "peers"}
INDEX = {"schema", "digest", "ownerAudit", "priorScopeID", "providerGeneration",
         "priorQuestionSHA256", "priorRunID", "priorEpoch"}


class Refused(Exception):
    """Only fixed public error codes may be reported."""


def require(ok, code):
    if not ok:
        raise Refused(code)


def root_only():
    require(sys.platform == "darwin" and os.getuid() == os.geteuid() == 0 and os.getgid() == os.getegid() == 0,
            "macos-administrator-required")
    require(sys.flags.isolated and sys.flags.no_site and sys.flags.dont_write_bytecode,
            "isolated-interpreter-required")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def valid_hash(value):
    return isinstance(value, str) and re.fullmatch("[a-f0-9]{64}", value) and value != "0" * 64


def check_uuid(value, upper=False):
    require(isinstance(value, str) and (str(uuid.UUID(value)).upper() if upper else str(uuid.UUID(value))) == value,
            "invalid-id")


def unpack(raw, limit):
    require(0 < len(raw) <= limit, "invalid-length")
    value = json.loads(raw.decode("ascii"))
    # Duplicate keys, trailing newlines and alternate encodings change the signed input.
    require(type(value) is dict and json.dumps(value, separators=(",", ":"), sort_keys=True,
            allow_nan=False).encode() == raw, "noncanonical")
    return value


def blob(value, limit):
    data = base64.b64decode(value, validate=True)
    require(0 < len(data) <= limit and base64.b64encode(data).decode() == value, "invalid-data")
    return data


def stage_digest(prior, run_id):
    """Reconstruct the Native/Provider full request, not the reduced signed descriptor."""
    if prior["purpose"] == "nym-directory-only":
        stage = dict(stage="directory", sequence=1, components=prior["componentSHA256"],
                     operationArguments=["ynx-reviewed-directory"],
                     bootstrapSourceSHA256="596d541b58fdfe26082f858437165969a3933316482c279efbd21f5494b55a7b",
                     endpoints=[dict(purpose="directoryHTTPS", scheme="https", host="validator.nymtech.net",
                                     port=443, addresses=["92.39.63.14"]),
                                dict(purpose="chainRPC", scheme="https", host="rpc.nymtech.net", port=443,
                                     addresses=["194.182.169.49", "91.92.200.116",
                                                "2a04:c43:e00:6f28:400:d8ff:fe00:1483",
                                                "2a04:c46:e00:6f28:4b3:68ff:fe00:460"])])
    else:
        stage = unpack(blob(prior["nymStage"], 4096), 4096)
        stage["stage"] = {"nym-profile-init": "initializeProfile", "nym-gateway-list": "listGateways",
                          "nym-gateway-add": "addGateway", "nym-gateway-switch": "switchGateway"}[stage.pop("operation")]
    stage.update(schema="YNX_NYM_MEASUREMENT_STAGE_REQUEST_1", scopeID=prior["scopeID"], stageNonce=run_id)
    return digest(json.dumps(stage, sort_keys=True, separators=(",", ":")).encode())


def envelope(data):
    item = unpack(data, 16384)
    require(set(item) == {"payload", "signature"}, "wrong-envelope")
    signature = blob(item["signature"], 64)
    require(len(signature) == 64, "signature-length")
    return blob(item["payload"], 8192), signature


def check_time(s):
    start, end = s["issuedAt"], s["expiresAt"]
    require(type(start) is type(end) is int and 0 < end - start <= 300 and 0 < start <= time.time() < end,
            "outside-signed-window")


def parse_scope(raw, mode):
    s = unpack(raw, 8192)
    require(set(s) in (FIELDS, FIELDS | {"nymStage"}) and s["mode"] == mode and mode in ("tor", "nym")
            and s["schema"] == "P05_MEASUREMENT_NETWORK_SCOPE_1" and s["surface"] == "resources", "wrong-domain")
    check_uuid(s["scopeID"])
    check_time(s)
    require(all(valid_hash(s[k]) for k in STATIC if k.endswith("SHA256") and k != "componentSHA256")
            and re.fullmatch("[0-9a-f]{40}", s["parentCodeHash"])
            and re.fullmatch("[1-9][0-9]{0,3}", s["buildNumber"])
            and s["decisionPublicKeySHA256"] != s["reviewPublicKeySHA256"]
            and re.fullmatch("[a-z0-9][a-z0-9.-]{2,251}[a-z]", s["host"]), "bad-binding")
    keys = {"nym", "manifest", "successor", "probe", "proofResponse"} if mode == "nym" else {
        "arti", "lyrebird", "manifest", "bridges"}
    require(set(s["componentSHA256"]) == keys and all(valid_hash(x) for x in s["componentSHA256"].values())
            and (mode != "nym" or s["componentSHA256"]["proofResponse"] == s["responseSHA256"]),
            "bad-components")
    require(len(s["peers"]) <= 32 and s["peers"] == sorted(set(s["peers"])) and
            bool(s["peers"]) == (s["purpose"] != "nym-gateway-list"), "bad-peers")
    if "nymStage" not in s:
        require(s["purpose"] == ("nym-directory-only" if mode == "nym" else "single-https-get"), "bad-initial")
    else:
        t = unpack(blob(s["nymStage"], 4096), 4096)
        steps = {"nym-profile-init": (2,), "nym-gateway-list": (3, 5, 7), "nym-gateway-add": (4,),
                 "nym-gateway-switch": (4, 6), "nym-runtime-proof": (4, 6, 8)}
        require(mode == "nym" and t["schema"] == "YNX_NYM_MEASUREMENT_CONTINUATION_1"
                and s["purpose"] == t["operation"] and type(t["sequence"]) is int
                and t["sequence"] in steps.get(s["purpose"], ()) and t["components"] == s["componentSHA256"]
                and all(valid_hash(t[k]) for k in ("previousRequestSHA256", "previousRootClosureSHA256",
                                                   "previousResultSHA256")), "bad-stage")
    return s


def correlate(old, new, raw, index, consumed, successor):
    """Match precisely the root-private files written by NymPendingReview.create."""
    ident = unpack(index, 8192)
    require(set(ident) == INDEX and ident["schema"] == "P05_NYM_STAGE_JOURNAL_1"
            and ident["digest"] == digest(raw) and ident["priorScopeID"] == old["scopeID"]
            and new["scopeID"] != old["scopeID"] and valid_hash(ident["priorQuestionSHA256"])
            and valid_hash(ident["ownerAudit"]) and consumed == ident["priorQuestionSHA256"].encode()
            and successor == ident["digest"].encode(), "journal-mismatch")
    check_uuid(ident["priorRunID"])
    for field in ("providerGeneration", "priorEpoch"):
        check_uuid(ident[field], upper=True)
    require(old["mode"] == "nym" and new["purpose"] in TRANSITIONS.get(old["purpose"], ())
            and all(old[k] == new[k] for k in STATIC | {"issuedAt", "expiresAt"}), "invalid-transition")
    stage = unpack(blob(new["nymStage"], 4096), 4096)
    require(stage["previousRequestSHA256"] == stage_digest(old, ident["priorRunID"]), "prior-stage-mismatch")
    if "nymStage" not in old:
        require(stage["sequence"] == 2 and stage["profileID"] == "ynx-route-bundled-" + old["scopeID"],
                "profile-mismatch")
    else:
        last = unpack(blob(old["nymStage"], 4096), 4096)
        require(stage["sequence"] == last["sequence"] + 1
                and all(stage[k] == last[k] for k in ("profileID", "directorySHA256", "directoryEpoch",
                                                       "entryIdentity", "requester", "socksPort"))
                and ("profileSHA256" not in last or last["profileSHA256"] == stage["profileSHA256"]),
                "sequence-mismatch")
    # RootClosureObserver encodes the actual closed-deny-only receipt with these fields.
    closure = dict(schema="P05_OBSERVED_CONTROL_CLOSURE_V1", mode="nym", runID=ident["priorRunID"],
                   epoch=ident["priorEpoch"], providerGeneration=ident["providerGeneration"],
                   rootAuditTokenSHA256=ident["ownerAudit"], ownerControlClosed=True,
                   preparationControlClosed=True, state="closed-deny-only")
    require(digest(json.dumps(closure, sort_keys=True, separators=(",", ":")).encode()) ==
            stage["previousRootClosureSHA256"], "closure-digest-mismatch")


def local_lib():
    return ctypes.CDLL("/usr/lib/libSystem.B.dylib", use_errno=True)


def no_acl(fd):
    # Never silently ignore a permissive extended ACL on an otherwise 0600 file.
    lib = local_lib()
    get = lib.acl_get_fd_np
    get.restype = ctypes.c_void_p
    acl = get(fd, 0x100)  # ACL_TYPE_EXTENDED
    if not acl:
        require(ctypes.get_errno() == errno.ENOENT, "acl-unavailable")
        return
    entry = ctypes.c_void_p()
    try:
        require(lib.acl_get_entry(ctypes.c_void_p(acl), 0, ctypes.byref(entry)) == -1
                and ctypes.get_errno() == errno.EINVAL, "extended-acl")
    finally:
        lib.acl_free(ctypes.c_void_p(acl))


def validate_meta(m, *, directory=False, private=True, trusted=False):
    require(m.st_uid == 0 and not (m.st_mode & 0o7002), "unsafe-owner-or-mode")
    require((stat.S_ISDIR(m.st_mode) if directory else stat.S_ISREG(m.st_mode) and m.st_nlink == 1),
            "not-single-regular-or-directory")
    if private:
        require(m.st_gid == 0 and stat.S_IMODE(m.st_mode) == (0o700 if directory else 0o600),
                "not-private")
    elif m.st_mode & 0o020:
        require(trusted and m.st_gid == 80, "shared-write")


def node(m):
    return m.st_dev, m.st_ino


def stamp(m):
    return node(m) + (m.st_ctime_ns, m.st_mtime_ns, m.st_mode, m.st_size, m.st_nlink, m.st_uid, m.st_gid)


@contextlib.contextmanager
def directory(path):
    require(path.is_absolute() and ".." not in path.parts, "not-absolute")
    root_only()
    with contextlib.ExitStack() as stack:
        fd = os.open("/", DIRECTORY)
        stack.callback(os.close, fd)
        current = Path("/")
        for name in path.parts[1:]:
            current /= name
            fd = os.open(name, DIRECTORY, dir_fd=fd)
            stack.callback(os.close, fd)
            trusted = current in (Path("/Applications"), Path("/Library"), Path("/Library/Application Support"))
            meta = os.fstat(fd)
            validate_meta(meta, directory=True, private=(current == BASE or BASE in current.parents), trusted=trusted)
            if not trusted:
                no_acl(fd)
        yield fd


def check_parent(path, fd):
    with directory(path) as actual:
        require(node(os.fstat(fd)) == node(os.fstat(actual)), "directory-changed")


def check_name(name):
    require(name and name not in (".", "..") and "/" not in name and "\0" not in name, "unsafe-leaf")


def read_at(parent, name, limit=8192, *, optional=False, public=False, binary=False):
    check_name(name)
    try:
        m = os.stat(name, dir_fd=parent, follow_symlinks=False)
    except FileNotFoundError:
        if optional:
            return None
        raise
    validate_meta(m, private=not public)
    require(0 < m.st_size <= limit and (not binary or m.st_mode & 0o100), "size-or-executable")
    fd = os.open(name, READ, dir_fd=parent)
    try:
        no_acl(fd)
        require(stamp(m) == stamp(os.fstat(fd)), "changed-before-read")
        data = hashlib.sha256() if binary else bytearray()
        remaining = m.st_size
        while remaining:
            block = os.read(fd, min(remaining, 1 << 20))
            require(block, "short-read")
            data.update(block) if binary else data.extend(block)
            remaining -= len(block)
        require(not os.read(fd, 1) and stamp(os.fstat(fd)) == stamp(m) ==
                stamp(os.stat(name, dir_fd=parent, follow_symlinks=False)), "changed-during-read")
        return data.hexdigest() if binary else bytes(data)
    finally:
        os.close(fd)


def create_at(parent, name, data):
    root_only()
    check_name(name)
    fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_CLOEXEC | os.O_NOFOLLOW, 0o600, dir_fd=parent)
    try:
        no_acl(fd)
        validate_meta(os.fstat(fd))
        require(os.write(fd, data) == len(data), "partial-write")
        os.fsync(fd)
    finally:
        os.close(fd)
    os.fsync(parent)
    require(read_at(parent, name, len(data)) == data, "write-reread")


def move(source, filename, target, destination, flags):
    root_only()
    check_name(filename)
    check_name(destination)
    require(flags in (SWAP, EXCL) and os.fstat(source).st_dev == os.fstat(target).st_dev, "non-atomic-volume")
    result = local_lib().renameatx_np(source, os.fsencode(filename), target, os.fsencode(destination), flags)
    require(result == 0, "atomic-move-refused")
    os.fsync(source)
    os.fsync(target)


def run(argv):
    root_only()
    result = subprocess.run(argv, cwd="/", env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"},
                            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            timeout=30, close_fds=True, check=False)
    require(result.returncode == 0, "external-review-refused")
    return result.stdout, result.stderr


def hash_binary(path):
    with directory(path.parent) as parent:
        return read_at(parent, path.name, 512 << 20, public=True, binary=True)


def requirement(team, identifier=None, cdhash=None):
    require(re.fullmatch("[A-Z0-9]{10}", team), "team-format")
    rule = ('anchor apple generic and certificate leaf[subject.OU] = "' + team +
            '" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists')
    if identifier:
        rule += ' and identifier "' + identifier + '"'
    if cdhash:
        require(re.fullmatch("[a-f0-9]{40}", cdhash), "code-directory-hash")
        rule += ' and cdhash H"' + cdhash + '"'
    return "-R=" + rule


def verify_binary(path, team, sha, identifier=None):
    require(valid_hash(sha) and hash_binary(path) == sha, "release-digest")
    run(["/usr/bin/codesign", "--verify", "--strict", "--all-architectures", requirement(team, identifier), path])
    require(hash_binary(path) == sha, "binary-changed")


def daemon_identity(opts):
    verify_binary(SERVICE, opts.team, opts.service_sha256, SERVICE_ID)
    _, details = run(["/usr/bin/codesign", "--display", "--verbose=4", SERVICE])
    match = re.findall(rb"^CDHash=([0-9a-f]{40})$", details, re.M)
    require(len(match) == 1 and hash_binary(SERVICE) == opts.service_sha256, "issuer-mismatch")
    return match[0].decode()


def release(opts):
    code = daemon_identity(opts)
    verify_binary(INTAKE, opts.team, opts.intake_sha256, SERVICE_ID + ".evidence-intake")
    require(opts.app.parent == Path("/Applications") and opts.app.suffix == ".app"
            and opts.filter_host.parent == Path("/Applications") and opts.filter_host.suffix == ".app",
            "installed-copy-required")
    role = opts.app / "Contents/Helpers" / ("YNX " + opts.mode.capitalize() + " Route.app")
    provider = opts.filter_host / "Contents/Library/SystemExtensions" / (PROVIDER_ID + ".systemextension")
    binary = role / "Contents/MacOS/YNXBrowserNative"
    extension = provider / "Contents/MacOS/YNXPrivacyFilter"
    require(hash_binary(binary) == opts.role_sha256 and hash_binary(extension) == opts.provider_sha256,
            "role-or-provider-digest")
    run(["/usr/bin/codesign", "--verify", "--strict", "--all-architectures",
         requirement(opts.team, PROVIDER_ID), provider])
    with directory(provider / "Contents") as fd:
        info = plistlib.loads(read_at(fd, "Info.plist", 1 << 20, public=True))
    pins = info["YNXNetworkMeasurementPins"]
    require(set(pins) == {"service", "decision", "review"}
            and info["YNXSyntheticAcceptanceCompiled"] is False and "YNXSyntheticProviderSelfFaultTesting" not in info
            and pins["service"] == code and all(type(pins[k]) is bytes and len(pins[k]) == 32
            and any(pins[k]) for k in ("decision", "review")) and pins["decision"] != pins["review"],
            "provider-pins")
    return role, provider, pins


def service_generation(opts, code):
    label = opts.team + "." + SERVICE_ID
    with directory(Path("/Library/LaunchDaemons")) as directory_fd:
        job = read_at(directory_fd, label + ".plist", 65536, public=True)
    require(job == plistlib.dumps({"Label": label, "ProgramArguments": [str(SERVICE)], "UserName": "root",
            "MachServices": {label: True}, "ProcessType": "Background", "ThrottleInterval": 10, "Umask": 0o077}),
            "launch-job-mismatch")
    raw, _ = run(["/bin/launchctl", "print", "system/" + label])
    pids = re.findall(rb"^\s*pid = ([1-9][0-9]*)$", raw, re.M)
    require(len(pids) == 1 and re.search(rb"^\s*state = running$", raw, re.M), "service-not-running")
    pid = pids[0].decode()
    run(["/usr/bin/codesign", "--verify", requirement(opts.team, SERVICE_ID, code), pid])
    return pid


def check_restart(opts):
    code = daemon_identity(opts)
    previous = service_generation(opts, code)
    if not opts.wait_restart:
        return {"state": "RUNNING_SIGNATURE_CHECKED"}
    until = time.monotonic() + opts.wait_restart
    # Observe only. No kickstart, bootout or implicit relaunch.
    while time.monotonic() < until:
        time.sleep(0.25)
        try:
            current = service_generation(opts, code)
        except Refused as error:
            if str(error) == "service-not-running":
                continue
            raise
        if current != previous:
            require(daemon_identity(opts) == code and service_generation(opts, code) == current,
                    "unstable-service-generation")
            return {"state": "CHANGED_PID_SIGNATURE_CHECKED"}
    raise Refused("restart-unconfirmed")


def compare_current(actual, expected):
    require((actual is None and expected == "absent") or
            (actual is not None and valid_hash(expected) and digest(actual) == expected), "preimage-mismatch")


def marker_exists(fd, name):
    # Presence is enough to fence new authority. An unreadable marker or a
    # symlink must not turn UNKNOWN into a clean state.
    check_name(name)
    try:
        os.stat(name, dir_fd=fd, follow_symlinks=False)
        return True
    except FileNotFoundError:
        return False
    except OSError:
        return True


def barriers(fd, mode):
    require(mode in ("tor", "nym"), "invalid-mode")
    return [name for name in (ISSUER_PENDING, KEY_PENDING, PAUSE, mode + "-scope-transition.json")
            if marker_exists(fd, name)]


def allow_scope_action(fd, action, mode):
    if action in ("status", "service-check", "revoke"):
        return
    require(action in ("draft", "export", "install") and not barriers(fd, mode),
            "deployment-paused-or-incomplete")


def begin_protection(fd, mark, request):
    # Caller owns the managed-directory writer lock. An interrupted stop or
    # retirement must itself block grants, even if the slot now looks empty.
    # An older transition already blocks grants and belongs to its own owner.
    require(mark in (ISSUER_PENDING, "tor-scope-transition.json", "nym-scope-transition.json"),
            "invalid-protection-marker")
    if marker_exists(fd, mark):
        return None
    create_at(fd, mark, request)
    return mark, request


def finish_protection(fd, owned, archive_fd, archive):
    if owned is not None:
        mark, request = owned
        require(read_at(fd, mark) == request, "changed-protection-marker")
        move(fd, mark, archive_fd, archive, EXCL)


def check_unspent(records, managed, scope):
    key = scope["scopeID"]
    for fd, name in ((records, key), (records, key + ".next"), (managed, "seen-" + key)):
        require(read_at(fd, name, optional=True) is None, "spent-or-uncertain")
    if "nymStage" not in scope:
        for suffix in (".request.json", ".index"):
            require(read_at(records, key + suffix, optional=True) is None, "not-an-initial-request")


def successor_request(records, previous, wanted):
    old = previous["scopeID"]
    marker = read_at(records, old + ".next", 64)
    require(valid_hash(wanted) and marker == wanted.encode(), "proposal-mismatch")
    # The service exposes only a digest over IPC. Never ask for the private
    # journal's filenames or print the authenticated caller's index.
    matches = []
    for name in os.listdir(records):
        if not re.fullmatch(r"[a-f0-9-]{36}\.index", name):
            continue
        index = read_at(records, name, 8192)
        if unpack(index, 8192).get("digest") == wanted:
            matches.append((name[:-6], index))
    require(len(matches) == 1, "missing-or-ambiguous-journal")
    scope_id, index = matches[0]
    check_uuid(scope_id)
    raw = read_at(records, scope_id + ".request.json")
    new = parse_scope(raw, "nym")
    require(new["scopeID"] == scope_id, "wrong-scope-id")
    correlate(previous, new, raw, index, read_at(records, old, 64), marker)
    return raw


def stage_verified(opts, tx, work, raw, signature, name, old=False):
    prefix = "prior" if old else "candidate"
    require(len(signature) == 64, "signature-length")
    req, sig = prefix + ".request.json", prefix + ".sig"
    create_at(tx, req, raw)
    create_at(tx, sig, signature)
    verify_binary(INTAKE, opts.team, opts.intake_sha256, SERVICE_ID + ".evidence-intake")
    run([INTAKE, "--attach-network-measurement", work / req, work / sig, work / name])
    wrapped = read_at(tx, name, 16384)
    require(envelope(wrapped) == (raw, signature) and hash_binary(INTAKE) == opts.intake_sha256,
            "intake-output-mismatch")
    if old:
        move(tx, name, tx, "prior.verified.json", EXCL)
    return wrapped


def same_install(opts, tx, work, host, response, expected=None):
    role, provider, pins = release(opts)
    run([INTAKE, "--network-measurement-request", host, response, role, provider, work / "live.request.json"])
    live = read_at(tx, "live.request.json")
    current = parse_scope(live, opts.mode)
    require(current["host"] == host and current["responseSHA256"] == response
            and current["reviewPublicKeySHA256"] == digest(pins["review"])
            and current["decisionPublicKeySHA256"] == digest(pins["decision"])
            and "nymStage" not in current, "live-release-mismatch")
    if expected is not None:
        require(all(current[k] == expected[k] for k in STATIC)
                and ("nymStage" in expected or expected["peers"] == current["peers"]),
                "different-installation")
    return live


def reserve(managed, scope, data, existing=False):
    # Never remove a failed reservation. A later read-only inspection can
    # distinguish a completed install from a reserved but unpublished record.
    mark = "seen-" + scope["scopeID"]
    old = read_at(managed, mark, optional=True)
    value = digest(data).encode()
    if old is None:
        create_at(managed, mark, value)
    else:
        require(existing and old == value, "reservation-conflict")


def check_consistent(opts, base, managed, records, tx, work, name, original):
    for path, fd in ((BASE, base), (BASE / "consumed", records), (MANAGED, managed), (work, tx)):
        if fd is not None:
            check_parent(path, fd)
    actual = read_at(base, name, 131072, optional=True)
    require(actual == original, "preimage-changed")
    compare_current(actual, opts.expect)


def manage(opts, stack, progress):
    root_only()
    if opts.action == "service-check":
        return check_restart(opts)
    name = opts.mode + ".network-measurement.json"
    base = stack.enter_context(directory(BASE))
    managed = stack.enter_context(directory(MANAGED))
    if opts.action != "status":
        fcntl.flock(managed, fcntl.LOCK_EX | fcntl.LOCK_NB)
    allow_scope_action(managed, opts.action, opts.mode)
    original = read_at(base, name, 131072, optional=True)
    if opts.action == "status":
        blocks = barriers(managed, opts.mode)
        if original is None:
            return {"state": "ABSENT", "barriers": blocks}
        info = {"state": "PRESENT_UNVERIFIED", "envelopeSHA256": digest(original), "barriers": blocks}
        try:
            records = stack.enter_context(directory(BASE / "consumed"))
            payload, _ = envelope(original)
            s = parse_scope(payload, opts.mode)
            info.update(purpose=s["purpose"], requestSHA256=digest(payload))
            consumed = read_at(records, s["scopeID"], 64, optional=True)
            pending = read_at(records, s["scopeID"] + ".next", 64, optional=True)
            if consumed is not None:
                require(valid_hash(consumed.decode("ascii")), "incomplete-record")
                info["state"] = "CONSUMED_UNVERIFIED"
            if pending is not None:
                successor_request(records, s, pending.decode("ascii"))
                info.update(state="PENDING_UNVERIFIED", pendingSHA256=pending.decode("ascii"))
        except (ValueError, TypeError, KeyError, Refused, OSError, RecursionError):
            info["state"] = "EXPIRED_OR_UNKNOWN"
        return info

    records = None if opts.action == "revoke" else stack.enter_context(directory(BASE / "consumed"))
    compare_current(original, opts.expect)
    if opts.action == "draft":
        require(original is None, "revoke-first")
    if opts.action in ("export", "revoke"):
        require(original is not None, "no-current")
    daemon_identity(opts)
    if opts.action != "revoke":
        verify_binary(INTAKE, opts.team, opts.intake_sha256, SERVICE_ID + ".evidence-intake")
    if opts.action == "export":
        require(opts.mode == "nym", "nym-only")
    old = None
    if original is not None and opts.action != "revoke":
        prior, prior_sig = envelope(original)
        old = parse_scope(prior, opts.mode)
        require(opts.mode == "nym" and old["purpose"] in TRANSITIONS, "revoke-first")
        proposed = successor_request(records, old, opts.request_sha256)
    if opts.action == "install":
        proposed = read_at(managed, opts.request_sha256 + ".request.json")
        signature = read_at(managed, opts.request_sha256 + ".sig", 64)
        require(digest(proposed) == opts.request_sha256 and len(signature) == 64
                and digest(signature) == opts.signature_sha256, "reviewed-input-mismatch")
    if opts.action in ("export", "install"):
        new = parse_scope(proposed, opts.mode)
        require(("nymStage" in new) == (old is not None), "missing-predecessor")
        check_unspent(records, managed, new)
        if old is not None:
            require(successor_request(records, old, opts.request_sha256) == proposed, "not-service-draft")

    # Each work directory survives any failure. No cleanup or resubmission.
    work = MANAGED / ("tx-" + uuid.uuid4().hex)
    progress["transaction"] = work.name
    os.mkdir(work.name, 0o700, dir_fd=managed)
    os.fsync(managed)
    tx = stack.enter_context(directory(work))
    os.umask(0o077)
    check_consistent(opts, base, managed, records, tx, work, name, original)
    if opts.action == "revoke":
        # Expired or malformed material must remain removable. No parsing
        # failure can substitute another preimage or permit re-installation.
        progress["publication"] = "UNKNOWN"
        request = json.dumps(dict(operation="revoke", previous=opts.expect,
                                  transaction=work.name), sort_keys=True).encode()
        create_at(tx, "retirement.request", request)
        owned = begin_protection(managed, opts.mode + "-scope-transition.json", request)
        try:
            raw, _ = envelope(original)
            key = unpack(raw, 8192)["scopeID"]
            check_uuid(key)
        except (ValueError, TypeError, KeyError, AttributeError, Refused, RecursionError):
            key = None
        if key is not None and not marker_exists(managed, "seen-" + key):
            reserve(managed, {"scopeID": key}, original)
        check_consistent(opts, base, managed, records, tx, work, name, original)
        move(base, name, tx, "retired.json", EXCL)
        require(read_at(tx, "retired.json", 131072) == original
                and read_at(base, name, optional=True) is None, "retirement-unconfirmed")
        finish_protection(managed, owned, tx, "retirement.completed.json")
        return {"state": "REMOVED_ON_DISK", "runtimeRevocation": "UNCONFIRMED", "transaction": work.name}

    if old is not None:
        require(stage_verified(opts, tx, work, prior, prior_sig, name, old=True) == original, "old-signature")
    if opts.action == "draft":
        proposed = same_install(opts, tx, work, opts.host, opts.response_sha256)
        new = parse_scope(proposed, opts.mode)
    else:
        same_install(opts, tx, work, new["host"], new["responseSHA256"], new)
    if opts.action == "install":
        signed = stage_verified(opts, tx, work, proposed, signature, name)
        require(read_at(managed, opts.request_sha256 + ".request.json") == proposed
                and read_at(managed, opts.request_sha256 + ".sig", 64) == signature,
                "submitted-files-changed")
    release(opts)
    check_consistent(opts, base, managed, records, tx, work, name, original)
    if old is not None:
        require(successor_request(records, old, opts.request_sha256) == proposed, "journal-changed")
    check_unspent(records, managed, new)
    check_time(new)
    result = {"requestSHA256": digest(proposed), "purpose": new["purpose"], "transaction": work.name}
    allow_scope_action(managed, opts.action, opts.mode)
    if opts.action != "install":
        create_at(managed, digest(proposed) + ".request.json", proposed)
        return dict(result, state="UNSIGNED_REVIEW_COPY")
    mark = opts.mode + "-scope-transition.json"
    transition = json.dumps(dict(previous=opts.expect, envelope=digest(signed),
                                 transaction=work.name), sort_keys=True).encode()
    progress["publication"] = "UNKNOWN"
    create_at(managed, mark, transition)
    if old is not None:
        reserve(managed, old, original, existing=True)
    reserve(managed, new, signed)
    check_consistent(opts, base, managed, records, tx, work, name, original)
    require(read_at(records, new["scopeID"], optional=True) is None
            and read_at(tx, name, 16384) == signed, "publication-conflict")
    check_time(new)
    require(barriers(managed, opts.mode) == [mark] and read_at(managed, mark) == transition,
            "publication-paused")
    move(tx, name, base, name, SWAP if original is not None else EXCL)
    require(read_at(base, name, 16384) == signed and read_at(tx, name, 16384, optional=True) == original,
            "atomic-swap-unconfirmed")
    check_time(new)
    require(read_at(managed, mark) == transition, "publication-unconfirmed")
    move(managed, mark, tx, "completed-transition.json", EXCL)
    return dict(result, state="INSTALLED_ON_DISK", envelopeSHA256=digest(signed), activation=False)


class Options(argparse.ArgumentParser):
    def error(self, message):
        # argparse's default diagnostic can include paths or submitted strings.
        raise Refused("invalid-command")


def get_options(argv):
    parser = Options(description=__doc__, allow_abbrev=False)
    commands = parser.add_subparsers(dest="action", required=True)
    for name in ("status", "draft", "export", "install", "revoke", "service-check"):
        command = commands.add_parser(name, allow_abbrev=False)
        if name != "service-check":
            command.add_argument("--mode", choices=["tor", "nym"], required=True)
        if name == "status":
            continue
        command.add_argument("--team", required=True)
        command.add_argument("--service-sha256", required=True)
        if name == "service-check":
            command.add_argument("--wait-restart", type=int, default=0)
            continue
        command.add_argument("--expect", required=True, help="Existing signed envelope SHA256 or absent")
        if name == "revoke":
            continue
        for field in ("app", "filter-host"):
            command.add_argument("--" + field, type=Path, required=True)
        for field in ("role-sha256", "provider-sha256", "intake-sha256"):
            command.add_argument("--" + field, required=True)
        if name == "draft":
            command.add_argument("--host", required=True)
            command.add_argument("--response-sha256", required=True)
        else:
            command.add_argument("--request-sha256", required=True)
        if name == "install":
            command.add_argument("--signature-sha256", required=True)
    opts = parser.parse_args(argv)
    require(all(valid_hash(v) for k, v in vars(opts).items() if k.endswith("sha256")), "invalid-digest")
    require(0 <= getattr(opts, "wait_restart", 0) <= 300, "invalid-wait")
    if hasattr(opts, "team"):
        requirement(opts.team)
    if hasattr(opts, "expect"):
        require((opts.expect == "absent" and opts.action in ("draft", "install")) or
                (valid_hash(opts.expect) and opts.action != "draft"), "explicit-preimage-required")
    if opts.action == "export":
        require(opts.mode == "nym", "nym-only")
    if opts.action == "draft":
        require(re.fullmatch("[a-z0-9][a-z0-9.-]{2,251}[a-z]", opts.host), "invalid-target")
    return opts


def main(argv):
    progress = {}
    try:
        opts = get_options(argv)
        root_only()
        with contextlib.ExitStack() as stack:
            result = manage(opts, stack, progress)
        print(json.dumps(result, sort_keys=True))
        return 0
    except (Exception, KeyboardInterrupt) as error:
        reason = str(error) if isinstance(error, Refused) else "operation-incomplete"
        if isinstance(error, BlockingIOError):
            reason = "another-managed-operation"
        unknown = "transaction" in progress
        print(json.dumps(dict(progress, state="UNKNOWN" if unknown else "REFUSED", reason=reason),
                         sort_keys=True), file=sys.stderr)
        return 2 if unknown else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
