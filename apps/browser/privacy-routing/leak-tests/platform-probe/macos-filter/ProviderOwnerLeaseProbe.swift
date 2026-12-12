// Deterministic control-boundary fixture. No NE provider, sockets, identity admission or sleep.
// The driver inserts the exact Provider context/heartbeat/status/snapshot/new-flow bodies.
import Foundation

enum TestClock { static var value: UInt64 = 10_000_000_000 }
enum ProtectionLease {
    static var clockNow: UInt64 { TestClock.value }
    static func hash(_ data: Data) -> String { data.base64EncodedString() }
}
enum FilterFailure: Error { case rejected(String) }
struct ProcessPin { let pid: Int32; let token: Data }
enum FilterCaller { case routed(RoutedIsolationMode) }
final class PerConnectionControl {
    let role = FilterCaller.routed(.nym), pid: Int32 = 42, sessionID = UUID()
}
final class CacheFixture {
    var identityRead: (() -> Void)?
    var identityValid = true
    func isCurrent(_ pin: ProcessPin) -> Bool { identityRead?(); return identityValid }
    func ownsListener(_ pin: ProcessPin, _ endpoint: FilterEndpoint) -> Bool { true }
    func listenerGeneration(_ pin: ProcessPin, _ endpoint: FilterEndpoint) -> UInt64? { 1 }
}
struct FilterEndpoint { let host: String; let port: UInt16; let transport: Int32 }
enum Network { struct NWEndpoint {} }
class NEFilterFlow {
    var sourceAppAuditToken: Data?, sourceProcessAuditToken: Data?
    init(token: Data?) { sourceAppAuditToken = token; sourceProcessAuditToken = token }
}
final class NEFilterSocketFlow: NEFilterFlow {
    enum Direction { case outbound, inbound }
    var identifier = UUID()
    let direction = Direction.outbound
    var socketProtocol: Int32 = 6
    let localFlowEndpoint: Network.NWEndpoint? = nil, remoteFlowEndpoint: Network.NWEndpoint? = nil
}
struct NEFilterReport {
    enum Event { case flowClosed, statistics }
    let event: Event
    let flow: NEFilterFlow?
}
final class NEFilterNewFlowVerdict: Equatable {
    let passes: Bool
    var shouldReport = false
    var filtersBothDirections = false
    init(_ passes: Bool) { self.passes = passes }
    static var allowed: NEFilterNewFlowVerdict { .init(true) }
    static var dropped: NEFilterNewFlowVerdict { .init(false) }
    static func allow() -> NEFilterNewFlowVerdict { .allowed }
    static func drop() -> NEFilterNewFlowVerdict { .dropped }
    static func filterDataVerdict(withFilterInbound filterInbound: Bool, peekInboundBytes: Int, filterOutbound: Bool, peekOutboundBytes: Int) -> NEFilterNewFlowVerdict {
        let result = NEFilterNewFlowVerdict(true)
        result.filtersBothDirections = filterInbound && filterOutbound && peekInboundBytes == 1 && peekOutboundBytes == 1
        return result
    }
    static func == (lhs: NEFilterNewFlowVerdict, rhs: NEFilterNewFlowVerdict) -> Bool { lhs.passes == rhs.passes }
}
enum TrafficDirection { case any }
struct NEFilterDataVerdict {
    let passes: Bool
    let passBytes: Int?
    let peekBytes: Int?
    static func drop() -> Self { .init(passes: false, passBytes: nil, peekBytes: nil) }
    static func allow() -> Self { .init(passes: true, passBytes: nil, peekBytes: nil) }
    init(passBytes: Int, peekBytes: Int) { passes = true; self.passBytes = passBytes; self.peekBytes = peekBytes }
    private init(passes: Bool, passBytes: Int?, peekBytes: Int?) { self.passes = passes; self.passBytes = passBytes; self.peekBytes = peekBytes }
}
enum PublicIdentity { static func trustedWebKit(_ token: Data) -> Bool { token == Data(repeating: 0xB7, count: 32) } }
extension Data { var hex: String { base64EncodedString() } }
struct ScopedRunRules {
    enum Direction { case outbound, inbound }
    enum Decision: String { case entryListenerLost, ownedDrop, unownedAllow, browserProxyAllow, backendEntryAcceptAllow, backendListenerAllow, backendExactEndpointAllow }
    struct Review { var expiresAt = Date().timeIntervalSince1970 + 3600; let browser = ProcessPin(pid: 42, token: Data(repeating: 1, count: 32)) }
    var review = Review()
    var connected = true, sequence: UInt64 = 7
    var controlledDecision: Decision?
    mutating func block() { connected = false }
    // Permissive policy double deliberately detects an upstream Provider gate bypass.
    mutating func decision(sourceApp: Data?, sourceProcess: Data?, endpoint: FilterEndpoint?, localEndpoint: FilterEndpoint?, direction: Direction,
        live: (ProcessPin) -> Bool, listener: (ProcessPin, FilterEndpoint) -> Bool,
        listenerGeneration: (ProcessPin, FilterEndpoint) -> UInt64?, proofAuthorized: (ProcessPin, FilterEndpoint) -> Bool,
        webKit: (Data) -> Bool) -> Decision {
        // Root-fence controls model only the real reducer's existing root/expiry rejection,
        // without letting that downstream rejection stand in for retained-flow revocation.
        if CommandLine.arguments.contains("--root-fence-only") &&
            (!live(review.browser) || Date().timeIntervalSince1970 >= review.expiresAt) { return .ownedDrop }
        if CommandLine.arguments.contains("--data-filter-only") {
            guard connected, live(review.browser) else { return .ownedDrop }
            if let controlledDecision { return controlledDecision }
        }
        return .browserProxyAllow
    }
    func isEntryFlow(_ verdict: Decision, local: FilterEndpoint?, remote: FilterEndpoint?, direction: Direction) -> Bool { true }
}
final class FilterRunContext {
    let webKitSession = UUID()
    var controlEpoch = UUID()
    let root: ProcessPin
    init(rootToken: Data = Data(repeating: 1, count: 32)) { root = ProcessPin(pid: 42, token: rootToken) }
    let mode = RoutedIsolationMode.nym, runID = "fixture-owned", epoch = UUID().uuidString
    let cache = CacheFixture()
    var ownerSession: UUID?, preparationSession: UUID? = UUID(), graphAuthorityValid = true
    var requestSequence: UInt64 = 1, lastHeartbeat = TestClock.value, graphRevision: UInt64 = 1
    var rules: ScopedRunRules? = ScopedRunRules()
    var retained = RetainedRouteFlows<NEFilterSocketFlow>(), counts: [String: UInt64] = [:], webKitTokens: Set<String> = []
}
final class FlowVerdictQueueFixture {
    private var pending: [DispatchWorkItem] = []
    var count: Int { pending.count }
    func async(execute item: DispatchWorkItem) { pending.append(item) }
    func drain() { let original = pending; pending.removeAll(); for item in original { item.perform() } }
}
final class ProviderOwnerLeaseFixture {
    var currentControlEpoch: UUID? = UUID()
    let flowVerdictQueue = FlowVerdictQueueFixture()
    let lock = NSRecursiveLock(), generation = UUID().uuidString, caller = PerConnectionControl()
    var contexts: [Data: FilterRunContext] = [:], backendOwners: [Data: Data] = [:]
    var backendDenies = KnownBackendDenyLedger()
    var webKitResponsibility = KnownWebKitResponsibility()
    var refreshDelay: UInt64 = 0, dropUpdates = 0
    init() { let c = FilterRunContext(); c.controlEpoch = currentControlEpoch!; c.ownerSession = caller.sessionID; contexts[c.root.token] = c }
    var current: FilterRunContext { contexts.values.first! }
    func refreshEntryFence(_ c: FilterRunContext) { TestClock.value += refreshDelay }
    func block(_ c: FilterRunContext, all: Bool) {
        c.rules?.block()
        dropUpdates += c.retained.take(all ? .all : .entry).count
    }
    func endpoint(_ value: Network.NWEndpoint?, _ protocol_: Int32) -> FilterEndpoint? {
        .init(host: "127.0.0.1", port: 19160, transport: protocol_)
    }
    func proofFlowAuthorized(_ child: ProcessPin, entry: FilterEndpoint, in c: FilterRunContext) -> Bool { true }
    // ACTUAL_PROVIDER_METHODS

