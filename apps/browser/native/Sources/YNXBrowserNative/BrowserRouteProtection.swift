import AppKit
import CryptoKit
import WebKit
import YNXBrowserCore

/// A connected lease is scoped to the last acknowledged local proxy, not every loopback port.
struct ReviewedBrowserRouteEntry: Equatable {
    let endpoint: PrivacyRouteEndpoint
    private let acknowledgement: BackendGraphAcknowledgement
    private let controlGeneration: UInt64
    private let blockedSequence: UInt64

    private struct Review: Decodable {
        struct Owner: Decodable { let auditTokenHex: String }
        struct Entry: Decodable { let host: String; let port: UInt16; let transport: Int32 }
        let entryOwner: Owner
        let entries: [Entry]
    }

    init(review: Data, acknowledgement: BackendGraphAcknowledgement, configuration: RoutedIsolationConfiguration,
         lease: ProtectionLeaseView) throws {
        let graph = try JSONDecoder().decode(Review.self, from: review)
        let hex = Array(graph.entryOwner.auditTokenHex.utf8)
        guard hex.count == 64, hex.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
              graph.entries.count == 1, let entry = graph.entries.first,
              entry.host == "127.0.0.1", entry.port >= 1024, entry.transport == 6,
              acknowledgement.schema == "P05_BACKEND_GRAPH_ACK_V1",
              acknowledgement.mode == configuration.mode, acknowledgement.runID == configuration.runID,
              acknowledgement.epoch == configuration.epoch.uuidString, acknowledgement.graphRevision > 0,
              lease.phase == .blocked, lease.providerGeneration == acknowledgement.providerGeneration,
              lease.routeSequence < UInt64.max else { throw ProtectionLeaseFailure.bindingMismatch }
        var token = Data(capacity: 32)
        for offset in stride(from: 0, to: hex.count, by: 2) {
            let pair = String(decoding: hex[offset..<(offset + 2)], as: UTF8.self)
            guard let byte = UInt8(pair, radix: 16) else { throw ProtectionLeaseFailure.bindingMismatch }
            token.append(byte)
        }
        let tokenSHA256 = SHA256.hash(data: token).map { String(format: "%02x", $0) }.joined()
        guard acknowledgement.backendAuditTokenSHA256.contains(tokenSHA256) else { throw ProtectionLeaseFailure.bindingMismatch }
        endpoint = try PrivacyRouteEndpoint(port: entry.port)
        self.acknowledgement = acknowledgement
        controlGeneration = lease.generation
        blockedSequence = lease.routeSequence
    }

    func matches(_ lease: ProtectionLeaseView, connected: Bool) -> Bool {
        lease.generation == controlGeneration && lease.providerGeneration == acknowledgement.providerGeneration
            && lease.phase == (connected ? .routeEntryConnected : .blocked)
            && lease.routeSequence == blockedSequence + (connected ? 1 : 0)
    }
}

