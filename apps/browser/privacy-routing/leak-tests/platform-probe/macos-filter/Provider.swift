import Foundation
import Network
import NetworkExtension
import Darwin

// A publication is an observation of a live Nym listener, never an egress grant.
// A separate authenticated XPC channel ties the publication to the lifetime of its owner.
@objc protocol ScopedPairingRoutedControl: ScopedNormalCaptureRoutedControl {
    func updateNymTorListener(_ data: Data, withReply reply: @escaping (Data?, String?) -> Void)
    func lookupNymTorListener(_ data: Data, withReply reply: @escaping (Data?, String?) -> Void)
}
#if YNX_NETWORK_MEASUREMENT && !YNX_PRIVACY_ACCEPTANCE
@objc protocol ScopedMeasuredRoutedControl: ScopedPairingRoutedControl, ScopedNetworkProofControl {}
extension PerConnectionControl: ScopedMeasuredRoutedControl {
    func registerMeasurementProof(_ data: Data, withReply reply: @escaping (Data?, String?) -> Void) {
        guard let provider else { reply(nil, "Filter unavailable"); return }
        provider.measurementProof(data, parent:true, caller:self, reply:reply)
    }
    func authorizeMeasurementProof(_ data: Data, withReply reply: @escaping (Data?, String?) -> Void) {
        guard let provider else { reply(nil, "Filter unavailable"); return }
        provider.measurementProof(data, parent:false, caller:self, reply:reply)
    }
}
#endif
private struct PairingListener: Codable, Equatable {
    let runID, epoch, providerGeneration, rootAuditTokenSHA256, processAuditTokenSHA256, runtimeSHA256: String
    let graphRevision, socketGeneration: UInt64
    let pid, pidVersion: Int32
    let port: UInt16
}
private struct PublicationRequest: Decodable {
    let schema, operation, pairingID, sessionID, nonce: String
    let sequence: UInt64
    let listener: PairingListener
}
private struct LookupRequest: Decodable {
    let schema, pairingID, nonce, runID, epoch, providerGeneration, rootAuditTokenSHA256: String
}
private struct PairReader {
    let session: UUID
    let root: Data
    let channel: NSXPCConnection
}
private struct Publication {
    var reader: PairReader? = nil
    let id: String
    let callerSession: UUID
    let owner: Data
    let uid: uid_t
    let request: PublicationRequest
    let confirmed: UInt64
    let providerPin: String
    let ownerSequence: UInt64
    func live(_ now: UInt64) -> Bool { now >= confirmed && now - confirmed < 750_000_000 }
}

final class PerConnectionControl: NSObject, ScopedPairingRoutedControl {
    func updateNymTorListener(_ data: Data, withReply reply: @escaping (Data?, String?) -> Void) {
        guard let provider else { reply(nil, "Filter unavailable"); return }
        provider.observeUpstream(data, caller: self, lookup: false, reply: reply)
    }
    func lookupNymTorListener(_ data: Data, withReply reply: @escaping (Data?, String?) -> Void) {
        guard let provider else { reply(nil, "Filter unavailable"); return }
        provider.observeUpstream(data, caller: self, lookup: true, reply: reply)
    }
    weak var provider: DataProvider?
    let uid: uid_t, pid: Int32, role: FilterCaller
    let sessionID = UUID()
    let controlEpoch: UUID
    weak var normalProofConnection: NSXPCConnection?
    #if YNX_PRIVACY_ACCEPTANCE
    weak var canaryConnection: NSXPCConnection?
    #endif
    init(provider: DataProvider, uid: uid_t, pid: Int32, role: FilterCaller, controlEpoch: UUID) {
        self.provider = provider; self.uid = uid; self.pid = pid
        self.role = role; self.controlEpoch = controlEpoch
    }
    func enroll(_ data: Data, withReply reply: @escaping (Data?, String?) -> Void) { reply(nil, "Legacy file enrollment is not authority") }
    func routeState(_ data: Data, withReply reply: @escaping (Data?, String?) -> Void) { reply(nil, "Legacy ready/state file is not authority") }
    func status(_ run: String, epoch: String, withReply reply: @escaping (Data?, String?) -> Void) { provider?.status(run: run, epoch: epoch, caller: self, reply: reply) }
    func enrollRouted(_ data: Data, withReply reply: @escaping (Data?, String?) -> Void) { provider?.enroll(data, caller: self, reply: reply) }
    func heartbeat(_ data: Data, withReply reply: @escaping (Data?, String?) -> Void) { provider?.heartbeat(data, caller: self, reply: reply) }
    func changeRoute(_ data: Data, withReply reply: @escaping (Data?, String?) -> Void) { provider?.change(data, caller: self, reply: reply) }
    func preEnrollRootDeny(_ data: Data, withReply reply: @escaping (Data?, String?) -> Void) { provider?.preEnroll(data, caller: self, reply: reply) }
    func reviewBootstrapBackendGraph(_ data: Data, withReply reply: @escaping (Data?, String?) -> Void) { provider?.reviewGraph(data, caller: self, reply: reply) }
    func registerNormalProof(_ data: Data, withReply reply: @escaping (Data?, String?) -> Void) { provider?.normalProof(data, register: true, caller: self, reply: reply) }
    func authorizeNormalProof(_ data: Data, withReply reply: @escaping (Data?, String?) -> Void) { provider?.normalProof(data, register: false, caller: self, reply: reply) }
    func captureNormalArtifact(_ data: Data, withReply reply: @escaping (Data?, String?) -> Void) { provider?.normalCapture(data, operation: "capture", caller: self, reply: reply) }
    func currentNormalArtifact(_ data: Data, withReply reply: @escaping (Data?, String?) -> Void) { provider?.normalCapture(data, operation: "current", caller: self, reply: reply) }
    func retireNormalArtifact(_ data: Data, withReply reply: @escaping (Data?, String?) -> Void) { provider?.normalCapture(data, operation: "retire", caller: self, reply: reply) }
}

#if YNX_PRIVACY_ACCEPTANCE
#if YNX_SYNTHETIC_PROVIDER_SELF_FAULT
@objc protocol ScopedAllRoutedProofControl: ScopedSyntheticAcceptanceControl, ScopedNormalProofControl, ScopedNormalCaptureControl, ScopedSyntheticProviderFaultControl {}
#else
@objc protocol ScopedAllRoutedProofControl: ScopedSyntheticAcceptanceControl, ScopedNormalProofControl, ScopedNormalCaptureControl {}
#endif
extension PerConnectionControl: ScopedAllRoutedProofControl {
    #if YNX_SYNTHETIC_PROVIDER_SELF_FAULT
    func armSyntheticProviderSelfFault(_ data: Data, withReply reply: @escaping (Data?, String?) -> Void) { provider?.syntheticProviderSelfFault(data, operation: "arm", caller: self, reply: reply) }
    func commitSyntheticProviderSelfFault(_ data: Data, withReply reply: @escaping (Data?, String?) -> Void) { provider?.syntheticProviderSelfFault(data, operation: "commit", caller: self, reply: reply) }
    #endif
    func registerSyntheticProof(_ data: Data, withReply reply: @escaping (Data?, String?) -> Void) { provider?.syntheticProof(data, register: true, caller: self, reply: reply) }
    func authorizeSyntheticProof(_ data: Data, withReply reply: @escaping (Data?, String?) -> Void) { provider?.syntheticProof(data, register: false, caller: self, reply: reply) }
    func armSyntheticCanary(_ data: Data, withReply reply: @escaping (Data?, String?) -> Void) { provider?.syntheticCanary(data, arm: true, caller: self, reply: reply) }
    func syntheticCanaryStatus(_ data: Data, withReply reply: @escaping (Data?, String?) -> Void) { provider?.syntheticCanary(data, arm: false, caller: self, reply: reply) }
}
#endif

#if !YNX_PRIVACY_ACCEPTANCE
// The approval daemon can only observe. A reader is permanently single-purpose.
// Neither a successful observation nor a connection from uid 0 creates egress.
@objc private protocol ApprovalObservationRPC {
    func observeApprovalCapture(_ request: Data, withReply reply: @escaping (Data?) -> Void)
    func observeMeasurementRoot(_ request: Data, withReply reply: @escaping (Data?) -> Void)
    #if YNX_NETWORK_MEASUREMENT
    func observeNetworkMeasurementRoot(_ request: Data, withReply reply: @escaping (Data?) -> Void)
    func commitNetworkMeasurement(_ request: Data, withReply reply: @escaping (Data?) -> Void)
    func refreshNetworkMeasurement(_ request: Data, withReply reply: @escaping (Data?) -> Void)
    #endif
}
private struct ApprovalObservationQuestion: Codable {
    let schema: String
    let binding: NormalArtifactBinding
    let audit, providerGeneration, captureID, captureEpoch, runID, epoch: String
    let sequence: UInt64
    let challenge: String
    let previousGrant: String?
}
// FM1 has a different selector, wire type and scope. In particular the optional
// field must be absent, not null, on the first canonical question.
private struct MeasurementObservationQuestion: Codable {
    let schema: String
    let binding: NormalArtifactBinding
    let audit, providerGeneration, captureID, captureEpoch, runID, epoch: String
    let sequence: UInt64
    let challenge: String
    let previousGrant: String?
    let scopeSHA256: String

    static func parse(_ bytes: Data, network: Bool = false) -> Self? {
        guard let q = try? NormalCaptureWire.decode(Self.self, bytes),
              q.schema == (network ? "P05_MEASUREMENT_NETWORK_REVIEW_1" : "P05_MEASUREMENT_REVIEW_1"),
              q.sequence == 1, q.previousGrant == nil,
              q.scopeSHA256.utf8.count == 64, q.scopeSHA256.utf8.contains(where: { $0 != 48 }),
              q.scopeSHA256.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
              UUID(uuidString: q.runID)?.uuidString.lowercased() == q.runID,
              [q.providerGeneration, q.captureID, q.captureEpoch, q.epoch, q.challenge].allSatisfy({
                  UUID(uuidString: $0)?.uuidString == $0
              }) else { return nil }
        return q
    }
}
private struct MeasurementObservation {
    let first: MeasurementObservationQuestion
    let rootSession, preparation, capture: UUID
    let captureDeadline: UInt64
    let started: UInt64
    let wallStarted: Date

    // This deny-only stage is strictly one shot. Waiting for the provider lock
    // and inspecting the live identity both consume the confirmation interval.
    func current(_ now: UInt64, wall: Date) -> Bool {
        let elapsed = wall.timeIntervalSince(wallStarted)
        return now < captureDeadline && now >= started && now - started < 750_000_000 &&
            elapsed >= 0 && elapsed < 0.750
    }
    func canAnswer(_ now: UInt64, wall: Date) -> Bool {
        // The independent observer stops waiting after 320 ms. No late success.
        current(now, wall: wall) && now - started < 320_000_000 && wall.timeIntervalSince(wallStarted) < 0.320
    }
    func remaining(_ now: UInt64, wall: Date) -> Int? {
        guard current(now, wall: wall) else { return nil }
        let wallRemaining = UInt64((0.750 - wall.timeIntervalSince(wallStarted)) * 1_000_000_000)
        let interval = min(captureDeadline - now, 750_000_000 - (now - started), wallRemaining)
        return interval > 0 ? Int(interval) : nil
    }
}
private final class ApprovalWatch: NSObject, ApprovalObservationRPC {
    weak var provider: DataProvider?
    weak var channel: NSXPCConnection?
    private let lossLock = NSLock()
    private var lost = false
    var connected: Bool { lossLock.withLock { !lost && channel != nil } }
    func transportLost() { lossLock.withLock { lost = true } }
    let epoch: UUID
    // Mutations serialized by the provider lock, including loss of this XPC connection.
    var active = true
    var first: ApprovalObservationQuestion?
    var measurement: MeasurementObservation?
    var owner: Data?
    var sequence: UInt64 = 0
    var grantID: String?
    var freshUntil: UInt64 = 0
    var expires: UInt64 = 0
    var challenges = Set<String>()
    init(provider: DataProvider, epoch: UUID) { self.provider = provider; self.epoch = epoch }
    func observeApprovalCapture(_ request: Data, withReply reply: @escaping (Data?) -> Void) {
        reply(provider?.observeApprovalCapture(request, reader: self))
    }
    func observeMeasurementRoot(_ request: Data, withReply reply: @escaping (Data?) -> Void) {
        guard let provider else { reply(nil); return }
        provider.observeMeasurementRoot(request, reader: self, reply: reply)
    }
    #if YNX_NETWORK_MEASUREMENT
    var networkPins: NetworkMeasurementPins?
    var networkQuestion: String?
    var networkLease: ProviderNetworkLease?
    var networkGraph: NetworkMeasurementGraph?
    var directoryClosing: NymDirectoryClosing?
    var previousNym: NymStageChain?
    var nymChain: NymStageChain?
    var proof: ProviderMeasurementProof?
    var proofChannels = [UUID:NSXPCConnection]()
    var monitor: NWPathMonitor?
    var path: Network.NWPath?
    let pathReady = DispatchSemaphore(value: 0)
    func observeNetworkMeasurementRoot(_ request: Data, withReply reply: @escaping (Data?) -> Void) {
        guard let provider else { reply(nil); return }
        provider.observeMeasurementRoot(request, reader: self, network: true, reply: reply)
    }
    func commitNetworkMeasurement(_ request: Data, withReply reply: @escaping (Data?) -> Void) {
        guard let provider else { reply(nil); return }
        provider.updateMeasurementNetwork(request, reader: self, commit: true, reply: reply)
    }
    func refreshNetworkMeasurement(_ request: Data, withReply reply: @escaping (Data?) -> Void) {
        guard let provider else { reply(nil); return }
        provider.updateMeasurementNetwork(request, reader: self, commit: false, reply: reply)
    }
    #endif
}
#endif