    func request(_ c: FilterRunContext, sequence: UInt64 = 2) -> ProtectionLeaseRequest {
        .init(runID: c.runID, epoch: c.epoch, mode: c.mode, requestNonce: UUID().uuidString,
              requestSequence: sequence, providerGeneration: generation)
    }
    func beat() throws -> (Data?, String?) {
        var response: (Data?, String?) = (nil, nil)
        heartbeat(try JSONEncoder().encode(request(current)), caller: caller) { response = ($0, $1) }
        return response
    }
    func flow() -> NEFilterNewFlowVerdict {
        let result = handleNewFlow(NEFilterSocketFlow(token: current.root.token))
        flowVerdictQueue.drain() // Controlled queue boundary after actual callback returns.
        return result
    }
    func retainPrior() { _ = flow() }
    func sleepFence() { blockEveryBrowser() }
    func ownerObservation() -> Bool { ownerLeaseCurrent(current) }
    func retainTransport() {
        let socket = NEFilterSocketFlow(token: current.root.token)
        _ = current.retained.retain(socket, id: socket.identifier, entry: false, process: current.root.token)
    }
    func statusState() throws -> String? {
        var result: Data?
        status(run: current.runID, epoch: current.epoch, caller: caller) { data, _ in result = data }
        guard let result else { return nil }
        return (try JSONSerialization.jsonObject(with: result) as? [String: Any])?["state"] as? String
    }
    func observedClosure(_ context: FilterRunContext) throws -> String? {
        var response: Data?
        status(run: context.runID, epoch: context.epoch, caller: caller) { data, _ in response = data }
        guard let response, let object = try JSONSerialization.jsonObject(with: response) as? [String: Any],
              let closure = object["controlClosure"] as? [String: Any] else { return nil }
        return closure["state"] as? String
    }
}

