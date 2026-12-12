"""Exercise the production withdrawal fan-out, without opening a socket or granting admission."""
from pathlib import Path
import subprocess
import tempfile

source = Path(__file__).resolve().parents[2] / "Sources/YNXBrowserNative/BrowserRouteProtection.swift"
before = source.read_text()
marker = "@MainActor private final class RoutedContentLifetime {"
assert before.count(marker) == 1
lifetime = marker + before.split(marker, 1)[1]
probe = """
import Foundation
import WebKit
enum PrivacyRouteError: Error { case stale }
@MainActor class OwnedBackendStartGate { func stop() async { fatalError("unexpected backend") } }
""" + lifetime + """
@main struct Probe {
    @MainActor static func main() throws {
        let scope = RoutedContentLifetime()
        var calls: [Int: Int] = [:]
        let first = try scope.observe { fatalError("retired tab received callback") }
        scope.forget(first)
        scope.forget(first)
        let second = try scope.observe {
            precondition(scope.invalidated && scope.downloads.isEmpty)
            calls[2, default: 0] += 1
            scope.invalidate()
        }
        _ = try scope.observe {
            calls[3, default: 0] += 1
            scope.forget(second)
            precondition((try? scope.observe {}) == nil)
        }
        scope.downloads.insert(ObjectIdentifier(scope))
        scope.invalidate()
        scope.invalidate()
        precondition(calls == [2: 1, 3: 1] && scope.generation == 1)
        precondition((try? scope.observe {}) == nil)
        let replacement = RoutedContentLifetime()
        var fired = false
        _ = try replacement.observe { fired = true }
        replacement.forget(second)
        precondition(!fired)
        replacement.invalidate()
        precondition(fired)
        print("PASS retired page, sibling cancellation, reentrancy, late observer rejection, replacement owner")
    }
}
"""
with tempfile.TemporaryDirectory() as t:
    file = Path(t) / "Lifetime.swift"
    binary = Path(t) / "probe"
    file.write_text(probe)
    subprocess.run(["/usr/bin/xcrun", "swiftc", "-j1", "-parse-as-library", "-swift-version", "6",
                    str(file), "-o", str(binary)], check=True, timeout=120)
    subprocess.run([str(binary)], check=True, timeout=20)
assert source.read_text() == before