@objc(DataProvider) final class DataProvider: NEFilterDataProvider, NSXPCListenerDelegate {
    private let lock = NSRecursiveLock()
    private let generation = UUID().uuidString
    // Exact routed app incarnation, not product bundle ID. Tor/Nym contexts never replace one
    // another; unowned Standard app flows return allow before endpoint/payload access.
    private var contexts: [Data: FilterRunContext] = [:]
    private var backendOwners: [Data: Data] = [:]
    private var backendDenies = KnownBackendDenyLedger()
    private var webKitResponsibility = KnownWebKitResponsibility()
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
    // Held only under lock. Verdict updates run on their own queue, outside the
    // NE callback stack. Permission/retained ownership is withdrawn immediately.
    private var callbackSocket: NEFilterSocketFlow?
    private var flowCallbackDepth = 0
    private var deferredFlowDrops: [UUID: (flow: NEFilterSocketFlow, session: UUID)] = [:]
    private var dropFlushScheduled = false
    private let flowVerdictQueue = DispatchQueue(label: "com.ynx.browser.filter-verdict-updates")
    private struct NormalProofGrant {
        let root: Data, child: ProcessPin
        var lease: RoutedNormalProofLeaseState
        var parentSequence: UInt64 = 1
    }
    private var publications: [String: Publication] = [:]
    private var usedPairings = Set<String>()
    private var normalProofGrants: [Data: NormalProofGrant] = [:]
    private var normalProofKnownTokens: Set<Data> = []
    private var normalProofConnections: [UUID: NSXPCConnection] = [:]
    private var normalProofFilterActive = false
    private var normalCaptureLedger = NormalCaptureLedger()
    private var normalCaptureSessions = NormalCaptureSessionFence()
    #if YNX_PRIVACY_ACCEPTANCE
    private var canaries: [Data: SyntheticCanaryObservation] = [:]
    private var canaryFilterActive = false
    private var canaryConnections: [UUID: NSXPCConnection] = [:]
    private struct ProofGrant { let root: Data, child: ProcessPin; var lease: SyntheticProofLeaseState; var parentSequence: UInt64 = 1 }
    private var proofGrants: [Data: ProofGrant] = [:]
    private var proofKnownTokens: Set<Data> = []
    #if YNX_SYNTHETIC_PROVIDER_SELF_FAULT
    private var providerFaultFence = SyntheticProviderFaultFence()
    #endif
    #endif
    private var listener: NSXPCListener?
    private var lifecycleGeneration = UUID()
    private var acceptsControlConnections = false
    private var controlEpoch = UUID()
    private var systemSleeping = false
    // Read under lock. A queued call and its root preparation must both belong
    // to the current filter activation and uninterrupted power interval.
    private var currentControlEpoch: UUID? {
        acceptsControlConnections && !systemSleeping ? controlEpoch : nil
    }
    private func canEnroll(callerEpoch: UUID, preparationEpoch: UUID) -> Bool {
        callerEpoch == currentControlEpoch && preparationEpoch == callerEpoch
    }
    private var watchdog: DispatchSourceTimer?
    private static var now: UInt64 { ProtectionLease.clockNow }
    private static let ownerLeaseMilliseconds: UInt32 = 750
    // Under the Provider lock. A delayed watchdog cannot let a stale owner
    // refresh itself or leave previously retained flows active. Failures remain
    // sticky for this incarnation; only the existing fresh-epoch path can enroll.
    private func ownerLeaseCurrent(_ c: FilterRunContext) -> Bool {
        guard c.ownerSession != nil else { return false } // Root-only pre-enrollment has no heartbeat yet.
        #if YNX_NETWORK_MEASUREMENT && !YNX_PRIVACY_ACCEPTANCE
        if measurementRoots.contains(c.root.token) {
            guard let reader = measurementWatches[c.root.token], networkCurrent(reader) else {
                revokeNetwork(c.root.token)
                return false
            }
            // networkCurrent checks the root incarnation, graph or deny-only
            // closing state and all deadlines after identity reads. Do not add
            // another blocking identity read after its final path/time check.
            return true
        }
        #endif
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
    override func startFilter(completionHandler: @escaping (Error?) -> Void) {
        lock.lock()
        lifecycleGeneration = UUID()
        let startingGeneration = lifecycleGeneration
        controlEpoch = UUID()
        acceptsControlConnections = false
        lock.unlock()
        guard FilterBuild.configured else { completionHandler(FilterFailure.rejected("Signing team unconfigured")); return }
        let rules = [("127.0.0.1", 8), ("::1", 128)].map { host, prefix in NEFilterRule(networkRule: NENetworkRule(remoteNetworkEndpoint: Network.NWEndpoint.hostPort(host: .init(host), port: .any), remotePrefix: prefix, localNetworkEndpoint: nil, localPrefix: 0, protocol: .any, direction: .any), action: .filterData) }
        apply(NEFilterSettings(rules: rules, defaultAction: .filterData)) { [weak self] error in
            guard let self else { completionHandler(error ?? FilterFailure.rejected("Provider ended before filter settings completed")); return }
            self.lock.lock()
            guard self.lifecycleGeneration == startingGeneration else {
                self.lock.unlock()
                completionHandler(FilterFailure.rejected("Filter start retired before settings completed"))
                return
            }
            guard error == nil else { self.lock.unlock(); completionHandler(error); return }
            self.normalProofFilterActive = true
            #if YNX_PRIVACY_ACCEPTANCE
            self.canaries.removeAll(); self.canaryFilterActive = true
            #endif
            let service = NSXPCListener(machServiceName: FilterBuild.service); service.delegate = self
            self.listener = service
            self.acceptsControlConnections = true
            service.resume()
            let timer = DispatchSource.makeTimerSource(queue: .global(qos: .userInitiated)); timer.schedule(deadline: .now() + .milliseconds(100), repeating: .milliseconds(100)); timer.setEventHandler { [weak self] in self?.checkLiveness() }; self.watchdog = timer; timer.resume()
            self.lock.unlock()
            completionHandler(nil)
        }
    }
    // Retire authority synchronously, but never call update(_:using:for:) from
    // a lifecycle callback. The serial verdict queue already owns any older
    // pending updates. Enqueue completion behind them while holding the lock,
    // retaining the provider for the weakly captured flush even during stop.
    private func retireLifecycleFlows(completion: (() -> Void)?, _ retire: () -> Void) {
        lock.lock()
        flowCallbackDepth += 1
        retire()
        flowCallbackDepth -= 1
        let pending = !deferredFlowDrops.isEmpty
        if pending {
            flowVerdictQueue.async(execute: DispatchWorkItem { [self] in
                withExtendedLifetime(self) { completion?() }
            })
        }
        lock.unlock()
        if !pending { completion?() }
    }
    override func stopFilter(with reason: NEProviderStopReason, completionHandler: @escaping () -> Void) {
        retireLifecycleFlows(completion: completionHandler) {
            // Fence pending apply completions and new XPC admission before revocation.
            lifecycleGeneration = UUID()
            acceptsControlConnections = false
            normalCaptureLedger.closeAll(); normalCaptureSessions.closeAll()
            invalidateNormalProofs(disable: true)
            #if YNX_PRIVACY_ACCEPTANCE
            invalidateCanaryObservation()
            #endif
            for c in contexts.values { c.graphAuthorityValid = false; block(c, all: true) }
            watchdog?.cancel(); watchdog = nil
            listener?.invalidate(); listener = nil
        }
    }
    override func sleep(completionHandler: @escaping () -> Void) {
        retirePowerInterval(sleeping: true, completion: completionHandler)
    }
    override func wake() {
        retirePowerInterval(sleeping: false)
    }
    private func retirePowerInterval(sleeping: Bool, completion: (() -> Void)? = nil) {
        retireLifecycleFlows(completion: completion) {
            systemSleeping = sleeping
            controlEpoch = UUID()
            normalCaptureLedger.closeAll()
            normalCaptureSessions.closeAll()
            invalidateNormalProofs()
            #if YNX_PRIVACY_ACCEPTANCE
            invalidateCanaryObservation() // No automatic restoration of a pre-sleep qualification.
            #endif
            blockEveryBrowser()
        }
    }
    #if !YNX_PRIVACY_ACCEPTANCE
    // Claim a live observation only once. Never evict an in-use row to admit another.
    private var claimedObservations = Set<String>()
    // All guarded by lock. A measurement can only REMOVE authority. Keep its
    // tombstone after loss, timeout, sleep and closure, including a failed reply.
    // The root quota bounds these sets. No disk state or signed lease is created.
    private var measurementRoots = Set<Data>()
    private var measurementScopes = Set<String>()
    private var measurementChallenges = Set<String>()
    private var measurementWatches: [Data: ApprovalWatch] = [:]
    #if YNX_NETWORK_MEASUREMENT
    private var usedNetworkScopeIDs = Set<String>()
    private var usedNetworkGrantIDs = Set<String>()
    // A positive terminal status, then an independently observed closure,
    // then one fresh root-only preparation. None of these can grant a socket.
    private var nymExitClaims = [Data:NymStageChain]()
    private var nymPending = [Data:NymStageChain]()
    #endif
    private var productionOwners = Set<Data>()
    private func noteProduction(_ token: Data) {
        // A full history closes FM1, never ordinary production admission.
        if productionOwners.count < 4096 { productionOwners.insert(token) }
    }
    private func endMeasurement(_ reader: ApprovalWatch, controlClosed: Bool = false) {
        reader.active = false
        defer { reader.owner = nil; reader.measurement = nil }
        guard let owner = reader.owner, measurementWatches[owner] === reader else { return }
        measurementWatches.removeValue(forKey: owner)
        #if YNX_NETWORK_MEASUREMENT
        if !controlClosed { nymExitClaims.removeValue(forKey: owner) }
        reader.proof = nil
        let channels = reader.proofChannels
        reader.proofChannels.removeAll()
        for channel in channels.values { channel.invalidate() }
        reader.monitor?.cancel(); reader.monitor = nil
        reader.networkLease?.close()
        #endif
        if let c = contexts[owner], c.webKitSession == reader.measurement?.rootSession {
            c.graphAuthorityValid = false
            block(c, all: true)
            #if YNX_NETWORK_MEASUREMENT
            // Merely disconnecting the Browser leaves bootstrap endpoints in
            // ScopedRunRules. Delete the measured graph and its owner index;
            // KnownBackendDenyLedger still fences every observed child.
            if reader.networkQuestion != nil {
                c.rules = nil
                reader.networkGraph = nil
                reader.directoryClosing = nil
                rebuildBackendIndex()
            }
            #endif
        }
        // Tell the observer before it can use a stale response after loss of
        // the root, capture or provider. Never invalidate another reader.
        if reader.connected { reader.channel?.invalidate() }
    }
    private func measurementCurrent(_ reader: ApprovalWatch) -> Bool {
        #if YNX_NETWORK_MEASUREMENT
        if reader.networkLease != nil { return networkCurrent(reader) }
        #endif
        guard reader.active, reader.connected, let record = reader.measurement, let owner = reader.owner,
              measurementWatches[owner] === reader, measurementRoots.contains(owner),
              normalProofFilterActive, currentControlEpoch == reader.epoch,
              record.current(Self.now, wall: Date()) else { return false }
        let q = record.first
        guard let row = normalCaptureLedger.rows[q.captureID], row.owner == owner,
              row.session == record.capture, normalCaptureSessions.contains(row.session),
              row.deadline == record.captureDeadline, row.sequence >= 2,
              row.request.binding == q.binding, row.request.captureEpoch == q.captureEpoch,
              let c = contexts[owner], c.webKitSession == record.rootSession,
              c.controlEpoch == reader.epoch, c.preparationSession == record.preparation,
              normalCaptureSessions.contains(record.preparation), c.root.token == owner,
              c.root.sha256 == q.binding.browserSHA256, c.mode == q.binding.mode,
              c.runID == q.runID, c.epoch == q.epoch, generation == q.providerGeneration,
              c.rules == nil, c.ownerSession == nil, !c.graphAuthorityValid, c.graphRevision == 0,
              c.retained.isEmpty, !retainedFlowOwners.values.contains(where: { $0.root == owner }),
              !deferredFlowDrops.values.contains(where: { $0.session == record.rootSession }),
              backendOwners[owner] == nil, c.cache.isCurrent(c.root) else { return false }
        return reader.connected && record.current(Self.now, wall: Date())
    }
    private func expireMeasurements(lostSession: UUID? = nil, all: Bool = false) {
        #if YNX_NETWORK_MEASUREMENT
        if all { nymExitClaims.removeAll(); nymPending.removeAll() }
        #endif
        for reader in measurementWatches.values {
            var captureRequired = true
            #if YNX_NETWORK_MEASUREMENT
            captureRequired = reader.networkLease?.captureRetired != true
            #endif
            if all || !reader.active || (lostSession != nil &&
                (reader.measurement?.preparation == lostSession ||
                 (captureRequired && reader.measurement?.capture == lostSession))) ||
                !measurementCurrent(reader) {
                endMeasurement(reader, controlClosed: lostSession != nil && lostSession == reader.measurement?.preparation)
            }
        }
    }
    private func scheduleMeasurementEnd(_ reader: ApprovalWatch) -> Bool {
        // The capture may have much less time left than the service does.
        // Do not wait for the periodic watchdog to notify the observer.
        guard let ns = reader.measurement?.remaining(Self.now, wall: Date()) else { return false }
        DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + .nanoseconds(ns)) { [weak self, weak reader] in
            guard let self, let reader else { return }
            self.lock.lock(); defer { self.lock.unlock() }
            #if YNX_NETWORK_MEASUREMENT
            if reader.networkLease != nil { return } // Independent network deadline now applies.
            #endif
            if reader.measurement != nil { self.endMeasurement(reader) }
        }
        return true
    }
    // A current capture checks the installed copy. Also compare the actual
    // running Provider's CodeDirectory to that copy. No file I/O under lock.
    private static func measurementCodeCurrent(_ q: MeasurementObservationQuestion, owner: Data) -> Bool {
        do {
            guard let executable = Bundle.main.executableURL else { return false }
            let requirement = FilterBuild.requirement(identifier: FilterBuild.providerIdentifier)
            let own = try PublicIdentity.inspectCode(token: PublicIdentity.ownToken(), requirement: requirement)
            let code = withUnsafePointer(to: own.codeDirectoryHash) { String(cString: UnsafeRawPointer($0).assumingMemoryBound(to: CChar.self)) }
            let path = withUnsafePointer(to: own.path) { String(cString: UnsafeRawPointer($0).assumingMemoryBound(to: CChar.self)) }
            let live = try PublicIdentity.inspectCode(token: owner, requirement: FilterCaller.routed(q.binding.mode).requirement)
            let browser = withUnsafePointer(to: live.codeDirectoryHash) { String(cString: UnsafeRawPointer($0).assumingMemoryBound(to: CChar.self)) }
            guard browser == q.binding.browserCodeHash, own.pid == getpid(), path == executable.path,
                  try NormalCaptureArtifactReader.digest(executable) == q.binding.providerSHA256,
                  try NormalCaptureArtifactReader.codeHash(Bundle.main.bundleURL) == code else { return false }
            try NormalCaptureArtifactReader.seal(Bundle.main.bundleURL, requirement: requirement)
            return true
        } catch { return false }
    }
    fileprivate func observeMeasurementRoot(_ bytes: Data, reader: ApprovalWatch, network: Bool = false, reply: (Data?) -> Void) {
        let started = Self.now, wall = Date()
        #if YNX_NETWORK_MEASUREMENT
        let pathDeadline = DispatchTime.now() + .milliseconds(300)
        #endif
        lock.lock(); defer { lock.unlock() }
        var confirmed = false
        defer { if !confirmed { endMeasurement(reader); reply(nil) } }
        guard reader.active, reader.connected, reader.first == nil, reader.measurement == nil, reader.sequence == 0,
              normalProofFilterActive, currentControlEpoch == reader.epoch,
              let q = MeasurementObservationQuestion.parse(bytes, network: network), q.providerGeneration == generation,
              !measurementScopes.contains(q.scopeSHA256), !measurementChallenges.contains(q.challenge),
              !claimedObservations.contains(q.captureID), let row = normalCaptureLedger.rows[q.captureID],
              row.request.binding == q.binding, row.request.captureEpoch == q.captureEpoch,
              row.sequence >= 2, row.owner.count == 32, ProtectionLease.hash(row.owner) == q.audit,
              normalCaptureSessions.contains(row.session), row.deadline > started,
              productionOwners.count < 4096, !productionOwners.contains(row.owner),
              let c = contexts[row.owner], measurementWatches[row.owner] == nil,
              c.mode == q.binding.mode, c.runID == q.runID, c.epoch == q.epoch,
              c.controlEpoch == reader.epoch, let preparation = c.preparationSession,
              c.root.token == row.owner, c.root.sha256 == q.binding.browserSHA256,
              c.ownerSession == nil, c.rules == nil, !c.graphAuthorityValid, c.graphRevision == 0
        else { return }

        #if YNX_NETWORK_MEASUREMENT
        if measurementRoots.contains(row.owner) {
            guard network, q.binding.mode == .nym, let previous = nymPending.removeValue(forKey: row.owner),
                  previous.allowsPreparation(run: q.runID, epoch: q.epoch, audit: q.audit,
                    generation: generation, now: Self.now, wall: Date().timeIntervalSince1970)
            else { return }
            reader.previousNym = previous
        }
        if network {
            guard reader.networkPins?.valid == true, [.tor, .nym].contains(q.binding.mode),
                  q.binding.team == FilterBuild.team else { return }
            reader.networkQuestion = ProtectionLease.hash(bytes)
            beginNetworkPathObservation(reader)
        }
        #else
        guard !network, !measurementRoots.contains(row.owner) else { return }
        #endif

        // Serialize the exclusion with enrollment, before any acknowledgement.
        // Never reuse this process for a regular route, even if delivery fails.
        measurementRoots.insert(row.owner)
        measurementScopes.insert(q.scopeSHA256)
        measurementChallenges.insert(q.challenge)
        claimedObservations.insert(q.captureID)
        reader.owner = row.owner
        reader.measurement = MeasurementObservation(first: q, rootSession: c.webKitSession,
            preparation: preparation, capture: row.session, captureDeadline: row.deadline,
            started: started, wallStarted: wall)
        measurementWatches[row.owner] = reader
        guard reader.measurement?.canAnswer(Self.now, wall: Date()) == true else { return }
        lock.unlock()
        let codeCurrent = Self.measurementCodeCurrent(q, owner: row.owner)
        let answer = Data(ProtectionLease.hash(bytes).utf8)
        #if YNX_NETWORK_MEASUREMENT
        // Do not let the daemon consume a one-shot scope before the initial
        // path is known. Never wait for a callback while holding the flow lock.
        let pathReady = !network || (codeCurrent && reader.pathReady.wait(timeout: pathDeadline) == .success)
        #endif
        lock.lock()
        #if YNX_NETWORK_MEASUREMENT
        if network {
            guard pathReady, reader.path?.status == .satisfied, reader.monitor?.currentPath == reader.path else { return }
        }
        #endif
        guard codeCurrent, measurementCurrent(reader), scheduleMeasurementEnd(reader),
              reader.connected, reader.measurement?.canAnswer(Self.now, wall: Date()) == true else { return }
        confirmed = true
        reply(answer)
    }
    fileprivate func observeApprovalCapture(_ bytes: Data, reader: ApprovalWatch) -> Data? {
        lock.lock(); defer { lock.unlock() }
        guard reader.measurement == nil else { endMeasurement(reader); return nil }
        guard reader.active else { return nil }
        reader.active = false
        let now = Self.now
        guard normalProofFilterActive, currentControlEpoch == reader.epoch,
              let q = try? NormalCaptureWire.decode(ApprovalObservationQuestion.self, bytes),
              q.schema == "P05_ROUTE_REVIEW_1", q.providerGeneration == generation,
              reader.sequence < 1024, q.sequence == reader.sequence + 1,
              UUID(uuidString: q.challenge)?.uuidString == q.challenge,
              reader.challenges.insert(q.challenge).inserted else { return nil }
        if let first = reader.first {
            // The client retires its five-second capture before Root enrollment.
            // Follow that exact owner and generation, never a new row or process.
            guard now < reader.expires, now < reader.freshUntil,
                  let grant = q.previousGrant, UUID(uuidString: grant)?.uuidString == grant,
                  reader.grantID == nil || reader.grantID == grant,
                  first.binding == q.binding, first.captureID == q.captureID, first.captureEpoch == q.captureEpoch,
                  first.runID == q.runID, first.epoch == q.epoch, first.audit == q.audit else { return nil }
            reader.grantID = grant
        } else {
            claimedObservations = claimedObservations.filter { normalCaptureLedger.rows[$0] != nil }
            guard q.previousGrant == nil, q.sequence == 1, let row = normalCaptureLedger.rows[q.captureID],
                  normalCaptureSessions.contains(row.session), row.deadline > now, row.sequence >= 2,
                  row.request.binding == q.binding, row.request.captureEpoch == q.captureEpoch,
                  ProtectionLease.hash(row.owner) == q.audit,
                  claimedObservations.insert(q.captureID).inserted else { return nil }
            reader.first = q
            reader.owner = row.owner
            reader.expires = now + 300_000_000_000
        }
        guard let owner = reader.owner, !measurementRoots.contains(owner),
              (try? PublicIdentity.inspectCode(token: owner, requirement: FilterCaller.routed(q.binding.mode).requirement)) != nil,
              Self.now < reader.expires, reader.sequence == 0 || Self.now < reader.freshUntil else { return nil }
        noteProduction(owner)
        reader.sequence = q.sequence
        reader.freshUntil = now + 1_500_000_000
        reader.active = true
        return Data(ProtectionLease.hash(bytes).utf8)
    }
    #endif
    func listener(_ listener: NSXPCListener, shouldAcceptNewConnection connection: NSXPCConnection) -> Bool {
        lock.lock(); defer { lock.unlock() }
        guard let admittedEpoch = currentControlEpoch, listener === self.listener else { return false }
        #if !YNX_PRIVACY_ACCEPTANCE
        if connection.effectiveUserIdentifier == 0 {
            let requirement = FilterBuild.requirement(identifier: "com.ynxweb4.browser.routeapproval")
                + " and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"
            guard FilterBuild.configured, normalProofFilterActive,
                  requirement.withCString({ YNXMatchesCodeForPID(connection.processIdentifier, $0) }) == 0 else { return false }
            let reader = ApprovalWatch(provider: self, epoch: admittedEpoch)
            var boundRequirement = requirement
            #if YNX_NETWORK_MEASUREMENT
            if let pins = NetworkMeasurementPins.installed(), pins.valid {
                let exact = requirement + " and cdhash H\"" + pins.service + "\""
                if exact.withCString({ YNXMatchesCodeForPID(connection.processIdentifier, $0) }) == 0 {
                    boundRequirement = exact
                    reader.networkPins = pins
                }
            }
            #endif
            connection.setCodeSigningRequirement(boundRequirement)
            reader.channel = connection
            connection.exportedInterface = NSXPCInterface(with: ApprovalObservationRPC.self)
            connection.exportedObject = reader
            let lost: @Sendable () -> Void = { [weak self, weak reader] in
                guard let self, let reader else { return }
                reader.transportLost()
                self.lock.lock(); defer { self.lock.unlock() }
                self.endMeasurement(reader, controlClosed: true)
            }
            connection.interruptionHandler = lost
            connection.invalidationHandler = lost
            connection.resume()
            return true
        }
        #endif
        guard FilterBuild.configured, connection.effectiveUserIdentifier != 0, let role = FilterCaller.verifiedRole(pid: connection.processIdentifier) else { return false }
        // Public per-message XPC code requirement. PID only selects the role to bind; it is not
        // authorization and no private auditToken/KVC is used.
        connection.setCodeSigningRequirement(role.requirement)
        #if YNX_PRIVACY_ACCEPTANCE
        connection.exportedInterface = NSXPCInterface(with: ScopedAllRoutedProofControl.self)
        #elseif YNX_NETWORK_MEASUREMENT
        connection.exportedInterface = NSXPCInterface(with: ScopedMeasuredRoutedControl.self)
        #else
        connection.exportedInterface = NSXPCInterface(with: ScopedPairingRoutedControl.self)
        #endif
        let control = PerConnectionControl(provider: self, uid: connection.effectiveUserIdentifier, pid: connection.processIdentifier, role: role, controlEpoch: admittedEpoch)
        normalCaptureSessions.open(control.sessionID)
        connection.exportedObject = control
        control.normalProofConnection = connection
        #if YNX_PRIVACY_ACCEPTANCE
        control.canaryConnection = connection
        #endif
        connection.invalidationHandler = { [weak self] in self?.connectionLost(control.sessionID) }; connection.interruptionHandler = { [weak self] in self?.connectionLost(control.sessionID) }
        connection.resume(); return true
    }
    func preEnroll(_ data: Data, caller: PerConnectionControl, reply: @escaping (Data?, String?) -> Void) {
        lock.lock(); defer { lock.unlock() }
        do {
            guard caller.controlEpoch == currentControlEpoch else { throw FilterFailure.rejected("Root preparation control retired") }
            guard data.count <= 16384 else { throw FilterFailure.rejected("Root request too large") }
            let request = try JSONDecoder().decode(RootPreparationRequest.self, from: data), root = try request.materialize(caller: caller)
            guard request.providerGeneration == nil else { throw FilterFailure.rejected("Initial preparation may not reuse an old provider generation") }
            guard !backendDenies.contains(root.token), !webKitResponsibility.contains(root.token) else {
                throw FilterFailure.rejected("A known backend or WebKit incarnation cannot become a routed root")
            }
            #if YNX_NETWORK_MEASUREMENT && !YNX_PRIVACY_ACCEPTANCE
            if measurementRoots.contains(root.token) {
                guard request.mode == .nym, let old = contexts[root.token], old.mode == .nym, old.root == root,
                      old.controlEpoch == currentControlEpoch, closureState(old) == .closedDenyOnly,
                      measurementWatches[root.token] == nil, nymPending[root.token] == nil,
                      let previous = nymExitClaims[root.token],
                      previous.runID == old.runID, previous.epoch == old.epoch,
                      previous.allowsPreparation(run: request.runID, epoch: request.epoch,
                        audit: ProtectionLease.hash(root.token), generation: generation,
                        now: Self.now, wall: Date().timeIntervalSince1970)
                else { throw NetworkMeasurementError.rejected }
                // Consume even on a later preparation failure. The permanent
                // measurement tombstone still bars ordinary route enrollment.
                nymPending[root.token] = nymExitClaims.removeValue(forKey: root.token)
            }
            #elseif !YNX_PRIVACY_ACCEPTANCE
            guard !measurementRoots.contains(root.token) else { throw FilterFailure.rejected("Measurement root remains deny-only") }
            #endif
            if let old = contexts[root.token] {
                guard closureState(old) == .closedDenyOnly else { throw FilterFailure.rejected("Prior controls and pending flow drops must retire before a new epoch") }
                block(old, all: true)
                #if YNX_PRIVACY_ACCEPTANCE
                canaries.removeValue(forKey: root.token) // Old epoch evidence never transfers to a successor.
                #endif
            }
            guard contexts[root.token] != nil || contexts.count < 64 else { throw FilterFailure.rejected("Root scope quota reached; no implicit unprotect") }
            let context = try FilterRunContext(root: root, request: request, controlEpoch: caller.controlEpoch)
            context.preparationSession = caller.sessionID; contexts[root.token] = context; rebuildBackendIndex()
            reply(try JSONEncoder().encode(RootDenyReceipt(schema: "P05_ROOT_DENY_ACK_V1", runID: request.runID, epoch: request.epoch, mode: request.mode, requestNonce: request.requestNonce, requestSequence: request.requestSequence, providerGeneration: generation, rootAuditTokenSHA256: ProtectionLease.hash(root.token))), nil)
        } catch { reply(nil, String(describing: error)) }
    }
    func enroll(_ data: Data, caller: PerConnectionControl, reply: @escaping (Data?, String?) -> Void) {
        lock.lock(); defer { lock.unlock() }
        #if YNX_NETWORK_MEASUREMENT && !YNX_PRIVACY_ACCEPTANCE
        var measuring: ApprovalWatch?
        var pendingGraph: NetworkMeasurementGraph?
        #endif
        do {
            guard caller.controlEpoch == currentControlEpoch else { throw FilterFailure.rejected("Root enrollment control retired") }
            guard data.count <= 131072, case .routed(let mode) = caller.role else { throw FilterFailure.rejected("Routed self enrollment required") }
            guard let envelope = try JSONSerialization.jsonObject(with: data) as? [String:Any],
                  let fields = envelope["backendReview"] as? [String:Any],
                  try RoutedReviewFields.validate(fields, mode: mode) == nil else {
                throw FilterFailure.rejected("Separate two-route authorization required")
            }
            let message = try JSONDecoder().decode(RoutedEnrollment.self, from: data), review = try message.materialize(callerMode: mode, callerPID: caller.pid, callerUID: caller.uid, requirement: caller.role.requirement)
            guard let c = contexts[review.browser.token], c.root == review.browser, c.mode == mode, c.runID == review.runID, c.epoch == review.epoch, c.preparationSession != nil, c.ownerSession == nil else { throw FilterFailure.rejected("A matching prior root-only deny fence is mandatory") }
            guard canEnroll(callerEpoch: caller.controlEpoch, preparationEpoch: c.controlEpoch) else { throw FilterFailure.rejected("Root preparation retired before enrollment") }
            #if YNX_NETWORK_MEASUREMENT && !YNX_PRIVACY_ACCEPTANCE
            if measurementRoots.contains(c.root.token) {
                guard let reader = measurementWatches[c.root.token], reader.networkGraph == nil,
                      let lease = reader.networkLease, lease.captureRetired, networkCurrent(reader) else {
                    throw NetworkMeasurementError.rejected
                }
                measuring = reader
                let graph = try NetworkMeasurementGraph(review, scope: lease.scope)
                try graph.verifyInstalled(team: FilterBuild.team)
                pendingGraph = graph
            }
            #elseif !YNX_PRIVACY_ACCEPTANCE
            guard !measurementRoots.contains(c.root.token) else { throw FilterFailure.rejected("Measurement cannot enroll a route") }
            #endif
            for backend in review.backends {
                let token = backend.process.token
                // A process must have a single role across both routes. A WebKit
                // process cannot inherit a reviewed backend's UDP destinations,
                // including before the first flow recorded its responsibility.
                guard contexts[token] == nil, backendOwners[token] == nil,
                      !webKitResponsibility.contains(token), !PublicIdentity.trustedWebKit(token) else {
                    throw FilterFailure.rejected("Backend process conflicts with an existing route or WebKit role")
                }
            }
            let cache = try VerifiedPinCache(pins: [review.browser] + review.backends.map { $0.process })
            _ = try BootstrapGraphPolicy.validate(current: review, proposed: message.backendReview, connected: false, live: cache.isCurrent, listener: cache.ownsListener)
            // Quota/reuse is checked atomically before replacing current policy. Previously known
            // tokens can never become an unrelated allow or be recycled into a new epoch.
            try backendDenies.rememberNew(review.backends.map { $0.process.token })
            #if YNX_NETWORK_MEASUREMENT && !YNX_PRIVACY_ACCEPTANCE
            if let measuring {
                guard networkCurrent(measuring), var pendingGraph else { throw NetworkMeasurementError.rejected }
                try pendingGraph.armDirectoryExit(live: cache.isCurrent)
                guard networkCurrent(measuring) else { throw NetworkMeasurementError.rejected }
                measuring.networkGraph = pendingGraph
            } else { noteProduction(c.root.token) }
            #elseif !YNX_PRIVACY_ACCEPTANCE
            noteProduction(c.root.token)
            #endif
            block(c, all: true)
            c.cache = cache; c.rules = ScopedRunRules(review: review, mode: mode); c.ownerSession = caller.sessionID; c.requestSequence = message.lease.requestSequence; c.lastHeartbeat = Self.now; c.graphRevision = 1; c.graphAuthorityValid = true; rebuildBackendIndex()
            reply(try snapshot(c, message.lease), nil) // Always blocked; never WebKit admission.
        } catch {
            #if YNX_NETWORK_MEASUREMENT && !YNX_PRIVACY_ACCEPTANCE
            if let measuring { endMeasurement(measuring) }
            #endif
            reply(nil, String(describing: error))
        }
    }
    private func context(_ request: ProtectionLeaseRequest, caller: PerConnectionControl, heartbeat: Bool = false) throws -> FilterRunContext {
        guard case .routed(let mode) = caller.role, let c = contexts.values.first(where: { $0.ownerSession == caller.sessionID }), c.preparationSession != nil, c.root.pid == caller.pid, c.mode == mode, request.mode == mode, request.runID == c.runID, request.epoch == c.epoch, request.providerGeneration == generation, UUID(uuidString: request.requestNonce) != nil, request.requestSequence > c.requestSequence else { throw FilterFailure.rejected("Stale/mismatched/revoked routed lease") }
        if !c.graphAuthorityValid || c.rules == nil {
            #if YNX_NETWORK_MEASUREMENT && !YNX_PRIVACY_ACCEPTANCE
            guard heartbeat, mode == .nym, measurementWatches[c.root.token]?.directoryClosing != nil
            else { throw NetworkMeasurementError.rejected }
            #else
            throw FilterFailure.rejected("Revoked routed lease")
            #endif
        }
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
        do { guard data.count <= 4096 else { throw FilterFailure.rejected("Heartbeat too large") }; let request = try JSONDecoder().decode(ProtectionLeaseRequest.self, from: data), c = try context(request, caller: caller, heartbeat: true); reply(try snapshot(c, request), nil) }
        catch { blockCaller(caller); reply(nil, String(describing: error)) }
    }
    func change(_ data: Data, caller: PerConnectionControl, reply: @escaping (Data?, String?) -> Void) {
        lock.lock(); defer { lock.unlock() }
        do {
            guard data.count <= 4096 else { throw FilterFailure.rejected("Route request too large") }; let change = try JSONDecoder().decode(ProtectionRouteRequest.self, from: data), c = try context(change.lease, caller: caller)
            guard var active = c.rules else { throw FilterFailure.rejected("No backend review") }
            switch change.state {
            case "connected":
                do {
                    #if YNX_NETWORK_MEASUREMENT && !YNX_PRIVACY_ACCEPTANCE
                    if measurementRoots.contains(c.root.token) {
                        guard c.mode == .tor, let reader = measurementWatches[c.root.token], reader.networkGraph != nil,
                              c.graphRevision == 3 else { throw NetworkMeasurementError.rejected }
                        try reader.networkGraph?.connect(generation: c.cache.listenerGeneration)
                    }
                    #endif
                    try active.setConnected(sequence: change.routeSequence, userActionReference: change.userActionReference ?? "",
                                            live: c.cache.isCurrent,
                                            listenerGeneration: c.cache.listenerGeneration)
                } catch {
                    c.rules = active
                    if active.entryLossFenced { block(c, all: false) }
                    throw error
                }
            case "blocked": try active.disconnected(sequence: change.routeSequence)
            default: throw FilterFailure.rejected("Invalid route state")
            }
            c.rules = active
            if !active.connected { block(c, all: false) }
            let response = try snapshot(c, change.lease)
            #if YNX_NETWORK_MEASUREMENT && !YNX_PRIVACY_ACCEPTANCE
            if !active.connected { revokeNetwork(c.root.token) }
            #endif
            reply(response, nil)
        } catch { blockCaller(caller); reply(nil, String(describing: error)) }
    }
    // Called under the provider lock. Detach the whole observation first, then tell
    // its dedicated Tor reader. Never invalidate an ordinary route control channel.
    private func withdrawPublications(_ filter: (Publication) -> Bool) {
        let stale = publications.filter { filter($0.value) }
        for key in stale.keys { publications.removeValue(forKey: key) }
        for item in stale.values { item.reader?.channel.invalidate() }
    }

