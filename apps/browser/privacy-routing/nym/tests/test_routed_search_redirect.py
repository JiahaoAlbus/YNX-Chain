#!/usr/bin/python3
"""Actual routed delegate bodies on nonpersistent, invisible loopback WebKit.

Only fixed local pages are requested. No protected configuration, vendor,
qualification, public endpoint, visible window, or real user profile is used.
"""
import argparse
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import signal
import subprocess
import tempfile
import threading

HERE = Path(__file__).resolve().parent
FIXTURE = HERE / "RoutedSearchRedirectProbe.swift"
METHODS = [
    "private func navigate(",
    "func webView(_ webView: WKWebView, decidePolicyFor action:",
    "func webView(_ webView: WKWebView, didStartProvisionalNavigation",
    "func webView(_ webView: WKWebView, didReceiveServerRedirectForProvisionalNavigation",
    "func webView(_ webView: WKWebView, didCommit",
    "func webView(_ webView: WKWebView, didFinish",
    "private func isSearchWebsite(",
    "private func isSearchResultEndpoint(",
    "private func hasSearchQuery(",
    "private func updateSearchNavigationContext(",
    "private func invalidateSearchObservation(",
]


def block(text, signature):
    start = text.index(signature)
    end = text.index("{", start) + 1
    depth = 1
    while depth:
        depth += (text[end] == "{") - (text[end] == "}")
        end += 1
    return text[start:end]


def local_server(requests):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *args):
            pass

        def do_GET(self):
            path = self.path
            location = None
            if path.startswith("/redirect/"):
                _, _, status, index = path.split("/")
                code = int(status)
                if code not in (302, 307):
                    self.send_error(400)
                    return
                body = b""
                location = f"/hop/{status}/{index}" if index == "3" else f"/final/{index}"
            elif path.startswith("/hop/"):
                _, _, status, index = path.split("/")
                code = int(status)
                body = b""
                location = f"/final/{index}"
            elif path.startswith("/landing/"):
                _, _, status, index = path.split("/")
                code = 200
                body = (
                    "<html><title>Local fixture</title>"
                    f"<a id='go' href='/redirect/{status}/{index}'>Local link</a></html>"
                ).encode()
            elif path.startswith(("/final/", "/second/")):
                code = 200
                body = b"<html><title>Local fixture</title>Local final page</html>"
            else:
                self.send_error(404)
                return
            requests.append({"method": "GET", "path": path, "status": code})
            self.send_response(code)
            if location is not None:
                self.send_header("Location", location)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Connection", "close")
            self.end_headers()
            self.wfile.write(body)

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    server.daemon_threads = True
    return server


def run_step(label, argv, limit, out, env, steps):
    with (out / f"{label}.stdout").open("xb") as stdout, (out / f"{label}.stderr").open("xb") as stderr:
        child = subprocess.Popen(
            argv, env=env, stdin=subprocess.DEVNULL, stdout=stdout,
            stderr=stderr, start_new_session=True,
        )
        step = {"name": label, "pid": child.pid, "pgid": child.pid, "argv": argv}
        steps.append(step)
        print(json.dumps({"phase": label, "pid": child.pid, "output": str(out)}), flush=True)
        try:
            child.wait(timeout=limit)
        finally:
            if child.poll() is None:
                try:
                    os.killpg(child.pid, signal.SIGTERM)
                except ProcessLookupError:
                    pass
            try:
                child.wait(timeout=3)
            except subprocess.TimeoutExpired:
                os.killpg(child.pid, signal.SIGKILL)
                child.wait(timeout=2)
            step.update(originalWait=child.returncode, reaped=True)
        if child.returncode:
            raise RuntimeError(f"{label}-failed")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--page-source", type=Path)
    args = parser.parse_args()
    out = args.output.absolute()
    out.mkdir(mode=0o700, exist_ok=False)
    source = args.page_source or HERE.parents[2] / "native/Sources/YNXBrowserNative/RoutedBrowserPage.swift"
    omnibox = HERE.parents[2] / "native/Sources/YNXBrowserCore/Omnibox.swift"
    omnibox_raw = omnibox.read_bytes()
    (out / omnibox.name).write_bytes(omnibox_raw)
    raw = source.read_bytes()
    text = raw.decode()
    fixture_raw = FIXTURE.read_bytes()
    methods = "\n".join(block(text, signature) for signature in METHODS)
    swift = fixture_raw.decode().replace("// PRODUCT_METHODS", methods)
    swift += '\n' + block(text, '@MainActor final class RoutedPageLoadingState')
    (out / "Probe.swift").write_text(swift)
    (out / "Page.swift").write_bytes(raw)
    requests = []
    server = local_server(requests)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    steps = []
    failure = None
    result = None
    try:
        compiler = subprocess.check_output(["/usr/bin/xcrun", "--find", "swiftc"], text=True, timeout=3).strip()
        sdk = subprocess.check_output(["/usr/bin/xcrun", "--show-sdk-path"], text=True, timeout=3).strip()
        (out / "tmp").mkdir()
        with tempfile.TemporaryDirectory(prefix="ynx-search-redirect-", dir="/tmp") as alias:
            os.symlink(out / "tmp", Path(alias) / "tmp")
            env = dict(os.environ, TMPDIR=str(Path(alias) / "tmp") + "/", PYTHONDONTWRITEBYTECODE="1")
            run_step("compile", [
                compiler, "-swift-version", "6", "-sdk", sdk, "-parse-as-library",
                "-module-cache-path", str(out / "cache"), str(out / "Probe.swift"), str(out / omnibox.name),
                "-o", str(out / "probe"),
            ], 30, out, env, steps)
            run_step("probe", [str(out / "probe"), str(server.server_port)], 25, out, env, steps)
        result = json.loads((out / "probe.stdout").read_text())
        if result["visibleWindows"] != 0:
            raise RuntimeError("visible-window-created")
    except BaseException as error:
        failure = f"{type(error).__name__}:{error}"
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)
        receipt = {
            "source": str(source), "sourceSHA256": hashlib.sha256(raw).hexdigest(),
            "omniboxSHA256": hashlib.sha256(omnibox_raw).hexdigest(),
            "omniboxUnchanged": omnibox.read_bytes() == omnibox_raw,
            "runnerSHA256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
            "fixturePath": str(FIXTURE), "fixtureSHA256": hashlib.sha256(fixture_raw).hexdigest(),
            "steps": steps, "firstFailure": failure, "probe": result, "localRequests": requests,
            "serverClosed": not thread.is_alive(), "privacyQualification": False, "publicNetwork": False,
            "selectedMethodsUnchanged": all(block(source.read_text(), n) == block(text, n) for n in METHODS),
            "fixtureUnchanged": FIXTURE.read_bytes() == fixture_raw,
            "remainingOwned": [] if all(s.get("reaped") for s in steps) and not thread.is_alive() else "UNKNOWN",
        }
        (out / "RESULT.json").write_text(json.dumps(receipt, indent=2) + "\n")
    passed = bool(
        result and result.get("passed") and failure is None
        and receipt["selectedMethodsUnchanged"] and receipt["fixtureUnchanged"] and receipt["omniboxUnchanged"]
    )
    print(json.dumps({"passed": passed, "firstFailure": failure, "result": str(out / "RESULT.json")}))
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