@main enum ProviderOwnerLeaseProbe {
    static func main() throws {
        if CommandLine.arguments.contains("--data-filter-only") { try dataFilterChecks(); return }
        if CommandLine.arguments.contains("--root-fence-only") { try rootFenceChecks(); return }
        var checks: [String: Bool] = [:]
        func fresh() -> ProviderOwnerLeaseFixture { TestClock.value = 10_000_000_000; return .init() }
        do {
            let p = fresh(); TestClock.value += 749_999_999
            let reply = try p.beat()
            let snapshot = reply.0.flatMap { try? JSONDecoder().decode(ProtectionLeaseSnapshot.self, from: $0) }
            checks["live-heartbeat-and-target-flow"] = snapshot?.leaseMilliseconds == 750 && reply.1 == nil && p.flow() == .allowed
        }
        do {
            let p = fresh(); p.retainPrior(); let stamp = p.current.lastHeartbeat
            TestClock.value += 750_000_001
            let reply = try p.beat()
            checks["late-heartbeat-cannot-revive-before-watchdog"] = reply.0 == nil && reply.1 != nil && p.current.lastHeartbeat == stamp
            checks["late-heartbeat-fences-retained-and-target"] = !p.current.graphAuthorityValid && p.current.retained.isEmpty && p.dropUpdates == 1 && p.flow() == .dropped
            TestClock.value += 1
            checks["same-epoch-cannot-recover-after-expiry"] = try p.beat().0 == nil && p.flow() == .dropped
        }
        do {
            let p = fresh(); TestClock.value += 750_000_000
            checks["exact-deadline-is-expired"] = try p.beat().0 == nil
        }
        do {
            let p = fresh(); p.retainPrior(); TestClock.value += 2_000_000_000
            checks["status-cannot-report-stale-connected"] = try p.statusState() == "blocked" && !p.current.graphAuthorityValid && p.dropUpdates == 1
        }
        do {
            let p = fresh(); p.retainPrior(); TestClock.value += 2_000_000_000
            checks["new-flow-expiry-revokes-retained-before-watchdog"] = p.flow() == .dropped && p.current.retained.isEmpty && p.dropUpdates == 1 && !p.current.graphAuthorityValid
        }
        do {
            let p = fresh(); p.refreshDelay = 2_000_000_000
            checks["reply-rechecks-after-slow-listener-observation"] = try p.beat().0 == nil && !p.current.graphAuthorityValid
        }
        do {
            let p = fresh(); TestClock.value -= 1
            checks["clock-regression-fails-closed"] = try p.beat().0 == nil && p.flow() == .dropped
        }
        do {
            let old = fresh(); let oldEpoch = old.current.epoch; TestClock.value += 2_000_000_000
            _ = try old.beat()
            let successor = ProviderOwnerLeaseFixture()
            let reply = try successor.beat()
            checks["independent-current-epoch-is-not-poisoned"] = old.current.epoch != successor.current.epoch && oldEpoch == old.current.epoch && successor.flow() == .allowed && reply.0 != nil
        }
        do {
            let p = fresh(); TestClock.value += 2_000_000_000
            checks["unrelated-flow-remains-outside-owned-scope"] = p.handleNewFlow(NEFilterSocketFlow(token: Data(repeating: 2, count: 32))) == .allowed
        }
        do {
            let p = fresh(); p.retainPrior(); p.retainTransport(); p.sleepFence()
            TestClock.value += 1
            checks["short-sleep-fence-retires-graph-and-all-owned-flows"] = try p.beat().0 == nil && !p.current.graphAuthorityValid && p.current.retained.isEmpty && p.dropUpdates == 2 && p.flow() == .dropped
        }
        do {
            let p = fresh()
            let socket = NEFilterSocketFlow(token: p.current.root.token)
            let unrelated = NEFilterSocketFlow(token: Data(repeating: 2, count: 32))
            checks["only-owned-allowed-sockets-request-close-reports"] = p.handleNewFlow(socket).shouldReport && !p.handleNewFlow(unrelated).shouldReport
            p.handle(.init(event: .statistics, flow: socket))
            p.handle(.init(event: .flowClosed, flow: unrelated))
            checks["unrelated-and-statistics-reports-preserve-live-flow"] = !p.current.retained.isEmpty
            p.handle(.init(event: .flowClosed, flow: socket))
            p.handle(.init(event: .flowClosed, flow: socket))
            checks["completed-flow-retired-once"] = p.current.retained.isEmpty
            var completed = 0
            for _ in 0..<4097 {
                let next = NEFilterSocketFlow(token: p.current.root.token)
                guard p.handleNewFlow(next) == .allowed else { break }
                p.handle(.init(event: .flowClosed, flow: next))
                completed += 1
            }
            checks["sequential-closed-sockets-can-exceed-live-flow-limit"] = completed == 4097 && p.current.retained.isEmpty
        }
        let failures = checks.filter { !$0.value }.map(\.key).sorted()
        let data = try JSONSerialization.data(withJSONObject: ["checks": checks, "failures": failures,
            "actualNE": false, "actualSystemSleep": false], options: [.prettyPrinted, .sortedKeys])
        FileHandle.standardOutput.write(data); FileHandle.standardOutput.write(Data([10]))
        if !failures.isEmpty { exit(1) }
    }
}