    private func pairedRoot(_ caller: PerConnectionControl, mode: RoutedIsolationMode,
                            run: String, epoch: String, digest: String) throws -> FilterRunContext {
        guard caller.controlEpoch == currentControlEpoch, normalProofFilterActive,
              case .routed(let actual) = caller.role, actual == mode,
              let c = contexts.values.first(where: { $0.mode == mode && $0.runID == run && $0.epoch == epoch
                  && $0.root.pid == caller.pid && ProtectionLease.hash($0.root.token) == digest }),
              c.controlEpoch == currentControlEpoch, c.preparationSession != nil,
              caller.sessionID != c.ownerSession, caller.sessionID != c.preparationSession,
              c.root.requirement == caller.role.requirement, try c.root.verifyLive().euid == caller.uid
              else { throw FilterFailure.rejected("Unbound route root") }
        #if YNX_NETWORK_MEASUREMENT && !YNX_PRIVACY_ACCEPTANCE
        if measurementRoots.contains(c.root.token) {
            revokeNetwork(c.root.token)
            throw NetworkMeasurementError.rejected
        }
        #endif
        return c
    }

    private func listenerIsCurrent(_ value: PairingListener, root c: FilterRunContext, uid: uid_t) -> Bool {
        guard (try? PublicIdentity.inspectCode(token: c.root.token, requirement: c.root.requirement).euid) == uid,
              c.mode == .nym, value.providerGeneration == generation, c.graphRevision == value.graphRevision,
              c.runID == value.runID, c.epoch == value.epoch, ProtectionLease.hash(c.root.token) == value.rootAuditTokenSHA256,
              ownerLeaseCurrent(c), let rules = c.rules, rules.connected, !rules.entryLossFenced,
              rules.review.entries.count == 1, let entry = rules.review.entries.first,
              entry.host == "127.0.0.1", entry.transport == 6, entry.port == value.port, value.port > 0
              else { return false }
        let pin = rules.review.entryOwner
        guard rules.review.backends.contains(where: { $0.process == pin && $0.role == "nym" }),
              pin.pid == value.pid, pin.pidVersion == value.pidVersion, pin.sha256 == value.runtimeSHA256,
              ProtectionLease.hash(pin.token) == value.processAuditTokenSHA256,
              c.cache.isCurrent(pin), value.socketGeneration > 0,
              c.cache.listenerGeneration(pin, entry) == value.socketGeneration,
              normalProofGrants.values.contains(where: {
                  $0.root == c.root.token && $0.lease.graphRevision == value.graphRevision &&
                  $0.lease.authorized && $0.lease.live(now: Self.now) && c.cache.isCurrent($0.child)
              }) else { return false }
        refreshEntryFence(c)
        return c.rules?.connected == true && ownerLeaseCurrent(c)
    }

