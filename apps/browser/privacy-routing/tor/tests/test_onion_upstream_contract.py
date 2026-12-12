#!/usr/bin/env python3
"""Exercise the production Tor client configuration and PT handshake, without network access."""
import argparse
import json
import platform
import subprocess
import tempfile
from pathlib import Path

from test_worker_ownership import segment


PROBE = r'''
@main enum Probe {
    static func main() throws {
        var checks: [String: Bool] = [:]
        func rejects(_ operation: () throws -> Void) -> Bool {
            do { try operation(); return false } catch { return true }
        }
        let proxy = TorTransportUpstream.loopbackSOCKS5(try PrivacyRouteEndpoint(port: 19052))
        var direct = TorExternalTransport.environment(directory: URL(fileURLWithPath: "/test"))
        var chained = direct
        try TorTransportUpstream.bridgePeers.bind(to: &direct)
        try proxy.bind(to: &chained)
        checks["ordinary-transport-retains-environment"] = direct["TOR_PT_PROXY"] == nil
        checks["proxy-sets-only-fixed-loopback-uri"] = chained["TOR_PT_PROXY"] == "socks5://127.0.0.1:19052"
            && chained.filter { $0.key != "TOR_PT_PROXY" } == direct
        checks["preconfigured-proxy-cannot-be-overwritten"] = rejects { try proxy.bind(to: &chained) }
        checks["explicit-proxy-cannot-silently-become-direct"] = rejects { try TorTransportUpstream.bridgePeers.bind(to: &chained) }
        checks["reserved-listener-refused"] = rejects {
            try TorTransportUpstream.loopbackSOCKS5(PrivacyRouteEndpoint(port: 80)).bind(to: &direct)
        }
        let version = "VERSION 1\n"
        let done = "PROXY DONE\n"
        let method = "CMETHOD obfs4 socks5 127.0.0.1:20304\nCMETHODS DONE\n"
        func parse(_ text: String, upstream: Bool) throws -> UInt16? {
            var parser = TorTransportProtocolParser(requiresProxyAcknowledgement: upstream)
            for byte in text.utf8 { try parser.consume(Data([byte])) }
            return parser.completedPort
        }
        checks["ordinary-handshake"] = try parse(version + method, upstream: false) == 20304
        checks["upstream-fragmented-handshake"] = try parse(version + done + method, upstream: true) == 20304
        checks["proxy-ack-does-not-imply-method-readiness"] = try parse(version + done, upstream: true) == nil
        for (label, text, upstream) in [
            ("missing", version + method, true), ("unsolicited", version + done + method, false),
            ("duplicate", version + done + done + method, true), ("early", done + version + method, true),
            ("proxy-error", version + "PROXY-ERROR failed\n" + done + method, true),
            ("malformed", version + "PROXY DONE extra\n" + method, true)
        ] { checks[label] = rejects { _ = try parse(text, upstream: upstream) } }
        let directory = URL(fileURLWithPath: "/test")
        var bridge = ArtiProcessAdapter.BridgeConfiguration(lines: ["obfs4 offline-fixture"],
            transport: directory.appendingPathComponent("lyrebird"),
            transportSHA256: "7c0ac55caec0d0977477cbe3fcba4ea35867d84876af7d61c7f7373b1f2f3e1d")
        func config() throws -> String {
            try TorProtectedRouteProvider.clientConfiguration(entryPort: 19150, sessionDirectory: directory, bridge: bridge)
        }
        checks["missing-owned-pt-refused"] = rejects { _ = try config() }
        bridge.externalProxyPort = 19150
        checks["overlapping-listeners-refused"] = rejects { _ = try config() }
        bridge.externalProxyPort = 80
        checks["reserved-pt-refused"] = rejects { _ = try config() }
        bridge.externalProxyPort = 20304
        let text = try config()
        let required = ["[address_filter]", "allow_onion_addrs = true", "allow_local_addrs = false",
                        "allow_resolving_local_addrs = false", "dns_listen = []",
                        "socks_listen = [\"127.0.0.1:19150\"]", "proxy_addr = \"127.0.0.1:20304\""]
        let lines = text.components(separatedBy: "\n")
        for entry in required { checks[entry] = lines.filter { $0 == entry }.count == 1 }
        checks["no-second-managed-pt"] = !text.contains("run_on_startup = true")
        print(String(decoding:try JSONSerialization.data(withJSONObject: checks,options:[.sortedKeys]),as:UTF8.self))
        if !checks.values.allSatisfy({ $0 }) { exit(1) }
    }
}
'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--scratch-parent', type=Path)
    args = parser.parse_args()
    browser = Path(__file__).resolve().parents[3]
    native = browser / 'native/Sources'
    ext = (native / 'YNXBrowserNative/TorExternalTransport.swift').read_text()
    provider = (native / 'YNXBrowserNative/TorProtectedRouteProvider.swift').read_text()
    adapter = (native / 'YNXBrowserNative/PrivacyTorPlatform.swift').read_text()
    core = (native / 'YNXBrowserCore/PrivacyRouteProvider.swift').read_text()
    source = '\n'.join([
        'import Foundation\nimport CryptoKit\nimport Darwin',
        'enum TorCoordinatorFailure: Error { case invalidEndpoint }',
        segment(core, 'public enum PrivacyRouteError:'),
        segment(core, 'public struct PrivacyRouteEndpoint:'),
        segment(ext, 'enum TorTransportFailure:'),
        segment(ext, 'enum TorTransportUpstream {'),
        segment(ext, 'struct TorTransportProtocolParser {'),
        'enum TorExternalTransport {' + segment(ext, 'static func environment(directory:') + '}',
        segment(adapter, 'enum TorPlatformError:'),
        'enum ArtiProcessAdapter {' + segment(adapter, 'struct BridgeConfiguration {') + '\n' +
        segment(adapter, 'static func configuration(port:') + '}',
        'enum TorProtectedRouteProvider {' + segment(provider, 'static func clientConfiguration(') + '}',
        PROBE
    ])
    with tempfile.TemporaryDirectory(prefix='ynx-tor-onion-upstream-', dir=args.scratch_parent) as tmp:
        dest = Path(tmp)
        swift = dest / 'Probe.swift'
        binary = dest / 'probe'
        swift.write_text(source)
        subprocess.run(['/usr/bin/xcrun', 'swiftc', '-swift-version', '6', '-j', '1',
                        '-target', platform.machine() + '-apple-macosx14.0',
                        '-module-cache-path', str(dest / 'module-cache'),
                        '-parse-as-library', str(swift), '-o', str(binary)], check=True, timeout=90)
        result = subprocess.run([str(binary)], text=True, capture_output=True, check=True, timeout=10)
        print(json.dumps(json.loads(result.stdout), sort_keys=True))


if __name__ == '__main__':
    main()
