#!/usr/bin/python3
"""Real provider loss handlers and normal harmless Process/pipe delivery only."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import signal
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
FIXTURE = HERE / "RequiredBackendLossProbe.swift"


def block(text, signature):
    start = text.index(signature)
    end = text.index("{", start) + 1
    depth = 1
    while depth:
        depth += (text[end] == "{") - (text[end] == "}")
        end += 1
    return text[start:end]


def adoption(text, signature):
    lines = text.splitlines()
    index = next(i for i, line in enumerate(lines) if signature in line)
    selected = [lines[index]]
    if "observeRequiredBackendLoss(" in lines[index + 1]:
        selected.append(lines[index + 1])
    return "\n".join(selected)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--provider-source", type=Path)
    parser.add_argument("--status-only", action="store_true",
                        help="Only exercise the changed blocked-status first-cause guard")
    parser.add_argument("--stop-only", action="store_true",
                        help="Only exercise synchronous scope withdrawal before deferred cleanup")
    parser.add_argument("--proof-failure-only", action="store_true",
                        help="Only exercise typed normal proof exit consumption")
    parser.add_argument("--unstarted-cleanup-only", action="store_true",
                        help="Only actual performStop with the shared never-started predicate")
    args = parser.parse_args()
    out = args.output.absolute()
    out.mkdir(mode=0o700, exist_ok=False)
    source = args.provider_source or HERE.parents[2] / "native/Sources/YNXBrowserNative/NymProtectedRouteProvider.swift"
    raw = source.read_bytes()
    text = raw.decode()
    declarations = [block(text, name) for name in [
        "func stop() async {", "private func fence(", "private func recordFailure(",
    ]]
    if args.unstarted_cleanup_only:
        declarations = [block(text, name) for name in [
            "private func performStop() async", "private func recordFailure(", "static func hasConfirmedGateCleanup(",
        ]]
    if not args.unstarted_cleanup_only and "private func observeRequiredBackendLoss(" in text:
        declarations.append(block(text, "private func observeRequiredBackendLoss("))
    if not args.unstarted_cleanup_only and "private func requiredBackendFailure(" in text:
        declarations.append(block(text, "private func requiredBackendFailure("))
    fixture = HERE / "NymUnstartedGateCleanupProbe.swift" if args.unstarted_cleanup_only else FIXTURE
    swift = fixture.read_text()
    gate_source = HERE.parents[2] / "native/Sources/YNXBrowserCore/OwnedBackendStartGate.swift"
    gate_raw = gate_source.read_bytes() if args.unstarted_cleanup_only else None
    if gate_raw is not None:
        swift = swift.replace("// GATE_NEVER_STARTED", block(gate_raw.decode(), "public var confirmedNeverStarted: Bool"))
    swift = swift.replace("// PRODUCT_FAILURES", block(text, "enum NymProtectedFailure:") + "\n" + block(text, "enum NymProtectedStage:"))
    if "enum NymProofFailureExit {" in text:
        core = HERE.parents[2] / "native/Sources/YNXBrowserCore"
        extra = [block(text, "enum NymProofFailureExit {")]
        for filename, name in [("RoutedProductionQualification.swift", "public enum RoutedQualificationFailure:"),
                               ("RoutedNormalProofProtocol.swift", "public enum RoutedNormalProofFailure:"),
                               ("ProtectionLease.swift", "public enum ProtectionLeaseFailure:")]:
            extra.append(block((core / filename).read_text(), name))
        swift = swift.replace("// PRODUCT_PROOF_EXIT", "\n".join(extra))
    swift = swift.replace("// PRODUCT_METHODS", "\n".join(declarations))
    status = block(text, "func status() async")
    status_guard = next(line.strip() for line in status.splitlines()
                        if line.strip().startswith("guard [.backendReady, .connected].contains(phase)"))
    swift = swift.replace("// PRODUCT_STATUS_GUARD", status_guard)
    swift = swift.replace("// ADOPT_VENDOR", adoption(text, "self.vendor = vendor; protection.trackBackendGate(vendor)"))
    swift = swift.replace("// ADOPT_PROOF", adoption(text, "proofGate = pg; protection.trackBackendGate(pg)"))
    (out / "Probe.swift").write_text(swift)
    (out / "Provider.swift").write_bytes(raw)
    steps = []
    failure = None
    result = None
    try:
        compiler = subprocess.check_output(["/usr/bin/xcrun", "--find", "swiftc"], text=True, timeout=3).strip()
        sdk = subprocess.check_output(["/usr/bin/xcrun", "--show-sdk-path"], text=True, timeout=3).strip()
        (out / "tmp").mkdir()
        with tempfile.TemporaryDirectory(prefix="ynx-required-loss-", dir="/tmp") as alias:
            os.symlink(out / "tmp", Path(alias) / "tmp")
            env = dict(os.environ, TMPDIR=str(Path(alias) / "tmp") + "/", YNX_NYM_TEST_OUTPUT=str(out))
            commands = [
                ("compile", [compiler, "-swift-version", "6", "-sdk", sdk, "-parse-as-library",
                    "-module-cache-path", str(out / "cache"), str(out / "Probe.swift"), "-o", str(out / "probe")], 25),
                ("probe", [str(out / "probe")] + (["--status-only"] if args.status_only else [])
                    + (["--stop-only"] if args.stop_only else [])
                    + (["--proof-failure-only"] if args.proof_failure_only else []), 8),
            ]
            for label, argv, timeout in commands:
                with (out / f"{label}.stdout").open("xb") as stdout, (out / f"{label}.stderr").open("xb") as stderr:
                    child = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=stdout, stderr=stderr,
                                             env=env, start_new_session=True)
                    step = {"name": label, "pid": child.pid, "pgid": child.pid}
                    steps.append(step)
                    try:
                        child.wait(timeout=timeout)
                    finally:
                        if child.poll() is None:
                            try:
                                os.killpg(child.pid, signal.SIGTERM)
                            except ProcessLookupError:
                                pass
                        try:
                            child.wait(timeout=2)
                        except subprocess.TimeoutExpired:
                            os.killpg(child.pid, signal.SIGKILL)
                            child.wait(timeout=2)
                        step.update(originalWait=child.returncode, reaped=True)
                    if child.returncode:
                        raise RuntimeError(f"{label}-failed")
        result = json.loads((out / "probe.stdout").read_text())
    except BaseException as error:
        failure = f"{type(error).__name__}:{error}"
    unchanged = source.read_bytes() == raw
    receipt = {"source": str(source), "sourceSHA256": hashlib.sha256(raw).hexdigest(),
        "runnerSHA256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        "fixtureSHA256": hashlib.sha256(fixture.read_bytes()).hexdigest(),
        "gatePredicateSourceSHA256": hashlib.sha256(gate_raw).hexdigest() if gate_raw is not None else None,
        "gateSourceUnchanged": gate_raw is None or gate_source.read_bytes() == gate_raw,
        "firstFailure": failure, "sourceUnchanged": unchanged, "steps": steps, "probe": result,
        "publicNetworkOrVendorOrFormalAuthority": False,
        "statusOnly": args.status_only,
        "stopOnly": args.stop_only,
        "proofFailureOnly": args.proof_failure_only,
        "unstartedCleanupOnly": args.unstarted_cleanup_only,
        "scope": ("Actual provider performStop/recordFailure/receipt helper and shared gate predicate; physical Gate/Root dependencies are controls, with one harmless waited child."
                  if args.unstarted_cleanup_only else "Actual provider subscription/fence/recordFailure/stop bodies and initial status guard; Process event bridge and cleanup dependencies are fixtures, not the signed Gate/Core/NE."),
        "remainingOwned": [] if all(s.get("reaped") for s in steps) else "UNKNOWN"}
    (out / "RESULT.json").write_text(json.dumps(receipt, indent=2) + "\n")
    passed = bool(result and result["passed"] and failure is None and unchanged and receipt["gateSourceUnchanged"])
    print(json.dumps({"passed": passed, "firstFailure": failure, "result": str(out / "RESULT.json")}))
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
