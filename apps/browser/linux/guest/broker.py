"""Linux guest network broker. Runs as one unprivileged service account per mode."""
from __future__ import annotations

import array
import asyncio
from contextlib import suppress
import json
import os
from pathlib import Path
import pwd
import re
import select
import signal
import socket
import stat
import sys
import time

BASE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BASE))
from guest import host_link
from guest.chain import Coupling
from guest.proxy import (CLIENT_TIMEOUT, CONNECT_CAUSES, CONNECT_PHASES,
                         MAX_CONNECT_MS, PORTS, STANDARD_FAILURE_REPS, Relay, verify_https)
from guest.route import (BIND, MODES, TOR_PROOF_STAGES, activated_socket, network_path,
                         peer, cookie, uptime, tor_bootstrap_hint, first_stop_summary)


def session_options(mode, transport, base=BASE):
    if transport != "nym":
        return ("--bootstrap-timeout", "420", "--reuse-public-directory")
    # An explicit distribution option, only for standalone Nym. No runtime
    # environment override, alternate origin, format retry or route fallback.
    options = ("--session-seconds", "3600")
    marker = base / "nym-described-binary"
    if mode == "nym" and (marker.exists() or marker.is_symlink()):
        if (marker.is_symlink() or not marker.is_file() or marker.stat().st_size != 8
                or marker.read_bytes() != b"bincode\n"):
            raise RuntimeError("invalid_described_format")
        options += ("--directory-format", "bincode")
    return options


def receive_listener(control, mode, address=BIND):
    fds = array.array("i")
    message, anc, flags, _ = control.recvmsg(80, socket.CMSG_SPACE(4 * fds.itemsize),
                                            socket.MSG_CMSG_CLOEXEC)
    try:
        for level, typ, data in anc:
            if (level, typ) == (socket.SOL_SOCKET, socket.SCM_RIGHTS):
                fds.frombytes(data[:len(data) - len(data) % fds.itemsize])
        if (flags & (socket.MSG_TRUNC | socket.MSG_CTRUNC) or len(fds) != 1
                or message != b"attach:" + mode.encode("ascii")):
            raise ValueError("invalid attachment")
        listen = socket.socket(fileno=fds.pop())
        try:
            # The accepted UNIX socket can be allocated in the caller's netns.
            # Only a locally created socket identifies this process's namespace.
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as own:
                local_net, remote_net = cookie(own), cookie(listen)
                log("attachment-check", own_distinct=local_net != remote_net,
                    control_matches_listener=cookie(control) == remote_net)
            if (listen.family != socket.AF_INET or listen.type != socket.SOCK_STREAM
                    or listen.getsockname() != address
                    or not listen.getsockopt(socket.SOL_SOCKET, socket.SO_ACCEPTCONN)
                    or local_net == remote_net):
                raise ValueError("missing dedicated browser namespace")
            listen.setblocking(False)
            return listen
        except BaseException:
            listen.close()
            raise
    finally:
        for fd in fds:
            os.close(fd)


def socket_owner(port):
    # The account is private to a single supervised backend and its children.
    # Reject replacement sockets, wildcard binds and other listeners on the port.
    owners = []
    for family in ("tcp", "tcp6"):
        path = Path("/proc/net") / family
        if family == "tcp6" and not path.exists():
            continue
        for line in path.read_text().splitlines()[1:]:
            fields = line.split()
            ip, hexport = fields[1].split(":")
            if fields[3] == "0A" and int(hexport, 16) == port:
                if ip != "0100007F" or int(fields[7]) != os.geteuid():
                    return None
                owners.append(int(fields[9]))
    return owners[0] if len(owners) == 1 and owners[0] else None


def uplink():
    # Interface and default gateway are observed in the guest's backend namespace.
    v4 = [l.split()[:4] for l in Path("/proc/net/route").read_text().splitlines()[1:]
          if l.split()[1] == "00000000"]
    route6 = Path("/proc/net/ipv6_route")
    v6 = [x.split()[4:6] + x.split()[-1:] for x in route6.read_text().splitlines()
          if x.split()[1] == "00" and x.split()[-1] != "lo"] if route6.exists() else []
    links = [(p.name, (p / "carrier").read_text().strip()) for p in Path("/sys/class/net").iterdir()
             if p.name != "lo" and (p / "operstate").read_text().strip() == "up"]
    return (v4, v6, sorted(links))


def log(event, **fields):
    # No navigation URLs, search strings, external addresses or credentials.
    row = dict(event=event, boottime=round(uptime(), 3), **fields)
    if fields.get("mode") == "tor":
        # mark() runs on the watchdog's event loop. Never wait for systemd
        # to drain stdout before emitting a status or revoking a connection.
        # Do not change file flags shared with the service manager.
        try:
            fd = sys.stdout.fileno()
            if stat.S_ISSOCK(os.fstat(fd).st_mode):
                if select.select([], [fd], [], 0)[1]:
                    _journal_packet(row, fd)
                return
        except (AttributeError, OSError, ValueError):
            return
    print(json.dumps(row, separators=(",", ":")), flush=True)