/// The dedicated Native route process owns this client for its whole lifetime. A live XPC
/// health lease never substitutes for the separately required OS isolation admission.
@MainActor final class BrowserRouteProtection {
    private let client: RoutedIsolationClient
    private let configuration: RoutedIsolationConfiguration
    private var preparation: RoutedRootPreparation?
    private var preparing = false
    private var reviewingGraph = false
    private var reviewedEntry: ReviewedBrowserRouteEntry?
    private var productionQualification: RoutedProductionQualification?
    private var measurement: ControlledNetworkMeasurement?
    private var measuredPeers = false
    private var directoryStageBytes: Data?
    private var observedNymExit: OwnedBackendStartGate?
    private var measuredProof: RoutedMeasurementProofParentRegistration?
    private var registeringMeasuredProof = false
    private var measuredGET: MeasuredHTTPS?
    private var normalProofRegistrations: [RoutedNormalProofParentRegistration] = []
    private(set) var qualificationFailure: RoutedQualificationFailure?
    private let content = RoutedContentLifetime()
    private var powerObservers: [NSObjectProtocol] = []
    #if YNX_PRIVACY_ACCEPTANCE
    private var syntheticAuthority: SyntheticTrialAuthority?
    private var syntheticRules: WKContentRuleList?
    private var syntheticRuleStore: WKContentRuleListStore?
    private var syntheticRuleID: String?
    /// A signed, bounded synthetic experiment is separate from production release admission.
    /// The same client, Root preparation and epoch remain owned through both actual canaries.
    static func prepareAcceptance(mode: PrivacyRouteMode, runID: String, inputs: ProtectedAcceptanceTrialInputs,
                                  onLeaseLost: @escaping @MainActor (ProtectionLeaseFailure) -> Void) async throws -> (BrowserRouteProtection, SyntheticTrialAuthority) {
        try SyntheticTrialAuthority.signingPreflight() // Before inputs, Root IPC, sockets or WK.
        let owner = try BrowserRouteProtection(mode: mode, runID: runID, onLeaseLost: onLeaseLost)
        do {
            let prepared = try await RoutedRootPreparation.begin(configuration: owner.configuration)
            owner.preparation = prepared
            let authority = try await SyntheticTrialAuthority.begin(configuration: owner.configuration,
                preparation: prepared, client: owner.client, manifestURL: inputs.manifestURL,
                expectedManifestSHA256: inputs.expectedManifestSHA256,
                bootstrapSHA256: inputs.expectedBootstrapSHA256, profileID: "synthetic-" + runID)
            owner.syntheticAuthority = authority
            try authority.installRevocationHandler { [weak owner] in owner?.content.invalidate() }
            _ = try await ProtectedSyntheticCanary.run(authority: authority)
            try owner.requireSyntheticTrialAuthority(authority)
            try await owner.prepareSyntheticResourceRules(authority: authority, directory: inputs.manifestURL.deletingLastPathComponent())
            return (owner, authority)
        } catch { owner.close(); throw error }
    }
    func requireSyntheticTrialAuthority(_ authority: SyntheticTrialAuthority) throws {
        guard syntheticAuthority === authority, !content.invalidated,
              authority.controlClient === client, authority.preparation === preparation,
              authority.configuration.mode == configuration.mode,
              authority.configuration.runID == configuration.runID,
              authority.configuration.epoch == configuration.epoch,
              authority.configuration.expectedBrowserSHA256 == configuration.expectedBrowserSHA256 else { throw PrivacyRouteError.stale }
        try authority.verify(binding: authority.binding)
        try authority.authorizeBackendPreparation(mode: configuration.mode)
    }
    func beginBackendPreparation(qualifiedTrial authority: SyntheticTrialAuthority) async throws -> RoutedRootPreparation {
        try requireSyntheticTrialAuthority(authority)
        guard let preparation, !preparing, client.current.phase == .idle else { throw PrivacyRouteError.blocked }
        return preparation
    }
    func connectReadyBackend(provider: any PrivacyRouteProvider, explicitUserAction: UUID,
                             qualifiedTrial authority: SyntheticTrialAuthority) async throws {
        try requireSyntheticTrialAuthority(authority)
        guard await provider.status() == .connected else { throw PrivacyRouteError.blocked }
        try requireSyntheticTrialAuthority(authority)
        let connected = try await client.connect(userActionID: explicitUserAction)
        guard connected.phase == .routeEntryConnected else { await client.block(); throw PrivacyRouteError.blocked }
        try await authority.confirmRouteBinding()
        _ = try authority.requireLive()
    }
    func authorizeSyntheticRequest() throws {
        guard let syntheticAuthority else { throw PrivacyRouteError.blocked }
        try requireSyntheticTrialAuthority(syntheticAuthority)
        _ = try syntheticAuthority.requireLive()
    }
    func makeSyntheticWebView(endpoint: PrivacyRouteEndpoint) throws -> WKWebView {
        try authorizeSyntheticRequest()
        guard let syntheticAuthority else { throw PrivacyRouteError.blocked }
        try syntheticAuthority.validateEndpoint(endpoint, binding: syntheticAuthority.binding)
        guard let syntheticRules else { throw PrivacyRouteError.blocked }
        let configuration = try TorRoutedWebViewFactory.configurationForControlledProbe(port: endpoint.port)
        configuration.userContentController.add(syntheticRules)
        let view = WKWebView(frame: .zero, configuration: configuration)
        content.views.add(view)
        return view
    }
    private func prepareSyntheticResourceRules(authority: SyntheticTrialAuthority, directory: URL) async throws {
        try requireSyntheticTrialAuthority(authority)
        let root = directory.appendingPathComponent("webkit-rules-" + configuration.epoch.uuidString, isDirectory: true)
        guard !FileManager.default.fileExists(atPath: root.path) else { throw PrivacyRouteError.stale }
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        let store = WKContentRuleListStore(url: root)!
        let id = "p05-synthetic-" + configuration.epoch.uuidString
        let paths = NSRegularExpression.escapedPattern(for: authority.scope.noncePrefix)
        let probes = "(baseline|fault-retry|user-retry)-(https|long-wss|stream-download|redirect-same|redirect-cross|redirect-http|cross-origin|plain-ws)"
        var rules: [[String: Any]] = [["trigger": ["url-filter": "^(https?|wss?)://"], "action": ["type": "block"]]]
        for origin in authority.scope.origins {
            guard let host = origin.host else { throw PrivacyRouteError.unsafeTarget }
            let filter = "^(https|wss)://" + NSRegularExpression.escapedPattern(for: host) + paths + "[A-Za-z0-9/_-]+\\?probe=" + probes + "$"
            rules.append(["trigger": ["url-filter": filter, "url-filter-is-case-sensitive": true], "action": ["type": "ignore-previous-rules"]])
        }
        let bytes = try JSONSerialization.data(withJSONObject: rules)
        let list: WKContentRuleList = try await withCheckedThrowingContinuation { continuation in
            store.compileContentRuleList(forIdentifier: id, encodedContentRuleList: String(decoding: bytes, as: UTF8.self)) { list, error in
                if let list, error == nil { continuation.resume(returning: list) }
                else { continuation.resume(throwing: error ?? PrivacyRouteError.blocked) }
            }
        }
        try requireSyntheticTrialAuthority(authority)
        syntheticRuleStore = store; syntheticRuleID = id; syntheticRules = list
    }
    #endif
    convenience init(mode: PrivacyRouteMode, onLeaseLost: @escaping @MainActor (ProtectionLeaseFailure) -> Void) throws {
        let qualification = try RoutedProductionQualification.acquireCurrent(mode: mode)
        try self.init(mode: mode, qualification: qualification, onLeaseLost: onLeaseLost)
    }
    static func acquire(mode: PrivacyRouteMode, onLeaseLost: @escaping @MainActor (ProtectionLeaseFailure) -> Void) async throws -> BrowserRouteProtection {
        let qualification = try await RoutedProductionQualification.acquireForWindow(mode: mode)
        do {
            try Task.checkCancellation()
            return try BrowserRouteProtection(mode: mode, qualification: qualification, onLeaseLost: onLeaseLost)
        } catch { qualification.revoke(.closed); throw error }
    }
    private convenience init(mode: PrivacyRouteMode, qualification: RoutedProductionQualification,
                             onLeaseLost: @escaping @MainActor (ProtectionLeaseFailure) -> Void) throws {
        // Normal intake precedes Root/control construction. The separate compiled
        // QA canary path deliberately uses the private identity constructor below.
        try self.init(configuration: qualification.isolationConfiguration, onLeaseLost: onLeaseLost)
        productionQualification = qualification
        do {
            try qualification.requireCurrent(mode: mode, configuration: configuration)
            try qualification.installRevocationHandler { [weak self, weak qualification] in self?.invalidateProductionQualification(qualification?.failure ?? .revoked) }
        } catch { close(); throw error }
    }
    static func controlled(_ scope: ControlledNetworkMeasurement,
                           onLeaseLost: @escaping @MainActor (ProtectionLeaseFailure) -> Void) throws -> BrowserRouteProtection {
        try scope.requireLive()
        let owner = try BrowserRouteProtection(configuration:scope.preparation.configuration, onLeaseLost:onLeaseLost)
        owner.measurement = scope
        do {
            try scope.installCancellation { [weak owner] in owner?.close() }
            return owner
        } catch { owner.close(); throw error }
    }
    private func liveMeasurement() throws -> ControlledNetworkMeasurement {
        try Task.checkCancellation()
        guard let measurement, productionQualification == nil, qualificationFailure == nil,
              !content.invalidated, measurement.preparation.configuration.runID == configuration.runID,
              measurement.preparation.configuration.epoch == configuration.epoch
        else { throw ProtectionLeaseFailure.bindingMismatch }
        try measurement.requireLive()
        try measurement.preparation.requireValidPreparation()
        return measurement
    }
    func requireMeasurementBackendStartup(mode: PrivacyRouteMode) throws {
        guard configuration.mode == (mode == .tor ? .tor : .nym) else { throw ProtectionLeaseFailure.bindingMismatch }
        _ = try liveMeasurement()
    }
    func measurementOperation() throws -> String { try liveMeasurement().operation }
    func measurementRunID() throws -> String { try liveMeasurement().preparation.configuration.runID }
    func measurementScopeID() throws -> UUID { try liveMeasurement().scopeID }
    func measurementComponents() throws -> [String:String] { try liveMeasurement().components }
    func measurementDestination() throws -> (host:String,responseSHA256:String) {
        let current = try liveMeasurement()
        return (current.host,current.bodyDigest)
    }
    func requireMeasurementPeers(_ peers:[String]) throws {
        try liveMeasurement().requirePeers(peers)
        measuredPeers = true
    }
    func beginMeasurementBackendPreparation(onAcknowledged:(RoutedRootPreparation) -> Void) async throws -> RoutedRootPreparation {
        let current = try liveMeasurement()
        guard current.operation == "single-https-get", configuration.mode == .tor,
              measuredPeers, preparation == nil, !preparing, client.current.phase == .idle else {
            throw ProtectionLeaseFailure.bindingMismatch
        }
        let original = current.preparation
        preparation = original
        onAcknowledged(original)
        return original
    }
    func beginMeasurementDirectory(stage: NymMeasurementStageRequest,
                                  onAcknowledged:(RoutedRootPreparation) -> Void) async throws -> RoutedRootPreparation {
        let current = try liveMeasurement()
        guard current.operation == "nym-directory-only", configuration.mode == .nym,
              preparation == nil, !preparing, client.current.phase == .idle,
              stage.scopeID == current.scopeID.uuidString.lowercased(), stage.stageNonce == configuration.runID,
              stage.sequence == 1, stage.stage == .directory,
              stage.operationArguments == ["ynx-reviewed-directory"], stage.components == current.components,
              measuredPeers, !(try stage.encoded()).isEmpty else { throw ProtectionLeaseFailure.bindingMismatch }
        try current.requirePeers(stage.numericPeers)
        directoryStageBytes = try stage.encoded()
        preparation = current.preparation
        onAcknowledged(current.preparation)
        return current.preparation
    }
    func beginMeasurementNymStage(stage:NymMeasurementStageRequest,priorClosure:RootControlClosureReceipt,
                                  onAcknowledged:(RoutedRootPreparation) -> Void) async throws -> RoutedRootPreparation {
        let grant = try liveMeasurement()
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys,.withoutEscapingSlashes]
        let closureSHA = SHA256.hash(data:try encoder.encode(priorClosure)).map { String(format:"%02x",$0) }.joined()
        guard configuration.mode == .nym, grant.operation == stage.measurementPurpose, stage.stage != .directory,
              try stage.continuationBinding() == grant.authorizedNymStage, measuredPeers,
              stage.scopeID == grant.scopeID.uuidString.lowercased(), stage.stageNonce == configuration.runID,
              stage.components == grant.components, stage.previousRootClosureSHA256 == closureSHA,
              let receipt = grant.preparation.receipt, priorClosure.mode == .nym,
              priorClosure.schema == "P05_OBSERVED_CONTROL_CLOSURE_V1",
              priorClosure.providerGeneration == receipt.providerGeneration,
              priorClosure.rootAuditTokenSHA256 == receipt.rootAuditTokenSHA256,
              priorClosure.runID != receipt.runID, priorClosure.epoch != receipt.epoch,
              priorClosure.state == .closedDenyOnly, priorClosure.ownerControlClosed,
              priorClosure.preparationControlClosed, preparation == nil, !preparing,
              client.current.phase == .idle, directoryStageBytes == nil else {
            throw ProtectionLeaseFailure.bindingMismatch
        }
        try grant.requirePeers(stage.numericPeers)
        directoryStageBytes = try stage.encoded()
        preparation = grant.preparation
        onAcknowledged(grant.preparation)
        return grant.preparation
    }
    private func checkFiniteChild(_ stage:NymMeasurementStageRequest,_ gate:OwnedBackendStartGate,
                                  _ exit:BackendProcessExit) throws -> RoutedRootPreparation {
        let active = try liveMeasurement()
        guard stage.stage != .runtime, active.operation == stage.measurementPurpose, configuration.mode == .nym,
              preparation === active.preparation, try stage.encoded() == directoryStageBytes,
              stage.stageNonce == configuration.runID, content.backends.count == 1, content.backends.first === gate,
              exit.pid > 0, exit.pid == gate.prepared?.pid, exit.childReaped, exit.code == 0, exit.signal == nil,
              let original = gate.observedExit, original.pid == exit.pid, original.code == exit.code,
              original.childReaped, original.signal == nil,
              try client.requireLiveControlLease().phase == .blocked else { throw ProtectionLeaseFailure.bindingMismatch }
        return active.preparation
    }
    // The signed helper's wait status and the Provider's NOTE_EXIT observation
    // have independent ordering. Neither observation can stand in for the other.
    func observeNymStageExit(stage:NymMeasurementStageRequest,gate:OwnedBackendStartGate,
                             exit:BackendProcessExit) async throws {
        let owner = try checkFiniteChild(stage,gate,exit)
        guard observedNymExit == nil else { throw ProtectionLeaseFailure.bindingMismatch }
        try await RootClosureObserver.awaitNymChildExit(preparation:owner)
        guard observedNymExit == nil, try checkFiniteChild(stage,gate,exit) === owner else {
            throw ProtectionLeaseFailure.bindingMismatch
        }
        observedNymExit = gate
    }
    func sealDirectory(stage:NymMeasurementStageRequest,gate:OwnedBackendStartGate,exit:BackendProcessExit) throws {
        guard stage.stage == .directory else { close(); throw ProtectionLeaseFailure.bindingMismatch }
        try sealNymStage(stage:stage,gate:gate,exit:exit)
    }
    func sealNymStage(stage:NymMeasurementStageRequest,gate:OwnedBackendStartGate,exit:BackendProcessExit) throws {
        defer { close() }
        guard observedNymExit === gate else { throw ProtectionLeaseFailure.bindingMismatch }
        _ = try checkFiniteChild(stage,gate,exit)
        directoryStageBytes = nil
        observedNymExit = nil
        // The operation owns this reaped child through the final stdout drain
        // and Root closure check. A second stop could race its EOF observation.
        content.backends.removeAll()
    }

    func measurementProofBinding(profileID:String,profileSHA256:String,proofRunID:String) throws -> RoutedMeasurementProofBinding {
        let grant = try liveMeasurement()
        guard configuration.mode == .nym, grant.operation == "nym-runtime-proof", measuredPeers,
              preparation === grant.preparation, let receipt = grant.preparation.receipt,
              let request = directoryStageBytes, proofRunID == grant.scopeID.uuidString.lowercased(),
              let signed = grant.authorizedNymStage,
              let stage = try JSONSerialization.jsonObject(with:signed) as? [String:Any],
              stage["profileID"] as? String == profileID, stage["profileSHA256"] as? String == profileSHA256
        else { throw RoutedNormalProofFailure.invalidBinding }
        let digest = SHA256.hash(data:request).map { String(format:"%02x",$0) }.joined()
        return try RoutedMeasurementProofBinding(purpose:grant.operation,rootRunID:receipt.runID,
            epoch:receipt.epoch,providerGeneration:receipt.providerGeneration,
            rootAuditTokenSHA256:receipt.rootAuditTokenSHA256,scopeID:proofRunID,
            scopeSHA256:grant.scopeDigest,stageSHA256:digest)
    }
    func registerMeasurementProof(binding:RoutedMeasurementProofBinding, proofURL:URL,responseSHA256:String,
                                  helper:PreparedBackendIdentity,readyBackend:OwnedBackendStartGate)
        async throws -> RoutedMeasurementProofParentRegistration {
        let active = try liveMeasurement()
        guard measuredProof == nil, !registeringMeasuredProof, let entry = reviewedEntry,
              entry.matches(try client.requireLiveControlLease(),connected:false),
              let signed = active.authorizedNymStage,
              let stage = try JSONSerialization.jsonObject(with:signed) as? [String:Any],
              let profile = stage["profileID"] as? String, let sha = stage["profileSHA256"] as? String,
              stage["socksPort"] as? UInt16 == entry.endpoint.port,
              try measurementProofBinding(profileID:profile,profileSHA256:sha,proofRunID:binding.scopeID) == binding,
              content.backends.contains(where: { $0 === readyBackend }),
              content.backends.contains(where: { $0 !== readyBackend && $0.prepared?.pid == helper.pid })
        else { throw RoutedNormalProofFailure.invalidBinding }
        registeringMeasuredProof = true
        defer { registeringMeasuredProof = false }
        let authority = try await RoutedMeasurementProofParentRegistration.register(grant:active,client:client,
            binding:binding,proofURL:proofURL,responseSHA256:responseSHA256,helper:helper,readyBackend:readyBackend)
        do {
            guard try liveMeasurement() === active, entry == reviewedEntry,
                  entry.matches(try client.requireLiveControlLease(),connected:false) else {
                throw RoutedNormalProofFailure.revoked
            }
            measuredProof = authority
            return authority
        } catch { authority.close(); close(); throw error }
    }
    func connectMeasurementReadyBackend(provider:any PrivacyRouteProvider,explicitUserAction:UUID) async throws {
        try requireMeasurementBackendStartup(mode:provider.mode)
        guard configuration.mode == .tor, try liveMeasurement().operation == "single-https-get",
              try measurementScopeID() == explicitUserAction, let entry = reviewedEntry,
              entry.matches(try client.requireLiveControlLease(),connected:false),
              await provider.status() == .connected else { throw ProtectionLeaseFailure.providerBlocked }
        try requireMeasurementBackendStartup(mode:provider.mode)
        guard entry == reviewedEntry,entry.matches(try client.requireLiveControlLease(),connected:false)
        else { throw ProtectionLeaseFailure.staleReply }
        let connected = try await client.connect(userActionID:explicitUserAction)
        try requireMeasurementBackendStartup(mode:provider.mode)
        guard entry == reviewedEntry,entry.matches(connected,connected:true)
        else { close(); throw ProtectionLeaseFailure.staleReply }
    }
    func measureResponse(endpoint:PrivacyRouteEndpoint) async throws -> Data {
        let current = try liveMeasurement()
        guard measuredGET == nil, let entry = reviewedEntry, entry.endpoint == endpoint,
              entry.matches(try client.requireLiveControlLease(),connected:true) else { throw ProtectionLeaseFailure.bindingMismatch }
        try current.consumeRequest()
        let operation = MeasuredHTTPS()
        measuredGET = operation
        do {
            let response = try await operation.get(port:endpoint.port,host:current.host,
                scopeID:current.scopeID,responseSHA256:current.bodyDigest)
            guard try liveMeasurement() === current, entry == reviewedEntry,
                  entry.matches(try client.requireLiveControlLease(),connected:true) else { throw ProtectionLeaseFailure.staleReply }
            return response
        } catch { close(); throw error }
    }
    func makeSession(provider: any PrivacyRouteProvider) throws -> PrivacyRouteSession {
        try requireBackendStartupQualification(mode: provider.mode)
        guard let qualification = productionQualification else { throw RoutedQualificationFailure.qualificationIssuerNotSupplied }
        let session = PrivacyRouteSession(provider: provider, qualification: .success(qualification))
        if let failure = session.qualificationFailure { throw failure }
        return session
    }
    private func requireProductionQualification() throws {
        do {
            if let qualificationFailure { throw qualificationFailure }
            guard !content.invalidated else { throw RoutedQualificationFailure.closed }
            guard let qualification = productionQualification else { throw RoutedQualificationFailure.qualificationIssuerNotSupplied }
            try qualification.requireCurrent(mode: configuration.mode == .tor ? .tor : .nym, configuration: configuration)
        } catch {
            let failure = (error as? RoutedQualificationFailure) ?? .invalidSignature
            invalidateProductionQualification(failure); throw failure
        }
    }
    /// Normal backend startup uses the qualification owned by THIS process and epoch.
    /// Global admission diagnostics and synthetic canary authority cannot satisfy it.
    /// This check never creates a Root, enrolls a backend or supplies an admission value.
    func requireBackendStartupQualification(mode: PrivacyRouteMode) throws {
        if let qualificationFailure { throw qualificationFailure }
        guard !content.invalidated else { throw RoutedQualificationFailure.closed }
        guard configuration.mode == (mode == .tor ? .tor : .nym) else { throw RoutedQualificationFailure.wrongMode }
        try requireProductionQualification()
    }
    func normalProofBinding(profileID: String, profileSHA256: String, proofRunID: String) throws -> RoutedNormalProofBinding {
        try requireBackendStartupQualification(mode: .nym)
        guard let productionQualification, let preparation else { throw RoutedNormalProofFailure.revoked }
        return try RoutedNormalProofParentRegistration.makeBinding(qualification: productionQualification,
            preparation: preparation, client: client, profileID: profileID, profileSHA256: profileSHA256, proofRunID: proofRunID)
    }
    func registerNormalProof(binding: RoutedNormalProofBinding, proofURL: URL, responseSHA256: String,
                             helper: PreparedBackendIdentity, readyBackend: OwnedBackendStartGate) async throws -> RoutedNormalProofParentRegistration {
        let expected = try normalProofBinding(profileID: binding.profileID, profileSHA256: binding.profileSHA256, proofRunID: binding.proofRunID)
        guard binding == expected, let productionQualification, let preparation else { throw RoutedNormalProofFailure.invalidBinding }
        let registered = try await RoutedNormalProofParentRegistration.register(qualification: productionQualification,
            preparation: preparation, client: client, binding: binding, proofURL: proofURL, responseSHA256: responseSHA256,
            helper: helper, readyBackend: readyBackend)
        do {
            try requireBackendStartupQualification(mode: .nym)
            guard self.preparation === preparation else { throw RoutedNormalProofFailure.revoked }
            normalProofRegistrations.append(registered)
            return registered
        } catch { registered.close(); throw error }
    }
    private func invalidateProductionQualification(_ failure: RoutedQualificationFailure) {
        if qualificationFailure == nil { qualificationFailure = failure }
        content.invalidate() // Same synchronous WK/download/backend revocation chain.
        client.close()      // A healthy control lease cannot outlive lost static qualification.
    }
    private func requireBootstrapQualification() throws {
        if measurement != nil {
            let active = try liveMeasurement()
            guard measuredPeers, preparation === active.preparation else { throw ProtectionLeaseFailure.bindingMismatch }
            return
        }
        #if YNX_PRIVACY_ACCEPTANCE
        if let syntheticAuthority { try requireSyntheticTrialAuthority(syntheticAuthority); return }
        #endif
        try requireProductionQualification()
    }
    #if YNX_PRIVACY_ACCEPTANCE
    /// A run is a public correlation nonce, never authority. Only the separate acceptance build
    /// can retain that nonce over explicit recovery; every object still gets a fresh epoch and
    /// must obtain all real provider acknowledgements and independent platform admission.
    convenience init(acceptanceMode mode: PrivacyRouteMode, reviewedRunID: String, onLeaseLost: @escaping @MainActor (ProtectionLeaseFailure) -> Void) throws {
        guard reviewedRunID.range(of: "^[a-z0-9-]{1,40}$", options: .regularExpression) != nil else { throw ProtectionLeaseFailure.invalidConfiguration }
        try self.init(mode: mode, runID: reviewedRunID, onLeaseLost: onLeaseLost)
    }
    private convenience init(mode: PrivacyRouteMode, runID: String, onLeaseLost: @escaping @MainActor (ProtectionLeaseFailure) -> Void) throws {
        guard let executable = Bundle.main.executableURL else { throw ProtectionLeaseFailure.identityUnavailable }
        let digest = SHA256.hash(data: try Data(contentsOf: executable)).map { String(format: "%02x", $0) }.joined()
        let configuration = try RoutedIsolationConfiguration(
            teamIdentifier: Bundle.main.object(forInfoDictionaryKey: "YNXReviewedTeamIdentifier") as? String ?? "NOT_CONFIGURED",
            mode: mode == .tor ? .tor : .nym, runID: runID, epoch: UUID(), expectedBrowserSHA256: digest)
        try self.init(configuration: configuration, onLeaseLost: onLeaseLost)
    }
    #endif
    private init(configuration: RoutedIsolationConfiguration, onLeaseLost: @escaping @MainActor (ProtectionLeaseFailure) -> Void) throws {
        self.configuration = configuration
        guard Bundle.main.bundleIdentifier == configuration.mode.bundleIdentifier else { throw ProtectionLeaseFailure.wrongApplicationInstance }
        let content = self.content
        client = RoutedIsolationClient(configuration: configuration) { failure in
            content.invalidate() // Synchronous Native teardown precedes the owner's async stop.
            onLeaseLost(failure)
        }
        content.onInvalidate = { [weak self] in
            guard let self else { return }
            let currentMeasurement = self.measurement
            self.measurement = nil
            self.measuredGET?.cancel()
            self.measuredProof?.close()
            self.measuredProof = nil
            self.observedNymExit = nil
            self.directoryStageBytes = nil
            currentMeasurement?.close()
            let proofs = self.normalProofRegistrations; self.normalProofRegistrations.removeAll()
            for proof in proofs { proof.close() }
            let prepared = self.preparation; self.preparation = nil
            prepared?.close()
            #if YNX_PRIVACY_ACCEPTANCE
            let authority = self.syntheticAuthority; self.syntheticAuthority = nil
            authority?.revoke()
            #endif
        }
        let center = NSWorkspace.shared.notificationCenter
        for name in [NSWorkspace.willSleepNotification, NSWorkspace.didWakeNotification] {
            let observer = center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                // The observer runs on the main queue. Retire this owner before returning.
                MainActor.assumeIsolated { self?.client.invalidateForSystemSleep() }
            }
            powerObservers.append(observer)
        }
    }
    /// All offline artifact/profile/peer validation precedes this call. A deny-only Root fence
    /// must be acknowledged before any owned backend child may be prepared, never after launch.
    func beginBackendPreparation(onAcknowledged: (RoutedRootPreparation) -> Void) async throws -> RoutedRootPreparation {
        try requireProductionQualification()
        guard preparation == nil, !preparing, !content.invalidated,
              client.current.phase == .idle else { throw PrivacyRouteError.blocked }
        preparing = true; defer { preparing = false }
        let prepared = try await RoutedRootPreparation.begin(configuration: configuration)
        // Cleanup owns an acknowledged root even if authority expired while IPC was pending.
        onAcknowledged(prepared)
        do {
            try requireProductionQualification()
            guard let productionQualification else { throw RoutedQualificationFailure.closed }
            try productionQualification.requireSameProvider(prepared.receipt)
        }
        catch { prepared.close(); throw error }
        guard !content.invalidated, client.current.phase == .idle, preparation == nil else { prepared.close(); throw PrivacyRouteError.stale }
        preparation = prepared
        return prepared
    }
    /// Before enrollment only the acknowledged deny-only root and suspended children exist.
    /// This checks preparation ownership without opening a control lease or releasing a child.
    func requirePendingBackendEnrollment(_ candidate: RoutedRootPreparation) throws {
        try requireBootstrapQualification()
        guard !content.invalidated, preparation === candidate, client.current.phase == .idle else {
            throw PrivacyRouteError.stale
        }
        try candidate.requireValidPreparation()
    }
    /// Live suspended child pins form the first full graph. Enrollment remains BLOCKED; a
    /// genuine provider acknowledgement, not a local Boolean, permits the next startup step.
    func enrollBootstrapGraph(review: Data) async throws -> BackendGraphAcknowledgement {
        try requireBootstrapQualification()
        guard let preparation else { throw PrivacyRouteError.blocked }
        let enrolled = try await client.enroll(backendReviewJSON: review)
        try requireBootstrapQualification()
        guard enrolled.phase == .blocked else { await client.block(); throw PrivacyRouteError.blocked }
        try preparation.bindControlLease(client)
        // Initial graph may still have a suspended entry owner with no allowed peers.
        // Only the final reviewed graph is eligible for production window binding.
        return try await acknowledgeGraph(review, preparation: preparation, bindEntry: false)
    }
    func updateBootstrapGraph(review: Data) async throws -> BackendGraphAcknowledgement {
        try requireBootstrapQualification()
        if let active = measurement, !["single-https-get","nym-runtime-proof"].contains(active.operation) {
            close(); throw ProtectionLeaseFailure.bindingMismatch
        }
        guard let preparation, try client.requireLiveControlLease().phase == .blocked else { throw PrivacyRouteError.blocked }
        return try await acknowledgeGraph(review, preparation: preparation, bindEntry: productionQualification != nil || measurement != nil)
    }
    private func acknowledgeGraph(_ review: Data, preparation: RoutedRootPreparation, bindEntry: Bool) async throws -> BackendGraphAcknowledgement {
        guard !reviewingGraph else { close(); throw PrivacyRouteError.stale }
        reviewingGraph = true
        defer { reviewingGraph = false }
        reviewedEntry = nil
        do {
            let acknowledgement = try await preparation.reviewBootstrapBackendGraph(backendReviewJSON: review)
            try requireBootstrapQualification()
            guard self.preparation === preparation else { throw PrivacyRouteError.stale }
            if bindEntry {
                reviewedEntry = try .init(review: review, acknowledgement: acknowledgement, configuration: configuration,
                                          lease: client.requireLiveControlLease())
            }
            return acknowledgement
        } catch { close(); throw error }
    }
    var bootstrapControlLease: ProtectionLeaseView { get throws { try requireBootstrapQualification(); return try client.requireLiveControlLease() } }
    func trackBackendGate(_ gate: OwnedBackendStartGate) {
        guard !content.invalidated else { Task { await gate.stop() }; return }
        content.backends.append(gate)
    }
    /// The backend's actual official bootstrap/readiness owner must finish first. No WebKit or
    /// download admission follows from a listener, graph ACK or healthy blocked lease alone.
    func connectReadyBackend(provider: any PrivacyRouteProvider, explicitUserAction: UUID) async throws {
        try requireBackendStartupQualification(mode: provider.mode)
        guard let entry = reviewedEntry, entry.matches(try client.requireLiveControlLease(), connected: false),
              await provider.status() == .connected else { throw PrivacyRouteError.blocked }
        try requireBackendStartupQualification(mode: provider.mode)
        guard entry == reviewedEntry, entry.matches(try client.requireLiveControlLease(), connected: false) else { throw PrivacyRouteError.stale }
        let connected = try await client.connect(userActionID: explicitUserAction)
        try requireProductionQualification()
        guard entry == reviewedEntry, entry.matches(connected, connected: true) else { close(); throw PrivacyRouteError.stale }
    }
    func makeWebView(endpoint: PrivacyRouteEndpoint) throws -> WKWebView {
        try authorizeNewRequest()
        guard endpoint == reviewedEntry?.endpoint else { close(); throw ProtectionLeaseFailure.bindingMismatch }
        guard let qualification = productionQualification else { throw RoutedQualificationFailure.qualificationIssuerNotSupplied }
        let view = try TorRoutedWebViewFactory.makeWebView(endpoint: endpoint, admission: qualification.admission, protection: client)
        do { try authorizeNewRequest() }
        catch { view.stopLoading(); throw error }
        content.views.add(view)
        return view
    }
    func authorizeNewRequest() throws {
        try requireProductionQualification()
        let lease = try client.requireLiveControlLease()
        guard reviewedEntry?.matches(lease, connected: true) == true else { close(); throw ProtectionLeaseFailure.bindingMismatch }
    }
    func close() {
        reviewedEntry = nil
        let qualification = productionQualification; productionQualification = nil
        qualification?.revoke(.closed)
        content.invalidate()
        preparation?.close(); preparation = nil
        for observer in powerObservers { NSWorkspace.shared.notificationCenter.removeObserver(observer) }
        powerObservers.removeAll()
        client.close()
        #if YNX_PRIVACY_ACCEPTANCE
        syntheticRules = nil
        if let syntheticRuleID { syntheticRuleStore?.removeContentRuleList(forIdentifier: syntheticRuleID) { _ in } }
        syntheticRuleStore = nil; syntheticRuleID = nil
        #endif
    }
    /// A routed download delegate must retain this generation and commit only after a matching
    /// completion. Ordinary BrowserController downloads never enter this dedicated owner.
    func registerDownload(_ download: WKDownload) throws -> UInt64 {
        try authorizeOwnedDownload()
        guard !content.invalidated else { throw PrivacyRouteError.stale }
        content.downloads.insert(ObjectIdentifier(download))
        return content.generation
    }
    func finishDownload(_ download: WKDownload, generation: UInt64) throws {
        guard generation == content.generation,
              content.downloads.remove(ObjectIdentifier(download)) != nil else { throw PrivacyRouteError.stale }
        try authorizeOwnedDownload()
    }
    private func authorizeOwnedDownload() throws {
        #if YNX_PRIVACY_ACCEPTANCE
        if syntheticAuthority != nil { try authorizeSyntheticRequest(); return }
        #endif
        try authorizeNewRequest()
    }
    func forgetDownload(_ download: WKDownload) { content.downloads.remove(ObjectIdentifier(download)) }
    @discardableResult
    func observePageInvalidation(_ withdraw: @escaping @MainActor () -> Void) throws -> UUID {
        try content.observe(withdraw)
    }
    func forgetPageInvalidation(_ id: UUID) {
        content.forget(id)
    }

    #if YNX_PRIVACY_ACCEPTANCE
    /// Capture the real control object before fault injection; local teardown is not a closure ACK.
    func acceptancePreparationForClosure() throws -> RoutedRootPreparation {
        try authorizeOwnedDownload()
        guard let preparation else { throw PrivacyRouteError.blocked }
        return preparation
    }
    func acceptanceOwnedBackendGates() -> [OwnedBackendStartGate] { content.backends }
    /// Observation binding for a separately built acceptance consumer. This is deliberately
    /// unavailable to the normal application and never changes platform or control admission.
    func acceptanceBinding(manifestSHA256: String, bootstrapSHA256: String) throws -> [String: String] {
        try authorizeOwnedDownload()
        guard [manifestSHA256, bootstrapSHA256].allSatisfy({ $0.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil }),
              let generation = try client.requireLiveControlLease().providerGeneration else { throw PrivacyRouteError.blocked }
        let token = try RoutedOwnAuditToken.copy()
        return ["consumer": "BrowserRouteProtection", "mode": configuration.mode.rawValue,
                "runID": configuration.runID, "epoch": configuration.epoch.uuidString,
                "providerGeneration": generation, "rootPID": String(ProcessInfo.processInfo.processIdentifier),
                "rootAuditTokenSHA256": SHA256.hash(data: token).map { String(format: "%02x", $0) }.joined(),
                "executableSHA256": configuration.expectedBrowserSHA256,
                "manifestSHA256": manifestSHA256, "bootstrapSHA256": bootstrapSHA256]
    }
    #endif
}

