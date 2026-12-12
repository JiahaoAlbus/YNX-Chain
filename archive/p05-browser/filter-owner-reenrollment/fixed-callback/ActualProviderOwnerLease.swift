import Foundation
public enum RoutedIsolationMode: String, Codable, Sendable {
    case tor, nym
    public var bundleIdentifier: String { "com.ynxweb4.browser.route.\(rawValue)" }
}
public struct ProtectionLeaseSnapshot: Codable, Sendable {
    public let schema: String
    public let runID: String
    public let epoch: String
    public let mode: RoutedIsolationMode
    public let requestNonce: String
    public let requestSequence: UInt64
    public let providerGeneration: String
    public let rootAuditTokenSHA256: String
    public let routeSequence: UInt64
    public let state: String
    public let leaseMilliseconds: UInt32
    public let kernelSourceAppMatches: UInt64
    public let verifiedWebKitProcessCount: Int
    // These observations are not an isolation permit. OS crash/DNS/attribution acceptance is
    // external to this health lease; RoutedPlatformIsolationAdmission must remain independent.
}
struct ProtectionLeaseRequest: Codable {
    let runID: String, epoch: String, mode: RoutedIsolationMode, requestNonce: String
    let requestSequence: UInt64
    let providerGeneration: String?
}
struct KnownBackendDenyLedger {
    enum Scope: Equatable { case activeRoot(Data), retiredOwnedDeny, unrelatedAllow }
    private(set) var tokens: Set<Data> = []
    let capacity: Int
    init(capacity: Int = 8192) { self.capacity = capacity }
    func contains(_ token: Data) -> Bool { tokens.contains(token) }
    mutating func rememberNew(_ values: [Data]) throws {
        let next = Set(values)
        guard values.allSatisfy({ $0.count == 32 }), next.count == values.count,
              tokens.isDisjoint(with: next), tokens.count + next.count <= capacity else {
            throw EpochProtectionFailure.alreadyKnownOrQuota
        }
        tokens.formUnion(next)
    }
    func scope(sourceApp: Data?, sourceProcess: Data?, activeBackendOwners: [Data: Data], roots: Set<Data>) -> Scope {
        // Retired responsibility is also denied if the OS omits/changes the source-process token.
        for token in [sourceProcess, sourceApp].compactMap({ $0 }) where tokens.contains(token) && activeBackendOwners[token] == nil { return .retiredOwnedDeny }
        if let process = sourceProcess, let root = activeBackendOwners[process] { return .activeRoot(root) }
        if let app = sourceApp, let root = activeBackendOwners[app] { return .activeRoot(root) }
        if let app = sourceApp, roots.contains(app) { return .activeRoot(app) }
        if let process = sourceProcess, roots.contains(process) { return .activeRoot(process) }
        return .unrelatedAllow
    }
}
struct KnownWebKitResponsibility {
    private struct Owner: Equatable {
        let root: Data
        let session: UUID
    }
    private var owners: [Data: Owner] = [:]
    let capacity: Int
    init(capacity: Int = 8192) { self.capacity = capacity }

    mutating func remember(_ process: Data, root: Data, session: UUID) -> Bool {
        guard process.count == 32, root.count == 32, process != root else { return false }
        let owner = Owner(root: root, session: session)
        if let original = owners[process] { return original == owner }
        guard owners.count < capacity else { return false }
        owners[process] = owner
        return true
    }

    func denies(sourceApp: Data?, sourceProcess: Data?, session: UUID?) -> Bool {
        // A pinned WebKit child is never the authenticated routed root. Its token in the
        // responsibility slot alone cannot release the flow to the unrelated-app path.
        if let sourceApp, owners[sourceApp] != nil { return true }
        guard let sourceProcess, let owner = owners[sourceProcess] else { return false }
        return sourceApp != owner.root || session != owner.session
    }
}
enum EpochProtectionFailure: Error { case alreadyKnownOrQuota }
enum RootEpochReplacement {
    static func controlsClosed(owner: UUID?, preparation: UUID?) -> Bool { owner == nil && preparation == nil }
}
struct RetainedRouteFlows<Flow> {
    enum Scope { case all, entry, process(Data) }
    private struct Record {
        let flow: Flow
        let entry: Bool
        let process: Data?
    }
    private var records: [UUID: Record] = [:]

