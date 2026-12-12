#!/usr/bin/env python3
"""Check actual profile dispatch and windowless WebKit stores on owned loopback."""
import argparse
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import platform
import subprocess
import tempfile
import threading
import time
import uuid


class Fixture(BaseHTTPRequestHandler):
    def do_GET(self):
        cookie = self.headers.get("Cookie", "")
        self.server.requests.append({"path": self.path, "cookie": cookie})
        token = self.path.rsplit("/", 1)[-1] if self.path.startswith("/set/") else None
        body = b"<!doctype html><title>Owned profile fixture</title>"
        if token in ("A", "B"):
            body += ("<script>localStorage.setItem('ynxProfileFixture', '" + token + "')</script>").encode()
        if self.path == "/download":
            token = {"ynx_profile=A": "A", "ynx_profile=B": "B"}.get(cookie, "MISSING")
            body = ("owned download " + token).encode()
        self.send_response(200)
        if self.path.startswith("/set/") and token in ("A", "B"):
            self.send_header("Set-Cookie", "ynx_profile=" + token + "; Path=/; Max-Age=3600; SameSite=Lax")
        self.send_header("Content-Type", "application/octet-stream" if self.path == "/download" else "text/html")
        if self.path == "/download":
            self.send_header("Content-Disposition", 'attachment; filename="owned-profile.bin"')
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


def extract(source, start, end):
    if source.count(start) != 1:
        raise ValueError("Expected one exact production method: " + start)
    return start + source.split(start, 1)[1].split(end, 1)[0]


