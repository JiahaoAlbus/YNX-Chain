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
    @MainActor static func main() throws {
        var checks: [String: Bool] = [:]
        func rejects(_ operation: () throws -> Void) -> Bool {
            do { try operation(); return false } catch { return true }
        }
        let proxy = TorTransportUpstream.protectedNym(TorNymListenerLease(port: 19052))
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
            try TorTransportUpstream.protectedNym(TorNymListenerLease(port: 80)).bind(to: &direct)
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
        let identity = String(repeating: "aB", count: 20)
        func bridgeLine(_ endpoint: String, _ fingerprint: String) -> String {
            "obfs4 \(endpoint) \(fingerprint) cert=synthetic iat-mode=0"
        }
        let ipv4 = "192.0.2.1:443", ipv6 = "[2001:db8::1]:8443"
        let canonical = bridgeLine(ipv4, "$" + identity)
        let peer4 = TorBridgeEntryPeer(address: "192.0.2.1", port: 443)
        let peer6 = TorBridgeEntryPeer(address: "2001:db8::1", port: 8443)
        checks["arti-rsa-fingerprint-spellings-share-protected-peer"] =
            (try? TorBridgeEntryPeer.parse([canonical, bridgeLine(ipv4, identity), bridgeLine(ipv6, "$" + identity)])) == [peer4, peer6]
        let invalidIdentities = ["$", "$$" + identity, "$" + identity.dropLast(), "$" + identity + "0", "$g" + identity.dropFirst()]
        checks["malformed-prefixed-rsa-fingerprints-refused"] = invalidIdentities.allSatisfy { invalid in
            rejects { _ = try TorBridgeEntryPeer.parse([bridgeLine(ipv4, invalid)]) }
        }
        checks["canonical-identity-does-not-enable-hostname-egress"] =
            rejects { _ = try TorBridgeEntryPeer.parse([bridgeLine("bridge.invalid:443", "$" + identity)]) }
        var bridge = ArtiProcessAdapter.BridgeConfiguration(lines: [canonical],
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
        checks["arti-receives-original-bridge-identity"] = text.contains(canonical)
        let required = ["[address_filter]", "allow_onion_addrs = true", "allow_local_addrs = false",
                        "allow_resolving_local_addrs = false", "dns_listen = []",
                        "socks_listen = [\"127.0.0.1:19150\"]", "proxy_addr = \"127.0.0.1:20304\""]
        let lines = text.components(separatedBy: "\n")
        for entry in required { checks[entry] = lines.filter { $0 == entry }.count == 1 }
        let storage = lines.drop { $0 != "[storage]" }.dropFirst().prefix { !$0.hasPrefix("[") }
        checks["private-port-discovery-disabled"] = storage.filter { $0 == "port_info_file = \"\"" }.count == 1
        checks["no-second-managed-pt"] = !text.contains("run_on_startup = true")
        let root = String(repeating: "c", count: 64)
        let arti = TorProtectedBackendGraph.Pin(auditTokenHex:String(repeating:"1",count:64),pid:80,pidVersion:2,
            path:"/fixture/arti",sha256:BundledTorBackend.artiSHA256,requirement:TorProtectedRouteProvider.artiRequirement)
        let pt = TorProtectedBackendGraph.Pin(auditTokenHex:String(repeating:"2",count:64),pid:81,pidVersion:2,
            path:"/fixture/pt",sha256:BundledTorBackend.lyrebirdSHA256,requirement:TorProtectedRouteProvider.transportRequirement)
        func graph(_ upstream:TorTransportUpstream) throws -> TorProtectedBackendGraph {
            try .init(rootToken:root,arti:arti,transport:pt,entryPort:19150,peers:[.init(address:"192.0.2.1",port:443)],upstream:upstream)
        }
        let protectedGraph = try graph(proxy)
        let first = try protectedGraph.encoded(), second = try protectedGraph.encoded(externalPort:20304)
        for (label,data) in [("first",first),("second",second)] {
            let object = try JSONSerialization.jsonObject(with:data) as! [String:Any]
            let backends = object["backends"] as! [[String:Any]]
            let ptRow = backends[1]
            let peers = ptRow["destinations"] as! [[String:Any]]
            checks[label+"-only-nym-listener"] = ptRow["role"] as? String == "obfs4ViaNym" && peers.count == 1
                && peers[0]["host"] as? String == "127.0.0.1" && peers[0]["port"] as? Int == 19052
            let ref = try JSONDecoder().decode(TorNymGraphReference.self,from:JSONSerialization.data(withJSONObject:object["nymTorUpstream"]!))
            checks[label+"-bound-listener-incarnation"] = ref.publicationID == "publication" && ref.listener.port == 19052
                && ref.listener.socketGeneration == 7 && ref.listener.pid == 75 && ref.listener.graphRevision == 3
        }
        func approval(_ data:Data, pairing:String="fixture", publication:String="publication") -> BackendGraphAcknowledgement {
            .init(nymTorApproval:.init(schema:"P05_NYM_TOR_GRAPH_ACK_1",pairingID:pairing,publicationID:publication,reviewSHA256:TorNymGraphReference.hash(data)))
        }
        try proxy.requireApproval(approval(first), for:first)
        try proxy.requireApproval(approval(second), for:second)
        checks["standalone-ack-does-not-authorize-combination"] = rejects { try proxy.requireApproval(.init(nymTorApproval:nil),for:first) }
        checks["other-pairing-wrong"] = rejects { try proxy.requireApproval(approval(first,pairing:"other"),for:first) }
        checks["other-publication-wrong"] = rejects { try proxy.requireApproval(approval(first,publication:"other"),for:first) }
        checks["earlier-graph-ack-not-reusable"] = rejects { try proxy.requireApproval(approval(first),for:second) }
        checks["proxy-and-nym-listeners-distinct"] = rejects { _ = try protectedGraph.encoded(externalPort:19052) }
        let standalone = try graph(.bridgePeers).encoded()
        let old = try JSONSerialization.jsonObject(with:standalone) as! [String:Any]
        let ordinaryPT = (old["backends"] as! [[String:Any]])[1]
        checks["ordinary-graph-retains-bridge-egress"] = old["nymTorUpstream"] == nil && ordinaryPT["role"] as? String == "obfs4"
            && (ordinaryPT["destinations"] as! [[String:Any]]).first?["host"] as? String == "192.0.2.1"
        checks["combined-ack-not-reusable-for-ordinary"] = rejects { try TorTransportUpstream.bridgePeers.requireApproval(approval(first),for:standalone) }
        let sample = TorNymListenerLease(port:19052)
        let observed = try sample.current().listener
        let wire = try LookupValidation.reference(observed,tor:sample.root)
        checks["expected-wire-preserves-incarnation"] = wire.listener == observed && wire.schema == "P05_NYM_TOR_GRAPH_1"
        for field in ["providerSHA256","nonce","questionSHA256","pairingID","publicationID","schema","unknown"] {
            checks["wrong-lookup-"+field] = rejects { _ = try LookupValidation.reference(observed,tor:sample.root,field:field) }
        }
        for field in ["epoch","providerGeneration","processAuditTokenSHA256","runtimeSHA256","port","socketGeneration","unknown"] {
            checks["wrong-listener-"+field] = rejects { _ = try LookupValidation.reference(observed,tor:sample.root,field:field,inner:true) }
        }
        let transient = TorNymListenerLease(port: 19053)
        let chainedUpstream = TorTransportUpstream.protectedNym(transient)
        _ = try chainedUpstream.reference()
        let expireDuringQualification = BrowserRouteProtection {
            transient.close(notify: false)
            return 7
        }
        checks["upstream-expiring-during-local-qualification-prevents-resume"] =
            rejects { _ = try TorProtectedRouteProvider.resumeControlLease(protection: expireDuringQualification, upstream: chainedUpstream) }
        let allowed = BrowserRouteProtection { 8 }
        checks["live-upstream-keeps-exact-control-lease"] =
            try TorProtectedRouteProvider.resumeControlLease(protection: allowed, upstream: proxy) == 8
        checks["standalone-resume-needs-no-upstream"] =
            try TorProtectedRouteProvider.resumeControlLease(protection: allowed, upstream: .bridgePeers) == 8
        let denied = BrowserRouteProtection { throw TorTransportFailure.protectionUnavailable }
        checks["local-qualification-failure-still-prevents-resume"] =
            rejects { _ = try TorProtectedRouteProvider.resumeControlLease(protection: denied, upstream: proxy) }
        proxy.close()
        checks["revoked-lookup-blocks-graph"] = rejects { _ = try protectedGraph.encoded() }
        checks["revoked-lookup-blocks-child-environment"] = rejects { try proxy.bind(to:&direct) }
        checks["revoked-lookup-blocks-resume"] = rejects { try proxy.requireApproval(approval(second),for:second) }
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
    # Both suspended children must use the checked getter at their own gate handoff.
    lyrebird_resume = provider.split('let external = try await transport.resume(', 1)[1].split('try requireGeneration', 1)[0]
    arti_resume = provider.split('try await gate.resume(after: secondAck,', 1)[1].split('try requireGeneration', 1)[0]
    checked = 'try Self.resumeControlLease(protection: protection, upstream: upstream)'
    assert 'lease: { ' + checked + ' }' in ' '.join(lyrebird_resume.split())
    assert 'lease: ' + checked in ' '.join(arti_resume.split())
    source = '\n'.join([
        'import Foundation\nimport CryptoKit\nimport Darwin',
        'enum TorCoordinatorFailure: Error { case invalidEndpoint, identityRejected }',
        segment(core, 'public enum PrivacyRouteError:'),
        segment(core, 'public struct PrivacyRouteEndpoint:'),
        segment(ext, 'enum TorTransportFailure:'),
        'enum ProtectionLeaseFailure: Error { case bindingMismatch, malformedReply }',
        'struct RootDenyReceipt { let epoch, providerGeneration, rootAuditTokenSHA256: String }',
        'enum BundledNymSupply { static let runtimeSHA256 = String(repeating: "a", count: 64) }',
        'enum BundledTorBackend { static let artiSHA256 = "fixture-arti", lyrebirdSHA256 = "fixture-pt" }',
        segment(ext, 'struct TorNymListenerRecord:'),
        segment(ext, 'struct TorNymGraphReference:'),
        'enum LookupValidation {' + segment(ext, 'private struct Question:') + '\n' +
        segment(ext, 'private struct Reply:') + '\n' + segment(ext, 'private static func validate(_ data:') + '''
        static func reference(_ listener: TorNymListenerRecord, tor: RootDenyReceipt, field: String? = nil,
                              inner: Bool = false) throws -> TorNymGraphReference {
            let question = Question(pairingID: UUID().uuidString, nonce: UUID().uuidString, runID: "probe", epoch: tor.epoch,
                                    providerGeneration: tor.providerGeneration, rootAuditTokenSHA256: tor.rootAuditTokenSHA256)
            let bytes = try JSONEncoder().encode(question)
            let pin = String(repeating: "b", count: 64)
            var data = try JSONSerialization.jsonObject(with: JSONEncoder().encode(listener)) as! [String:Any]
            if let field, inner { data[field] = "unexpected" }
            var reply: [String:Any] = ["schema":"P05_NYM_TOR_LOOKUP_REPLY_1","pairingID":question.pairingID,"nonce":question.nonce,
                "questionSHA256":TorNymGraphReference.hash(bytes),"providerSHA256":pin,"publicationID":UUID().uuidString,"listener":data]
            if let field, !inner { reply[field] = "unexpected" }
            return try validate(JSONSerialization.data(withJSONObject:reply),question:bytes,request:question,tor:tor,providerPin:pin)
        }
        }''',
        # Only the watcher and NE reply source are substituted; no valid XPC grant is issued.
        '''struct BackendGraphAcknowledgement { struct Approval { let schema, pairingID, publicationID, reviewSHA256: String }; let nymTorApproval: Approval? }
        @MainActor final class TorNymListenerLease {
            let port: UInt16
            private var closed = false
            let root = RootDenyReceipt(epoch: "00000000-0000-0000-0000-000000000001", providerGeneration:"provider", rootAuditTokenSHA256:String(repeating:"0",count:64))
            init(port: UInt16) { self.port = port }
            func current() throws -> TorNymGraphReference {
                guard !closed else { throw TorTransportFailure.protectionUnavailable }
                let listener = TorNymListenerRecord(runID:"fixture",epoch:"00000000-0000-0000-0000-000000000002",
                    providerGeneration: root.providerGeneration,graphRevision:3,rootAuditTokenSHA256:String(repeating:"c",count:64),
                    processAuditTokenSHA256:String(repeating:"d",count:64),runtimeSHA256:BundledNymSupply.runtimeSHA256,
                    pid:75,pidVersion:1,port:port,socketGeneration:7)
                try listener.validate(tor: root)
                return .init(schema:"P05_NYM_TOR_GRAPH_1",pairingID:"fixture",publicationID:"publication",
                             lookupNonce:"nonce",lookupQuestionSHA256:String(repeating:"e",count:64),listener:listener)
            }
            func close(notify: Bool) { closed = true }
        }''',
        segment(ext, 'struct TorBridgeEntryPeer:'),
        segment(provider, 'struct TorProtectedBackendGraph {'),
        segment(ext, 'enum TorTransportUpstream {'),
        segment(ext, 'struct TorTransportProtocolParser {'),
        'enum TorExternalTransport {' + segment(ext, 'static func environment(directory:') + '}',
        segment(adapter, 'enum TorPlatformError:'),
        'enum ArtiProcessAdapter {' + segment(adapter, 'struct BridgeConfiguration {') + '\n' +
        segment(adapter, 'static func configuration(port:') + '}',
        'typealias ProtectionLeaseView = Int\n'
        'struct BrowserRouteProtection { let qualify: () throws -> ProtectionLeaseView; '
        'var bootstrapControlLease: ProtectionLeaseView { get throws { try qualify() } } }',
        'enum TorProtectedRouteProvider { static let artiRequirement = "arti", transportRequirement = "pt"\n'
        + segment(provider, 'static func clientConfiguration(') + '\n@MainActor '
        + segment(provider, 'private static func resumeControlLease(').removeprefix('private ') + '}',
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
        result = subprocess.run([str(binary)], text=True, capture_output=True, timeout=10)
        # Preserve the concrete failed checks before propagating the probe exit.
        # check=True used to discard this captured evidence from CI output.
        print(json.dumps(json.loads(result.stdout), sort_keys=True), flush=True)
        result.check_returncode()


if __name__ == '__main__':
    main()