    var isEmpty: Bool { records.isEmpty }
    mutating func didClose(_ id: UUID) {
        records.removeValue(forKey: id)
    }

    mutating func retain(_ flow: Flow, id: UUID, entry: Bool, process: Data?) -> Bool {
        guard records.count < 4096 else { return false }
        records[id] = Record(flow: flow, entry: entry, process: process)
        return true
    }

    mutating func take(_ scope: Scope) -> [Flow] {
        let selected = records.compactMap { id, record -> UUID? in
            switch scope {
            case .all: return id
            case .entry: return record.entry ? id : nil
            case .process(let token): return record.process == token ? id : nil
            }
        }
        // Remove records before the caller asks the OS to update either direction.
        return selected.compactMap { records.removeValue(forKey: $0)?.flow }
    }
}
public enum RootControlClosureState: String, Codable, Sendable {
    case controlsOpen = "controls-open", flowDropsPending = "flow-drops-pending"
    case closedDenyOnly = "closed-deny-only", unknown
}
public struct RootControlClosureReceipt: Codable, Equatable, Sendable {
    public let schema: String, runID: String, epoch: String
    public let mode: RoutedIsolationMode
    public let providerGeneration: String, rootAuditTokenSHA256: String
    public let ownerControlClosed: Bool, preparationControlClosed: Bool
    public let state: RootControlClosureState
}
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
    let direction = Direction.outbound, socketProtocol: Int32 = 6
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
enum PublicIdentity { static func trustedWebKit(_ token: Data) -> Bool { false } }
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
    func revokeRouteProofs(_ c: FilterRunContext) {}
    func update(_ flow: NEFilterSocketFlow, using verdict: NEFilterDataVerdict, for direction: TrafficDirection) { dropUpdates += 1 }
    func endpoint(_ value: Network.NWEndpoint?, _ protocol_: Int32) -> FilterEndpoint? {
        .init(host: "127.0.0.1", port: 19160, transport: protocol_)
    }
    func proofFlowAuthorized(_ child: ProcessPin, entry: FilterEndpoint, in c: FilterRunContext) -> Bool { true }
private struct RetainedFlowOwner {
        let flow: NEFilterSocketFlow
        let root: Data
        let epoch: String
        let webKitSession: UUID
        let sourceApp: Data?
        let sourceProcess: Data?
        let verifiedWebKit: Data?
    }
private var retainedFlowOwners: [UUID: RetainedFlowOwner] = [:]
    private var callbackSocket: NEFilterSocketFlow?
    private var flowCallbackDepth = 0
    private var deferredFlowDrops: [UUID: (flow: NEFilterSocketFlow, session: UUID)] = [:]
    private var dropFlushScheduled = false
private func flushDeferredFlowDrops() {
        lock.lock(); defer { lock.unlock() }
        dropFlushScheduled = false
        for (id, original) in deferredFlowDrops {
            guard deferredFlowDrops[id]?.flow === original.flow else { continue }
            update(original.flow, using: .drop(), for: .any)
            if deferredFlowDrops[id]?.flow === original.flow { deferredFlowDrops.removeValue(forKey: id) }
        }
    }
private func closureState(_ c: FilterRunContext) -> RootControlClosureState {
        guard RootEpochReplacement.controlsClosed(owner: c.ownerSession, preparation: c.preparationSession) else { return .controlsOpen }
        guard !c.graphAuthorityValid, c.rules?.connected != true, c.retained.isEmpty else { return .unknown }
        // Local authority has already been withdrawn. A verdict still queued
        // for this incarnation must be submitted or the exact socket closed.
        if deferredFlowDrops.values.contains(where: { $0.session == c.webKitSession }) { return .flowDropsPending }
        return .closedDenyOnly
    }
func handleInboundData(from flow: NEFilterFlow, readBytesStartOffset offset: Int, readBytes: Data) -> NEFilterDataVerdict {
        retainedDataVerdict(flow, byteCount: readBytes.count)
    }
func handleOutboundData(from flow: NEFilterFlow, readBytesStartOffset offset: Int, readBytes: Data) -> NEFilterDataVerdict {
        retainedDataVerdict(flow, byteCount: readBytes.count)
    }