def dispatch_source(controller, helper):
    method = extract(controller, "    private func makeWebView(isPrivate: Bool)",
                     "    private func makeWebView(configuration:").replace("private func", "func", 1)
    properties = [line.strip().replace("private ", "", 1) for line in controller.splitlines()
                  if line.strip().startswith("private lazy var ordinaryWebsiteDataStore =")]
    clear = [line.strip() for line in controller.splitlines()
             if "removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)" in line
             and (line.strip().startswith("WKWebsiteDataStore.default().")
                  or line.strip().startswith("ordinaryWebsiteDataStore."))]
    if len(properties) > 1 or len(clear) != 1:
        raise ValueError("Expected exact ordinary data-store wiring")
    # Only this method dispatch test uses spies. It never opens the user's
    # default store, even when reproducing the old default-store selection.
    return """import Foundation
import CryptoKit
import Darwin
@MainActor final class WKWebsiteDataStore {
 static let sharedDefault = WKWebsiteDataStore()
 let identifier: UUID?
 var clearCalls = 0
 init() { identifier = nil }
 init(forIdentifier id: UUID) { identifier = id }
 static func `default`() -> WKWebsiteDataStore { sharedDefault }
 static func nonPersistent() -> WKWebsiteDataStore { WKWebsiteDataStore(forIdentifier: UUID()) }
 static func allWebsiteDataTypes() -> Set<String> { [] }
 func removeData(ofTypes: Set<String>, modifiedSince: Date, completionHandler: () -> Void) {
  clearCalls += 1; completionHandler()
 }
}
@MainActor final class Preferences { var isElementFullscreenEnabled = false }
@MainActor final class WKWebViewConfiguration {
 var websiteDataStore = WKWebsiteDataStore.default()
 let preferences = Preferences()
}
@MainActor final class WKWebView {
 let configuration: WKWebViewConfiguration
 let backForwardList = History()
 final class History { var currentItem: String? }
 var superview: String?
 var url: URL?
 var isLoading = false
 init(_ value: WKWebViewConfiguration) { configuration = value }
}
""" + helper.replace("import WebKit\n", "") + """
@MainActor final class DispatchFixture {
 let environment: [String: String]
 var privateStore: WKWebsiteDataStore?
 var isPrivateWindow = false
 var initialStandardView: WKWebView?
 init(_ suite: String?) { environment = suite.map { ["YNX_BROWSER_PROFILE_SUITE": $0] } ?? [:] }
 func makeWebView(configuration: WKWebViewConfiguration, prepared: WKWebView? = nil) -> WKWebView {
  prepared ?? WKWebView(configuration)
 }
""" + "\n".join(properties) + "\n" + method + "\nfunc clear() {\n" + clear[0] + "\n}\n}" + """
@main @MainActor struct DispatchProbe {
 static func main() {
  let a = DispatchFixture("owned-A"), b = DispatchFixture("owned-B")
  let storeA = a.makeWebView(isPrivate: false).configuration.websiteDataStore
  let storeB = b.makeWebView(isPrivate: false).configuration.websiteDataStore
  guard storeA.identifier != nil, storeA.identifier != storeB.identifier else {
   print("FAIL actual makeWebView sends distinct QA suites to the same default store"); exit(1)
  }
  precondition(a.makeWebView(isPrivate: false).configuration.websiteDataStore === storeA)
  precondition(DispatchFixture("owned-A").makeWebView(isPrivate: false).configuration.websiteDataStore.identifier == storeA.identifier)
  precondition(DispatchFixture(nil).makeWebView(isPrivate: false).configuration.websiteDataStore === WKWebsiteDataStore.sharedDefault)
  let privateA = a.makeWebView(isPrivate: true).configuration.websiteDataStore
  precondition(a.makeWebView(isPrivate: true).configuration.websiteDataStore === privateA)
  precondition(privateA.identifier != storeA.identifier)
  // The launch optimization must not let a private tab borrow an ordinary
  // view, or reuse a loaded, attached or foreign-profile document.
  let configuration = WKWebViewConfiguration()
  configuration.websiteDataStore = storeA
  let blank = WKWebView(configuration)
  a.initialStandardView = blank
  precondition(a.makeWebView(isPrivate: true).configuration.websiteDataStore === privateA)
  precondition(a.initialStandardView === blank)
  precondition(a.makeWebView(isPrivate: false) === blank)
  precondition(a.initialStandardView == nil && a.makeWebView(isPrivate: false) !== blank)
  for state in ["loading", "attached", "history", "visited", "other-store"] {
   let stale = WKWebView(configuration)
   if state == "loading" { stale.isLoading = true }
   if state == "attached" { stale.superview = "other" }
   if state == "history" { stale.backForwardList.currentItem = "other" }
   if state == "visited" { stale.url = URL(string: "https://example.invalid/")! }
   if state == "other-store" { stale.configuration.websiteDataStore = storeB }
   a.initialStandardView = stale
   let selected = a.makeWebView(isPrivate: false)
   precondition(selected !== stale && a.initialStandardView == nil && selected.configuration.websiteDataStore === storeA)
  }
  a.clear()
  precondition(storeA.clearCalls == 1 && storeB.clearCalls == 0 && WKWebsiteDataStore.sharedDefault.clearCalls == 0)
  print("PASS actual makeWebView and Clear dispatch; nil/default and private behavior retained (spies only)")
 }
}
"""


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--output", required=True, type=Path)
    p.add_argument("--controller", type=Path, help="Original main.swift for the dispatch regression")
    p.add_argument("--dispatch-only", action="store_true")
    p.add_argument("--expect-dispatch-rejection", action="store_true")
    p.add_argument("--module-cache", type=Path)
    a = p.parse_args()
    output = a.output.resolve()
    output.mkdir(mode=0o700)
    (output / "tmp").mkdir(mode=0o700)
    native = Path(__file__).resolve().parents[2]
    source = native / "Sources/YNXBrowserNative"
    controller = a.controller or source / "main.swift"
    inputs = {"controller": controller, "helper": source / "BrowserProfileWebsiteDataStore.swift",
              "probe": Path(__file__).with_name("Probe.swift"), "driver": Path(__file__)}
    hashes = {name: hashlib.sha256(f.read_bytes()).hexdigest() for name, f in inputs.items()}
    text = controller.read_text()
    (output / "controller.swift").write_text(text)
    helper = inputs["helper"].read_text()
    (output / "BrowserProfileWebsiteDataStore.swift").write_text(helper)
    (output / "Probe.swift").write_bytes(inputs["probe"].read_bytes())
    (output / "DispatchProbe.swift").write_text(dispatch_source(text, helper))
    result = {"schema": "P05_BROWSER_PROFILE_WEBKIT_REGRESSION_V1", "inputs": hashes,
              "installedAppLaunched": False, "visibleWindowCreated": False,
              "userDefaultStoreOpened": False, "externalNetwork": False, "steps": []}

    def run(label, argv, env, timeout):
        started = time.monotonic()
        proc = subprocess.Popen(argv, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        timed_out = False
        try:
            stdout, stderr = proc.communicate(timeout=timeout)
        except subprocess.TimeoutExpired:
            timed_out = True
            proc.terminate()
            try:
                stdout, stderr = proc.communicate(timeout=2)
            except subprocess.TimeoutExpired:
                proc.kill()
                stdout, stderr = proc.communicate(timeout=2)
        (output / (label + ".stdout")).write_bytes(stdout)
        (output / (label + ".stderr")).write_bytes(stderr)
        step = {"label": label, "argv": argv, "pid": proc.pid, "exit": proc.returncode,
                "timedOut": timed_out, "elapsedSeconds": time.monotonic() - started,
                "originalWaited": proc.returncode is not None, "stdoutEOF": True, "stderrEOF": True}
        result["steps"].append(step)
        return step, stdout

    try:
        with tempfile.TemporaryDirectory(prefix="p05-profile-store-", dir="/private/tmp") as temp:
            alias = Path(temp) / "work"
            alias.symlink_to(output)
            env = dict(os.environ, TMPDIR=str(alias / "tmp"), PYTHONDONTWRITEBYTECODE="1")
            cache = a.module_cache.resolve() if a.module_cache else alias / "cache"
            options = ["/usr/bin/xcrun", "swiftc", "-j", "1", "-swift-version", "6", "-parse-as-library",
                       "-target", platform.machine() + "-apple-macosx14.0", "-module-cache-path", str(cache)]
            dispatch = str(alias / "DispatchProbe")
            step, _ = run("dispatch-compile", options + [str(alias / "DispatchProbe.swift"), "-o", dispatch], env, 45)
            if step["exit"] != 0:
                raise RuntimeError("Dispatch compile failed")
            step, stdout = run("dispatch", [dispatch], env, 10)
            expected = 1 if a.expect_dispatch_rejection else 0
            if step["exit"] != expected or step["timedOut"]:
                raise RuntimeError("Unexpected dispatch result")
            if a.expect_dispatch_rejection:
                if not a.dispatch_only or b"FAIL actual makeWebView" not in stdout:
                    raise RuntimeError("Expected the original dispatch counterexample only")
                result["status"] = "EXPECTED_RED_REPRODUCED"
                return
            if a.dispatch_only:
                result["status"] = "PASS_DISPATCH_ONLY"
                return
            probe = str(alias / "Probe")
            step, _ = run("webkit-compile", options + [str(alias / "BrowserProfileWebsiteDataStore.swift"),
                          str(alias / "Probe.swift"), "-o", probe], env, 45)
            if step["exit"] != 0:
                raise RuntimeError("WebKit component compile failed")
            suite_a, suite_b = ["ynx-owned-profile-" + str(uuid.uuid4()) for _ in range(2)]
            result["ownedSuites"] = [suite_a, suite_b]
            with ThreadingHTTPServer(("127.0.0.1", 0), Fixture) as server:
                server.requests = []
                thread = threading.Thread(target=server.serve_forever, daemon=True)
                thread.start()
                try:
                    base = "http://127.0.0.1:" + str(server.server_port)
                    for phase in ("write", "reopen-clear", "reopen-cleared"):
                        step, _ = run(phase, [probe, base, phase, suite_a, suite_b, str(alias)], env, 25)
                        if step["exit"] != 0 or step["timedOut"]:
                            raise RuntimeError("WebKit phase failed: " + phase)
                finally:
                    server.shutdown()
                    thread.join(timeout=2)
                    result["loopbackRequests"] = list(server.requests)
                    result["serverThreadStopped"] = not thread.is_alive()
            result["listenerClosed"] = True
            downloads = [x["cookie"] for x in result["loopbackRequests"] if x["path"] == "/download"]
            if downloads != ["ynx_profile=A", "ynx_profile=B"]:
                raise RuntimeError("Download request cookie binding differs")
            result["status"] = "PASS_REAL_WINDOWLESS_WEBKIT"
    except Exception as error:
        result["status"] = "FAIL"
        result["firstCause"] = type(error).__name__ + ": " + str(error)
        raise
    finally:
        result["sourceDrift"] = [n for n, f in inputs.items() if hashlib.sha256(f.read_bytes()).hexdigest() != hashes[n]]
        (output / "RESULT.json").write_text(json.dumps(result, indent=2) + "\n")
        print(json.dumps({"status": result.get("status"), "result": str(output / "RESULT.json")}))


if __name__ == "__main__":
    main()