extension ProviderOwnerLeaseProbe {
    static func rootFenceChecks() throws {
        var checks: [String: Bool] = [:]
        func fresh() -> ProviderOwnerLeaseFixture { TestClock.value = 10_000_000_000; return .init() }
        do {
            let p = fresh(); p.retainPrior(); p.retainTransport(); p.current.cache.identityValid = false
            let verdict = p.flow()
            checks["root-loss-flow-revokes-prior-all"] = verdict == .dropped && !p.current.graphAuthorityValid && p.current.retained.isEmpty && p.dropUpdates == 2
            p.current.cache.identityValid = true
            checks["observed-root-loss-cannot-rearm-same-epoch"] = p.flow() == .dropped && !p.current.graphAuthorityValid && p.current.retained.isEmpty
        }
        do {
            let p = fresh(); p.retainPrior(); p.retainTransport(); p.current.cache.identityValid = false
            checks["root-loss-status-revokes-prior-all"] = try p.statusState() == nil && !p.current.graphAuthorityValid && p.current.retained.isEmpty && p.dropUpdates == 2
        }
        do {
            let p = fresh(); p.retainPrior(); p.retainTransport(); p.current.cache.identityValid = false
            let reply = try p.beat()
            checks["root-loss-heartbeat-revokes-prior-all"] = reply.0 == nil && reply.1 != nil && !p.current.graphAuthorityValid && p.current.retained.isEmpty && p.dropUpdates == 2
        }
        do {
            let p = fresh(); p.retainPrior(); p.retainTransport(); p.current.rules?.review.expiresAt = Date().timeIntervalSince1970 - 1
            checks["expired-review-revokes-prior-all"] = p.flow() == .dropped && !p.current.graphAuthorityValid && p.current.retained.isEmpty && p.dropUpdates == 2
        }
        do {
            let p = fresh(); p.retainPrior(); p.retainTransport()
            p.current.cache.identityRead = { TestClock.value += 750_000_001 }
            checks["owner-clock-sampled-after-identity"] = !p.ownerObservation() && !p.current.graphAuthorityValid && p.current.retained.isEmpty && p.dropUpdates == 2
        }
        do {
            let p = fresh(); var reads = 0; p.current.cache.identityValid = false; p.current.cache.identityRead = { reads += 1 }
            checks["unrelated-flow-stays-outside-owner-observation"] = p.handleNewFlow(NEFilterSocketFlow(token: Data(repeating: 2, count: 32))) == .allowed && reads == 0 && p.current.graphAuthorityValid
        }
        do {
            let p = fresh(); let reply = try p.beat()
            checks["independent-current-context-remains-healthy"] = reply.0 != nil && reply.1 == nil && p.flow() == .allowed && p.current.graphAuthorityValid && p.dropUpdates == 0
        }
        let failed = checks.filter { !$0.value }.map(\.key).sorted()
        let data = try JSONSerialization.data(withJSONObject: ["checks": checks, "failures": failed, "actualNE": false, "actualIdentityInspection": false, "actualSocketOrNetwork": false], options: [.sortedKeys, .prettyPrinted])
        FileHandle.standardOutput.write(data); FileHandle.standardOutput.write(Data([10]))
        if !failed.isEmpty { exit(1) }
    }
}