def tor_directory_timing(phase, progress, sample):
    """Independent QA counters. Never pass the controller's untrusted object through."""
    if (phase not in ("directory", "consensus", "certificates", "descriptors", "circuit")
            or type(progress) is not int or not 20 <= progress <= 95
            or type(sample) is not dict or set(sample) != {
                "cpu_ms", "consensus_64k", "descriptors_64k", "certs_present", "poll_max_ms", "polls"}):
        return None
    certs = sample["certs_present"]
    if certs is not None and type(certs) is not bool:
        return None
    data = dict(phase=phase, progress=progress, certs_present=certs)
    for name, limit in (("cpu_ms", 3600000), ("consensus_64k", 128), ("descriptors_64k", 256),
                        ("poll_max_ms", 60000), ("polls", 4096)):
        value = sample[name]
        if value is not None and (type(value) is not int or not 0 <= value <= limit):
            return None
        data[name] = value
    if (data["polls"] is None or (data["polls"] == 0) != (data["poll_max_ms"] is None)
            or data["cpu_ms"] is not None and data["cpu_ms"] % 100):
        return None
    return data


def _write_tor_timing(data):
    row = dict(event="tor_directory_timing", mode="tor", boottime=round(uptime(), 3), **data)
    _journal_packet(row, 1)


def _journal_packet(row, output):
    """Best effort only on the existing local journal socket, no blocking fallback."""
    fd = None
    try:
        fd = os.dup(output)
        with socket.socket(fileno=fd) as journal:
            fd = None
            if journal.family != socket.AF_UNIX:
                return
            raw = (json.dumps(row, separators=(",", ":")) + "\n").encode("ascii")
            journal.send(raw, socket.MSG_DONTWAIT | socket.MSG_NOSIGNAL)
    except OSError:
        pass
    finally:
        if fd is not None:
            with suppress(OSError):
                os.close(fd)


def log_exec_mismatch(mode, message):
    """Record only bounded equality facts, after revoking access. Never log paths or IDs."""
    if (mode not in ("nym", "uplink") or message.get("state") != "blocked"
            or message.get("reason") != "backend_executable_mismatch"):
        return
    report = message.get("execIdentity")
    bits = {"sameDevice", "sameInode", "sourceFDMatches", "procFDMatches",
            "observedIsController", "procSelfPIDMatches", "childBirthMatches"}
    if (type(report) is not dict or set(report) != bits | {"stage", "childState", "launchElapsedMs"}
            or type(report["sameDevice"]) is not bool or type(report["sameInode"]) is not bool
            or (report["sameDevice"] and report["sameInode"])
            or any(report[key] is not None and type(report[key]) is not bool for key in bits)
            or report["stage"] not in ("directory", "initializing", "gateway_list", "gateway_add",
                                       "gateway_switch", "runtime", "unknown")
            or report["childState"] not in ("not_reaped", "reaped", "unknown")
            or type(report["launchElapsedMs"]) is not int or not 0 <= report["launchElapsedMs"] < 2**31):
        return
    log("exec_identity", mode=mode, **report)


def directory_progress(record):
    """Keep only finite, public stage data from the verified directory reader."""
    if not isinstance(record, dict):
        return
    # The native reader emits this bit only on the fixed second attempt.
    if "retry" in record and record["retry"] is not True:
        return
    if set(record) - {"retry"} != {
        "endpoint", "page", "phase", "elapsed_ms", "status", "body_bytes", "failure"
    }:
        return
    if record["endpoint"] not in ("basic", "described", "epoch") or record["phase"] not in (
        "Policy", "ClientBuild", "RequestBuild", "AwaitHeaders", "Body", "Json", "Complete"
    ):
        return
    for k, lo, hi in (("page", 0, 999), ("status", 100, 599),
                      ("elapsed_ms", 0, 120000), ("body_bytes", 0, 4194304)):
        num = record[k]
        if num is None and k in ("page", "status"):
            continue
        if type(num) is not int or not lo <= num <= hi:
            return
    failure = record["failure"]
    if failure not in (None, "PolicyExpired", "StepTimedOut", "BodyIdleTimedOut",
                       "ClientBuild", "RequestBuild", "Status", "BodyLimit", "Json"):
        if not isinstance(failure, str) or not re.fullmatch(
                r"Transport:timeout=(?:true|false),connect=(?:true|false),"
                r"body=(?:true|false),decode=(?:true|false)", failure):
            return
    log("directory", **record)
    # Only bounded progress data is intended for the UI. No reader output,
    # network identities, URLs or authentication data cross this channel.
    return {k: record[k] for k in ("endpoint", "phase", "body_bytes")}


def directory_retry_hint(value, now):
    """A display deadline only. Never part of ready, egress, or lease state."""
    if type(value) is not dict or value.keys() != {
            "attempt", "afterSeconds", "remainingSeconds", "previousReason"}:
        return
    delay, remaining = value["afterSeconds"], value["remainingSeconds"]
    if (type(value["attempt"]) is not int or value["attempt"] != 2
            or type(delay) is not int or type(remaining) is not int
            or not 0 <= delay < remaining <= 110
            or value["previousReason"] not in ("directory_rollover", "directory_epoch_time_mismatch",
                                               "directory_stale")):
        return
    return now + delay


def directory_freshness(value):
    # Anonymous relative times only. The data never affects admission.
    fields = ("epoch_elapsed_s", "epoch_remaining_s", "refresh_age_s")
    if not isinstance(value, dict) or set(value) != {*fields, "epoch_delta"}:
        return
    if any(type(value[k]) not in (int, float) or not -604800 <= value[k] <= 604800
           for k in fields):
        return
    if type(value["epoch_delta"]) is not int or not -24 <= value["epoch_delta"] <= 24:
        return
    log("directory_freshness", **{k: round(value[k], 3) for k in fields},
        epoch_delta=value["epoch_delta"])
    return value["epoch_remaining_s"]


