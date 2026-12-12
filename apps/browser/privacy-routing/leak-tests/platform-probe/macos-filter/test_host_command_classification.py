#!/usr/bin/env python3
"""Exercise Host preference and callback classification without contacting the NE manager."""

import argparse
import ast
import hashlib
import json
import os
import platform
import signal
import time
import tempfile
from pathlib import Path
import subprocess


HERE = Path(__file__).resolve().parent


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--setup-only", action="store_true", help="Only the new explicit setup UI/callback delta; no repeated classifier/file-reader suite")
    args = parser.parse_args()
    args.output.mkdir(mode=0o700)
    output = args.output.resolve()
    source = HERE / "HostMain.swift"
    probe = HERE / "HostCommandClassificationProbe.swift"
    policy = HERE / "RunPolicy.swift"
    source_files = (source, probe, policy, HERE / "build.py", Path(__file__))
    inputs = {file.name: hashlib.sha256(file.read_bytes()).hexdigest() for file in source_files}
    host = source.read_text()
    read_start = host.index("private func privateData(")
    read_end = host.index("private func digest(", read_start)
    start = host.index("enum ReviewedFilterHostEvidence {")
    end = host.index("private final class Activation", start)
    policy_text = policy.read_text()
    error_start = policy_text.index("enum FilterFailure:")
    error_end = policy_text.index("extension Data", error_start)
    classifier = output / "ReviewedFilterHostEvidence.swift"
    classifier.write_text(
        "import Foundation\nimport NetworkExtension\nimport SystemExtensions\nimport CoreFoundation\nimport AppKit\nimport Darwin\n\n"
        + policy_text[error_start:error_end]
        + host[read_start:read_end]
        + host[start:end]
        + "func readManifestFixture(_ path: String) throws -> Data { try privateData(path, limit: 131072) }\n"
    )
    setup_start = host.index("// Setup status is presentation only.")
    setup_end = host.index("@MainActor private final class ReviewedSystemSetupActions", setup_start)
    adapter_end = host.index("private final class ReviewedController", setup_end)
    activation = host[host.index("private final class Activation"):setup_start]
    adapter = host[setup_end:adapter_end]
    if adapter.count("NEFilterManager.shared()") != 1:
        raise RuntimeError("Exact manager acquisition seam changed")
    if adapter.count("private var preferencesManager: NEFilterManager?") != 1:
        raise RuntimeError("Actor-owned preferences manager storage changed")
    adapter = adapter.replace("private var preferencesManager: NEFilterManager?", "private var preferencesManager: SetupPreferencesBoundary?")
    adapter = adapter.replace("NEFilterManager.shared()", "SetupPreferencesBoundary.shared()")
    adapter = adapter.replace("private final class ReviewedSystemSetupActions", "final class ReviewedSystemSetupActions", 1)
    setup = output / "ReviewedFilterSetup.swift"
    setup.write_text("import Foundation\nimport NetworkExtension\nimport SystemExtensions\nimport AppKit\n\n" + host[setup_start:setup_end] + activation + adapter + r'''
func emit(_ value: [String: Any]) {} // No activation is invoked in this extracted fixture.
enum FilterBuild {
    static let providerIdentifier = "com.ynxweb4.browser.routefilter.provider"
    static func requirement(identifier: String) -> String { "identifier \"" + identifier + "\"" }
}
// Fail-only compile boundary: installed-state identity must never be synthesized as valid.
// The model tests inject enum observations, not signed-extension evidence or OS activation.
enum NormalCaptureArtifactReader {
    static func seal(_ url: URL, requirement: String) throws { throw ReviewedFilterSetupFailure.invalidHost }
    static func codeHash(_ url: URL) throws -> String { throw ReviewedFilterSetupFailure.invalidHost }
    static func digest(_ url: URL) throws -> String { throw ReviewedFilterSetupFailure.invalidHost }
}
@MainActor enum HostMain { static func requireRegisteredHost(developerID: Bool = false) throws {} }
// Only the physical preferences boundary is inert. The production method body above is unchanged
// except that this acquisition and its stored type replace NEFilterManager; identity authority is NOT tested.
@MainActor final class SetupPreferencesBoundary {
    private static let instance = SetupPreferencesBoundary()
    static func shared() -> SetupPreferencesBoundary { instance }
    var providerConfiguration: NEFilterProviderConfiguration?
    var isEnabled = false
    var grade: NEFilterManager.Grade = .firewall
    var localizedDescription: String?
    var disableEncryptedDNSSettings = false
    var loads = 0, saves = 0
    private var load: ((Error?) -> Void)?, save: ((Error?) -> Void)?
    func loadFromPreferences(completionHandler: @escaping (Error?) -> Void) { loads += 1; load = completionHandler }
    func saveToPreferences(completionHandler: @escaping (Error?) -> Void) { saves += 1; save = completionHandler }
    func completeLoad(_ error: Error?) { let completion = load; load = nil; completion?(error) }
    func completeSave(_ error: Error?) { let completion = save; save = nil; completion?(error) }
    func reset() { providerConfiguration = nil; isEnabled = false; grade = .firewall; localizedDescription = nil; disableEncryptedDNSSettings = false; loads = 0; saves = 0; load = nil; save = nil }
}
''')
    # Darwin/Swift tools cannot reliably initialize under an arbitrarily deep TMPDIR.
    # Only disposable compiler scratch uses this private short directory; evidence stays in output.
    scratch = tempfile.TemporaryDirectory(prefix="ynx-host-probe-", dir="/private/tmp")
    temporary = Path(scratch.name)
    env = dict(os.environ, TMPDIR=str(temporary))
    sdk = subprocess.check_output(["/usr/bin/xcrun", "--sdk", "macosx", "--show-sdk-path"],
                                  env=env, text=True, timeout=15).strip()
    binary = output / "HostCommandClassificationProbe"
    command = ["/usr/bin/xcrun", "swiftc", "-j", "1", "-sdk", sdk, "-swift-version", "5", "-parse-as-library",
               "-target", f"{platform.machine()}-apple-macosx15.0", "-module-cache-path", str(output / "module-cache"),
               "-D", "FILTER_SETUP_PROBE", str(classifier), str(setup), str(probe), "-o", str(binary)]
    receipt = {
        "sourceSHA256": inputs,
        "scope": "Actual setup model/nonvisible AppKit controls with injected installed-state enum delivery and original async preferences body with inert manager acquisition; installed-extension identity boundary fails closed; real signing/properties/OS effects not tested",
        "installedStateScope": "controlled active/absent/approvalPending/conflicting enum observations; not actual installed-extension evidence",
        "setupOnly": args.setup_only,
        "temporaryDirectory": str(temporary),
        "systemExtensionRequestSubmitted": False,
        "networkExtensionPreferencesAccessed": False,
        "networkIsolationAcceptance": "NOT_TESTED",
        "compileCommand": command,
    }
    try:
        # Evaluate only the actual host_info AST and capability assignment, not the builder.
        tree = ast.parse((HERE / "build.py").read_text())
        body = next(node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name == "main").body
        info = next(node for node in body if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "host_info" for t in node.targets))
        markers = [node for node in body if isinstance(node, ast.If) and any(
            isinstance(child, ast.Subscript) and isinstance(child.value, ast.Name)
            and child.value.id == "host_info" and isinstance(child.slice, ast.Constant)
            and child.slice.value == "YNXRouteFilterSetupVersion" for child in ast.walk(node))]
        if len(markers) != 1:
            raise RuntimeError("Exact normal host capability assignment changed")
        module = ast.Module(body=[info, markers[0]], type_ignores=[])
        receipt["normalCapabilityChecks"] = []
        for synthetic, fault in ((False, False), (True, False), (True, True)):
            from types import SimpleNamespace
            namespace = {"common": {}, "HOST": "fixture.host", "args": SimpleNamespace(synthetic_acceptance=synthetic, synthetic_provider_self_fault=fault)}
            exec(compile(module, "normal-host-info-only", "exec"), namespace)
            value = namespace["host_info"].get("YNXRouteFilterSetupVersion")
            match = value is None if synthetic else type(value) is int and value == 1
            receipt["normalCapabilityChecks"].append({"synthetic": synthetic, "selfFault": fault, "pass": match})
            if not match:
                raise RuntimeError("Setup capability must be integer 1 only for normal host")
        stages = [("compile", command, 60)]
        if not args.setup_only:
            stages.append(("classify", [str(binary)], 15))
        stages.append(("setup", [str(binary), "--setup-only"], 15))
        for stage, argv, timeout in stages:
            with (output / f"{stage}.stdout").open("wb") as stdout, (output / f"{stage}.stderr").open("wb") as stderr:
                child = subprocess.Popen(argv, env=env, stdout=stdout, stderr=stderr, start_new_session=True)
                record = {"argv": argv, "pid": child.pid, "startedMonotonic": time.monotonic()}
                receipt.setdefault("processes", {})[stage] = record
                try:
                    child.wait(timeout=timeout)
                except subprocess.TimeoutExpired:
                    record["timedOut"] = True
                    os.killpg(child.pid, signal.SIGTERM)
                    try:
                        child.wait(timeout=2)
                    except subprocess.TimeoutExpired:
                        os.killpg(child.pid, signal.SIGKILL)
                        child.wait(timeout=2)
                record.update(exit=child.returncode, originalWait=True, finishedMonotonic=time.monotonic())
            receipt[f"{stage}Exit"] = child.returncode
            if stage == "setup":
                lines = (output / "setup.stdout").read_text().splitlines()
                receipt["setupControlsPassed"] = sum(line.startswith("PASS ") for line in lines)
                receipt["installedReadbackControlsPassed"] = sum(
                    line.startswith("PASS ") and any(term in line for term in (
                        "readback", "fresh state", "fresh active", "new inspect", "same-window",
                        "inspection", "fresh successful", "nonactive", "installed ",
                        "closed setup", "requested save")) for line in lines)
            if child.returncode or record.get("timedOut"):
                return child.returncode if child.returncode > 0 else 1
        if args.setup_only:
            receipt["sourceDrift"] = [file.name for file in source_files if hashlib.sha256(file.read_bytes()).hexdigest() != inputs[file.name]]
            return 1 if receipt["sourceDrift"] else 0
        fixtures = output / "fixtures"
        fixtures.mkdir(mode=0o700)
        valid = fixtures / "valid.json"
        valid.write_bytes(b"x" * 131072)
        oversized = fixtures / "oversized.json"
        oversized.write_bytes(b"x" * 131073)
        pipe = fixtures / "no-writer.fifo"
        os.mkfifo(pipe, mode=0o600)
        symlink = fixtures / "symlink.json"
        symlink.symlink_to(valid)
        cases = (
            ("limit", valid, 0, b"131072"),
            ("oversized", oversized, 78, b"regular non-writable file"),
            ("fifo", pipe, 78, b"regular non-writable file"),
            ("symlink", symlink, 78, b"Review open failed"),
        )
        receipt["reviewCases"] = {}
        for name, path, expected_exit, expected_output in cases:
            case = subprocess.run([str(binary), "--read-manifest-fixture", str(path)], env=env,
                                  capture_output=True, timeout=3)
            (output / f"review-{name}.stdout").write_bytes(case.stdout)
            (output / f"review-{name}.stderr").write_bytes(case.stderr)
            match = case.returncode == expected_exit and expected_output in case.stdout and not case.stderr
            receipt["reviewCases"][name] = {"exit": case.returncode, "pass": match}
            if not match:
                return 1
        if any(hashlib.sha256(file.read_bytes()).hexdigest() != inputs[file.name] for file in source_files):
            raise RuntimeError("Host classification source changed during verification")
        return 0
    except subprocess.TimeoutExpired as failure:
        receipt["timeoutCommand"] = failure.cmd
        return 1
    finally:
        (output / "receipt.json").write_text(json.dumps(receipt, indent=2) + "\n")
        scratch.cleanup()


if __name__ == "__main__":
    raise SystemExit(main())