extension ProviderOwnerLeaseProbe {
    static func dataFilterChecks() throws {
        var checks: [String: Bool] = [:]
        func fresh() -> ProviderOwnerLeaseFixture { TestClock.value = 10_000_000_000; return .init() }
        // The downstream policy stub permits everything. The NE callback itself
        // must reject datagrams for a known window regardless of connection state.
        do {
            let p = fresh()
            let root = p.current.root.token
            let browser = NEFilterSocketFlow(token: root)
            browser.socketProtocol = 17
            checks["owned-root-udp-denied-before-policy"] = p.handleNewFlow(browser) == .dropped
            let web = NEFilterSocketFlow(token: root)
            web.sourceProcessAuditToken = Data(repeating: 0xB7, count: 32)
            web.socketProtocol = 17
            checks["owned-webkit-udp-denied-before-policy"] = p.handleNewFlow(web) == .dropped
            web.sourceAppAuditToken = nil
            checks["first-datagram-keeps-attribution-after-owner-loss"] = p.handleNewFlow(web) == .dropped
            let unknown = NEFilterSocketFlow(token: root)
            unknown.socketProtocol = 0
            checks["unknown-browser-transport-denied"] = p.handleNewFlow(unknown) == .dropped
            let unrelated = NEFilterSocketFlow(token: Data(repeating: 8, count: 32))
            unrelated.socketProtocol = 17
            checks["unrelated-udp-unchanged"] = p.handleNewFlow(unrelated) == .allowed
            let tcp = accepted(p)
            tcp.socketProtocol = 17
            checks["retained-browser-transport-change-withdrawn"] = !outbound(p,tcp).passes
        }
        func accepted(_ p: ProviderOwnerLeaseFixture) -> NEFilterSocketFlow {
            let socket = NEFilterSocketFlow(token: p.current.root.token)
            _ = p.handleNewFlow(socket)
            return socket
        }
        func outbound(_ p: ProviderOwnerLeaseFixture, _ socket: NEFilterSocketFlow) -> NEFilterDataVerdict {
            p.handleOutboundData(from: socket, readBytesStartOffset: 0, readBytes: Data(repeating: 7, count: 5))
        }
        do {
            let p = fresh(), socket = NEFilterSocketFlow(token: Data(repeating: 1, count: 32))
            let verdict = p.handleNewFlow(socket)
            checks["owned-flow-keeps-both-data-filters"] = verdict.filtersBothDirections && verdict.shouldReport && p.retainedAuthorityCount == 1
            let out = outbound(p, socket)
            let inbound = p.handleInboundData(from: socket, readBytesStartOffset: 3, readBytes: Data(repeating: 9, count: 3))
            checks["live-data-passes-only-delivered-chunk-and-requests-next"] = out.passes && out.passBytes == 5 && out.peekBytes == 1 && inbound.passes && inbound.passBytes == 3 && inbound.peekBytes == 1
            let complete = p.handleOutboundDataComplete(for: socket)
            checks["live-complete-direction-does-not-retire-opposite-filter"] = complete.passes && p.retainedAuthorityCount == 1 && p.current.retained.isEmpty == false
        }
        do {
            let p = fresh(), socket = accepted(p)
            TestClock.value += 750_000_000 // No watchdog or heartbeat runs.
            let data = outbound(p, socket)
            checks["expired-lease-rejects-existing-data-without-watchdog"] = !data.passes && !p.current.graphAuthorityValid && p.current.retained.isEmpty && p.retainedAuthorityCount == 0 && p.dropUpdates == 0
        }
        do {
            let p = fresh(), socket = accepted(p)
            p.current.rules?.connected = false
            checks["disconnected-existing-entry-data-rejected"] = !outbound(p, socket).passes && p.retainedAuthorityCount == 0 && p.current.retained.isEmpty
        }
        do {
            let p = fresh(), socket = accepted(p)
            p.currentControlEpoch = nil // Controlled filter activation retirement, not an OS stop.
            checks["retired-control-epoch-rejects-existing-data"] = !outbound(p, socket).passes && !p.current.graphAuthorityValid && p.dropUpdates == 0
        }
        do {
            let p = fresh(), old = accepted(p)
            let replacement = FilterRunContext()
            replacement.controlEpoch = p.currentControlEpoch!; replacement.ownerSession = p.caller.sessionID
            p.contexts[replacement.root.token] = replacement
            let current = accepted(p)
            let refused = outbound(p, old)
            checks["old-epoch-data-cannot-rebind-current-context"] = !refused.passes && outbound(p, current).passBytes == 5 && p.retainedAuthorityCount == 1 && !replacement.retained.isEmpty
        }
        do {
            let p = fresh(), socket = accepted(p)
            socket.sourceProcessAuditToken = Data(repeating: 2, count: 32)
            checks["different-source-incarnation-cannot-use-retained-authorization"] = !outbound(p, socket).passes && p.retainedAuthorityCount == 0
        }
        do {
            let p = fresh(), socket = accepted(p)
            p.current.rules?.controlledDecision = .entryListenerLost
            checks["current-entry-listener-loss-fences-prior-flow"] = !outbound(p, socket).passes && p.current.rules?.connected == false && p.current.retained.isEmpty && p.dropUpdates == 0
        }
        do {
            let p = fresh(), socket = accepted(p)
            var observations = 0
            p.current.cache.identityRead = {
                observations += 1
                if observations == 2 { TestClock.value += 750_000_001 }
            }
            checks["lease-rechecked-after-current-policy-identity-work"] = !outbound(p, socket).passes && !p.current.graphAuthorityValid && p.dropUpdates == 0
        }
        do {
            let p = fresh()
            let unrelated = NEFilterSocketFlow(token: Data(repeating: 2, count: 32))
            let verdict = p.handleNewFlow(unrelated)
            checks["unrelated-flow-not-enrolled-in-data-inspection"] = verdict.passes && !verdict.filtersBothDirections && p.retainedAuthorityCount == 0
        }
        do {
            let p = fresh(), socket = accepted(p)
            p.handle(.init(event: .flowClosed, flow: socket))
            let late = outbound(p, socket)
            checks["closed-flow-late-data-cannot-regain-authorization"] = !late.passes && p.retainedAuthorityCount == 0 && p.current.retained.isEmpty
        }
        do {
            let p = fresh(), current = accepted(p)
            _ = accepted(p) // Another original authorized socket, never a real network flow.
            TestClock.value += 750_000_001
            let verdict = outbound(p, current)
            checks["callback-withdraws-all-authority-before-queued-updates"] = !verdict.passes && !p.current.graphAuthorityValid && p.current.retained.isEmpty && p.retainedAuthorityCount == 0 && p.dropUpdates == 0 && p.flowVerdictQueue.count == 1
            p.flowVerdictQueue.drain()
            checks["other-original-flow-updated-only-after-callback-returns"] = p.dropUpdates == 1 && p.flowVerdictQueue.count == 0
        }
        do {
            let p = fresh(), current = accepted(p), retired = accepted(p)
            TestClock.value += 750_000_001
            _ = outbound(p, current) // Retired socket is queued, current returns drop.
            let replacement = FilterRunContext()
            replacement.controlEpoch = p.currentControlEpoch!; replacement.ownerSession = p.caller.sessionID
            p.contexts[replacement.root.token] = replacement
            let newer = NEFilterSocketFlow(token: replacement.root.token)
            newer.identifier = retired.identifier // Stronger-than-OS controlled ID collision.
            let reusedBeforeDrop = p.handleNewFlow(newer)
            checks["pending-old-drop-keeps-socket-id-reserved"] = !reusedBeforeDrop.passes
            p.flowVerdictQueue.drain()
            let fresh = p.handleNewFlow(newer)
            checks["queued-old-revocation-cannot-update-new-flow-binding"] = p.dropUpdates == 1 && fresh.filtersBothDirections && p.retainedAuthorityCount == 1 && outbound(p, newer).passBytes == 5
            let oldVerdict = outbound(p, retired)
            p.handle(.init(event: .flowClosed, flow: retired))
            checks["late-old-object-cannot-borrow-or-remove-new-authority"] = !oldVerdict.passes && p.retainedAuthorityCount == 1 && outbound(p, newer).passBytes == 5
        }
        for originalClosed in [false, true] {
            let p = fresh(), root = p.current, current = accepted(p), retiring = accepted(p)
            TestClock.value += 750_000_001
            _ = outbound(p, current)
            root.ownerSession = nil
            root.preparationSession = nil
            let path = originalClosed ? "actual-close" : "verdict-update"
            checks["closure-waits-for-" + path] = try p.observedClosure(root) == "flow-drops-pending"
            let unrelated = FilterRunContext(rootToken: Data(repeating: 9, count: 32))
            unrelated.preparationSession = nil
            unrelated.graphAuthorityValid = false
            unrelated.rules?.block()
            p.contexts[unrelated.root.token] = unrelated
            checks["independent-root-closure-" + path] = try p.observedClosure(unrelated) == "closed-deny-only"
            let alias = NEFilterSocketFlow(token: unrelated.root.token)
            alias.identifier = retiring.identifier
            p.handle(.init(event: .flowClosed, flow: alias))
            checks["other-object-close-keeps-pending-" + path] = try p.observedClosure(root) == "flow-drops-pending"
            if originalClosed { p.handle(.init(event: .flowClosed, flow: retiring)) }
            p.flowVerdictQueue.drain()
            checks["final-closure-after-" + path] = try p.observedClosure(root) == "closed-deny-only" && p.dropUpdates == (originalClosed ? 0 : 1)
        }
        let failures = checks.filter { !$0.value }.map(\.key).sorted()
        let data = try JSONSerialization.data(withJSONObject: ["checks": checks, "failures": failures,
            "actualNE": false, "actualSocketOrNetwork": false,
            "scope": "Actual Provider verdict/data-handler bodies with controlled clocks, identity/policy and NE boundaries"], options: [.prettyPrinted, .sortedKeys])
        FileHandle.standardOutput.write(data); FileHandle.standardOutput.write(Data([10]))
        if !failures.isEmpty { exit(1) }
    }
}