def rollover_boundary(remaining, now):
    # A long transfer can enter the final five-minute window after the first
    # freshness record. Retain the original boundary, not a fresh five minutes
    # from the time we stop. This hint does not admit or retry any traffic.
    if type(remaining) in (int, float) and 0 < remaining <= 86400:
        return now + remaining
    return None


def nym_lease_hint(msg, before=None):
    """Only a UI hint. No input here establishes or extends a network lease."""
    value = msg.get("lease")
    if (not isinstance(value, dict) or set(value) != {"remainingSeconds", "limiter", "renewable"}
            or value["renewable"] is not False
            or value["limiter"] not in ("directory_epoch", "session_duration")):
        return None
    remaining = value["remainingSeconds"]
    if type(remaining) is not int or not 0 <= remaining <= 3600:
        return None
    if before and (remaining > before[0] or value["limiter"] != before[1]):
        return None
    return remaining, value["limiter"]


def watchdog_reason(boot_gap, monotonic_gap):
    # CLOCK_BOOTTIME includes guest suspend. MONOTONIC excludes it. A paused
    # host VM, a busy event loop and delayed scheduling can all stall both
    # clocks for the same interval as seen by this process.
    if not 0 <= boot_gap < 3.0 or monotonic_gap < 0:
        if 0 <= monotonic_gap < boot_gap - 0.5:
            return "resumed"
        return "watchdog_gap"
    return None


def terminal_progress(mode, value):
    """Terminal facts cannot set a mode, issue an approval or contain vendor text."""
    if not isinstance(value, dict) or set(value) != {
            "phase", "exit_code", "signal", "reaped", "stdout_eof", "stderr_eof"}:
        return
    if (value["phase"] not in ("directory", "initializing", "gateway", "runtime")
            or not all(type(value[k]) is bool for k in ("reaped", "stdout_eof", "stderr_eof"))):
        return
    code, sig = value["exit_code"], value["signal"]
    if ((code is not None and (type(code) is not int or not 0 <= code <= 255))
            or (sig is not None and (type(sig) is not int or not 0 < sig < 128))
            or (code is not None and sig is not None)):
        return
    log("transport_terminal", mode=mode, **value)