func handleInboundDataComplete(for flow: NEFilterFlow) -> NEFilterDataVerdict {
        retainedDataVerdict(flow, byteCount: 0, complete: true)
    }
func handleOutboundDataComplete(for flow: NEFilterFlow) -> NEFilterDataVerdict {
        retainedDataVerdict(flow, byteCount: 0, complete: true)
    }
private func retainedDataVerdict(_ flow: NEFilterFlow, byteCount: Int, complete: Bool = false) -> NEFilterDataVerdict {
        lock.lock()
        let previousCallback = callbackSocket
        flowCallbackDepth += 1
        callbackSocket = flow as? NEFilterSocketFlow
        defer { flowCallbackDepth -= 1; callbackSocket = previousCallback; lock.unlock() }
        guard let socket = flow as? NEFilterSocketFlow else { return .drop() }
        func rejected() -> NEFilterDataVerdict {
            if let owner = retainedFlowOwners[socket.identifier], owner.flow === socket {
                retainedFlowOwners.removeValue(forKey: socket.identifier)
                contexts[owner.root]?.retained.didClose(socket.identifier)
            }
            return .drop()
        }
        guard let owner = retainedFlowOwners[socket.identifier], owner.flow === socket, let c = contexts[owner.root],
              c.epoch == owner.epoch, c.webKitSession == owner.webKitSession,
              socket.sourceAppAuditToken == owner.sourceApp, socket.sourceProcessAuditToken == owner.sourceProcess,
              c.graphAuthorityValid, c.ownerSession != nil, c.preparationSession != nil,
              ownerLeaseCurrent(c), var active = c.rules else { return rejected() }
        let remote = endpoint(socket.remoteFlowEndpoint, socket.socketProtocol)
        let local = endpoint(socket.localFlowEndpoint, socket.socketProtocol)
        let direction: ScopedRunRules.Direction = socket.direction == .outbound ? .outbound : .inbound
        // The trusted WebKit check was bound to this exact audit incarnation when
        // the flow was accepted. Backend/root liveness uses the existing identity
        // cache; no payload or per-byte signature inspection is performed.
        let verdict = active.decision(sourceApp: owner.sourceApp, sourceProcess: owner.sourceProcess,
            endpoint: remote, localEndpoint: local, direction: direction,
            live: c.cache.isCurrent, listener: c.cache.ownsListener, listenerGeneration: c.cache.listenerGeneration,
            proofAuthorized: { proofFlowAuthorized($0, entry: $1, in: c) },
            webKit: { $0 == owner.verifiedWebKit })
        switch verdict {
        case .entryListenerLost:
            c.rules = active
            block(c, all: false)
            return rejected()
        case .ownedDrop, .unownedAllow: return rejected()
        case .browserProxyAllow, .backendEntryAcceptAllow, .backendListenerAllow, .backendExactEndpointAllow:
            guard ownerLeaseCurrent(c) else { return rejected() }
            // A complete callback finishes only that direction. Otherwise pass
            // exactly the supplied chunk and request a further decision, never an
            // unbounded allow for the rest of this socket's lifetime.
            return complete ? .allow() : NEFilterDataVerdict(passBytes: byteCount, peekBytes: 1)
        }
    }
private func drop(_ c: FilterRunContext, scope: RetainedRouteFlows<NEFilterSocketFlow>.Scope) {
        for socket in c.retained.take(scope) {
            retainedFlowOwners.removeValue(forKey: socket.identifier)
            if flowCallbackDepth > 0 {
                // The current callback returns drop itself. Other original flows
                // lose authority now, then receive update() outside the callback.
                if socket !== callbackSocket { deferredFlowDrops[socket.identifier] = (socket, c.webKitSession) }
            } else { update(socket, using: .drop(), for: .any) }
        }
        if !deferredFlowDrops.isEmpty, !dropFlushScheduled {
            dropFlushScheduled = true
            flowVerdictQueue.async(execute: DispatchWorkItem { [weak self] in self?.flushDeferredFlowDrops() })
        }
    }