    func observeUpstream(_ bytes: Data, caller: PerConnectionControl, lookup: Bool,
                         reply: @escaping (Data?, String?) -> Void) {
        lock.lock(); defer { lock.unlock() }
        do {
            guard bytes.count <= 8192, let object = try JSONSerialization.jsonObject(with: bytes) as? [String: Any]
                else { throw FilterFailure.rejected("Invalid pairing message") }
            let hash = ProtectionLease.hash(bytes)
            let encoder = JSONEncoder()
            if lookup {
                let q = try JSONDecoder().decode(LookupRequest.self, from: bytes)
                guard Set(object.keys) == ["schema","pairingID","nonce","runID","epoch","providerGeneration","rootAuditTokenSHA256"],
                      q.schema == "P05_NYM_TOR_LOOKUP_1", q.providerGeneration == generation,
                      UUID(uuidString: q.nonce) != nil else { throw FilterFailure.rejected("Invalid pairing lookup") }
                let tor = try pairedRoot(caller, mode: .tor, run: q.runID, epoch: q.epoch, digest: q.rootAuditTokenSHA256)
                guard tor.rules?.connected != true,
                      let channel = caller.normalProofConnection,
                      var view = publications[q.pairingID], view.uid == caller.uid, view.live(Self.now),
                      let nym = contexts[view.owner], nym.rules?.sequence == view.ownerSequence,
                      listenerIsCurrent(view.request.listener, root: nym, uid: view.uid),
                      publications[q.pairingID]?.id == view.id, view.live(Self.now)
                    else { throw FilterFailure.rejected("No current upstream") }
                if let reader = view.reader {
                    guard reader.root == tor.root.token, reader.session == caller.sessionID, reader.channel === channel
                        else { throw FilterFailure.rejected("Publication already bound") }
                } else {
                    guard !publications.values.contains(where: { $0.reader?.session == caller.sessionID || $0.reader?.root == tor.root.token })
                        else { throw FilterFailure.rejected("Reader already bound") }
                    view.reader = PairReader(session:caller.sessionID, root:tor.root.token, channel:channel)
                    publications[q.pairingID] = view
                }
                let listener = try JSONSerialization.jsonObject(with: encoder.encode(view.request.listener))
                reply(try JSONSerialization.data(withJSONObject: ["schema":"P05_NYM_TOR_LOOKUP_REPLY_1",
                      "pairingID":q.pairingID,"nonce":q.nonce,"questionSHA256":hash,
                      "listener":listener,"publicationID":view.id,"providerSHA256":view.providerPin] as [String:Any]), nil)
                return
            }
            let q = try JSONDecoder().decode(PublicationRequest.self, from: bytes)
            let value = q.listener
            guard Set(object.keys) == ["schema","operation","pairingID","sessionID","nonce","sequence","listener"],
                  let listener = object["listener"] as? [String:Any],
                  Set(listener.keys) == ["runID","epoch","providerGeneration","rootAuditTokenSHA256","processAuditTokenSHA256",
                                         "runtimeSHA256","graphRevision","socketGeneration","pid","pidVersion","port"],
                  q.schema == "P05_NYM_TOR_LISTENER_1",
                  [q.pairingID,q.sessionID,q.nonce].allSatisfy({UUID(uuidString:$0)?.uuidString == $0}) else {
                throw FilterFailure.rejected("Invalid upstream publication")
            }
            let c = try pairedRoot(caller, mode: .nym, run: value.runID, epoch: value.epoch, digest: value.rootAuditTokenSHA256)
            let pin: String, id: String
            if q.operation == "publish" {
                guard q.sequence == 1, publications.count < 32, usedPairings.count < 1024,
                      !usedPairings.contains(q.pairingID), publications[q.pairingID] == nil,
                      !publications.values.contains(where: { $0.owner == c.root.token || $0.callerSession == caller.sessionID }),
                      let executable = Bundle.main.executableURL else { throw FilterFailure.rejected("Duplicate publication") }
                pin = try NormalCaptureArtifactReader.digest(executable)
                id = UUID().uuidString
            } else {
                guard q.operation == "refresh", let prior = publications[q.pairingID], prior.live(Self.now),
                      prior.callerSession == caller.sessionID, prior.owner == c.root.token, prior.uid == caller.uid,
                      prior.request.sessionID == q.sessionID, prior.request.nonce != q.nonce,
                      prior.ownerSequence == c.rules?.sequence, prior.request.listener == value,
                      q.sequence > 1, q.sequence - 1 == prior.request.sequence
                    else { throw FilterFailure.rejected("Stale publication") }
                pin = prior.providerPin
                id = prior.id
            }
            guard listenerIsCurrent(value, root: c, uid: caller.uid), let sequence = c.rules?.sequence,
                  q.operation == "publish" || publications[q.pairingID]?.live(Self.now) == true
                else { throw FilterFailure.rejected("Upstream lost") }
            let result = try JSONSerialization.data(withJSONObject: ["schema":"P05_NYM_TOR_LISTENER_REPLY_1","state":"observed",
                    "pairingID":q.pairingID,"sessionID":q.sessionID,"nonce":q.nonce,"questionSHA256":hash,
                    "providerSHA256":pin,"publicationID":id,"sequence":q.sequence,"leaseMilliseconds":750] as [String:Any])
            usedPairings.insert(q.pairingID)
            publications[q.pairingID] = Publication(reader:publications[q.pairingID]?.reader, id:id, callerSession:caller.sessionID, owner:c.root.token,
                uid:caller.uid, request:q, confirmed:Self.now, providerPin:pin, ownerSequence:sequence)
            reply(result, nil)
        } catch {
            withdrawPublications { $0.callerSession == caller.sessionID || $0.reader?.session == caller.sessionID }
            reply(nil, "Pairing rejected or no longer active")
        }
    }