/// Stopping a WK load is not a socket-isolation guarantee. The independently verified OS filter
/// must remain fail closed during this local teardown, including live WSS/RTC/IPv6 streams.
@MainActor private final class RoutedContentLifetime {
    let views = NSHashTable<WKWebView>.weakObjects()
    var downloads: Set<ObjectIdentifier> = []
    var backends: [OwnedBackendStartGate] = []
    var generation: UInt64 = 0
    private(set) var invalidated = false
    var onInvalidate: (() -> Void)?
    private var pageObservers: [UUID: @MainActor () -> Void] = [:]

    func observe(_ withdraw: @escaping @MainActor () -> Void) throws -> UUID {
        let id = UUID()
        guard !invalidated, pageObservers[id] == nil else { throw PrivacyRouteError.stale }
        pageObservers[id] = withdraw
        return id
    }

    func forget(_ id: UUID) { pageObservers.removeValue(forKey: id) }

    func invalidate() {
        guard !invalidated else { return }
        generation &+= 1
        invalidated = true
        downloads.removeAll()
        // Page teardown can synchronously close the owner or detach an observer.
        // Every page that was live at revocation must cancel its own staged downloads.
        let withdrawals = Array(pageObservers.values)
        pageObservers.removeAll()
        for withdraw in withdrawals { withdraw() }
        onInvalidate?()
        let stopped = backends; backends.removeAll()
        for backend in stopped { Task { await backend.stop() } }
        for view in views.allObjects {
            view.stopLoading(); view.navigationDelegate = nil; view.uiDelegate = nil
            view.removeFromSuperview()
        }
        views.removeAllObjects()
    }
}