private func block(_ c: FilterRunContext, all: Bool) {
        c.rules?.block()
        revokeRouteProofs(c)
        drop(c, scope: all ? .all : .entry)
    }
var retainedAuthorityCount: Int { retainedFlowOwners.count }
private static var now: UInt64 { ProtectionLease.clockNow }
    private static let ownerLeaseMilliseconds: UInt32 = 750
private func ownerLeaseCurrent(_ c: FilterRunContext) -> Bool {
        guard c.ownerSession != nil else { return false } // Root-only pre-enrollment has no heartbeat yet.
        // Reuse the enrolled root's audit-incarnation/code cache. Observed loss
        // revokes prior flows now, rather than waiting for a watchdog callback.
        let rootIsCurrent = c.cache.isCurrent(c.root)
        // Identity inspection can outlast the heartbeat or reviewed graph lifetime.
        let observed = Self.now
        guard c.controlEpoch == currentControlEpoch, c.graphAuthorityValid, c.preparationSession != nil, rootIsCurrent,
              c.rules.map({ Date().timeIntervalSince1970 < $0.review.expiresAt }) == true,
              observed >= c.lastHeartbeat, observed - c.lastHeartbeat < UInt64(Self.ownerLeaseMilliseconds) * 1_000_000 else {
            c.graphAuthorityValid = false
            block(c, all: true)
            return false
        }
        return true
    }
private func context(_ request: ProtectionLeaseRequest, caller: PerConnectionControl) throws -> FilterRunContext {
        guard case .routed(let mode) = caller.role, let c = contexts.values.first(where: { $0.ownerSession == caller.sessionID }), c.preparationSession != nil, c.graphAuthorityValid, c.root.pid == caller.pid, c.mode == mode, request.mode == mode, request.runID == c.runID, request.epoch == c.epoch, request.providerGeneration == generation, UUID(uuidString: request.requestNonce) != nil, request.requestSequence > c.requestSequence, c.rules != nil else { throw FilterFailure.rejected("Stale/mismatched/revoked routed lease") }
        guard ownerLeaseCurrent(c) else { throw FilterFailure.rejected("Routed owner identity, graph or heartbeat no longer current") }
        c.requestSequence = request.requestSequence; c.lastHeartbeat = Self.now; return c
    }
private func snapshot(_ c: FilterRunContext, _ request: ProtectionLeaseRequest) throws -> Data {
        refreshEntryFence(c)
        // Listener/identity reads may outlast the lease while the lock holds the watchdog.
        guard ownerLeaseCurrent(c) else { throw FilterFailure.rejected("Routed owner identity, graph or heartbeat no longer current before reply") }
        return try JSONEncoder().encode(ProtectionLeaseSnapshot(schema: "P05_PROTECTION_LEASE_V2", runID: c.runID, epoch: c.epoch, mode: c.mode, requestNonce: request.requestNonce, requestSequence: request.requestSequence, providerGeneration: generation, rootAuditTokenSHA256: ProtectionLease.hash(c.root.token), routeSequence: c.rules?.sequence ?? 0, state: c.rules?.connected == true ? "connected" : "blocked", leaseMilliseconds: Self.ownerLeaseMilliseconds, kernelSourceAppMatches: c.counts["kernelSourceAppExactTokenMatches", default: 0], verifiedWebKitProcessCount: c.webKitTokens.count))
    }
func heartbeat(_ data: Data, caller: PerConnectionControl, reply: @escaping (Data?, String?) -> Void) {
        lock.lock(); defer { lock.unlock() }
        do { guard data.count <= 4096 else { throw FilterFailure.rejected("Heartbeat too large") }; let request = try JSONDecoder().decode(ProtectionLeaseRequest.self, from: data), c = try context(request, caller: caller); reply(try snapshot(c, request), nil) }
        catch { blockCaller(caller); reply(nil, String(describing: error)) }
    }