    func reviewGraph(_ data: Data, caller: PerConnectionControl, reply: @escaping (Data?, String?) -> Void) {
        lock.lock(); defer { lock.unlock() }
        var selected: FilterRunContext?
        do {
            guard data.count <= 131072 else { throw FilterFailure.rejected("Graph too large") }; let request = try JSONDecoder().decode(BackendGraphReviewRequest.self, from: data), q = request.context, root = try q.materialize(caller: caller)
            guard let c = contexts[root.token], c.preparationSession == caller.sessionID, c.ownerSession != nil, c.root == root, q.mode == c.mode, q.runID == c.runID, q.epoch == c.epoch, q.providerGeneration == generation, q.requestSequence > c.preparationSequence, ownerLeaseCurrent(c) else { throw FilterFailure.rejected("Graph context/lease revoked or stale") }
            selected = c; c.preparationSequence = q.requestSequence; c.graphAuthorityValid = false
            revokeRouteProofs(c)
            // Codable ignores additional fields. Never silently interpret an upstream-paired
            // request as a standalone Tor graph. Only a separate joint issuer may grant it.
            guard let envelope = try JSONSerialization.jsonObject(with: data) as? [String:Any],
                  let review = envelope["backendReview"] as? [String:Any],
                  Set(review.keys) == ["entryOwner","entries","backends"] else {
                throw FilterFailure.rejected("Separate two-route authorization required")
            }
            try c.replaceBootstrapGraph(request.backendReview)
            #if YNX_NETWORK_MEASUREMENT && !YNX_PRIVACY_ACCEPTANCE
            if measurementRoots.contains(c.root.token) {
                guard let reader = measurementWatches[c.root.token], reader.networkGraph != nil else {
                    throw NetworkMeasurementError.rejected
                }
                try reader.networkGraph?.link(request.backendReview, generation: c.cache.listenerGeneration)
            }
            #endif
            drop(c, scope: .entry)
            c.graphAuthorityValid = true
            guard ownerLeaseCurrent(c), c.graphAuthorityValid, let current = c.rules else { throw FilterFailure.rejected("Routed owner identity, graph or heartbeat no longer current during graph review") }
            var eligible = current.review.backends.filter { !$0.destinations.isEmpty }.map { ProtectionLease.hash($0.process.token) }.sorted()
            #if YNX_NETWORK_MEASUREMENT && !YNX_PRIVACY_ACCEPTANCE
            // An empty list graph must still ACK its single suspended child
            // to the start gate. No endpoint, listener or proof is granted.
            if let local = measurementWatches[c.root.token]?.networkGraph?.localListOwner {
                guard c.mode == .nym, c.graphRevision == 2, eligible.isEmpty, current.review.backends.count == 1,
                      current.review.backends.first?.process == local else { throw NetworkMeasurementError.rejected }
                eligible = [ProtectionLease.hash(local.token)]
            }
            #endif
            reply(try JSONEncoder().encode(BackendGraphAcknowledgement(schema: "P05_BACKEND_GRAPH_ACK_V1", runID: c.runID, epoch: c.epoch, mode: c.mode, requestNonce: q.requestNonce, requestSequence: q.requestSequence, providerGeneration: generation, rootAuditTokenSHA256: ProtectionLease.hash(c.root.token), graphRevision: c.graphRevision, backendAuditTokenSHA256: eligible)), nil)
        } catch {
            // Malformed/replayed requests on this authenticated preparation connection also
            // revoke its last graph, even when decoding failed before selecting a context.
            for c in contexts.values where c === selected || c.preparationSession == caller.sessionID {
                c.graphAuthorityValid = false; block(c, all: true)
                #if YNX_NETWORK_MEASUREMENT && !YNX_PRIVACY_ACCEPTANCE
                revokeNetwork(c.root.token)
                #endif
            }
            reply(nil, String(describing: error))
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
        let currentOwner = ownerLeaseCurrent(c)
        do {
            let ownerClosed = c.ownerSession == nil, prepClosed = c.preparationSession == nil
            let state = closureState(c)
            let closure = RootControlClosureReceipt(schema: "P05_OBSERVED_CONTROL_CLOSURE_V1", runID: run, epoch: epoch, mode: c.mode, providerGeneration: generation, rootAuditTokenSHA256: ProtectionLease.hash(c.root.token), ownerControlClosed: ownerClosed, preparationControlClosed: prepClosed, state: state)
            let closureJSON = try JSONSerialization.jsonObject(with: JSONEncoder().encode(closure))
            var ownCounts = c.counts
            #if YNX_NETWORK_MEASUREMENT && !YNX_PRIVACY_ACCEPTANCE
            if c.mode == .nym, c.controlEpoch == currentControlEpoch, caller.controlEpoch == currentControlEpoch {
                if state == .controlsOpen, currentOwner, let reader = measurementWatches[c.root.token],
                   reader.directoryClosing != nil, let chain = reader.nymChain,
                   !deferredFlowDrops.values.contains(where: { $0.session == c.webKitSession }),
                   networkCurrent(reader) {
                    ownCounts["directoryChildExitDenyOnly"] = 1
                    nymExitClaims[c.root.token] = chain
                } else if state == .closedDenyOnly, var chain = nymExitClaims[c.root.token],
                          chain.current(now: Self.now, wall: Date().timeIntervalSince1970) {
                    try chain.confirm(closure)
                    nymExitClaims[c.root.token] = chain
                }
            }
            #endif
            reply(try JSONSerialization.data(withJSONObject: ["schema": "P05_FILTER_RUNTIME_STATUS_V3", "runID": run, "epoch": epoch, "providerGeneration": generation, "graphRevision": c.graphRevision, "state": c.rules?.connected == true ? "connected" : "blocked", "controlClosure": closureJSON, "ownFlowCounts": ownCounts, "verifiedWebKitAuditTokens": c.webKitTokens.sorted(), "sourceAppResponsibilityAcceptance": "UNKNOWN_UNTIL_REAL_LS_CANARY", "productionRouteAdmission": false, "osIsolationAcceptance": "NOT_RUN"], options: [.sortedKeys]), nil)
        } catch { reply(nil, String(describing: error)) }
    }
    /// Read-only normal artifact observation. No Root or graph is needed and no
    /// observation in this ledger is consulted by any networking decision.
    func normalCapture(_ data: Data, operation: String, caller: PerConnectionControl, reply: @escaping (Data?, String?) -> Void) {
        do {
            #if YNX_PRIVACY_ACCEPTANCE
            throw RoutedNormalCaptureFailure.qaArtifactRejected
            #else
            lock.lock(); let eligible = normalProofFilterActive && normalCaptureSessions.contains(caller.sessionID); lock.unlock()
            guard eligible, case .routed(let mode) = caller.role else { throw RoutedNormalCaptureFailure.notCurrent }
            let q = try NormalCaptureWire.decode(NormalArtifactRequest.self, data)
            try q.validate(operation: operation)
            guard q.binding.mode == mode else { throw RoutedNormalCaptureFailure.wrongArtifact }
            let token = try Data(strictHex: q.auditTokenHex), live = try PublicIdentity.inspect(token: token, requirement: caller.role.requirement)
            guard live.pid == caller.pid, live.euid == caller.uid else { throw RoutedNormalCaptureFailure.wrongArtifact }
            let path = withUnsafePointer(to: live.path) { String(cString: UnsafeRawPointer($0).assumingMemoryBound(to: CChar.self)) }
            let code = withUnsafePointer(to: live.codeDirectoryHash) { String(cString: UnsafeRawPointer($0).assumingMemoryBound(to: CChar.self)) }
            let executable = URL(fileURLWithPath: path), root = executable.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            guard let bundle = Bundle(url: root), bundle.bundleIdentifier == mode.bundleIdentifier,
                  bundle.object(forInfoDictionaryKey: "YNXReviewedTeamIdentifier") as? String == FilterBuild.team,
                  bundle.object(forInfoDictionaryKey: "YNXNormalArtifactCaptureRole") as? String == "normal-artifact-observation-v1",
                  bundle.executableURL?.standardizedFileURL == executable.standardizedFileURL else { throw RoutedNormalCaptureFailure.qaArtifactRejected }
            try NormalCaptureRolePolicy.requireNormal(role:bundle.object(forInfoDictionaryKey:"YNXNormalArtifactCaptureRole"),bundleIdentifier:bundle.bundleIdentifier,mode:mode)
            try NormalCaptureArtifactReader.seal(root, requirement: caller.role.requirement)
            let helper = root.appendingPathComponent("Contents/Helpers/YNXBackendStartGate")
            try NormalCaptureArtifactReader.seal(helper, requirement: FilterBuild.requirement(identifier: "com.ynxweb4.browser.route-start-gate"))
            let helperHash = try NormalCaptureArtifactReader.digest(helper)
            guard bundle.object(forInfoDictionaryKey: "YNXBackendStartGateSHA256") as? String == helperHash,
                  let providerExecutable = Bundle.main.executableURL else { throw RoutedNormalCaptureFailure.wrongArtifact }
            try NormalCaptureArtifactReader.seal(Bundle.main.bundleURL, requirement: FilterBuild.requirement(identifier: FilterBuild.providerIdentifier))
            let providerHash = try NormalCaptureArtifactReader.digest(providerExecutable)
            guard bundle.object(forInfoDictionaryKey: "YNXRouteFilterProviderSHA256") as? String == providerHash else { throw RoutedNormalCaptureFailure.wrongArtifact }
            let actual = NormalArtifactBinding(mode: mode, team: FilterBuild.team, bundleID: mode.bundleIdentifier,
                browserSHA256: try NormalCaptureArtifactReader.digest(executable), browserCodeHash: code,
                helperSHA256: helperHash, providerSHA256: providerHash, osBuild: ProcessInfo.processInfo.operatingSystemVersionString)
            guard actual == q.binding else { throw RoutedNormalCaptureFailure.wrongArtifact }
            guard try NormalCaptureArtifactReader.codeHash(root) == code else {throw RoutedNormalCaptureFailure.wrongArtifact}
            // Recheck actual post-exec identity and sealed resources after file reads.
            let after = try PublicIdentity.inspect(token: token, requirement: caller.role.requirement)
            guard after.pid == live.pid, after.pidVersion == live.pidVersion,
                  after.startSeconds == live.startSeconds, after.startMicroseconds == live.startMicroseconds else { throw RoutedNormalCaptureFailure.wrongArtifact }
            let afterHash = withUnsafePointer(to: after.sha256) {String(cString:UnsafeRawPointer($0).assumingMemoryBound(to:CChar.self))}
            let afterCode = withUnsafePointer(to: after.codeDirectoryHash) {String(cString:UnsafeRawPointer($0).assumingMemoryBound(to:CChar.self))}
            guard afterHash == actual.browserSHA256, afterCode == code else {throw RoutedNormalCaptureFailure.wrongArtifact}
            try NormalCaptureArtifactReader.seal(root, requirement: caller.role.requirement)
            // No signature/file IO holds the global flow lock. A connection lost
            // during those checks cannot repopulate its retired observation.
            let value:RoutedNormalArtifactObservation
            lock.lock()
            do {
                guard normalProofFilterActive else {throw RoutedNormalCaptureFailure.notCurrent}
                try normalCaptureSessions.requireCurrent(caller.sessionID)
                value = try normalCaptureLedger.handle(q, operation: operation, owner: token, session: caller.sessionID, generation: generation, now: Self.now)
                if operation == "retire" {
                    #if YNX_NETWORK_MEASUREMENT
                    if let reader = measurementWatches[token], let record = reader.measurement,
                       record.capture == caller.sessionID, reader.networkLease != nil {
                        guard reader.networkLease?.finishCapture(observed: q.captureID, expected: record.first.captureID,
                                deadline: record.captureDeadline, now: Self.now, wall: Date().timeIntervalSince1970) == true,
                              networkCurrent(reader) else {
                            endMeasurement(reader)
                            throw RoutedNormalCaptureFailure.notCurrent
                        }
                    }
                    #endif
                    expireMeasurements(lostSession: caller.sessionID)
                }
            } catch {lock.unlock();throw error}
            lock.unlock()
            reply(try NormalCaptureWire.encode(value), nil)
            #endif
        } catch {
            #if !YNX_PRIVACY_ACCEPTANCE
            lock.lock()
            if measurementWatches.values.contains(where: { $0.measurement?.capture == caller.sessionID }) {
                expireMeasurements(lostSession: caller.sessionID)
            }
            lock.unlock()
            #endif
            reply(nil, (error as? RoutedNormalCaptureFailure)?.rawValue ?? RoutedNormalCaptureFailure.invalidReply.rawValue)
        }
    }
    private func revokeNormalProofs(root: Data? = nil, session: UUID? = nil) {
        for (token, grant) in normalProofGrants where (root != nil && grant.root == root) ||
            (session != nil && (grant.lease.parentSession == session || grant.lease.childSession == session)) {
            revokeNormalProof(token)
        }
    }
    private func revokeNormalProof(_ token: Data) {
        guard let grant = normalProofGrants.removeValue(forKey: token) else { return }
        withdrawPublications { $0.owner == grant.root }
        if let c = contexts[grant.root] { drop(c, scope: .process(token)) }
        // These are dedicated scope channels, never the Root owner/preparation
        // channel. Their real loss callback withdraws the child's in-flight I/O.
        var sessions = [grant.lease.parentSession]
        if let child = grant.lease.childSession { sessions.append(child) }
        for session in sessions { normalProofConnections.removeValue(forKey: session)?.invalidate() }
    }
    private func invalidateNormalProofs(disable: Bool = false) {
        lock.lock(); if disable { normalProofFilterActive = false; withdrawPublications { _ in true } }
        #if !YNX_PRIVACY_ACCEPTANCE
        expireMeasurements(all: true)
        #endif
        for token in normalProofGrants.keys { revokeNormalProof(token) }
        let connections = Array(normalProofConnections.values); normalProofConnections.removeAll(); lock.unlock()
        for connection in connections { connection.invalidate() }
    }
    func normalProof(_ data: Data, register: Bool, caller: PerConnectionControl, reply: @escaping (Data?, String?) -> Void) {
        lock.lock(); defer { lock.unlock() }
        do {
            guard caller.controlEpoch == currentControlEpoch, normalProofFilterActive, data.count <= 16384 else { throw RoutedNormalProofFailure.revoked }
            let q = try JSONDecoder().decode(RoutedNormalProofRequest.self, from: data), b = q.binding
            try b.validate()
            guard q.schema == "P05_NORMAL_PROOF_REQUEST_V1", b.providerGeneration == generation,
                  let c = contexts.values.first(where: { $0.runID.utf8.elementsEqual(b.rootRunID.utf8) && $0.epoch == b.epoch && $0.mode == b.mode }),
                  c.preparationSession != nil, c.ownerSession != nil, c.graphAuthorityValid, c.cache.isCurrent(c.root),
                  ownerLeaseCurrent(c), let active = c.rules, Date().timeIntervalSince1970 < active.review.expiresAt,
                  b.rootAuditTokenSHA256 == ProtectionLease.hash(c.root.token), b.executableSHA256 == c.root.sha256,
                  let helper = active.review.backends.first(where: { $0.role == "nym-helper" && ProtectionLease.hash($0.process.token) == q.helperAuditTokenSHA256 }),
                  c.cache.isCurrent(helper.process), (try? PublicIdentity.inspectCode(token: helper.process.token, requirement: FilterCaller.nymProof.requirement)) != nil,
                  active.review.entries.count == 1, let entry = active.review.entries.first,
                  entry.host == "127.0.0.1", entry.transport == 6,
                  helper.destinations == [entry], let executable = Bundle.main.executableURL else { throw RoutedNormalProofFailure.invalidBinding }
            #if !YNX_PRIVACY_ACCEPTANCE
            guard !measurementRoots.contains(c.root.token) else { throw RoutedNormalProofFailure.revoked }
            #endif
            let sender = try PublicIdentity.inspect(token: q.ownAuditToken, requirement: caller.role.requirement)
            guard sender.pid == caller.pid, sender.euid == caller.uid, UUID(uuidString: q.nonce) != nil else { throw RoutedNormalProofFailure.invalidBinding }
            refreshEntryFence(c)
            guard c.rules?.entryLossFenced == false else { throw RoutedNormalProofFailure.revoked }
            if register && q.operation == "register" {
                guard case .routed(.nym) = caller.role, q.ownAuditToken == c.root.token, !active.proofBootstrapClosed,
                      caller.sessionID != c.ownerSession, caller.sessionID != c.preparationSession,
                      q.sequence == 1, q.requestURL == nil, q.requestMethod == nil,
                      normalProofGrants[helper.process.token] == nil, !normalProofKnownTokens.contains(helper.process.token), normalProofKnownTokens.count < 256,
                      q.readyBackendAuditTokenSHA256 == ProtectionLease.hash(active.review.entryOwner.token),
                      q.readyMarkerSHA256.map(RoutedNormalProofBinding.isHash) == true,
                      let target = q.scope else { throw RoutedNormalProofFailure.invalidBinding }
                try target.validate(binding: b)
                let scope = RoutedNormalProofScope(proofURL: target.proofURL, reviewedOrigin: target.reviewedOrigin,
                    responseSHA256: target.responseSHA256, routePort: entry.port)
                try scope.validate(binding: b)
                guard pinProofEntry(c, entry) else { throw RoutedNormalProofFailure.revoked }
                normalProofKnownTokens.insert(helper.process.token)
                normalProofGrants[helper.process.token] = .init(root: c.root.token, child: helper.process,
                    lease: .init(binding: b, scope: scope, graphRevision: c.graphRevision, parentSession: caller.sessionID))
            } else if register && q.operation == "parent-status" {
                guard case .routed(.nym) = caller.role, q.ownAuditToken == c.root.token,
                      q.scope == nil, q.readyBackendAuditTokenSHA256 == nil, q.readyMarkerSHA256 == nil,
                      q.requestURL == nil, q.requestMethod == nil,
                      var grant = normalProofGrants[helper.process.token], grant.root == c.root.token,
                      grant.lease.binding == b, grant.lease.parentSession == caller.sessionID,
                      grant.parentSequence + 1 == q.sequence, grant.lease.graphRevision == c.graphRevision,
                      grant.lease.authorized, grant.lease.live(now: Self.now) else { throw RoutedNormalProofFailure.revoked }
                grant.parentSequence = q.sequence; normalProofGrants[helper.process.token] = grant
            } else if !register {
                guard case .nymProof = caller.role, q.ownAuditToken == helper.process.token,
                      var grant = normalProofGrants[helper.process.token], grant.root == c.root.token,
                      grant.child == helper.process, grant.lease.graphRevision == c.graphRevision else { throw RoutedNormalProofFailure.invalidBinding }
                try grant.lease.accept(q, session: caller.sessionID, now: Self.now); normalProofGrants[helper.process.token] = grant
            } else { throw RoutedNormalProofFailure.invalidScope }
            guard let grant = normalProofGrants[helper.process.token], grant.lease.binding == b,
                  let connection = caller.normalProofConnection else { throw RoutedNormalProofFailure.revoked }
            normalProofConnections[caller.sessionID] = connection
            let providerSHA256 = ProtectionLease.hash(try Data(contentsOf: executable))
            refreshEntryFence(c)
            guard ownerLeaseCurrent(c), c.rules?.entryLossFenced == false else { throw RoutedNormalProofFailure.revoked }
            reply(try JSONEncoder().encode(RoutedNormalProofReply(schema: "P05_NORMAL_PROOF_LEASE_V1", nonce: q.nonce, sequence: q.sequence,
                binding: b, helperAuditTokenSHA256: q.helperAuditTokenSHA256, providerSHA256: providerSHA256,
                graphRevision: c.graphRevision, scope: grant.lease.scope, leaseMilliseconds: 750)), nil)
        } catch {
            revokeNormalProofs(session: caller.sessionID)
            if case .nymProof = caller.role {
                for (token, grant) in normalProofGrants where grant.child.pid == caller.pid {
                    revokeNormalProof(token)
                }
            }
            reply(nil, String(describing: error))
        }
    }
    #if YNX_PRIVACY_ACCEPTANCE
    private func revokeSyntheticProof(_ token: Data) {
        guard let grant = proofGrants.removeValue(forKey: token) else { return }
        withdrawPublications { $0.owner == grant.root }
        if let c = contexts[grant.root] { drop(c, scope: .process(token)) }
        // A routed parent can also use this XPC interface for canary observation.
        // Withdraw its grant without closing that channel. The dedicated child loses transport.
        if let session = grant.lease.childSession { canaryConnections.removeValue(forKey: session)?.invalidate() }
    }
    func syntheticProof(_ data: Data, register: Bool, caller: PerConnectionControl, reply: @escaping (Data?, String?) -> Void) {
        lock.lock(); defer { lock.unlock() }
        do {
            guard caller.controlEpoch == currentControlEpoch, canaryFilterActive, data.count <= (register ? 131072 : 8192) else { throw SyntheticTrialFailure.revoked }
            let q = try JSONDecoder().decode(SyntheticProofRequest.self, from: data), b = q.binding
            guard q.schema == "P05_SYNTHETIC_PROOF_REQUEST_V1", b.mode == .nym, b.providerGeneration == generation, b.profileID == "synthetic-" + b.runID,
                  let c = contexts.values.first(where: { $0.runID == b.runID && $0.epoch == b.epoch && $0.mode == b.mode }),
                  c.preparationSession != nil, c.ownerSession != nil, c.graphAuthorityValid, c.cache.isCurrent(c.root),
                  ownerLeaseCurrent(c), let active = c.rules, Date().timeIntervalSince1970 < active.review.expiresAt,
                  b.rootAuditTokenSHA256 == ProtectionLease.hash(c.root.token), b.executableSHA256 == c.root.sha256,
                  let observed = canaries[c.root.token], observed.request.binding == b, observed.request.stage == "webkit",
                  Set(observed.drops.values.filter { item in observed.request.targets.contains(where: { $0.id == item.targetID && $0.transport == 6 }) }.map(\.targetID)).count == 2,
                  let helper = active.review.backends.first(where: { $0.role == "nym-helper" && ProtectionLease.hash($0.process.token) == q.helperAuditTokenSHA256 }),
                  c.cache.isCurrent(helper.process), (try? PublicIdentity.inspectCode(token: helper.process.token, requirement: FilterCaller.nymProof.requirement)) != nil,
                  active.review.entries.count == 1, let entry = active.review.entries.first,
                  entry.host == "127.0.0.1", entry.transport == 6,
                  helper.destinations == [entry], let executable = Bundle.main.executableURL else { throw SyntheticTrialFailure.bindingMismatch }
            let sender = try PublicIdentity.inspect(token: q.ownAuditToken, requirement: caller.role.requirement)
            guard sender.pid == caller.pid, sender.euid == caller.uid else { throw SyntheticTrialFailure.bindingMismatch }
            refreshEntryFence(c)
            guard c.rules?.entryLossFenced == false else { throw SyntheticTrialFailure.revoked }
            if register && q.operation == "parent-status" {
                guard case .routed(.nym) = caller.role, q.ownAuditToken == c.root.token,
                      q.schema == "P05_SYNTHETIC_PROOF_REQUEST_V1", UUID(uuidString: q.nonce) != nil,
                      q.manifest == nil, q.requestURL == nil, q.requestMethod == nil,
                      q.readyBackendAuditTokenSHA256 == nil, q.readyMarkerSHA256 == nil,
                      var grant = proofGrants[helper.process.token], grant.root == c.root.token, grant.lease.binding == b,
                      grant.lease.parentSession == caller.sessionID, grant.parentSequence + 1 == q.sequence,
                      grant.lease.graphRevision == c.graphRevision, grant.lease.authorized, grant.lease.live(now: Self.now) else { throw SyntheticTrialFailure.revoked }
                grant.parentSequence = q.sequence; proofGrants[helper.process.token] = grant
            } else if register {
                guard case .routed(.nym) = caller.role, q.ownAuditToken == c.root.token, !active.proofBootstrapClosed,
                      q.operation == "register", q.sequence == 1, UUID(uuidString: q.nonce) != nil,
                      q.requestURL == nil, q.requestMethod == nil, proofGrants[helper.process.token] == nil, !proofKnownTokens.contains(helper.process.token), proofKnownTokens.count < 256,
                      q.readyBackendAuditTokenSHA256 == ProtectionLease.hash(active.review.entryOwner.token),
                      q.readyMarkerSHA256?.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
                      let manifest = q.manifest, manifest.count <= 65536, ProtectionLease.hash(manifest) == b.manifestSHA256,
                      let dictionary = try JSONSerialization.jsonObject(with: manifest) as? [String: Any],
                      let paths = dictionary["paths"] as? [String:String], let path = paths["proof"] else { throw SyntheticTrialFailure.bindingMismatch }
                let scope = try SyntheticTrialScope.read(manifest, runID: b.runID, bootstrapSHA256: b.bootstrapSHA256)
                guard path.hasPrefix(scope.noncePrefix), !path.contains(".."), !path.contains("%"), !path.contains("?"), !path.contains("#"),
                      let url = URL(string: scope.origins[0].absoluteString + path + "?probe=baseline-https") else { throw SyntheticTrialFailure.invalidScope }
                try scope.validate(URLRequest(url: url))
                guard pinProofEntry(c, entry) else { throw SyntheticTrialFailure.revoked }
                let childScope = SyntheticProofChildScope(proofURL: url, responseSHA256: scope.responseSHA256, routePort: entry.port, origins: scope.origins)
                let lease = SyntheticProofLeaseState(binding: b, scope: childScope, graphRevision: c.graphRevision, parentSession: caller.sessionID)
                proofKnownTokens.insert(helper.process.token); proofGrants[helper.process.token] = .init(root: c.root.token, child: helper.process, lease: lease)
                guard let connection = caller.canaryConnection else { throw SyntheticTrialFailure.revoked }; canaryConnections[caller.sessionID] = connection
            } else {
                guard case .nymProof = caller.role, q.ownAuditToken == helper.process.token,
                      var grant = proofGrants[helper.process.token], grant.root == c.root.token, grant.child == helper.process,
                      grant.lease.graphRevision == c.graphRevision else { throw SyntheticTrialFailure.bindingMismatch }
                try grant.lease.accept(q, session: caller.sessionID, now: Self.now); proofGrants[helper.process.token] = grant
                guard let connection = caller.canaryConnection else { throw SyntheticTrialFailure.revoked }; canaryConnections[caller.sessionID] = connection
            }
            guard let grant = proofGrants[helper.process.token], grant.lease.binding == b else { throw SyntheticTrialFailure.revoked }
            let providerSHA256 = ProtectionLease.hash(try Data(contentsOf: executable))
            refreshEntryFence(c)
            guard ownerLeaseCurrent(c), c.rules?.entryLossFenced == false else { throw SyntheticTrialFailure.revoked }
            reply(try JSONEncoder().encode(SyntheticProofReply(schema: "P05_SYNTHETIC_PROOF_LEASE_V1", nonce: q.nonce, sequence: q.sequence,
                binding: b, helperAuditTokenSHA256: q.helperAuditTokenSHA256, providerSHA256: providerSHA256,
                graphRevision: c.graphRevision, scope: grant.lease.scope, leaseMilliseconds: 750)), nil)
        } catch {
            // Rejected child calls cannot keep a prior child lease alive.
            if case .nymProof = caller.role {
                for (token, grant) in proofGrants where grant.child.pid == caller.pid { revokeSyntheticProof(token) }
            }
            reply(nil, String(describing: error))
        }
    }
    private func invalidateCanaryObservation() {
        lock.lock(); canaryFilterActive = false; canaries.removeAll()
        #if YNX_SYNTHETIC_PROVIDER_SELF_FAULT
        providerFaultFence.invalidate()
        #endif
        for token in proofGrants.keys { revokeSyntheticProof(token) }
        let owned = Array(canaryConnections.values); canaryConnections.removeAll(); lock.unlock()
        for connection in owned { connection.invalidate() } // Real transport loss revokes the opaque owner.

    }
    func syntheticCanary(_ data: Data, arm: Bool, caller: PerConnectionControl, reply: @escaping (Data?, String?) -> Void) {
        lock.lock(); defer { lock.unlock() }
        do {
            guard caller.controlEpoch == currentControlEpoch, canaryFilterActive, data.count <= 16384, case .routed(let mode) = caller.role else { throw SyntheticTrialFailure.bindingMismatch }
            let request = try JSONDecoder().decode(SyntheticCanaryRequest.self, from: data), b = request.binding
            guard b.mode == mode, b.providerGeneration == generation,
                  let c = contexts.values.first(where: { $0.root.pid == caller.pid && $0.mode == mode && $0.runID == b.runID && $0.epoch == b.epoch }),
                  c.preparationSession != nil, c.cache.isCurrent(c.root), b.rootAuditTokenSHA256 == ProtectionLease.hash(c.root.token),
                  b.executableSHA256 == c.root.sha256, b.profileSHA256 == ProtectionLease.hash(Data(b.profileID.utf8)),
                  [b.manifestSHA256,b.bootstrapSHA256].allSatisfy({ $0.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil }),
                  let executable = Bundle.main.executableURL else { throw SyntheticTrialFailure.bindingMismatch }
            if arm {
                if let old = canaries[c.root.token] {
                    guard old.session == caller.sessionID, old.request.binding == b,
                          old.request.stage == "self", request.stage == "webkit", old.drops.count == 4 else { throw SyntheticTrialFailure.canaryNotVerified }
                } else { guard request.stage == "self" else { throw SyntheticTrialFailure.canaryNotVerified } }
                guard let connection = caller.canaryConnection else { throw SyntheticTrialFailure.revoked }
                canaries[c.root.token] = try SyntheticCanaryObservation(request: request, session: caller.sessionID, now: Self.now)
                canaryConnections[caller.sessionID] = connection
            }
            guard let observed = canaries[c.root.token], observed.session == caller.sessionID,
                  observed.request.binding == b, observed.request.nonce == request.nonce, observed.request.stage == request.stage,
                  observed.request.targets == request.targets else { throw SyntheticTrialFailure.bindingMismatch }
            let providerSHA256 = ProtectionLease.hash(try Data(contentsOf: executable))
            refreshEntryFence(c)
            let connected = c.rules?.connected == true && c.graphAuthorityValid && c.ownerSession != nil && ownerLeaseCurrent(c)
            let entries = c.rules?.review.entries ?? []
            let verified = connected && !entries.isEmpty
            let ports = Set(entries.map(\.port))
            let value = SyntheticCanaryReply(schema: "P05_SYNTHETIC_CANARY_OBSERVED_V1", nonce: request.nonce, stage: request.stage, binding: b,
                providerSHA256: providerSHA256, drops: observed.drops.values.sorted { $0.targetID < $1.targetID },
                routePort: verified && ports.count == 1 ? ports.first : nil, routeSequence: verified ? c.rules?.sequence : nil, routeConnected: verified)
            reply(try JSONEncoder().encode(value), nil)
        } catch { reply(nil, String(describing: error)) }
    }
    #if YNX_SYNTHETIC_PROVIDER_SELF_FAULT
    /// Only a separate explicitly sealed QA provider can expose this selector.
    /// It exits itself; no caller PID, other process, normal route or filter
    /// configuration can be killed. An armed reply is not an applied fault.
    func syntheticProviderSelfFault(_ data: Data, operation: String, caller: PerConnectionControl,
                                    reply: @escaping (Data?, String?) -> Void) {
        do {
            guard SyntheticProviderFaultWire.markerEnabled(Bundle.main.object(forInfoDictionaryKey: SyntheticProviderFaultWire.marker)),
                  case .routed(let mode) = caller.role else { throw SyntheticProviderFaultFailure.notConfigured }
            let q = try SyntheticProviderFaultWire.decode(SyntheticProviderFaultRequest.self, from: data)
            try SyntheticProviderFaultWire.requireRequest(q, operation: operation)
            let root: ProcessPin
            lock.lock()
            guard normalCaptureSessions.contains(caller.sessionID), canaryFilterActive,
                  let c = contexts.values.first(where: { $0.root.pid == caller.pid && $0.mode == mode }) else {
                lock.unlock(); throw SyntheticProviderFaultFailure.revoked
            }
            root = c.root; lock.unlock()
            // Strict full-token peer and self signature/artifact checks happen
            // outside the global flow lock; late session loss is rechecked below.
            let live = try root.verifyLive()
            guard live.pid == caller.pid, live.euid == caller.uid,
                  let executable = Bundle.main.executableURL else { throw SyntheticProviderFaultFailure.invalidBinding }
            try NormalCaptureArtifactReader.seal(Bundle.main.bundleURL, requirement: FilterBuild.requirement(identifier: FilterBuild.providerIdentifier))
            let actualProvider = try NormalCaptureArtifactReader.digest(executable)
            let selfCode = try PublicIdentity.inspect(token: PublicIdentity.ownToken(), requirement: FilterBuild.requirement(identifier: FilterBuild.providerIdentifier))
            let runningHash = withUnsafePointer(to: selfCode.sha256) { String(cString: UnsafeRawPointer($0).assumingMemoryBound(to: CChar.self)) }
            let runningCode = withUnsafePointer(to: selfCode.codeDirectoryHash) { String(cString: UnsafeRawPointer($0).assumingMemoryBound(to: CChar.self)) }
            let runningPath = withUnsafePointer(to: selfCode.path) { String(cString: UnsafeRawPointer($0).assumingMemoryBound(to: CChar.self)) }
            guard actualProvider == q.expectedProviderSHA256, selfCode.pid == getpid(), runningHash == actualProvider,
                  runningPath == executable.path, try NormalCaptureArtifactReader.codeHash(Bundle.main.bundleURL) == runningCode else {
                throw SyntheticProviderFaultFailure.invalidBinding
            }
            lock.lock(); defer { lock.unlock() }
            try normalCaptureSessions.requireCurrent(caller.sessionID)
            try requireSyntheticProviderFault(q, root: root, caller: caller)
            if operation == "arm" {
                let ticket = try providerFaultFence.arm(q, session: caller.sessionID, now: ContinuousClock.now)
                let result = SyntheticProviderFaultArmReply(schema: "P05_SYNTHETIC_PROVIDER_SELF_FAULT_ARMED_V1", nonce: q.nonce,
                    ticketID: ticket, binding: q.binding, routeSequence: q.routeSequence,
                    providerSHA256: actualProvider, providerPID: getpid(), state: "armed-no-fault")
                reply(try SyntheticProviderFaultWire.encode(result), nil)
            } else {
                try providerFaultFence.consume(q, session: caller.sessionID, now: ContinuousClock.now)
                // No success reply, stopFilter ACK or timers. The only effect is
                // this exact provider's unexpected exit while the guards hold.
                SyntheticProviderFaultExit.terminateSelf()
            }
        } catch { reply(nil, (error as? SyntheticProviderFaultFailure)?.rawValue ?? SyntheticProviderFaultFailure.refused.rawValue) }
    }
    private func requireSyntheticProviderFault(_ q: SyntheticProviderFaultRequest, root: ProcessPin,
                                              caller: PerConnectionControl) throws {
        let b = q.binding
        guard canaryFilterActive, case .routed(let mode) = caller.role, b.mode == mode,
              contexts.count == 1, canaries.count == 1, b.providerGeneration == generation,
              let c = contexts[root.token], c.root == root, c.root.pid == caller.pid, c.mode == mode,
              c.runID == b.runID, c.epoch == b.epoch, c.preparationSession != nil, c.ownerSession != nil,
              c.graphAuthorityValid, c.cache.isCurrent(c.root), ownerLeaseCurrent(c),
              b.rootAuditTokenSHA256 == ProtectionLease.hash(root.token), b.executableSHA256 == root.sha256,
              let active = c.rules, Date().timeIntervalSince1970 < active.review.expiresAt,
              !active.review.entries.isEmpty, Set(active.review.entries.map(\.port)).count == 1,
              proofGrants.values.allSatisfy({ $0.root == root.token }), normalProofGrants.values.allSatisfy({ $0.root == root.token }),
              let observed = canaries[root.token], observed.request.binding == b, observed.request.stage == "webkit",
              observed.request.targets.filter({ $0.transport == IPPROTO_TCP }).count == 2,
              observed.request.targets.filter({ $0.transport == IPPROTO_TCP }).allSatisfy({ target in
                  guard let drop = observed.drops[target.id] else { return false }
                  return drop.sourceKind == "webkit" && drop.verdict == "drop" && drop.sourceAppSHA256 == b.rootAuditTokenSHA256
              }) else { throw SyntheticProviderFaultFailure.revoked }
        refreshEntryFence(c)
        guard c.rules?.connected == true, c.rules?.sequence == q.routeSequence else { throw SyntheticProviderFaultFailure.revoked }
        // The existing self→WebKit canary transition required all four real
        // self drops. Missing WK UDP under native Lockdown is never fabricated.
    }
    #endif
    #endif
    private func rebuildBackendIndex() { backendOwners = [:]; for (root, c) in contexts { for b in c.rules?.review.backends ?? [] { backendOwners[b.process.token] = root } } }
    private func endpoint(_ value: Network.NWEndpoint?, _ protocol_: Int32) -> FilterEndpoint? {
        guard let value, case let .hostPort(host, port) = value else { return nil }
        // A hostname whose text resembles an IP is not a numeric socket peer.
        switch host {
        case .ipv4, .ipv6: return .init(host: String(describing: host), port: port.rawValue, transport: protocol_)
        default: return nil
        }
    }
    override func handleNewFlow(_ flow: NEFilterFlow) -> NEFilterNewFlowVerdict {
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
        guard !webKitResponsibility.denies(sourceApp: sourceApp, sourceProcess: sourceProcess, session: session) else {
            // A newly observed loss of responsibility invalidates the child's
            // previously accepted TCP sockets too, not just this datagram.
            // A known child can also be the only token in the responsibility
            // slot of a later DNS/STUN flow. Withdraw that exact incarnation
            // even when the process slot has become empty or unrelated.
            for process in [sourceApp, sourceProcess].compactMap({ $0 }) {
                if let owner = webKitResponsibility.withdraw(process),
                   let original = contexts[owner.root], original.webKitSession == owner.session {
                    drop(original, scope: .process(process))
                    #if YNX_NETWORK_MEASUREMENT && !YNX_PRIVACY_ACCEPTANCE
                    revokeNetwork(owner.root)
                    #endif
                }
            }
            return .drop()
        }
        let scope = backendDenies.scope(sourceApp: sourceApp, sourceProcess: sourceProcess, activeBackendOwners: backendOwners, roots: Set(contexts.keys))
        let key: Data
        switch scope {
        case .retiredOwnedDeny: return .drop() // No endpoint/payload read, including UNKNOWN backend.
        case .unrelatedAllow: return .allow() // No other-app endpoint/payload read.
        case .activeRoot(let root): key = root
        }
        guard let c = contexts[key] else { return .drop() }
        #if YNX_NETWORK_MEASUREMENT && !YNX_PRIVACY_ACCEPTANCE
        var networkFlowAccepted = false
        defer { if !networkFlowAccepted { revokeNetwork(key) } }
        #endif
        if flow.sourceAppAuditToken == c.root.token { c.counts["kernelSourceAppExactTokenMatches", default: 0] += 1 }
        // A denied first flow can still identify a routed WebKit process. Keep
        // that ownership across later callbacks even while the route is down.
        var verifiedWebKit: Data?
        if sourceApp == c.root.token, let child = sourceProcess, child != c.root.token,
           !backendDenies.contains(child) {
            guard PublicIdentity.trustedWebKit(child) else {
                if let owner = webKitResponsibility.withdraw(child), owner.root == key,
                   owner.session == c.webKitSession { drop(c, scope: .process(child)) }
                return .drop()
            }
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
        // Browser, WebKit and unattributed children of an owned root have
        // exactly one transport: TCP to the reviewed loopback listener. Reject
        // UDP (including ICE/STUN, QUIC and DNS) and unknown protocols before
        // any downstream allow decision. Only authenticated, registered backend
        // processes can reach their own narrower destination policy.
        if socket.socketProtocol != 6 {
            guard let process = sourceProcess, process != c.root.token, verifiedWebKit == nil,
                  backendOwners[process] == key else {
                c.counts["ownedNonTCPDrop", default: 0] += 1
                return .drop()
            }
        }
        let localEndpoint = endpoint(socket.localFlowEndpoint, socket.socketProtocol)
        let remoteEndpoint = endpoint(socket.remoteFlowEndpoint, socket.socketProtocol)
        guard socket.direction == .outbound || socket.direction == .inbound else { return .drop() }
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
            #if YNX_NETWORK_MEASUREMENT && !YNX_PRIVACY_ACCEPTANCE
            if measurementRoots.contains(key) {
                guard let reader = measurementWatches[key], verifiedWebKit == nil,
                      reader.networkGraph?.open(id: socket.identifier, source: sourceProcess, app: sourceApp,
                        remote: remoteEndpoint, local: localEndpoint, outbound: socket.direction == .outbound,
                        proofAuthorized: reader.proof?.authorized == true && reader.proof?.current(Self.now) == true) == true
                else { return .drop() }
            }
            #endif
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
            #if YNX_NETWORK_MEASUREMENT && !YNX_PRIVACY_ACCEPTANCE
            networkFlowAccepted = true
            #endif
            return verdict
        }
    }
    override func handleInboundData(from flow: NEFilterFlow, readBytesStartOffset offset: Int, readBytes: Data) -> NEFilterDataVerdict {
        retainedDataVerdict(flow, byteCount: readBytes.count, inbound: true, offset: offset, bytes: readBytes)
    }
    override func handleOutboundData(from flow: NEFilterFlow, readBytesStartOffset offset: Int, readBytes: Data) -> NEFilterDataVerdict {
        retainedDataVerdict(flow, byteCount: readBytes.count, inbound: false, offset: offset, bytes: readBytes)
    }
    override func handleInboundDataComplete(for flow: NEFilterFlow) -> NEFilterDataVerdict {
        retainedDataVerdict(flow, byteCount: 0, complete: true)
    }
    override func handleOutboundDataComplete(for flow: NEFilterFlow) -> NEFilterDataVerdict {
        retainedDataVerdict(flow, byteCount: 0, complete: true)
    }
    private func retainedDataVerdict(_ flow: NEFilterFlow, byteCount: Int, complete: Bool = false,
                                     inbound: Bool = false, offset: Int = 0, bytes: Data = Data()) -> NEFilterDataVerdict {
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
                #if YNX_NETWORK_MEASUREMENT && !YNX_PRIVACY_ACCEPTANCE
                revokeNetwork(owner.root)
                #endif
            }
            return .drop()
        }
        guard let owner = retainedFlowOwners[socket.identifier], owner.flow === socket, let c = contexts[owner.root],
              c.epoch == owner.epoch, c.webKitSession == owner.webKitSession else { return rejected() }
        if let child = owner.verifiedWebKit, socket.sourceAppAuditToken != owner.sourceApp ||
            socket.sourceProcessAuditToken != child ||
            webKitResponsibility.denies(sourceApp: owner.sourceApp, sourceProcess: child, session: owner.webKitSession) {
            if let original = webKitResponsibility.withdraw(child), original.root == owner.root,
               original.session == owner.webKitSession { drop(c, scope: .process(child)) }
            return rejected()
        }
        guard socket.direction == .outbound || socket.direction == .inbound,
              socket.sourceAppAuditToken == owner.sourceApp, socket.sourceProcessAuditToken == owner.sourceProcess,
              c.graphAuthorityValid, c.ownerSession != nil, c.preparationSession != nil,
              ownerLeaseCurrent(c), var active = c.rules else { return rejected() }
        if socket.socketProtocol != 6 {
            guard let process = owner.sourceProcess, process != owner.root, owner.verifiedWebKit == nil,
                  backendOwners[process] == owner.root else { return rejected() }
        }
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
            #if YNX_NETWORK_MEASUREMENT && !YNX_PRIVACY_ACCEPTANCE
            if measurementRoots.contains(owner.root) {
                guard let reader = measurementWatches[owner.root], reader.networkGraph != nil,
                      retainedFlowOwners[socket.identifier]?.flow === socket,
                      complete || reader.networkGraph?.data(id: socket.identifier, source: owner.sourceProcess,
                          inbound: inbound, offset: offset, bytes: bytes) == true else { return rejected() }
            }
            #endif
            // A complete callback finishes only that direction. Otherwise pass
            // exactly the supplied chunk and request a further decision, never an
            // unbounded allow for the rest of this socket's lifetime.
            return complete ? .allow() : NEFilterDataVerdict(passBytes: byteCount, peekBytes: 1)
        }
    }
    override func handle(_ report: NEFilterReport) {
        guard report.event == .flowClosed, let socket = report.flow as? NEFilterSocketFlow else { return }
        lock.lock(); defer { lock.unlock() }
        if deferredFlowDrops[socket.identifier]?.flow === socket {
            deferredFlowDrops.removeValue(forKey: socket.identifier)
        }
        guard let owner = retainedFlowOwners[socket.identifier], owner.flow === socket else { return }
        retainedFlowOwners.removeValue(forKey: socket.identifier)
        #if YNX_NETWORK_MEASUREMENT && !YNX_PRIVACY_ACCEPTANCE
        measurementWatches[owner.root]?.networkGraph?.closed(id: socket.identifier)
        #endif
        contexts[owner.root]?.retained.didClose(socket.identifier)
    }
    private func proofFlowAuthorized(_ child: ProcessPin, entry: FilterEndpoint, in c: FilterRunContext) -> Bool {
        let token = child.token, root = c.root.token, now = Self.now
        #if !YNX_PRIVACY_ACCEPTANCE
        if measurementRoots.contains(root) {
            #if YNX_NETWORK_MEASUREMENT
            guard c.mode == .nym, c.graphRevision == 3, !normalProofKnownTokens.contains(token),
                  let reader = measurementWatches[root], reader.networkGraph?.runtimeHelper == child,
                  let grant = reader.proof, grant.current(now), grant.authorized, grant.helper == child,
                  grant.scope.routePort == entry.port, entry.host == "127.0.0.1", entry.transport == 6
            else { return false }
            return true
            #else
            return false
            #endif
        }
        #endif
        if normalProofKnownTokens.contains(token) {
            guard normalProofFilterActive, let grant = normalProofGrants[token] else { return false }
            #if YNX_PRIVACY_ACCEPTANCE
            guard !proofKnownTokens.contains(token) else { return false }
            #endif
            return ProofFlowBinding(child: grant.child, root: grant.root, graphRevision: grant.lease.graphRevision,
                                    port: grant.lease.scope.routePort)
                .authorizes(child: child, root: root, graphRevision: c.graphRevision, port: entry.port,
                            authorized: grant.lease.authorized, live: grant.lease.live(now: now))
        }
        #if YNX_PRIVACY_ACCEPTANCE
        if canaryFilterActive, let grant = proofGrants[token] {
            return ProofFlowBinding(child: grant.child, root: grant.root, graphRevision: grant.lease.graphRevision,
                                    port: grant.lease.scope.routePort)
                .authorizes(child: child, root: root, graphRevision: c.graphRevision, port: entry.port,
                            authorized: grant.lease.authorized, live: grant.lease.live(now: now))
        }
        #endif
        return false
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
    private func flushDeferredFlowDrops() {
        lock.lock(); defer { lock.unlock() }
        dropFlushScheduled = false
        for (id, original) in deferredFlowDrops {
            guard deferredFlowDrops[id]?.flow === original.flow else { continue }
            update(original.flow, using: .drop(), for: .any)
            if deferredFlowDrops[id]?.flow === original.flow { deferredFlowDrops.removeValue(forKey: id) }
        }
    }
    private func revokeRouteProofs(_ c: FilterRunContext) {
        withdrawPublications { $0.owner == c.root.token || $0.reader?.root == c.root.token }
        revokeNormalProofs(root: c.root.token)
        #if YNX_PRIVACY_ACCEPTANCE
        for (token, grant) in proofGrants where grant.root == c.root.token {
            revokeSyntheticProof(token)
        }
        #endif
    }
    private func block(_ c: FilterRunContext, all: Bool) {
        c.rules?.block()
        revokeRouteProofs(c)
        drop(c, scope: all ? .all : .entry)
    }
    // Called with the Provider lock held, before emitting health or granting proof.
    private func refreshEntryFence(_ c: FilterRunContext) {
        guard var active = c.rules, active.fenceIfListenerChanged(listenerGeneration: c.cache.listenerGeneration) else { return }
        c.rules = active
        block(c, all: false)
    }
    private func pinProofEntry(_ c: FilterRunContext, _ entry: FilterEndpoint) -> Bool {
        guard var rules = c.rules else { return false }
        let pinned = rules.pinNymProofEntry(entry, listenerGeneration: c.cache.listenerGeneration)
        c.rules = rules
        if rules.entryLossFenced { block(c, all: false) }
        return pinned
    }
    private func blockCaller(_ caller: PerConnectionControl) {
        for c in contexts.values where c.ownerSession == caller.sessionID {
            block(c, all: false)
            #if YNX_NETWORK_MEASUREMENT && !YNX_PRIVACY_ACCEPTANCE
            revokeNetwork(c.root.token)
            #endif
        }
    }
    private func blockEveryBrowser() {
        lock.lock(); defer { lock.unlock() }
        // Only sleep/wake call this fence. Even a short sleep retires the graph;
        // an old channel cannot re-arm the same epoch before its heartbeat ages out.
        for c in contexts.values { c.graphAuthorityValid = false; block(c, all: true) }
    }
    private func connectionLost(_ session: UUID) {
        lock.lock(); defer { lock.unlock() }
        withdrawPublications { $0.callerSession == session || $0.reader?.session == session }
        normalCaptureLedger.close(session: session)
        normalCaptureSessions.close(session)
        #if !YNX_PRIVACY_ACCEPTANCE
        expireMeasurements(lostSession: session)
        #endif
        #if YNX_NETWORK_MEASUREMENT && !YNX_PRIVACY_ACCEPTANCE
        for reader in measurementWatches.values where reader.proof?.owns(session) == true { endMeasurement(reader) }
        #endif
        revokeNormalProofs(session: session); normalProofConnections.removeValue(forKey: session)
        for c in contexts.values {
            if c.ownerSession == session {
                #if YNX_NETWORK_MEASUREMENT && !YNX_PRIVACY_ACCEPTANCE
                if let reader = measurementWatches[c.root.token] { endMeasurement(reader, controlClosed: true) }
                #endif
                c.ownerSession = nil; block(c, all: true)
            }
            if c.preparationSession == session { c.preparationSession = nil; c.graphAuthorityValid = false; block(c, all: true) }
        }
        #if YNX_PRIVACY_ACCEPTANCE
        #if YNX_SYNTHETIC_PROVIDER_SELF_FAULT
        providerFaultFence.connectionLost(session)
        #endif
        canaries = canaries.filter { $0.value.session != session }
        canaryConnections.removeValue(forKey: session)
        for (token, grant) in proofGrants where grant.lease.parentSession == session || grant.lease.childSession == session {
            revokeSyntheticProof(token)
        }
        #endif
        // Deny-only root contexts remain after IPC loss; no close operation silently unprotects.
    }
    private func checkLiveness() {
        lock.lock(); defer { lock.unlock() }
        withdrawPublications { !$0.live(Self.now) }
        normalCaptureLedger.expire(now: Self.now)
        #if !YNX_PRIVACY_ACCEPTANCE
        expireMeasurements()
        #endif
        for (token, grant) in normalProofGrants {
            guard let c = contexts[grant.root], c.graphAuthorityValid, c.ownerSession != nil, c.preparationSession != nil,
                  c.cache.isCurrent(grant.child), grant.lease.graphRevision == c.graphRevision,
                  grant.lease.childSession == nil || grant.lease.live(now: Self.now) else {
                revokeNormalProof(token); continue
            }
        }
        #if YNX_PRIVACY_ACCEPTANCE
        for (token, grant) in proofGrants where grant.lease.childSession != nil && !grant.lease.live(now: Self.now) {
            revokeSyntheticProof(token)
        }
        #endif
        for c in contexts.values {
            if !c.cache.isCurrent(c.root) || c.rules.map({ Date().timeIntervalSince1970 >= $0.review.expiresAt }) == true { c.graphAuthorityValid = false; block(c, all: true); continue }
            _ = ownerLeaseCurrent(c)
            refreshEntryFence(c)
        }
    }
}

