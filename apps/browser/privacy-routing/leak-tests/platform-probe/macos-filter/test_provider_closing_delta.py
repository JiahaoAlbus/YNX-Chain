#!/usr/bin/env python3
"""Exercise gate receipt races and responsibility slot loss without any NE or network."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import subprocess
import sys

sys.dont_write_bytecode = True
from test_provider_start_stop_generation import declaration

HERE = Path(__file__).resolve().parent
CORE = HERE.parents[3] / "native/Sources/YNXBrowserCore"
sys.path.insert(0, str(HERE.parents[2] / "tor/tests"))
import test_ne_webkit_responsibility as responsibility

WEBKIT = r'''
        for other in [nil, ordinary] as [Data?] {
            let owner = try ActualFlowProvider()
            let active = socket(root,wk,6,50123)
            let title = other == nil ? "missing" : "other"
            checks[title+"Setup"] = owner.handleNewFlow(active) == .allowed
            let unexpected = socket(wk,other,17,3478)
            checks[title+"AppSlotSTUN"] = owner.handleNewFlow(unexpected) == .dropped
            checks[title+"AppSlotClearsOldFlow"] = owner.current.retained.isEmpty
            owner.flowVerdictQueue.drain()
            checks[title+"AppSlotDeliversDrop"] = owner.updates == [active.identifier] && owner.updatesOutsideCallback
            checks[title+"CannotReopen"] = owner.handleNewFlow(socket(root,wk,6,50123)) == .dropped
            checks[title+"OthersUnaffected"] = owner.handleNewFlow(socket(ordinary,ordinary)) == .allowed
        }
'''

GATE = r'''
import Foundation
__TYPES__
enum ProtectionLeaseFailure: Error { case cancelled, replyTimeout }
@MainActor final class Boundary {
    var isRunning = true
    func requireValidPreparation() throws {}
}
@MainActor final class Original {
    let preparation = Boundary()
    var helper: Boundary? = Boundary()
    var events = [[String:Any]]()
    var controlEOF = false, childExitSeen = false, helperLaunched = true, stopped = false
    var observedExit: BackendProcessExit?
    var onStatus: () throws -> Void = {}
    func send(_ op:String) throws { precondition(op == "STATUS"); try onStatus() }
    __METHODS__
}
@main enum Probe {
    @MainActor static func main() async throws {
        let receipt = BackendProcessExit(pid:45,code:9,signal:nil,childReaped:true)
        for phase in 0...3 {
            let g = Original()
            if phase == 0 { g.helper?.isRunning = false }
            if phase == 1 { g.childExitSeen = true }
            if phase == 2 { g.onStatus = { g.childExitSeen = true } }
            if phase == 3 { g.onStatus = { g.observedExit = receipt } }
            let delivery = Task { @MainActor in
                await Task.yield()
                g.observedExit = receipt
                g.controlEOF = true
            }
            let final = try await g.poll()
            await delivery.value
            precondition(final?.childReaped == true && final?.pid == 45 && final?.code == 9)
        }
        let live = Original()
        live.onStatus = { live.events.append(["kind":"status"]) }
        let state = try await live.poll()
        precondition(state == nil)
        for phase in 0...3 {
            let g = Original()
            if phase == 0 { g.controlEOF = true }
            if phase == 1 { g.onStatus = { g.events.append(["kind":"refused"]) } }
            if phase == 2 { g.onStatus = { throw ProtectionLeaseFailure.cancelled } }
            if phase == 3 { g.helper?.isRunning = false }
            do { _ = try await g.poll(); fatalError("accepted failed or missing receipt") }
            catch { precondition(g.observedExit == nil) }
        }
        print("gate cases 9")
    }
}
'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    out = parser.parse_args().output
    if not out.is_absolute() or out.exists():
        parser.error("fresh absolute output required")
    out.mkdir(mode=0o700)
    paths = [HERE / "OwnedBackendStartGate.swift", CORE / "OwnedBackendStartGate.swift",
             HERE / "Provider.swift", Path(responsibility.__file__), Path(__file__)]
    sources = {p: p.read_bytes() for p in paths}
    if sources[paths[0]] != sources[paths[1]]:
        raise RuntimeError("gate copies diverged")
    gate = sources[paths[0]].decode()
    types = "\n".join(declaration(gate, s) for s in ["public struct BackendProcessExit:", "public struct BackendStartGateFailure:"])
    methods = "\n".join(declaration(gate, s) for s in ["public func poll()", "private func waitFor("])
    (out / "Probe.swift").write_text(GATE.replace("__TYPES__", types).replace("__METHODS__", methods))
    env = dict(os.environ, TMPDIR=str(out))
    for name, command in [
        ("compile", ["xcrun", "swiftc", "-parse-as-library", "-j1", "-swift-version", "5",
                     "-target", platform.machine()+"-apple-macosx15.0", "-module-cache-path", str(out / "cache"),
                     "Probe.swift", "-o", "probe"]),
        ("probe", ["./probe"])]:
        with (out / (name+".log")).open("wb") as log:
            subprocess.run(command, cwd=out, env=env, stdout=log, stderr=subprocess.STDOUT, check=True, timeout=45)
    # Reuse the original fixture in memory. Never touch its source or drop an old assertion.
    anchor = "let provider=try ActualFlowProvider()"
    if responsibility.FIXTURE.count(anchor) != 1:
        raise RuntimeError("dispatcher fixture changed")
    before, argv = responsibility.FIXTURE, sys.argv
    try:
        responsibility.FIXTURE = before.replace(anchor, WEBKIT + "\n" + anchor)
        sys.argv = [responsibility.__file__, str(out / "webkit")]
        rc = responsibility.main()
    finally:
        responsibility.FIXTURE, sys.argv = before, argv
    drift = [str(p) for p, raw in sources.items() if p.read_bytes() != raw]
    report = {"sha256":{str(p): hashlib.sha256(raw).hexdigest() for p,raw in sources.items()},
              "gate":(out/"probe.log").read_text().strip(),"webkitExit":rc,"sourceDrift":drift,
              "NE":"NOT_RUN","admission":False,"scope":"actual method bodies, controlled receipt scheduling and flow metadata"}
    (out / "result.json").write_text(json.dumps(report, indent=2)+"\n")
    return int(bool(rc or drift))


if __name__ == "__main__":
    sys.exit(main())