func status(run: String, epoch: String, caller: PerConnectionControl, reply: @escaping (Data?, String?) -> Void) {
        lock.lock(); defer { lock.unlock() }
        guard case .routed(let mode) = caller.role, let c = contexts.values.first(where: { $0.runID == run && $0.epoch == epoch && $0.root.pid == caller.pid && $0.mode == mode }) else { reply(nil, "No live caller-owned root context"); return }
        guard c.cache.isCurrent(c.root) else {
            c.graphAuthorityValid = false
            block(c, all: true)
            reply(nil, "No live caller-owned root context"); return
        }
        _ = ownerLeaseCurrent(c)
        refreshEntryFence(c)
        _ = ownerLeaseCurrent(c)
        do {
            let ownerClosed = c.ownerSession == nil, prepClosed = c.preparationSession == nil
            let state = closureState(c)
            let closure = RootControlClosureReceipt(schema: "P05_OBSERVED_CONTROL_CLOSURE_V1", runID: run, epoch: epoch, mode: c.mode, providerGeneration: generation, rootAuditTokenSHA256: ProtectionLease.hash(c.root.token), ownerControlClosed: ownerClosed, preparationControlClosed: prepClosed, state: state)
            let closureJSON = try JSONSerialization.jsonObject(with: JSONEncoder().encode(closure))
            reply(try JSONSerialization.data(withJSONObject: ["schema": "P05_FILTER_RUNTIME_STATUS_V3", "runID": run, "epoch": epoch, "providerGeneration": generation, "graphRevision": c.graphRevision, "state": c.rules?.connected == true ? "connected" : "blocked", "controlClosure": closureJSON, "ownFlowCounts": c.counts, "verifiedWebKitAuditTokens": c.webKitTokens.sorted(), "sourceAppResponsibilityAcceptance": "UNKNOWN_UNTIL_REAL_LS_CANARY", "productionRouteAdmission": false, "osIsolationAcceptance": "NOT_RUN"], options: [.sortedKeys]), nil)
        } catch { reply(nil, String(describing: error)) }
    }
private func blockCaller(_ caller: PerConnectionControl) { for c in contexts.values where c.ownerSession == caller.sessionID { block(c, all: false) } }
private func blockEveryBrowser() {
        lock.lock(); defer { lock.unlock() }
        // Only sleep/wake call this fence. Even a short sleep retires the graph;
        // an old channel cannot re-arm the same epoch before its heartbeat ages out.
        for c in contexts.values { c.graphAuthorityValid = false; block(c, all: true) }
    }