#if YNX_NETWORK_MEASUREMENT && !YNX_PRIVACY_ACCEPTANCE
extension DataProvider {
    fileprivate func measurementProof(_ data:Data, parent:Bool, caller:PerConnectionControl,
                                      reply:(Data?,String?) -> Void) {
        lock.lock(); defer { lock.unlock() }
        var matched: ApprovalWatch?
        do {
            let q = try NormalCaptureWire.decode(RoutedMeasurementProofRequest.self,data)
            let b = q.binding
            try b.validate()
            guard caller.controlEpoch == currentControlEpoch, normalProofFilterActive,
                  b.providerGeneration == generation,
                  let c = contexts.values.first(where: { $0.mode == .nym && $0.runID == b.rootRunID &&
                    $0.epoch == b.epoch && ProtectionLease.hash($0.root.token) == b.rootAuditTokenSHA256 }),
                  measurementRoots.contains(c.root.token), let reader = measurementWatches[c.root.token],
                  let helper = reader.networkGraph?.runtimeHelper, !normalProofKnownTokens.contains(helper.token),
                  caller.sessionID != c.ownerSession, caller.sessionID != c.preparationSession,
                  let connection = caller.normalProofConnection else { throw NetworkMeasurementError.rejected }
            // A malformed request must not revoke a different process's grant.
            let expected: ProcessPin
            if parent {
                guard case .routed(.nym) = caller.role else { throw NetworkMeasurementError.rejected }
                expected = c.root
            } else {
                guard case .nymProof = caller.role else { throw NetworkMeasurementError.rejected }
                expected = helper
            }
            guard q.ownAuditToken == expected.token, caller.pid == expected.pid else { throw NetworkMeasurementError.rejected }
            matched = reader
            let identity = try PublicIdentity.inspectCode(token:expected.token,requirement:caller.role.requirement)
            guard identity.euid == caller.uid, identity.pid == expected.pid, identity.pidVersion == expected.pidVersion,
                  ownerLeaseCurrent(c), c.graphAuthorityValid, c.graphRevision == 3, let rules = c.rules,
                  !rules.connected, !rules.proofBootstrapClosed, !rules.entryLossFenced,
                  rules.review.entries.count == 1, let entry = rules.review.entries.first,
                  let record = reader.measurement, record.first.scopeSHA256 == b.scopeSHA256,
                  let chain = reader.nymChain, chain.requestSHA256 == b.stageSHA256,
                  chain.scope.scopeID == b.scopeID, chain.scope.purpose == b.purpose,
                  q.helperAuditTokenSHA256 == ProtectionLease.hash(helper.token),
                  let slot = rules.review.backends.first(where: { $0.process == helper }),
                  slot.role == "nym-helper", slot.destinations == [entry] else { throw NetworkMeasurementError.rejected }
            if parent && q.operation == "register" {
                guard reader.proof == nil, reader.proofChannels.isEmpty, pinProofEntry(c,entry) else {
                    throw NetworkMeasurementError.rejected
                }
                reader.proof = try ProviderMeasurementProof(q,parent:caller.sessionID,helper:helper,
                    ready:rules.review.entryOwner,port:entry.port,signed:chain.scope,now:Self.now)
            } else {
                guard reader.proof != nil else { throw NetworkMeasurementError.rejected }
                try reader.proof?.accept(q,parent:parent,session:caller.sessionID,now:Self.now)
            }
            reader.proofChannels[caller.sessionID] = connection
            guard let proof = reader.proof, proof.owns(caller.sessionID) else { throw NetworkMeasurementError.rejected }
            let answer = try NormalCaptureWire.encode(RoutedMeasurementProofReply(
                schema:"P05_MEASUREMENT_PROOF_LEASE_V1",nonce:q.nonce,sequence:q.sequence,binding:b,
                helperAuditTokenSHA256:q.helperAuditTokenSHA256,providerSHA256:record.first.binding.providerSHA256,
                graphRevision:c.graphRevision,scope:proof.scope,leaseMilliseconds:750))
            guard ownerLeaseCurrent(c), c.rules?.entryLossFenced == false, proof.current(Self.now)
            else { throw NetworkMeasurementError.rejected }
            reply(answer,nil)
        } catch {
            if let matched { endMeasurement(matched) }
            else {
                for reader in measurementWatches.values where reader.proof?.owns(caller.sessionID) == true {
                    endMeasurement(reader)
                }
            }
            reply(nil,"Measurement proof denied")
        }
    }
    private func beginNetworkPathObservation(_ reader: ApprovalWatch) {
        let monitor = NWPathMonitor()
        reader.monitor = monitor
        monitor.pathUpdateHandler = { [weak self, weak reader, weak monitor] path in
            guard let self, let reader, let monitor else { return }
            defer { reader.pathReady.signal() }
            self.lock.lock(); defer { self.lock.unlock() }
            guard reader.active, reader.monitor === monitor else { return }
            guard path.status == .satisfied, reader.path == nil || reader.path == path else {
                self.endMeasurement(reader); return
            }
            reader.path = path
        }
        monitor.start(queue: DispatchQueue(label: "com.ynx.browser.measurement-path"))
    }
    private func networkCurrent(_ reader: ApprovalWatch) -> Bool {
        guard reader.active, reader.connected, let owner = reader.owner, let record = reader.measurement,
              let lease = reader.networkLease, reader.networkQuestion == lease.questionDigest,
              normalProofFilterActive, currentControlEpoch == reader.epoch, measurementWatches[owner] === reader,
              reader.path?.status == .satisfied, reader.monitor?.currentPath == reader.path,
              lease.current(Self.now, wall: Date().timeIntervalSince1970),
              (lease.captureRetired || (normalCaptureSessions.contains(record.capture) &&
                normalCaptureLedger.rows[record.first.captureID]?.session == record.capture && Self.now < record.captureDeadline)),
              normalCaptureSessions.contains(record.preparation),
              let c = contexts[owner], c.webKitSession == record.rootSession,
              c.preparationSession == record.preparation, c.controlEpoch == reader.epoch,
              c.runID == record.first.runID, c.epoch == record.first.epoch,
              c.mode == record.first.binding.mode, c.mode.rawValue == lease.scope.mode,
              c.root.token == owner, c.cache.isCurrent(c.root) else { return false }
        if c.mode == .nym {
            guard reader.nymChain?.current(now: Self.now, wall: Date().timeIntervalSince1970) == true else { return false }
        }
        if let closing = reader.directoryClosing {
            guard c.mode == .nym, c.graphRevision == 2, lease.captureRetired,
                  reader.networkGraph == nil, c.rules == nil, !c.graphAuthorityValid, c.retained.isEmpty,
                  !retainedFlowOwners.values.contains(where: { $0.root == owner }),
                  !backendOwners.values.contains(owner),
                  closing.current(owner: c.ownerSession, now: Self.now, wall: Date().timeIntervalSince1970)
            else { return false }
        } else if let graph = reader.networkGraph {
            guard let session = c.ownerSession, c.graphAuthorityValid, let rules = c.rules,
                  rules.review.expiresAt > Date().timeIntervalSince1970,
                  Self.now >= c.lastHeartbeat, Self.now - c.lastHeartbeat < 750_000_000 else { return false }
            if c.mode == .nym && lease.scope.purpose == "nym-runtime-proof" {
                guard !rules.connected, !rules.proofBootstrapClosed, !rules.entryLossFenced,
                      rules.sequence == 0, (1...3).contains(c.graphRevision),
                      let helper = graph.runtimeHelper,
                      graph.current(live:c.cache.isCurrent,generation:c.cache.listenerGeneration)
                else { return false }
                if let proof = reader.proof {
                    guard c.graphRevision == 3, proof.helper == helper, proof.current(Self.now),
                          reader.proofChannels[proof.parentSession] != nil,
                          proof.childSession.map({ reader.proofChannels[$0] != nil }) ?? true else { return false }
                }
            } else if c.mode == .nym {
                guard !rules.connected, rules.sequence == 0, (1...2).contains(c.graphRevision) else { return false }
                switch graph.directoryState(live: c.cache.isCurrent) {
                case .running: break
                case .lost: return false
                case .exited:
                    guard c.graphRevision == 2, lease.captureRetired else { return false }
                    // Ordered under the flow lock. A delayed data or complete
                    // callback must not re-authorize the now-retired child.
                    c.graphAuthorityValid = false
                    block(c, all: true)
                    c.rules = nil
                    reader.networkGraph = nil
                    rebuildBackendIndex()
                    reader.directoryClosing = .init(owner: session, graphExpiry: rules.review.expiresAt,
                                                    started: Self.now, wallStarted: Date().timeIntervalSince1970)
                    return networkCurrent(reader)
                }
            } else {
                guard graph.current(live: c.cache.isCurrent, generation: c.cache.listenerGeneration) else { return false }
            }
        } else if c.ownerSession != nil || c.rules != nil || c.graphAuthorityValid { return false }
        // Identity, listener and descriptor reads may outlive the path, proof
        // or signed scope even though the watchdog is waiting for this lock.
        guard reader.connected, reader.path?.status == .satisfied, reader.monitor?.currentPath == reader.path else {
            return false
        }
        let now = Self.now, wall = Date().timeIntervalSince1970
        guard lease.current(now, wall: wall), lease.captureRetired || now < record.captureDeadline,
              reader.nymChain?.current(now: now, wall: wall) != false,
              reader.proof?.current(now) != false else { return false }
        if let owner = c.ownerSession {
            guard now >= c.lastHeartbeat, now - c.lastHeartbeat < 750_000_000 else { return false }
            if let closing = reader.directoryClosing { return closing.current(owner: owner, now: now, wall: wall) }
            return c.graphAuthorityValid && c.rules.map({ wall < $0.review.expiresAt }) == true
        }
        return true
    }
    private func scheduleNetworkEnd(_ reader: ApprovalWatch) -> Bool {
        guard let lease = reader.networkLease, let ns = lease.remaining(Self.now, wall: Date().timeIntervalSince1970),
              ns > 0 else { return false }
        let expected = lease.sequence
        DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + .nanoseconds(ns)) { [weak self, weak reader] in
            guard let self, let reader else { return }
            self.lock.lock(); defer { self.lock.unlock() }
            if reader.active, reader.networkLease?.sequence == expected { self.endMeasurement(reader) }
        }
        return true
    }
    fileprivate func updateMeasurementNetwork(_ bytes: Data, reader: ApprovalWatch, commit: Bool,
                                              reply: (Data?) -> Void) {
        lock.lock(); defer { lock.unlock() }
        do {
            guard let pins = reader.networkPins, let digest = reader.networkQuestion,
                  let observation = reader.measurement, measurementCurrent(reader),
                  observation.first.schema == "P05_MEASUREMENT_NETWORK_REVIEW_1" else {
                throw NetworkMeasurementError.rejected
            }
            if commit {
                guard reader.networkLease == nil, let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String else {
                    throw NetworkMeasurementError.rejected
                }
                let question = observation.first
                let lease = try ProviderNetworkLease(commit: bytes, expectedQuestion: digest,
                    expectedScope: question.scopeSHA256, initialChallenge: question.challenge,
                    binding: question.binding, build: build, pins: pins, started: observation.started,
                    wall: observation.wallStarted.timeIntervalSince1970)
                guard measurementCurrent(reader),
                      question.binding.mode != .nym || question.runID != lease.scope.scopeID,
                      usedNetworkScopeIDs.insert(lease.scope.scopeID).inserted,
                      usedNetworkGrantIDs.insert(lease.grantID).inserted else { throw NetworkMeasurementError.rejected }
                if question.binding.mode == .nym {
                    reader.nymChain = try NymStageChain(scope: lease.scope, generation: generation,
                        audit: question.audit, runID: question.runID, epoch: question.epoch,
                        now: observation.started, wall: observation.wallStarted.timeIntervalSince1970,
                        prior: reader.previousNym)
                    reader.previousNym = nil
                }
                // The client must now retire this exact capture before its
                // original five-second deadline, before any graph can enroll.
                reader.networkLease = lease
            } else {
                guard reader.networkLease?.refresh(bytes, now: Self.now, wall: Date().timeIntervalSince1970) == true else {
                    throw NetworkMeasurementError.rejected
                }
            }
            let answer = Data(ProtectionLease.hash(bytes).utf8)
            guard networkCurrent(reader), scheduleNetworkEnd(reader) else { throw NetworkMeasurementError.rejected }
            reply(answer)
        } catch {
            endMeasurement(reader)
            reply(nil)
        }
    }
    private func revokeNetwork(_ root: Data) {
        if let reader = measurementWatches[root], reader.networkQuestion != nil { endMeasurement(reader) }
    }
}
#endif
