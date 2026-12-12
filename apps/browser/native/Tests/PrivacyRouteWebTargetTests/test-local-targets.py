#!/usr/bin/env python3
"""Pure actual routed URL policy regression, without DNS, WebKit or socket requests."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import platform
import subprocess
import time

HERE = Path(__file__).resolve().parent
CORE = HERE.parents[1] / "Sources/YNXBrowserCore"


def declaration(text, prefix):
    start = text.index(prefix); opening = text.index("{", start); depth = 0
    for index in range(opening, len(text)):
        if text[index] == "{": depth += 1
        elif text[index] == "}":
            depth -= 1
            if not depth: return text[start:index + 1]
    raise ValueError("Incomplete declaration")


FIXTURE = r'''
import Foundation
import Darwin

@main struct Probe {
    static func main() throws {
        var checks: [String: Bool] = [:]
        let modes = PrivacyRouteMode.allCases
        let privateHosts = ["10.0.0.1", "172.16.0.1", "172.31.255.254", "192.168.1.1",
            "169.254.1.1", "100.64.1.1", "100.127.255.254", "127.0.0.2", "0.0.0.0",
            "224.0.0.1", "240.0.0.1", "2130706433", "0x7f000001", "0177.0.0.1",
            "[::1]", "[::]", "[fc00::1]", "[fd00::1]", "[fe80::1]", "[ff02::1]",
            "[::ffff:127.0.0.1]", "[::ffff:10.1.2.3]", "localhost.", "sub.localhost", "device.local", "192.168.1.1."]
        let publicHosts = ["example.org", "example.org.", "1.1.1.1", "8.8.8.8",
            "100.128.0.1", "172.32.0.1", "192.169.0.1", "[2606:4700:4700::1111]"]
        let origin = URL(string: "https://example.org/source")!
        for (index, host) in privateHosts.enumerated() {
            let https = URL(string: "https://" + host + "/synthetic")!
            let wss = URL(string: "wss://" + host + "/synthetic")!
            checks["nonpublic-host-\(index)"] = modes.allSatisfy { mode in
                PrivacyRouteWebTarget.publicWebURL(https, mode: mode) == nil
                    && !PrivacyRouteWebTarget.allows(https, mode: mode)
                    && !PrivacyRouteWebTarget.allows(wss, mode: mode)
                    && !PrivacyRouteWebTarget.allowsDownloadRedirect(from: origin, to: https, mode: mode)
            }
        }
        for (index, host) in publicHosts.enumerated() {
            let https = URL(string: "https://" + host + ":8443/synthetic")!
            let wss = URL(string: "wss://" + host + ":8443/synthetic")!
            checks["eligible-host-\(index)"] = modes.allSatisfy { mode in
                PrivacyRouteWebTarget.publicWebURL(https, mode: mode) != nil
                    && PrivacyRouteWebTarget.allows(https, mode: mode)
                    && PrivacyRouteWebTarget.allows(wss, mode: mode)
                    && PrivacyRouteWebTarget.allowsDownloadRedirect(from: origin, to: https, mode: mode)
            }
        }
        for (index, value) in ["https://example.org:0/", "wss://example.org:0/",
            "https://example.org:65536/", "wss://example.org:65536/"].enumerated() {
            let target = URL(string: value)!
            checks["invalid-port-\(index)"] = modes.allSatisfy { !PrivacyRouteWebTarget.allows(target, mode: $0) }
        }
        let onion = "__ONION__"
        checks["valid-onion-schemes-preserved"] = ["http", "https", "ws", "wss"].allSatisfy {
            let target = URL(string: $0 + "://" + onion + ":8080/synthetic")!
            return PrivacyRouteWebTarget.allows(target, mode: .tor) && !PrivacyRouteWebTarget.allows(target, mode: .nym)
        }
        checks["onion-address-parser-no-recursion"] = (try? PrivacyRouteWebTarget.resolveAddressInput(onion, mode: .tor))?.host == onion
        checks["onion-http-candidate-preserved"] = PrivacyRouteWebTarget.publicWebURL(URL(string: "http://" + onion), mode: .tor) != nil
        checks["onion-checksum-still-required"] = !PrivacyRouteWebTarget.allows(URL(string: "https://z" + onion.dropFirst())!, mode: .tor)
        checks["onion-http-same-service-redirect"] = PrivacyRouteWebTarget.allowsDownloadRedirect(from: URL(string: "http://" + onion), to: URL(string: "http://" + onion + ":80/next")!, mode: .tor)
        checks["no-public-plain-http"] = modes.allSatisfy { !PrivacyRouteWebTarget.allows(URL(string: "http://example.org")!, mode: $0) }
        checks["ordinary-local-navigation-unchanged"] = BrowserOmnibox.isNavigable(URL(string: "http://localhost:8787/")!)
            && (try? BrowserOmnibox.resolveOmnibox("http://localhost:8787/"))?.host == "localhost"
        checks["ordinary-search-unchanged"] = (try? BrowserOmnibox.resolveOmnibox("ordinary search"))?.host == "duckduckgo.com"
        checks["routed-public-address-unchanged"] = modes.allSatisfy { (try? PrivacyRouteWebTarget.resolveAddressInput("example.org:8443/article", mode: $0))?.host == "example.org" }
        print(String(decoding: try JSONSerialization.data(withJSONObject: checks, options: [.sortedKeys]), as: UTF8.self))
        exit(checks.values.allSatisfy { $0 } ? 0 : 1)
    }
}
'''


UNICODE_FIXTURE = r'''
import Foundation
import Darwin
@main struct UnicodeHostProbe {
    static func main() throws {
        var checks: [String: Bool] = [:]
        let before = CommandLine.arguments.contains("--expect-unicode-before")
        for mode in PrivacyRouteMode.allCases {
            for (index, separator) in ["。", "．", "｡"].enumerated() {
                let publicInput = "example" + separator + "org/synthetic%2Fpath?q=public%20fixture"
                let localInputs = ["device" + separator + "local/synthetic", "sub" + separator + "localhost/synthetic",
                    "localhost" + separator + "/synthetic", "127" + separator + "0" + separator + "0" + separator + "1/synthetic",
                    "192" + separator + "168" + separator + "1" + separator + "1/synthetic"]
                if before {
                    checks["old-public-address-sent-to-search-\(mode)-\(index)"] =
                        (try? PrivacyRouteWebTarget.resolveAddressInput(publicInput, mode: mode))?.host == "duckduckgo.com"
                    for (n, value) in localInputs.enumerated() {
                        checks["old-local-form-sent-to-search-\(mode)-\(index)-\(n)"] =
                            (try? PrivacyRouteWebTarget.resolveAddressInput(value, mode: mode))?.host == "duckduckgo.com"
                    }
                } else {
                    let url = try PrivacyRouteWebTarget.resolveAddressInput(publicInput, mode: mode)
                    let parts = URLComponents(url: url, resolvingAgainstBaseURL: false)!
                    checks["public-canonical-host-path-query-\(mode)-\(index)"] = parts.scheme == "https" && parts.host == "example.org"
                        && parts.percentEncodedPath == "/synthetic%2Fpath" && parts.percentEncodedQuery == "q=public%20fixture"
                    for (n, value) in localInputs.enumerated() {
                        checks["local-form-refused-not-searched-\(mode)-\(index)-\(n)"] =
                            (try? PrivacyRouteWebTarget.resolveAddressInput(value, mode: mode)) == nil
                    }
                    let explicit = try PrivacyRouteWebTarget.resolveAddressInput("https://" + publicInput, mode: mode)
                    checks["explicit-https-preserved-\(mode)-\(index)"] = explicit.host == "example.org"
                }
            }
            if !before {
                let query = "public words。other"
                let url = try PrivacyRouteWebTarget.resolveAddressInput(query, mode: mode)
                checks["keyword-provider-and-encoding-\(mode)"] = url.host == "duckduckgo.com"
                    && URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "q" })?.value == query
                checks["ordinary-address-policy-unchanged-\(mode)"] = BrowserOmnibox.isNavigable(URL(string:"http://localhost:8787/")!)
            }
        }
        print(String(decoding: try JSONSerialization.data(withJSONObject: checks, options: .sortedKeys), as: UTF8.self))
        exit(checks.values.allSatisfy { $0 } ? 0 : 1)
    }
}
'''


def run(argv, output, label, limit):
    start = time.monotonic()
    with (output / (label + ".stdout")).open("xb") as stdout, (output / (label + ".stderr")).open("xb") as stderr:
        child = subprocess.Popen(argv, stdout=stdout, stderr=stderr); timed_out = False
        try: child.wait(timeout=limit)
        except subprocess.TimeoutExpired:
            timed_out = True; child.kill(); child.wait(timeout=3)
    return dict(argv=argv, pid=child.pid, originalWait=child.returncode, reaped=child.returncode is not None,
                timedOut=timed_out, seconds=time.monotonic() - start)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--baseline-policy", type=Path)
    parser.add_argument("--reuse-module-cache", type=Path)
    parser.add_argument("--unicode-only", action="store_true", help="Only new Unicode-host parsing cases, not the prior literal-policy cohort")
    parser.add_argument("--expect-unicode-before", action="store_true")
    args = parser.parse_args(); output = args.output.resolve(); output.mkdir(mode=0o700, parents=True, exist_ok=False)
    source = args.baseline_policy or (CORE / "PrivacyRouteProvider.swift")
    files = [source, CORE / "Omnibox.swift", CORE / "PageSelection.swift"]
    raw = {path: path.read_bytes() for path in files}
    mode = declaration(raw[source].decode(), "public enum PrivacyRouteMode:")
    policy = declaration(raw[source].decode(), "public enum PrivacyRouteWebTarget {")
    digest = raw[files[2]].decode()
    key = bytes(range(32)); data = key + hashlib.sha3_256(b".onion checksum" + key + b"\x03").digest()[:2] + b"\x03"
    onion = base64.b32encode(data).decode().lower() + ".onion"
    swift = output / "ActualLocalTargetPolicy.swift"
    fixture = UNICODE_FIXTURE if args.unicode_only else FIXTURE
    swift.write_text(fixture.replace("__ONION__", onion) + "\n" + mode + "\n" + policy + "\n" +
        declaration(digest, "enum BrowserSHA3_512 {") + "\n" + declaration(digest, "enum BrowserSHA3 {"))
    omnibox = output / "Omnibox.swift"; omnibox.write_bytes(raw[files[1]])
    binary = output / "local-target-policy"; cache = args.reuse_module_cache or (output / "module-cache")
    steps = {"compile": run(["/usr/bin/xcrun", "swiftc", "-swift-version", "6", "-j", "1", "-parse-as-library",
        "-target", platform.machine() + "-apple-macosx14.0", "-module-cache-path", str(cache), str(omnibox), str(swift), "-o", str(binary)], output, "compile", 35)}
    if steps["compile"]["originalWait"] == 0: steps["probe"] = run([str(binary)] + (["--expect-unicode-before"] if args.expect_unicode_before else []), output, "probe", 5)
    drift = [str(path) for path, value in raw.items() if path.read_bytes() != value]
    passed = not drift and "probe" in steps and all(s["originalWait"] == 0 and s["reaped"] for s in steps.values())
    (output / "RESULT.json").write_text(json.dumps(dict(schema="P05_ROUTED_LITERAL_POLICY_V1", passed=passed, steps=steps,
        sourceSHA256={str(path): hashlib.sha256(value).hexdigest() for path, value in raw.items()}, sourceDrift=drift,
        policySHA256=hashlib.sha256(policy.encode()).hexdigest(), testSHA256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        scope="Actual URL syntax/IP-literal policy and original Omnibox; no DNS resolution or request, WebKit, backend, NE or qualification.",
        network="NOT_RUN", wholeWindow="NOT_TESTED", realDNSRebinding="NOT_TESTED"), indent=2) + "\n")
    print(json.dumps(dict(passed=passed, receipt=str(output / "RESULT.json"))))
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