func handleNewFlow(_ flow: NEFilterFlow) -> NEFilterNewFlowVerdict {
        lock.lock()
        let previousCallback = callbackSocket
        flowCallbackDepth += 1
        callbackSocket = flow as? NEFilterSocketFlow
        defer { flowCallbackDepth -= 1; callbackSocket = previousCallback; lock.unlock() }
        // Use the full previously verified process audit incarnation before the
        // unrelated-app fast path. This never attributes an unknown WK process.
        let sourceApp = flow.sourceAppAuditToken
        let sourceProcess = flow.sourceProcessAuditToken
        let session = sourceApp.flatMap { contexts[$0]?.webKitSession }
        guard !webKitResponsibility.denies(sourceApp: sourceApp, sourceProcess: sourceProcess, session: session) else { return .drop() }
        let scope = backendDenies.scope(sourceApp: sourceApp, sourceProcess: sourceProcess, activeBackendOwners: backendOwners, roots: Set(contexts.keys))
        let key: Data
        switch scope {
        case .retiredOwnedDeny: return .drop() // No endpoint/payload read, including UNKNOWN backend.
        case .unrelatedAllow: return .allow() // No other-app endpoint/payload read.
        case .activeRoot(let root): key = root
        }
        guard let c = contexts[key] else { return .drop() }
        if flow.sourceAppAuditToken == c.root.token { c.counts["kernelSourceAppExactTokenMatches", default: 0] += 1 }
        // A denied first flow can still identify a routed WebKit process. Keep
        // that ownership across later callbacks even while the route is down.
        var verifiedWebKit: Data?
        if sourceApp == c.root.token, let child = sourceProcess, child != c.root.token,
           !backendDenies.contains(child), PublicIdentity.trustedWebKit(child) {
            guard webKitResponsibility.remember(child, root: c.root.token, session: c.webKitSession) else {
                c.graphAuthorityValid = false
                block(c, all: true)
                return .drop()
            }
            verifiedWebKit = child
        }
        #if YNX_PRIVACY_ACCEPTANCE
        if canaryFilterActive, var observation = canaries[key], c.preparationSession != nil, c.cache.isCurrent(c.root),
           let socket = flow as? NEFilterSocketFlow, socket.direction == .outbound,
           let remote = endpoint(socket.remoteFlowEndpoint, socket.socketProtocol),
           let app = socket.sourceAppAuditToken, let process = socket.sourceProcessAuditToken,
           observation.observedDrop(host: remote.host, port: remote.port, transport: remote.transport, flowID: socket.identifier,
               sourceApp: app, sourceProcess: process, trustedWebKit: PublicIdentity.trustedWebKit, now: Self.now) {
            canaries[key] = observation
            c.counts["syntheticActualCallbackDrop", default: 0] += 1
            return .drop()
        }
        #endif
        guard var active = c.rules, c.graphAuthorityValid, c.ownerSession != nil, c.preparationSession != nil, ownerLeaseCurrent(c), let socket = flow as? NEFilterSocketFlow else { c.counts["preEnrollOrRevokedDrop", default: 0] += 1; return .drop() }
        let localEndpoint = endpoint(socket.localFlowEndpoint, socket.socketProtocol)
        let remoteEndpoint = endpoint(socket.remoteFlowEndpoint, socket.socketProtocol)
        let direction: ScopedRunRules.Direction = socket.direction == .outbound ? .outbound : .inbound
        let verdict = active.decision(sourceApp: socket.sourceAppAuditToken, sourceProcess: sourceProcess, endpoint: remoteEndpoint, localEndpoint: localEndpoint, direction: direction, live: c.cache.isCurrent, listener: c.cache.ownsListener, listenerGeneration: c.cache.listenerGeneration, proofAuthorized: { proofFlowAuthorized($0, entry: $1, in: c) }, webKit: { token in
            guard token == verifiedWebKit else { return false }
            if c.webKitTokens.count < 16 { c.webKitTokens.insert(token.hex) }
            return true
        })
        c.counts[verdict.rawValue, default: 0] += 1
        switch verdict {
        case .entryListenerLost:
            c.rules = active // Heartbeat reads the same epoch and route sequence as blocked.
            block(c, all: false)
            return .drop()
        case .ownedDrop: return .drop()
        case .unownedAllow: return .drop() // A selected known app with missing process identity stays owned.
        case .browserProxyAllow, .backendEntryAcceptAllow, .backendListenerAllow, .backendExactEndpointAllow:
            guard ownerLeaseCurrent(c) else { return .drop() }
            let entryTraffic = active.isEntryFlow(verdict, local: localEndpoint, remote: remoteEndpoint, direction: direction)
            guard deferredFlowDrops[socket.identifier] == nil, retainedFlowOwners[socket.identifier] == nil,
                  c.retained.retain(socket, id: socket.identifier, entry: entryTraffic, process: sourceProcess) else { return .drop() }
            retainedFlowOwners[socket.identifier] = RetainedFlowOwner(flow: socket, root: key, epoch: c.epoch,
                webKitSession: c.webKitSession, sourceApp: sourceApp, sourceProcess: sourceProcess,
                verifiedWebKit: verifiedWebKit)
            // Retaining the object permits explicit revocation, but allow() does not
            // request later data callbacks. Recheck authority on each delivered chunk
            // even when the watchdog/control queue has not yet observed expiration.
            let verdict = NEFilterNewFlowVerdict.filterDataVerdict(withFilterInbound: true, peekInboundBytes: 1,
                                                           filterOutbound: true, peekOutboundBytes: 1)
            verdict.shouldReport = true
            return verdict
        }
    }
func handle(_ report: NEFilterReport) {
        guard report.event == .flowClosed, let socket = report.flow as? NEFilterSocketFlow else { return }
        lock.lock(); defer { lock.unlock() }
        if deferredFlowDrops[socket.identifier]?.flow === socket {
            deferredFlowDrops.removeValue(forKey: socket.identifier)
        }
        guard let owner = retainedFlowOwners[socket.identifier], owner.flow === socket else { return }
        retainedFlowOwners.removeValue(forKey: socket.identifier)
        contexts[owner.root]?.retained.didClose(socket.identifier)
    }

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
