import Foundation

// Offline policy only. No NE provider, PID inspection, socket or route enrollment.
@main enum RouteScopeSelfTest {
    static func main() throws {
        var failures: [String] = [], count = 0
        func check(_ name: String, _ ok: Bool) {
            count += 1
            if !ok { failures.append(name) }
        }
        func pin(_ code: UInt8) -> ProcessPin {
            .init(auditTokenHex: Data(repeating: code, count: 32).hex, pid: 100 + Int32(code),
                  pidVersion: 1, path: "/fixture/role-\(code)", sha256: String(repeating: "a", count: 64),
                  requirement: "identifier \"offline.fixture\"")
        }
        func endpoint(_ host: String, _ transport: Int32 = 6, _ port: UInt16 = 19050) -> FilterEndpoint {
            .init(host: host, port: port, transport: transport)
        }
        let root = pin(1), backend = pin(2), secondRoot = pin(3), web = pin(4), ordinary = pin(5)
        let owners = [backend.token: root.token]
        var ledger = KnownBackendDenyLedger()
        try ledger.rememberNew([backend.token])
        func scope(_ app: ProcessPin?, _ process: ProcessPin?, collision: Bool = false) -> KnownBackendDenyLedger.Scope {
            var roots = Set([root.token, secondRoot.token])
            if collision { roots.insert(backend.token) }
            return ledger.scope(sourceApp: app?.token, sourceProcess: process?.token,
                                activeBackendOwners: owners, roots: roots)
        }
        check("backend-cannot-also-be-another-root", scope(root, backend, collision: true) == .retiredOwnedDeny)
        check("other-root-cannot-borrow-backend", scope(secondRoot, backend) == .retiredOwnedDeny)
        check("backend-app-alone-cannot-identify-child", scope(backend, nil) == .retiredOwnedDeny)
        check("explicit-backend-self", scope(backend, backend) == .activeRoot(root.token))
        check("explicit-backend-root", scope(root, backend) == .activeRoot(root.token))
        check("ordinary-untouched", scope(ordinary, ordinary) == .unrelatedAllow)
        check("unseen-no-owner-untouched", scope(nil, web) == .unrelatedAllow)

        var children = KnownWebKitResponsibility()
        let session = UUID(), successor = UUID()
        check("verified-child-registered", children.remember(web.token, root: root.token, session: session))
        check("original-child-identified", !children.denies(sourceApp: root.token, sourceProcess: web.token, session: session))
        check("missing-responsibility-denied", children.denies(sourceApp: nil, sourceProcess: web.token, session: nil))
        let retired = children.withdraw(web.token)
        check("withdraw-only-original-child", retired?.root == root.token && retired?.session == session)
        check("withdraw-is-idempotent", children.withdraw(web.token) == nil)
        check("old-attribution-cannot-restore-authority",
              children.denies(sourceApp: root.token, sourceProcess: web.token, session: session) &&
              !children.remember(web.token, root: root.token, session: session))
        check("new-session-cannot-recycle-old-child", !children.remember(web.token, root: root.token, session: successor))
        check("fresh-incarnation-allowed", children.remember(pin(6).token, root: root.token, session: successor))
        check("unseen-process-never-withdrawn", children.withdraw(ordinary.token) == nil &&
              !children.denies(sourceApp: ordinary.token, sourceProcess: ordinary.token, session: nil))

        for host in ["127.0.0.2", "127.255.9.1", "0:0:0:0:0:0:0:1", "::01",
                     "0:0:0:0:0:0:0:0", "::ffff:0.0.0.0", "::FFFF:7f00:0001", "::127.0.0.1",
                     "::ffff:127.2.3.4", "192.0.2.1\u{0}ignored", "name.invalid", "::1%lo0"] {
            check("no-remote-alias-\(host.debugDescription)", (try? endpoint(host).validate()) == nil)
        }
        let peer = endpoint("2001:db8::10", 17, 1789)
        check("exact-ipv6-backend-peer", (try? peer.validate()) != nil)
        for mode in [RoutedIsolationMode.tor, .nym] {
            let entry = endpoint(mode == .tor ? "127.0.0.1" : "::1")
            func review(_ apps: [ProcessPin]) -> ReviewedFilterRun {
                let selected = BackendPin(role: mode == .tor ? "arti" : "nym", process: backend,
                                          responsibleAppTokens: apps.map(\.auditTokenHex), destinations: [peer])
                return .init(schema: "P05_REVIEWED_FILTER_RUN_V1", runID: "scope", epoch: UUID().uuidString,
                             expiresAt: Date().timeIntervalSince1970 + 60, browser: root,
                             entryOwner: backend, entries: [entry], backends: [selected])
            }
            let good = review([root, backend]), bad = review([root, secondRoot])
            try good.validate()
            check("\(mode)-reject-foreign-responsibility", (try? bad.validate()) == nil)
            var invalid = ScopedRunRules(review: bad, mode: mode)
            check("\(mode)-foreign-app-never-gets-udp", invalid.decision(sourceApp: secondRoot.token,
                  sourceProcess: backend.token, endpoint: peer, live: { _ in true }) == .ownedDrop)
            var rules = ScopedRunRules(review: good, mode: mode)
            try rules.setConnected(sequence: 1, userActionReference: UUID().uuidString,
                                   live: { _ in true }, listenerGeneration: { _, _ in 77 })
            func verdict(_ app: ProcessPin?, _ proc: ProcessPin?, _ remote: FilterEndpoint) -> ScopedRunRules.Verdict {
                rules.decision(sourceApp: app?.token, sourceProcess: proc?.token, endpoint: remote,
                               live: { _ in true }, listenerGeneration: { _, _ in 77 }, webKit: { $0 == web.token })
            }
            check("\(mode)-browser-loopback", verdict(root, web, entry) == .browserProxyAllow)
            check("\(mode)-backend-source-app-only-remains-owned", verdict(backend, nil, peer) == .ownedDrop)
            check("\(mode)-reviewed-backend-only", verdict(root, backend, peer) == .backendExactEndpointAllow)
            check("\(mode)-unrelated-untouched", verdict(ordinary, ordinary, peer) == .unownedAllow)
            for phase in ["connected", "disconnected"] {
                if phase == "disconnected" { try rules.disconnected(sequence: 2) }
                for host in ["127.0.0.1", "::1", "192.0.2.10", "2001:db8::10"] {
                    for port: UInt16 in [3478, 53, 443] {
                        check("\(mode)-\(phase)-no-web-udp-\(host)-\(port)",
                              verdict(root, web, endpoint(host, 17, port)) == .ownedDrop)
                    }
                }
                check("\(mode)-\(phase)-no-backend-peer-inheritance", verdict(root, web, peer) == .ownedDrop)
            }
            check("\(mode)-lost-route-no-old-loopback", verdict(root, web, entry) == .ownedDrop)
        }
        print(String(decoding: try JSONSerialization.data(withJSONObject: [
            "checks": count, "failures": failures, "network": "NOT_RUN", "systemExtension": "NOT_RUN"
        ], options: [.sortedKeys]), as: UTF8.self))
        if !failures.isEmpty { exit(1) }
    }
}
