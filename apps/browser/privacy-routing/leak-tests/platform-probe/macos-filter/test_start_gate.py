#!/usr/bin/env python3
"""Owned synthetic child only; deliberately bypasses NO production ACK or NE admission."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import selectors
import signal
import subprocess
import time
import uuid


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


class Frames:
    def __init__(self, pipe):
        self.pipe, self.pending, self.frames = pipe, b"", []
        self.selector = selectors.DefaultSelector()
        self.selector.register(pipe, selectors.EVENT_READ)

    def wait(self, kind, timeout=8):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            for index, value in enumerate(self.frames):
                if value.get("kind") == kind:
                    return self.frames.pop(index)
                if value.get("kind") == "refused":
                    raise AssertionError(value)
            if self.selector.select(min(.1, max(0, deadline-time.monotonic()))):
                data = os.read(self.pipe.fileno(), 8192)
                if not data:
                    raise AssertionError("Helper stdout EOF before " + kind)
                self.pending += data
                assert len(self.pending) < 65536
                while b"\n" in self.pending:
                    line, self.pending = self.pending.split(b"\n", 1)
                    self.frames.append(json.loads(line))
        raise AssertionError("Timed out waiting for " + kind)


def case(helper, fixture, output, name, resume, fault, stubborn=False, keep_input=True):
    directory = output / name
    directory.mkdir(mode=0o700)
    marker, spool, config = [directory / value for value in ["constructor.marker", "backend.output", "start.json"]]
    value = {"schema": "P05_BACKEND_START_GATE_V1", "runID": "gate-" + uuid.uuid4().hex[:12], "epoch": str(uuid.uuid4()), "target": str(fixture), "sha256": digest(fixture), "requirement": 'identifier "GateLifecycleFixture"', "arguments": [], "environment": {"YNX_GATE_MARKER_PATH": str(marker), "YNX_GATE_STUBBORN": "1" if stubborn else "0"}, "keepStandardInputOpen": keep_input, "output": "standardOutput", "spool": str(spool)}
    config.write_text(json.dumps(value))
    config.chmod(0o600)
    process = subprocess.Popen([str(helper), str(config)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env={"PATH": "/usr/bin:/bin"})
    frames, reader, receipt = Frames(process.stdout), None, {"case": name, "helperPID": process.pid}
    try:
        prepared = frames.wait("prepared")
        assert prepared["state"] == "post-exec-suspended"
        assert prepared["processPin"]["sha256"] == digest(fixture)
        assert prepared["processPin"]["path"] == str(fixture)
        assert len(prepared["processPin"]["auditTokenHex"]) == 64
        child = prepared["pid"]
        state = subprocess.run(["/bin/ps", "-p", str(child), "-o", "state="], capture_output=True, text=True, check=True).stdout.strip()
        assert "T" in state, state
        assert not marker.exists() and spool.stat().st_size == 0
        reader = spool.open("rb", buffering=0)
        spool.unlink()
        if config.exists():
            config.unlink()
        assert not spool.exists() and not config.exists()
        receipt.update({"childPID": child, "preparedPin": prepared["processPin"], "suspendedProcessState": state, "constructorBeforeResume": False, "anonymousOutputBeforeResume": True})
        if resume:
            process.stdin.write(b"RESUME\n"); process.stdin.flush()
            frames.wait("resumed")
            deadline, observed = time.monotonic() + 3, b""
            while time.monotonic() < deadline:
                observed += reader.read() or b""
                if b'"fixtureReady":true' in observed:
                    break
                time.sleep(.01)
            assert marker.exists() and b'"fixtureReady":true' in observed
            ready = json.loads(observed.splitlines()[0])
            assert ready["pid"] == child and 1024 <= ready["port"] <= 65535
            receipt["ownedLoopbackListener"] = ready["port"]
            if keep_input:
                time.sleep(.2)
                process.stdin.write(b"STATUS\n"); process.stdin.flush()
                assert frames.wait("status")["state"] == "running"
                assert process.poll() is None
                receipt["stdinHeldOpen"] = True
        started = time.monotonic()
        if fault == "STOP":
            process.stdin.write(b"STOP\n"); process.stdin.flush()
        elif fault == "EOF":
            process.stdin.close()
        elif fault == "SIGTERM":
            process.terminate()  # Only this exact Popen helper handle.
        elif fault != "natural":
            raise AssertionError(fault)
        exited = frames.wait("exit", timeout=8)
        process.wait(timeout=3)
        assert exited["pid"] == child and exited["childReaped"] is True and process.returncode == 0
        if not resume:
            assert not marker.exists() and exited["signal"] == signal.SIGKILL
        if stubborn:
            assert exited["signal"] == signal.SIGKILL and time.monotonic() - started >= 2.8
        receipt.update({"fault": fault, "childExit": exited, "helperExitCode": process.returncode, "cleanupMilliseconds": round((time.monotonic() - started) * 1000), "outputSHA256": hashlib.sha256((observed if resume else b"") + (reader.read() or b"")).hexdigest(), "spoolPathAbsent": not spool.exists()})
        return receipt
    finally:
        if process.poll() is None:
            try:
                if not process.stdin.closed:
                    process.stdin.close()
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.terminate(); process.wait(timeout=5)
        if reader:
            reader.close()
        process.stdout.close(); process.stderr.close()
        frames.selector.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--helper", required=True, type=Path)
    parser.add_argument("--fixture", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    assert args.output.is_absolute() and not args.output.exists()
    args.output.mkdir(mode=0o700)
    receipt = {"schema": "P05_START_SUSPENDED_LIFECYCLE_DIAGNOSTIC_V1", "helper": str(args.helper), "helperSHA256": digest(args.helper), "fixtureSHA256": digest(args.fixture), "cases": [], "scope": "Only own synthesized child; no vendor, no NE ACK, no browsing or external network", "osFilterAcceptance": "NOT_RUN", "productionRouteAdmission": False}
    destination = args.output / "receipt.json"
    try:
        for name, resume, fault, stubborn, keep in [("stop-suspended", False, "STOP", False, True), ("eof-suspended", False, "EOF", False, True), ("stop-running", True, "STOP", False, True), ("eof-running", True, "EOF", False, True), ("sigterm-running", True, "SIGTERM", False, True), ("bounded-stubborn-reap", True, "STOP", True, True), ("explicit-child-stdin-eof", True, "natural", False, False)]:
            receipt["cases"].append(case(args.helper, args.fixture, args.output, name, resume, fault, stubborn, keep))
            destination.write_text(json.dumps(receipt, indent=2) + "\n")
        receipt["controlledLifecycleContract"] = True
        destination.write_text(json.dumps(receipt, indent=2) + "\n")
        print(json.dumps({"receipt": str(destination), "controlledLifecycleContract": True, "osFilterAcceptance": "NOT_RUN"}))
    except BaseException as error:
        receipt["firstFailure"] = repr(error)
        destination.write_text(json.dumps(receipt, indent=2) + "\n")
        raise


if __name__ == "__main__":
    main()