class Broker:
    def __init__(self, mode, control, bridge_target=None):
        self.mode = mode
        self.transport = {"uplink": "nym", "chain": "tor"}.get(mode, mode)
        self.coupling = None
        self.channel = control
        self.state = "starting"
        self.progress = 0
        self.directory_hint = self.rollover_at = self.directory_retry_at = None
        self.phase = ""
        self.tor_bootstrap = None
        self.tor_proof_stages = None
        self.reason = ""
        self.connect_causes = set()
        self.last_standard_issue = None
        observation = ({"observe_streams": True} if mode == "nym"
                       and os.environ.get("YNX_RUNTIME_DIAGNOSTICS") == "1" else {})
        if mode == "tor" and os.environ.get("YNX_RUNTIME_DIAGNOSTICS") == "1":
            observation = {"observe_tor_rejections": True}
        self.relay = Relay(mode, self.ready, self.identity, bridge_target,
                           connect_failure=self.connect_failure if mode != "standard" else None,
                           standard_failure=self.standard_failure if mode == "standard" else None,
                           **observation)
        self.session_base = 0
        self.supervisor = self.worker = None
        self.child = self.start_id = self.inode = None
        self.unsafe = False
        self.closing = asyncio.Event()
        self.end = asyncio.Event()
        self.last = uptime()
        self.last_awake = time.monotonic()
        self.network = None
        self.watch_host = mode != "standard" and host_link.required()
        self.host_key = None
        self.host_observation = None
        self.host_detail = None
        self.last_link = 0.0
        self.nonce = 0
        self.proof = None
        self.supervisor_reported = asyncio.Event()
        self.supervisor_stopping = False
        self.last_transport = 0.0
        self.nym_lease = None
        self.first_stop = None
        self.nym_flow_requested = False
        # A dead SDK process says nothing about the final SURB store flush.
        # Retain that store. In this attachment a new runtime can use another
        # one only after reaping, and only on a fresh, explicit user gesture.
        self.reply_isolated = False
        self.runtime_seen = False
        self.reply_ticket = None

    def standard_failure(self, cause, rep):
        # A window can have several simultaneous tabs and subresources.
        # Never infer which navigation failed, grant access, or retry from this.
        if (self.mode != "standard" or self.state != "ready" or self.end.is_set()
                or type(cause) is not str or type(rep) is not int
                or STANDARD_FAILURE_REPS.get(cause) != rep):
            return
        self.last_standard_issue = (cause, uptime())
        # Publish on the existing heartbeat. Per-resource notifications could
        # fill the control socket. At most one log line per enum and attachment.
        if cause not in self.connect_causes:
            self.connect_causes.add(cause)
            log("standard_connection_failure", mode=self.mode, cause=cause, rep=rep)

    def connect_failure(self, report):
        # A failed CONNECT may only be one subresource. Never infer a route
        # outage or retry from it. Bound both event count and vocabulary: no
        # target, port, credentials, exception text or navigation identity.
        if (self.mode not in PORTS or self.end.is_set() or self.state != "ready"
                or len(self.connect_causes) >= 6 or type(report) is not dict
                or report.keys() != {"phase", "cause", "rep", "elapsed_ms", "budget_ms"}):
            return
        phase, cause = report["phase"], report["cause"]
        if (type(phase) is not str or phase not in CONNECT_PHASES
                or type(cause) is not str or cause not in CONNECT_CAUSES
                or type(report["rep"]) is not int or not 1 <= report["rep"] <= 8
                or type(report["elapsed_ms"]) is not int or not 0 <= report["elapsed_ms"] <= MAX_CONNECT_MS
                or type(report["budget_ms"]) is not int or report["budget_ms"] != CLIENT_TIMEOUT[self.mode] * 1000):
            return
        if (phase, cause) not in self.connect_causes:
            self.connect_causes.add((phase, cause))
            log("relay_connect_failure", mode=self.mode, **report)

    def same_link(self):
        if not self.watch_host:
            return True
        if not self.host_key:
            return False
        now = uptime()
        if now - self.last_link >= 0.08:
            # Read the clock *after* the atomically replaced state file.
            # A tick between the two reads is not a clock reversal.
            token, failure = host_link.snapshot_status()
            if token != self.host_key:
                self.host_key = None
                # A relay callback can see the loss before heartbeat(). Retire
                # every stream now, with the cause from this exact state read.
                self.host_observation = failure or "host_state_changed"
                self.stop("host_link_lost")
                return False
            self.last_link = now
        return True

    def ready(self):
        return (self.state == "ready" and not self.end.is_set() and uptime() - self.last < 3.0
                and (self.mode == "standard" or uptime() - self.last_transport < 8.0)
                and (self.mode != "chain" or self.coupling is not None and self.coupling.active())
                and self.same_link())

    def identity(self):
        if self.mode == "standard":
            return True
        if self.mode == "chain" and (not self.coupling or not self.coupling.active()):
            return False
        try:
            if (not self.supervisor or self.supervisor.returncode is not None
                    or not self.child or not self.inode):
                return False
            proc = Path("/proc") / str(self.child)
            return (proc.stat().st_uid == os.geteuid() and self.start_id == process_start(self.child)
                    and process_parent(self.child) == self.supervisor.pid
                    and self.inode == socket_owner(PORTS[self.mode]))
        except (OSError, IndexError, ValueError):
            return False

    def emit(self):
        packet = {"mode": self.mode, "state": self.state, "reason": self.reason,
                  "progress": self.progress, "phase": self.phase, "stamp": uptime()}
        if self.state == "ready":
            # Count only requests accepted by this window relay. The backend
            # HTTPS health check goes directly to its own socket and is excluded.
            packet["accepted"] = self.relay.total - self.session_base
            if self.mode == "nym":
                packet["nym_flow_version"] = 1  # Observation ABI only, never route authority.
            if self.mode == "standard" and self.last_standard_issue:
                cause, observed = self.last_standard_issue
                if not self.end.is_set() and 0 <= packet["stamp"] - observed < 30:
                    packet["standard_issue"] = {"cause": cause, "observed": observed}
                else:
                    self.last_standard_issue = None
            if self.mode == "nym" and self.nym_lease:
                remaining, limiter = self.nym_lease
                if remaining <= 60:
                    packet["expiring"] = limiter
        if self.reason == "cleanup_unknown" and first_stop_summary(self.mode, self.first_stop):
            packet["first_stop"] = self.first_stop
        if self.mode == "nym":
            if self.state == "blocked" and self.reply_ticket is not None and not self.unsafe:
                packet["new_reply"] = self.reply_ticket
            if self.state == "bootstrapping" and self.phase == "directory":
                if self.directory_retry_at is not None:
                    packet["directory_retry_at"] = self.directory_retry_at
                elif self.directory_hint:
                    packet["directory"] = self.directory_hint
            if self.state == "blocked" and self.reason == "directory_rollover" and self.rollover_at:
                packet["next_epoch"] = self.rollover_at
        if self.transport == "tor" and self.state == "bootstrapping" and self.tor_bootstrap:
            packet["tor_bootstrap"] = self.tor_bootstrap
        if self.mode == "tor" and self.reason == "proof" and self.tor_proof_stages:
            packet["tor_proof_stages"] = self.tor_proof_stages
        if self.reason == "host_link_lost" and self.host_detail:
            packet["host_detail"] = self.host_detail
        if self.nym_flow_requested:
            self.nym_flow_requested = False
            if self.mode == "nym":
                with suppress(Exception):
                    packet["nym_flow"] = self.nym_flow_snapshot()
        blob = json.dumps(packet).encode("ascii")
        try:
            if self.channel.send(blob, socket.MSG_NOSIGNAL) != len(blob):
                raise BrokenPipeError()
        except OSError:
            self.stop("control_lost")
            self.closing.set()

    def mark(self, state, **fields):
        if state != self.state:
            self.nym_flow_requested = False
        if self.end.is_set() and state != "blocked":
            return
        if (state != self.state or fields.get("progress", self.progress) != self.progress
                or fields.get("phase", self.phase) != self.phase):
            log("route", mode=self.mode, state=state, **fields)
        self.state = state
        self.progress = fields.get("progress", self.progress)
        self.phase = fields.get("phase", self.phase)
        self.emit()

    def stop(self, reason):
        if not self.end.is_set():
            self.end.set()
            self.reason = reason
            self.first_stop = reason
            self.state = "stopping"
            self.nym_flow_requested = False
            self.relay.stop()
            if self.coupling:
                self.coupling.revoke()
            detail = {}
            if self.mode == "tor":
                # Only append fixed counters to this existing stop event, after
                # revocation. No additional logs or control-channel messages.
                with suppress(Exception):
                    detail.update(self.relay.tor_stop_counts())
            if reason == "host_link_lost":
                # Already revoked above. Diagnostics cannot hold a route open.
                observed = self.host_observation
                if observed:
                    detail["host_observation"] = observed
                self.host_detail = observed
                with suppress(OSError, ValueError):
                    if observed == "host_state_missing":
                        # Publication is unlink-first. A note may not have
                        # arrived yet. Never wait or sample a new host key.
                        self.host_detail = host_link.revocation_note() or observed
                    elif not observed:
                        self.host_detail = host_link.failure_reason()
                if self.host_detail:
                    detail["host_detail"] = self.host_detail
            log("stop", mode=self.mode, reason=reason,
                connections=self.relay.total, rejected=self.relay.rejected, **detail)
            self.report_nym_streams("stop")

    def nym_flow_snapshot(self):
        now = uptime()
        if (self.mode != "nym" or self.state != "ready" or self.end.is_set() or self.closing.is_set()
                or not 0 <= now - self.last < 3.0 or not 0 <= now - self.last_transport < 8.0):
            return dict(schema=1, state="unavailable")
        return self.relay.nym_flow_snapshot()

    def report_nym_streams(self, phase):
        if self.mode != "nym" or self.relay.streams is None or phase not in ("stop", "closed"):
            return
        # Reuse the existing nonblocking journal/pipe writer. Never open a
        # log file, wait for a consumer, or let diagnostics delay revocation.
        with suppress(Exception):
            from nym_session import write_runtime_summary
            packet = dict(event="nym_relay_summary", mode="nym", phase=phase,
                          basis="attachment", boottime=round(uptime(), 3),
                          **self.relay.streams.snapshot())
            raw = json.dumps(packet, separators=(",", ":")).encode("ascii") + b"\n"
            write_runtime_summary(raw, fd=1)

    def begin(self, ticket=None):
        if (self.unsafe or self.closing.is_set()
                or self.worker is not None and not self.worker.done()):
            return False
        if ticket is not None:
            if (type(ticket) is not int or self.mode != "nym" or self.state != "blocked"
                    or not self.end.is_set() or ticket != self.reply_ticket or ticket != self.nonce):
                return False
        elif self.reply_ticket is not None or self.reply_isolated:
            return False
        self.reply_isolated = ticket is not None
        self.reply_ticket = None
        self.runtime_seen = False
        self.end = asyncio.Event()
        self.supervisor_reported = asyncio.Event()
        self.supervisor_stopping = False
        self.last = uptime()
        self.last_awake = time.monotonic()
        self.nonce += 1
        self.session_base = self.relay.total
        self.connect_causes.clear()
        self.last_standard_issue = None
        self.progress, self.reason, self.phase = 0, "", ""
        self.tor_bootstrap = None
        self.tor_proof_stages = None
        self.directory_hint = self.rollover_at = self.directory_retry_at = None
        self.last_transport = 0.0
        self.nym_lease = None
        self.first_stop = None
        self.nym_flow_requested = False
        self.host_detail = None
        self.host_key, self.host_observation = (
            host_link.snapshot_status() if self.watch_host else (None, None))
        self.last_link = 0.0
        self.mark("starting")
        self.worker = asyncio.create_task(self.drive())
        return True

    def _offer_fresh_reply(self, reaped):
        # Called only at the end of drive(), never from a child status line.
        # A pre-runtime failure during an explicit retry must not make a
        # later request reopen any of the retired databases.
        if (self.mode == "nym" and not self.unsafe and self.end.is_set()
                and not self.closing.is_set() and (self.reply_isolated or
                    (reaped and (self.runtime_seen or self.child is not None)))):
            self.reply_ticket = self.nonce

    async def commands(self):
        loop = asyncio.get_running_loop()
        try:
            while True:
                cmd = await loop.sock_recv(self.channel, 24)
                if not cmd:
                    break
                if cmd == b"nym-flow":
                    # Read request only: attach a fresh snapshot to the next
                    # existing emission. Never refresh liveness or send now.
                    self.nym_flow_requested = self.mode == "nym"
                elif cmd == b"cancel":
                    self.stop("cancelled")
                elif cmd == b"connect" and self.mode != "uplink" and self.state == "blocked":
                    self.begin()
                elif cmd.startswith(b"new-reply:"):
                    if (self.mode == "nym" and self.reply_ticket is not None
                            and cmd == b"new-reply:" + str(self.reply_ticket).encode("ascii")):
                        self.begin(self.reply_ticket)
                elif cmd != b"connect":
                    break
        finally:
            self.stop("control_lost")
            self.closing.set()

    def failed_heartbeat(self, category, now):
        # Revoke the relay synchronously, then record bounded diagnostic fields.
        self.stop("transport_unresponsive")
        log("heartbeat_gap", mode=self.mode, fault=category,
            age_ms=max(0, round(1000 * (now - self.last_transport))))

    def accept_heartbeat(self, msg):
        if (self.state not in ("ready", "checking") or type(msg.get("pid")) is not int
                or (self.transport == "tor" and
                    (type(msg.get("progress")) is not int or msg["progress"] != 100))):
            self.failed_heartbeat("format", uptime())
            return False
        if msg["pid"] != self.child or not self.identity():
            self.failed_heartbeat("owner", uptime())
            return False
        now = uptime()
        if not 0 <= now - self.last_transport < 8.0:
            self.failed_heartbeat("late", now)
            return False
        self.last_transport = now
        if self.mode == "nym":
            hint = nym_lease_hint(msg, self.nym_lease)
            if hint is not None:
                self.nym_lease = hint
        return True

    async def heartbeat(self):
        try:
            while not self.closing.is_set():
                now = uptime()
                awake = time.monotonic()
                if self.mode != "standard" and not self.end.is_set():
                    reason = watchdog_reason(now - self.last, awake - self.last_awake)
                    if reason:
                        self.stop(reason)
                        log("watchdog", mode=self.mode, reason=reason,
                            gap_ms=round((now - self.last) * 1000),
                            awake_ms=round((awake - self.last_awake) * 1000))
                    elif not self.same_link():
                        self.stop("host_link_lost")
                    elif (self.mode == "chain" and self.coupling
                          and self.coupling.confirmed.is_set() and not self.coupling.active()):
                        self.stop("uplink_lost")
                    elif self.state in ("checking", "ready") and now - self.last_transport >= 8.0:
                        self.failed_heartbeat("missing", now)
                    elif self.state in ("checking", "ready") and not self.identity():
                        self.stop("listener_lost")
                    elif self.network is not None and self.network != uplink():
                        self.stop("network_changed")
                self.last, self.last_awake = now, awake
                self.emit()
                await asyncio.sleep(0.45)
        except (OSError, ValueError, IndexError):
            self.stop("isolation")
            self.closing.set()

    async def check(self):
        generation = self.nonce
        def current():
            return (generation == self.nonce and not self.end.is_set() and
                    self.state == "checking" and uptime() - self.last_transport < 8.0 and
                    uptime() - self.last < 3.0 and self.same_link() and self.identity())

        # Standalone Tor only. A terminal failure can release the existing
        # second check immediately. A slow first check still gets its head
        # start. Neither trigger admits a request or creates a third check.
        failed_first = asyncio.Event() if self.mode == "tor" else None
        stages = [None, None]

        async def attempt(host, uri, delay):
            if delay:
                if failed_first is None:
                    await asyncio.sleep(delay)
                else:
                    with suppress(TimeoutError):
                        async with asyncio.timeout(delay):
                            await failed_first.wait()
            if not current():
                return False
            started = uptime()
            stage = "start"
            def phase(value):
                nonlocal stage
                stage = value
                log("https_stage", mode=self.mode, target=host, phase=value,
                    ms=int(1000*(uptime()-started)))
            try:
                async with asyncio.timeout(105):
                    await verify_https(self.mode, host, uri, current, phase)
                if not current():
                    return False
                log("https", mode=self.mode, target=host, tls=True, status=200, expected_body=True,
                    ms=int(1000*(uptime()-started)))
                return True
            except (OSError, ValueError, IndexError, asyncio.IncompleteReadError,
                    asyncio.LimitOverrunError) as exc:
                detail = {}
                if failed_first is not None:
                    observed = stage
                    # readuntil() saw EOF before the HTTP header terminator.
                    # Never expose, parse or accept the fragment as a reply.
                    if (stage == "headers" and isinstance(exc, asyncio.IncompleteReadError)
                            and exc.expected is None):
                        detail["header_eof"] = "partial" if exc.partial else "empty"
                        observed = "headers_" + detail["header_eof"] + "_eof"
                    if observed in TOR_PROOF_STAGES:
                        stages[1 if delay else 0] = observed
                    if not delay:
                        failed_first.set()
                log("https_error", mode=self.mode, target=host, category=type(exc).__name__,
                    phase=stage, ms=int(1000*(uptime()-started)), **detail)
                return False

        # Only the two fixed TLS checks may race. No navigation, download,
        # search or form submission is replayed. A slow site needn't consume
        # the entire budget before checking an independent destination.
        # Mixnet anonymous replies have a limited batch of return blocks.
        # Start with the smaller static proof, leaving the same independent
        # fallback, certificate verification and absolute time budget.
        sites = [("www.iana.org", "/domains/reserved"), ("example.com", "/")]
        if self.mode in ("nym", "uplink"):
            sites.reverse()
        jobs = [asyncio.create_task(attempt(host, uri, delay))
                for (host, uri), delay in zip(sites, (0, 12))]
        try:
            for job in asyncio.as_completed(jobs):
                if await job and current():
                    self.mark("ready")
                    return
        except Exception as exc:
            log("https_error", mode=self.mode, category=type(exc).__name__, phase="internal")
        finally:
            for job in jobs:
                job.cancel()
            await asyncio.gather(*jobs, return_exceptions=True)
        if generation == self.nonce:
            if not self.end.is_set() and all(stages):
                self.tor_proof_stages = stages
            self.stop("proof")

    async def watch(self):
        stream = self.supervisor.stdout
        last_snapshot = None
        retry_seen = False
        timing_budget = 96 if self.mode == "tor" and os.environ.get("YNX_RUNTIME_DIAGNOSTICS") == "1" else 0
        try:
            while True:
                data = await stream.readline()
                self.supervisor_reported.set()
                if self.end.is_set():
                    return
                if not data:
                    self.stop("transport_exit")
                    return
                msg = json.loads(data)
                state = msg["state"]
                if ((self.mode == "chain" and msg.get("viaNym") is not True)
                        or (self.mode != "chain" and "viaNym" in msg)):
                    self.stop("identity")
                    return
                if self.transport == "tor" and state == "starting" and type(msg.get("directorySeeded")) is bool:
                    log("directory_seed", mode=self.mode, seeded=msg["directorySeeded"])
                if (self.mode == "nym" and state == "bootstrapping"
                        and msg.get("phase") == "gateway" and msg.get("reason") == "connecting"):
                    # nym_session emits this only after creating the run child.
                    self.runtime_seen = True
                if (self.transport == "nym" and "directory" in msg
                        and last_snapshot != msg["directory"]):
                    self.directory_hint = directory_progress(msg["directory"])
                    last_snapshot = msg["directory"]
                if self.transport == "nym" and state == "bootstrapping" and "freshness" in msg:
                    remaining = directory_freshness(msg["freshness"])
                    self.rollover_at = rollover_boundary(remaining, uptime())
                elif (self.mode == "nym" and state == "blocked"
                      and msg.get("reason") == "directory_rollover"
                      and self.rollover_at is None and "freshness" in msg):
                    # A first snapshot may itself land inside the rollover
                    # reserve. In this case the controller has no earlier
                    # progress frame. Only supply a bounded UI hint here.
                    # Never restart a countdown from a repeated, older frame.
                    remaining = directory_freshness(msg["freshness"])
                    if (remaining is not None and 0 < remaining <= 300
                            and msg["freshness"]["epoch_delta"] == 0):
                        self.rollover_at = rollover_boundary(remaining, uptime())
                if state == "heartbeat":
                    if not self.accept_heartbeat(msg):
                        return
                    continue
                if state in ("blocked", "stopped"):
                    if self.transport == "nym" and "terminal" in msg:
                        terminal_progress(self.mode, msg["terminal"])
                    # A controller announces a failure before cleaning up. Let
                    # its own orderly shutdown report the real wait status.
                    self.supervisor_stopping = True
                    reason = str(msg.get("reason") or "transport_exit")
                    self.stop(reason if reason.isascii() and reason.replace("_", "").isalnum()
                              and len(reason) < 62 else "transport_exit")
                    if self.transport == "nym":
                        log_exec_mismatch(self.mode, msg)
                    return
                if state in ("starting", "bootstrapping") and self.state not in ("ready", "checking"):
                    phase = msg.get("phase")
                    if timing_budget and state == "bootstrapping" and "directoryTiming" in msg:
                        timing_budget -= 1
                        sample = tor_directory_timing(phase, msg.get("progress"), msg["directoryTiming"])
                        if sample is not None:
                            _write_tor_timing(sample)
                    if self.transport == "tor":
                        self.tor_bootstrap = tor_bootstrap_hint(msg.get("tor_bootstrap"))
                    if (self.transport == "nym" and state == "bootstrapping" and phase == "directory"
                            and msg.get("reason") == "directory_rollover_waiting"):
                        # The first child has stopped. Clear its byte counts and
                        # timestamp. Repeated progress must not extend the wait.
                        self.directory_hint = self.rollover_at = last_snapshot = None
                        if not retry_seen:
                            self.directory_retry_at = directory_retry_hint(msg.get("directoryRetry"), uptime())
                            retry_seen = True
                            if "terminal" in msg:
                                terminal_progress(self.mode, msg["terminal"])
                    else:
                        self.directory_retry_at = None
                    if phase != "directory" or msg.get("reason") == "directory_publication_pending":
                        self.directory_hint = None
                    allowed_phases = (("initializing", "bridge", "relay", "handshake", "directory",
                                       "consensus", "certificates", "descriptors", "circuit")
                                      if self.transport == "tor" else ("gateway", "directory", "initializing", "checking_gateway"))
                    public_phase = phase if phase in allowed_phases else ""
                    # Informational only. A seeded directory does not establish
                    # control ownership, a circuit, or a usable search provider.
                    if (self.mode == "tor" and self.transport == "tor" and state == "starting"
                            and msg.get("directorySeeded") is True):
                        public_phase = "local_directory"
                    self.mark(state, progress=max(0, min(100, int(msg.get("progress", 0)))),
                              phase=public_phase)
                    continue
                if (state != "ready" or self.state in ("ready", "checking")
                        or msg["host"] != "127.0.0.1" or msg["port"] != PORTS[self.mode]
                        or msg["remoteDNS"] is not True or self.transport == "tor" and msg.get("onion") is not True
                        or type(msg["pid"]) is not int or msg["pid"] < 2):
                    self.stop("identity")
                    return
                self.child = msg["pid"]
                self.start_id = process_start(self.child)
                if (os.getpgid(self.child) != self.supervisor.pid or
                        process_parent(self.child) != self.supervisor.pid):
                    self.stop("identity")
                    return
                self.inode = socket_owner(PORTS[self.mode])
                if not self.identity():
                    self.stop("identity")
                    return
                self.last_transport = uptime()
                if self.mode == "nym":
                    self.nym_lease = nym_lease_hint(msg)
                    if self.nym_lease:
                        remaining, limiter = self.nym_lease
                        log("session_limit", mode=self.mode, remaining=remaining, limiter=limiter)
                self.mark("checking", progress=100, phase="")
                self.proof = asyncio.create_task(self.check())
        except (OSError, ValueError, TypeError, OverflowError, KeyError, IndexError,
                asyncio.IncompleteReadError, RecursionError):
            self.stop("identity")

    async def drive(self):
        monitor = None
        try:
            if self.mode == "standard":
                self.mark("ready")
                await self.end.wait()
                return
            if not self.same_link():
                self.stop("host_link_lost")
                return
            self.network = uplink()
            if self.mode == "chain":
                if self.network != ([], [], []) or [x for _, x in socket.if_nameindex()] != ["lo"]:
                    self.stop("chain_isolation")
                    return
                self.coupling = Coupling(self)
                if not await self.coupling.connect():
                    return
            elif not self.network[2] or not (self.network[0] or self.network[1]):
                self.stop("network_changed")
                return
            exe = BASE / (self.transport + "_session.py")
            if not exe.is_file() or (self.transport == "nym" and not (BASE / "nym-socks5-client").is_file()):
                self.stop("transport_unavailable")
                return
            root = "/run/ynx-" + self.mode
            options = session_options(self.mode, self.transport)
            role = {"chain": ("--via-nym",), "uplink": ("--chain-upstream",)}.get(self.mode, ())
            if self.mode == "nym" and self.reply_isolated:
                role += ("--new-reply-session",)
                log("new_reply_session", mode="nym", explicit=True)
            env = {"PATH": "/usr/bin:/bin", "HOME": root, "LANG": "C.UTF-8", "TMPDIR": root}
            # Only the development service manager may request aggregate counters.
            counters = self.transport == "nym" and os.environ.get("YNX_RUNTIME_DIAGNOSTICS") == "1"
            # Standalone Tor timing stays on its existing stdout protocol.
            # Keep its stderr private and never pass diagnostics to C Tor.
            if counters or self.mode == "tor" and os.environ.get("YNX_RUNTIME_DIAGNOSTICS") == "1":
                env["YNX_RUNTIME_DIAGNOSTICS"] = "1"
            self.supervisor = await asyncio.create_subprocess_exec(
                "/usr/bin/python3", "-I", "-B", str(exe), *role, "--runtime-dir", root, *options,
                env=env,
                stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE,
                stderr=None if counters else asyncio.subprocess.DEVNULL, start_new_session=True, limit=4096)
            monitor = asyncio.create_task(self.watch())
            await self.end.wait()
        except (OSError, RuntimeError):
            self.stop("transport_exit")
        finally:
            self.stop("transport_exit")
            if self.coupling:
                await self.coupling.close()
                self.coupling = None
            # The page relay is already shut. Give a just-spawned controller
            # time to install signal handlers before requesting orderly stop.
            if monitor is not None and not self.supervisor_reported.is_set():
                with suppress(TimeoutError):
                    await asyncio.wait_for(self.supervisor_reported.wait(), 0.6)
            for task in (self.proof, monitor):
                if task is not None:
                    task.cancel()
                    await asyncio.gather(task, return_exceptions=True)
            self.proof = None
            p = self.supervisor
            if p is not None:
                if p.returncode is None:
                    if not self.supervisor_stopping:
                        with suppress(ProcessLookupError):
                            p.terminate()
                    try:
                        await asyncio.wait_for(p.wait(), timeout=9)
                    except TimeoutError:
                        self.unsafe = True
                if p.returncode not in (0, 1):
                    self.unsafe = True
                if self.child and self.start_id is not None:
                    with suppress(OSError, ValueError, IndexError):
                        if process_start(self.child) == self.start_id:
                            self.unsafe = True
                log("controller_exit", mode=self.mode, exit=p.returncode,
                    announced=self.supervisor_stopping, cleanup_confirmed=not self.unsafe)
            self._offer_fresh_reply(p is not None and p.returncode in (0, 1))
            self.child = self.start_id = self.inode = self.network = self.supervisor = None
            if self.unsafe:
                self.reason = "cleanup_unknown"
            self.mark("blocked", reason=self.reason)
            if self.mode == "uplink":
                self.closing.set()
            if self.unsafe:
                # Let systemd reap the entire cgroup. A fresh activation
                # must never inherit a child of an unconfirmed shutdown.
                self.closing.set()

    async def serve(self, listener):
        await self.relay.serve(listener)
        self.begin()
        tasks = [asyncio.create_task(self.commands()), asyncio.create_task(self.heartbeat())]
        try:
            await self.closing.wait()
        finally:
            self.stop("control_lost")
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            if self.worker:
                await self.worker
            await self.relay.shutdown()
            self.report_nym_streams("closed")


def process_start(pid):
    return (Path("/proc") / str(pid) / "stat").read_text().rsplit(")", 1)[1].split()[19]


def process_parent(pid):
    return int((Path("/proc") / str(pid) / "stat").read_text().rsplit(")", 1)[1].split()[1])


async def main():
    mode, = sys.argv[1:]
    if mode not in MODES or pwd.getpwuid(os.getuid()).pw_name != "ynx-net-" + mode:
        raise SystemExit("unexpected network user")
    server = activated_socket(socket.SOCK_SEQPACKET, network_path(mode))
    loop = asyncio.get_running_loop()
    server.settimeout(4.0)
    control, _ = server.accept()
    server.close()
    with control:
        if peer(control)[1] != pwd.getpwnam("ynx-" + mode).pw_uid:
            raise PermissionError("unexpected browser user")
        control.settimeout(4.0)
        listener = receive_listener(control, mode)
        control.setblocking(False)
        broker = Broker(mode, control)
        for sig in (signal.SIGINT, signal.SIGTERM):
            loop.add_signal_handler(sig, broker.closing.set)
        log("isolated-attachment", mode=mode)
        await broker.serve(listener)


if __name__ == "__main__":
    asyncio.run(main())
