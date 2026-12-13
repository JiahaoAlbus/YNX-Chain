import Foundation
import Security
import CryptoKit
import Darwin

public enum RoutedQualificationFailure: String, Error, Sendable {
    case signingNotConfigured, wrongMode, invalidSignature, installationChanged
    case helperNotBound, qualificationIssuerNotSupplied, expired, revoked, closed
    public var explanation: String {
        switch self {
        case .signingNotConfigured: "RootBlocked: reviewed Apple Team signing is not configured; no IPC, backend or WebKit may start"
        case .wrongMode: "RootBlocked: qualification belongs to a different routed application/mode"
        case .invalidSignature: "RootBlocked: actual application or owned helper signature does not match the reviewed Team and identifier"
        case .installationChanged: "RootBlocked: installation, OS or route session binding changed; requalification is required"
        case .helperNotBound: "RootBlocked: exact owned start-helper artifact is not bound to this installation"
        case .qualificationIssuerNotSupplied: "RootBlocked: production admission requires a reviewed issuer bound to this team and a current signed window qualification"
        case .expired: "RootBlocked: the original qualification observation expired; no renewal or old result reuse is permitted"
        case .revoked: "RootBlocked: qualification was revoked; this owner cannot resume"
        case .closed: "RootBlocked: qualification owner is closed"
        }
    }
}

// DATA binding only. It is not an issuer, approval record, decoded ready flag,
// or an externally constructible qualification capability.
struct RoutedQualificationInstallation: Equatable, Sendable {
    let mode: PrivacyRouteMode
    let team: String, bundleID: String, browserSHA256: String, browserCodeHash: String
    let helperSHA256: String, osBuild: String
    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.mode == rhs.mode && zip(
            [lhs.team, lhs.bundleID, lhs.browserSHA256, lhs.browserCodeHash, lhs.helperSHA256, lhs.osBuild],
            [rhs.team, rhs.bundleID, rhs.browserSHA256, rhs.browserCodeHash, rhs.helperSHA256, rhs.osBuild]
        ).allSatisfy { $0.utf8.elementsEqual($1.utf8) }
    }
}
struct RoutedQualificationContinuity {
    let installation: RoutedQualificationInstallation
    let runID: UUID
    let epoch: UUID
    // Private normal-composition time, never a decoded issuer/QA field. Keep
    // creation, checks and the expiry sleeper in the same sleep-inclusive domain.
    let deadline: ContinuousClock.Instant
    private(set) var failure: RoutedQualificationFailure?
    private(set) var notificationDelivered = false
    var isolationConfiguration: RoutedIsolationConfiguration {
        get throws {
            try RoutedIsolationConfiguration(teamIdentifier: installation.team,
                mode: installation.mode == .tor ? .tor : .nym, runID: runID.uuidString.lowercased(),
                epoch: epoch, expectedBrowserSHA256: installation.browserSHA256)
        }
    }
    mutating func requireConfiguration(_ configuration: RoutedIsolationConfiguration) throws {
        if let failure { throw failure }
        guard configuration.mode == (installation.mode == .tor ? .tor : .nym),
              configuration.teamIdentifier.utf8.elementsEqual(installation.team.utf8),
              configuration.expectedBrowserSHA256.utf8.elementsEqual(installation.browserSHA256.utf8),
              configuration.runID == runID.uuidString.lowercased(), configuration.epoch == epoch
        else {
            revoke(.installationChanged)
            throw RoutedQualificationFailure.installationChanged
        }
    }
    mutating func requireUnexpired(now: ContinuousClock.Instant) throws {
        if let failure { throw failure }
        guard now < deadline else { failure = .expired; throw RoutedQualificationFailure.expired }
    }
    mutating func check(_ current: RoutedQualificationInstallation, now: ContinuousClock.Instant) throws {
        try requireUnexpired(now: now)
        guard current == installation else { failure = .installationChanged; throw RoutedQualificationFailure.installationChanged }
    }
    mutating func revoke(_ reason: RoutedQualificationFailure) { if failure == nil { failure = reason } }
    mutating func signalRevocation(_ reason: RoutedQualificationFailure) -> Bool {
        revoke(reason)
        guard !notificationDelivered else { return false }
        notificationDelivered = true; return true
    }
}

/// An opaque normal-production owner, distinct from compile-only synthetic QA.
/// No public initializer, decoding, provider setter, Boolean or caller artifact
/// can construct one. Only the independently authenticated release-owner review
/// can qualify a window. An unconfigured peer never creates a qualification.
@MainActor public final class RoutedProductionQualification {
    private static let captureCustody=NormalCaptureAcquisitionCustody<RoutedNormalArtifactCapture>()
    // A measurement process is single-use. These owners are deliberately not
    // the production capture custody or a production qualification.
    private static var measurementAttempted = false
    private static var measurementCapture: RoutedNormalArtifactCapture?
    private static var measurementRoot: RoutedRootPreparation?
    private var continuity: RoutedQualificationContinuity
    private let reviewedAdmission: RoutedPlatformIsolationAdmission
    private let approval: RouteApprovalChannel
    private static var acquiring = false
    private var revocations: [@MainActor () -> Void] = []
    private var expiry: Task<Void, Never>?
    private init(continuity: RoutedQualificationContinuity, approval: RouteApprovalChannel) throws {
        var original = continuity
        try original.requireUnexpired(now: .now)
        try approval.check()
        self.continuity = original
        self.approval = approval
        // ApprovalChannel verified a fresh, independently signed decision covering
        // every required surface, not the read-only filter observation.
        let verified = PrivacyRouteReadiness.Check(state: .ready, reason: "Verified current release-owner decision")
        let checks = Dictionary(uniqueKeysWithValues: PrivacyRouteReadiness.LeakSurface.allCases.map { ($0, verified) })
        reviewedAdmission = .init(permitsWebContent: true, reason: verified.reason,
            leakSafety: .init(checks: checks), releaseApproved: verified)
        try approval.monitor { [weak self] reason in self?.revoke(reason) }
    }
    public static func acquireCurrent(mode: PrivacyRouteMode) throws -> RoutedProductionQualification {
        guard !measurementAttempted else { throw RoutedQualificationFailure.closed }
        let installation:RoutedQualificationInstallation
        do {installation=try RoutedQualificationIdentity.inspect(mode:mode)}
        catch {captureCustody.held?.rejectPostAcquire(error);throw error}
        // A read-only captured artifact can withdraw/expire, but it cannot supply
        // approval. Consume its real current failure before the missing issuer boundary.
        if let captured = captureCustody.held {
            do { try captured.requireLocalCurrent(installation: installation) }
            catch {
                switch captured.firstFailure {
                case .expired: throw RoutedQualificationFailure.expired
                case .retired: throw RoutedQualificationFailure.closed
                case .wrongArtifact, .qaArtifactRejected: throw RoutedQualificationFailure.installationChanged
                default: throw RoutedQualificationFailure.revoked
                }
            }
        }
        // A synchronous caller cannot establish the authenticated review channel.
        throw RoutedQualificationFailure.qualificationIssuerNotSupplied
    }

    /// Normal production-only factory. No caller can pass a verdict, peer or key.
    public static func acquireForWindow(mode: PrivacyRouteMode) async throws -> RoutedProductionQualification {
        try Task.checkCancellation()
        guard !measurementAttempted else { throw RoutedQualificationFailure.closed }
        let installed = try RoutedQualificationIdentity.inspect(mode: mode)
        guard !acquiring else { throw RoutedQualificationFailure.closed }
        acquiring = true
        defer { acquiring = false }
        let channel = try RouteApprovalChannel(team: installed.team)
        var active: RoutedNormalArtifactCapture?
        do {
            let capture = try await captureCurrentArtifact(mode: mode)
            active = capture
            let before = try await capture.requireCurrent()
            let continuity = try await channel.open(installation: installed, observation: before)
            let after = try await capture.requireCurrent()
            guard channel.matches(after), after.sequence > before.sequence else {
                throw RoutedQualificationFailure.installationChanged
            }
            // The capture has a short, nonrenewable lifetime. End that observation
            // before Root creation. UNKNOWN must never be treated as retirement.
            let retired = await capture.retire()
            active = nil
            guard case .observedRetired = retired, capture.localChannelDisposed else {
                throw RoutedQualificationFailure.revoked
            }
            try Task.checkCancellation()
            guard try RoutedQualificationIdentity.inspect(mode: mode) == installed else {
                throw RoutedQualificationFailure.installationChanged
            }
            return try .init(continuity: continuity, approval: channel)
        } catch {
            channel.close(.revoked)
            if let active { _ = await active.retire() }
            if let denial = error as? RouteApprovalRejection { throw denial }
            if error is RoutedNormalCaptureFailure { throw RouteApprovalRejection.capture }
            throw (error as? RoutedQualificationFailure) ?? .revoked
        }
    }
    public func requireSameProvider(_ root: RootDenyReceipt?) throws {
        do {
            guard let root else { throw RoutedQualificationFailure.installationChanged }
            try approval.validateRoot(root)
        } catch {
            revoke((error as? RoutedQualificationFailure) ?? .revoked)
            throw continuity.failure ?? .revoked
        }
    }
    /// Zero caller DATA; a signed-channel artifact observation, never permission.
    public static func captureCurrentArtifact(mode: PrivacyRouteMode) async throws -> RoutedNormalArtifactCapture {
        guard !measurementAttempted else { throw RoutedQualificationFailure.closed }
        // Actual caller/mode intake precedes even joining an existing owner.
        do {_=try RoutedQualificationIdentity.inspect(mode:mode)}
        catch {captureCustody.held?.rejectPostAcquire(error);throw error}
        return try await captureCustody.acquire(canReplace:{value in
            if case .observedRetired? = value.retirementResult {return value.localChannelDisposed}
            return false
        },validate:{try $0.requireActualCurrent()},refresh:{value in _=try await value.requireCurrent()},create:{adopt in
            try await RoutedNormalArtifactCapture.begin(mode:mode,adopt:adopt)
        })
    }
    // App-private testing path. It cannot manufacture or return a production qualification.
    public static func beginControlledMeasurement(mode: PrivacyRouteMode, scopeSHA256: String)
        async throws -> ControlledNetworkMeasurement {
        guard !measurementAttempted, !acquiring, captureCustody.held == nil else {
            throw RoutedMeasurementFailure.alreadyAttempted
        }
        measurementAttempted = true
        return try await acquireMeasurement(mode:mode,scopeSHA256:scopeSHA256, prior:nil)
    }

    /// The only second acquisition available to a measurement process. A closed
    /// owner may submit one review request, never a new URL or a production grant.
    /// No controls are held or backends running while the review is outstanding.
    public static func nextNymMeasurement(after previous:ControlledNetworkMeasurement,
        closure:RootControlClosureReceipt, stage:Data, purpose:String, peers:[String])
        async throws -> ControlledNetworkMeasurement {
        guard measurementAttempted, !acquiring, captureCustody.held == nil,
              measurementRoot == nil, measurementCapture == nil else { throw RoutedMeasurementFailure.alreadyAttempted }
        let identity = try RoutedQualificationIdentity.inspect(mode:.nym)
        let proposal = try previous.propose(after:closure,stage:stage,purpose:purpose,peers:peers)
        let review = try RouteMeasurementChannel(team:identity.team)
        defer { review.close() }
        try await review.submitNymDraft(proposal.encoded, expected:proposal.digest, before:previous.deadline)
        try Task.checkCancellation()
        guard ContinuousClock.now < previous.deadline, measurementRoot == nil, measurementCapture == nil,
              try RoutedQualificationIdentity.inspect(mode:.nym) == identity else {
            throw RoutedMeasurementFailure.invalidBinding
        }
        return try await acquireMeasurement(mode:.nym,scopeSHA256:proposal.digest,prior:previous)
    }

    private static func acquireMeasurement(mode:PrivacyRouteMode,scopeSHA256:String,
        prior:ControlledNetworkMeasurement?) async throws -> ControlledNetworkMeasurement {
        try Task.checkCancellation()
        let identity = try RoutedQualificationIdentity.inspect(mode:mode)
        guard scopeSHA256.wholeMatch(of: #/^[0-9a-f]{64}$/#) != nil,
              scopeSHA256.contains(where: { $0 != "0" }) else { throw RoutedMeasurementFailure.invalidScope }
        let channel = try RouteMeasurementChannel(team:identity.team)
        do {
            let capture = try await RoutedNormalArtifactCapture.begin(mode:mode) { owner in
                guard measurementCapture == nil else { throw RoutedMeasurementFailure.alreadyAttempted }
                measurementCapture = owner
            }
            let observation = try await capture.requireCurrent()
            try capture.requireLocalCurrent(installation:identity)
            let config = try RoutedIsolationConfiguration(teamIdentifier:identity.team,mode:mode == .tor ? .tor : .nym,
                runID:UUID().uuidString.lowercased(),epoch:UUID(),expectedBrowserSHA256:identity.browserSHA256)
            let root = try await RoutedRootPreparation.begin(configuration:config)
            measurementRoot = root
            try root.requireValidPreparation()
            try capture.requireLocalCurrent(installation:identity)
            guard let receipt = root.receipt else { throw RoutedMeasurementFailure.invalidBinding }
            if let prior {
                guard mode == .nym, ContinuousClock.now < prior.deadline,
                      let old = prior.preparation.receipt, old.runID != receipt.runID, old.epoch != receipt.epoch,
                      old.providerGeneration == receipt.providerGeneration,
                      old.rootAuditTokenSHA256 == receipt.rootAuditTokenSHA256 else {
                    throw RoutedMeasurementFailure.invalidBinding
                }
            }
            let binding = try await channel.network(installation:identity,observation:observation,root:receipt,
                scopeSHA256:scopeSHA256)
            guard (prior == nil) == (binding.scope.nymStage == nil) else {
                throw RoutedMeasurementFailure.invalidScope
            }
            try capture.requireLocalCurrent(installation:identity)
            guard await capture.retire() == .observedRetired, capture.localChannelDisposed else {
                throw RoutedMeasurementFailure.cleanupUnknown
            }
            measurementCapture = nil
            try Task.checkCancellation()
            try root.requireValidPreparation()
            guard try RoutedQualificationIdentity.inspect(mode:mode) == identity else {
                throw RoutedQualificationFailure.installationChanged
            }
            let authorized = try ControlledNetworkMeasurement(channel:channel,binding:binding,root:root,
                chainDeadline:prior?.deadline)
            measurementRoot = nil
            return authorized
        } catch {
            channel.close()
            let root = measurementRoot, capture = measurementCapture
            root?.close()
            let ended = await Task { @MainActor () -> Bool in
                var clean = true
                if let capture { clean = await capture.retire() == .observedRetired && capture.localChannelDisposed }
                if let root {
                    let receipt = try? await RootClosureObserver.awaitClosed(preparation:root)
                    clean = clean && receipt?.state == .closedDenyOnly
                }
                return clean
            }.value
            guard ended else { throw RoutedMeasurementFailure.cleanupUnknown }
            measurementRoot = nil
            measurementCapture = nil
            throw error
        }
    }

    /// One dedicated process observes a signed, deny-only preflight and exits.
    /// This never enrolls a backend graph, creates a control lease/WebKit/session,
    /// returns a qualification, or makes any target request.
    public static func observeMeasurementPreflight(mode: PrivacyRouteMode, scopeSHA256: String)
        async throws -> RoutedMeasurementPreflightObservation {
        guard !measurementAttempted else {
            throw RoutedMeasurementPreflightError(scopeSHA256: scopeSHA256, firstCause: "alreadyAttempted",
                rootCleanupState: "not-retried", captureCleanupState: "not-retried", leaseEnvelopeSHA256: nil,
                cleanupFinishedUnixMilliseconds: Int64(Date().timeIntervalSince1970 * 1000))
        }
        measurementAttempted = true
        var channel: RouteMeasurementChannel?
        var installed: RoutedQualificationInstallation?
        var current: RoutedNormalArtifactObservation?
        var lease: RouteMeasurementReceipt?
        var rootAttempted = false
        var firstError: Error?
        do {
            try Task.checkCancellation()
            let identity = try RoutedQualificationIdentity.inspect(mode: mode) // NO TEAM before any IPC.
            installed = identity
            guard scopeSHA256.wholeMatch(of: #/^[a-f0-9]{64}$/#) != nil else { throw RoutedMeasurementFailure.invalidScope }
            guard !acquiring, captureCustody.held == nil else { throw RoutedMeasurementFailure.alreadyAttempted }
            let measurement = try RouteMeasurementChannel(team: identity.team)
            channel = measurement
            let capture = try await RoutedNormalArtifactCapture.begin(mode: mode) { owner in
                guard measurementCapture == nil else { throw RoutedMeasurementFailure.alreadyAttempted }
                measurementCapture = owner // Before the capture opens or suspends.
            }
            let observation = try await capture.requireCurrent()
            current = observation
            try Task.checkCancellation()
            try capture.requireLocalCurrent(installation: identity)
            let configuration = try RoutedIsolationConfiguration(teamIdentifier: identity.team,
                mode: mode == .tor ? .tor : .nym, runID: UUID().uuidString.lowercased(),
                epoch: UUID(), expectedBrowserSHA256: identity.browserSHA256)
            rootAttempted = true
            let root = try await RoutedRootPreparation.begin(configuration: configuration)
            measurementRoot = root
            // Provider confirmation must see this active CURRENT capture and a
            // later-created, all-deny root, never a locally retired observation.
            try capture.requireLocalCurrent(installation: identity)
            try root.requireValidPreparation()
            guard let receipt = root.receipt else { throw RoutedMeasurementFailure.invalidBinding }
            lease = try await measurement.review(installation: identity, observation: observation,
                root: receipt, scopeSHA256: scopeSHA256)
            try Task.checkCancellation()
            try capture.requireLocalCurrent(installation: identity)
            try root.requireValidPreparation()
            guard try RoutedQualificationIdentity.inspect(mode: mode) == identity,
                  let lease, ContinuousClock.now < lease.deadline else { throw RoutedQualificationFailure.expired }
        } catch { firstError = error }

        channel?.close()
        measurementRoot?.close() // All-deny is retained before any cleanup await.
        let root = measurementRoot, capture = measurementCapture
        // An outer cancellation cannot skip the original owners' cleanup.
        let cleanup = Task { @MainActor () -> (String, String) in
            var rootState = rootAttempted ? "unknown" : "not-started"
            if let root {
                do {
                    let observed = try await RootClosureObserver.awaitClosed(preparation: root)
                    if observed.state == .closedDenyOnly { rootState = "closed-deny-only" }
                } catch { /* UNKNOWN: local close is not a Provider closure ACK. */ }
            }
            var captureState = "not-started"
            if let capture {
                let retired = await capture.retire()
                captureState = retired == .observedRetired && capture.localChannelDisposed ? "observed-retired" : "unknown"
            }
            return (rootState, captureState)
        }
        let (rootState, captureState) = await cleanup.value
        if rootState == "closed-deny-only" { measurementRoot = nil }
        if captureState == "observed-retired" { measurementCapture = nil }
        let finished = Int64(Date().timeIntervalSince1970 * 1000)
        if firstError == nil, Task.isCancelled { firstError = CancellationError() }
        if let firstError {
            throw RoutedMeasurementPreflightError(scopeSHA256: scopeSHA256,
                firstCause: RoutedMeasurementPreflightError.reason(firstError), rootCleanupState: rootState,
                captureCleanupState: captureState, leaseEnvelopeSHA256: channel?.responseSHA256,
                cleanupFinishedUnixMilliseconds: finished)
        }
        guard rootState == "closed-deny-only", captureState == "observed-retired",
              let installed, let current, let root, let lease else {
            throw RoutedMeasurementPreflightError(scopeSHA256: scopeSHA256, firstCause: "cleanupUnknown",
                rootCleanupState: rootState, captureCleanupState: captureState, leaseEnvelopeSHA256: channel?.responseSHA256,
                cleanupFinishedUnixMilliseconds: finished)
        }
        return .init(mode: mode == .tor ? "tor" : "nym", scopeSHA256: scopeSHA256,
            rootRunID: root.configuration.runID, rootEpoch: root.configuration.epoch.uuidString,
            captureID: current.captureID, captureEpoch: current.captureEpoch,
            browserSHA256: installed.browserSHA256, providerSHA256: current.providerSHA256,
            questionSHA256: lease.questionSHA256, leaseEnvelopeSHA256: lease.envelopeSHA256,
            leasePayloadSHA256: lease.payloadSHA256, leaseSignatureSHA256: lease.signatureSHA256,
            remainingMilliseconds: lease.remainingMilliseconds, requestSentUnixMilliseconds: lease.sentUnixMilliseconds,
            replyReceivedUnixMilliseconds: lease.receivedUnixMilliseconds, cleanupFinishedUnixMilliseconds: finished,
            requestSentUptimeNanoseconds: lease.sentUptimeNanoseconds, replyReceivedUptimeNanoseconds: lease.receivedUptimeNanoseconds,
            rootCleanupState: rootState, captureCleanupState: captureState)
    }
    public nonisolated static func currentFailure(mode: PrivacyRouteMode? = nil) -> RoutedQualificationFailure {
        do { _ = try RoutedQualificationIdentity.inspect(mode: mode) }
        catch { return (error as? RoutedQualificationFailure) ?? .invalidSignature }
        return .qualificationIssuerNotSupplied
    }
    public var admission: RoutedPlatformIsolationAdmission { reviewedAdmission }
    public var failure: RoutedQualificationFailure? { continuity.failure }
    /// The native root and its proof children must use the qualified attempt's identifiers.
    public var isolationConfiguration: RoutedIsolationConfiguration {
        get throws {
            try requireCurrent(mode: continuity.installation.mode)
            return try continuity.isolationConfiguration
        }
    }
    public func requireCurrent(mode: PrivacyRouteMode, configuration: RoutedIsolationConfiguration? = nil) throws {
        do {
            // Expired/revoked owners reject before new identity/file inspection.
            try continuity.requireUnexpired(now: .now)
            try approval.check()
            guard mode == continuity.installation.mode else { throw RoutedQualificationFailure.wrongMode }
            let current = try RoutedQualificationIdentity.inspect(mode: mode)
            if let configuration { try continuity.requireConfiguration(configuration) }
            // Identity inspection is synchronous but may take time. A late result
            // cannot return a live owner after its original continuous deadline.
            try continuity.check(current, now: .now)
            try approval.check()
        } catch {
            revoke((error as? RoutedQualificationFailure) ?? .invalidSignature)
            throw continuity.failure ?? .revoked
        }
    }
    public func installRevocationHandler(_ callback: @escaping @MainActor () -> Void) throws {
        if let failure = continuity.failure { callback(); throw failure }
        do { try requireCurrent(mode: continuity.installation.mode) }
        catch { callback(); throw error }
        revocations.append(callback)
        // A finite original observation must expire independently of a later
        // request. The live channel may independently revoke it sooner.
        if expiry == nil {
            let deadline = continuity.deadline
            expiry = Task { @MainActor [weak self] in
                do { try await ContinuousClock().sleep(until: deadline, tolerance: .zero) }
                catch { return }
                guard !Task.isCancelled else { return }
                self?.revoke(.expired)
            }
        }
    }
    public func revoke(_ reason: RoutedQualificationFailure = .revoked) {
        guard continuity.signalRevocation(reason) else { return }
        approval.close(reason)
        expiry?.cancel(); expiry = nil
        let callbacks = revocations; revocations.removeAll()
        for callback in callbacks { callback() } // Synchronous owner teardown before any await.
    }
    deinit { expiry?.cancel() }
}

private enum RoutedQualificationIdentity {
    static func inspect(mode requested: PrivacyRouteMode?) throws -> RoutedQualificationInstallation {
        // Reviewed Team is read only from the actual application. Reject before
        // executable/helper/resource reads, provider IPC, backend or WebKit.
        let bundle = Bundle.main
        let team = bundle.object(forInfoDictionaryKey: "YNXReviewedTeamIdentifier") as? String ?? ""
        guard team.range(of: "^[A-Z0-9]{10}$", options: .regularExpression) != nil else { throw RoutedQualificationFailure.signingNotConfigured }
        let mode: PrivacyRouteMode
        switch bundle.bundleIdentifier {
        case RoutedIsolationMode.tor.bundleIdentifier: mode = .tor
        case RoutedIsolationMode.nym.bundleIdentifier: mode = .nym
        default: throw RoutedQualificationFailure.wrongMode
        }
        guard requested == nil || requested == mode, let identifier = bundle.bundleIdentifier,
              let executable = bundle.executableURL else { throw RoutedQualificationFailure.wrongMode }
        var own: SecCode?, staticOwn: SecStaticCode?, requirement: SecRequirement?, signing: CFDictionary?
        let rule = RoutedIsolationConfiguration.requirement(team: team, identifier: identifier)
        guard SecCodeCopySelf([], &own) == errSecSuccess, let own,
              SecRequirementCreateWithString(rule as CFString, [], &requirement) == errSecSuccess, let requirement,
              SecCodeCheckValidity(own, [], requirement) == errSecSuccess,
              SecCodeCopyStaticCode(own, [], &staticOwn) == errSecSuccess, let staticOwn,
              SecCodeCopySigningInformation(staticOwn, SecCSFlags(rawValue: kSecCSSigningInformation), &signing) == errSecSuccess,
              let information = signing as? [String: Any],
              information[kSecCodeInfoTeamIdentifier as String] as? String == team,
              information[kSecCodeInfoIdentifier as String] as? String == identifier,
              let actualExecutable = information[kSecCodeInfoMainExecutable as String] as? URL,
              actualExecutable.standardizedFileURL == executable.standardizedFileURL,
              let cdhash = information[kSecCodeInfoUnique as String] as? Data, !cdhash.isEmpty else { throw RoutedQualificationFailure.invalidSignature }
        try checkSeal(bundle.bundleURL, requirement: requirement)
        let browserHash = try digestFile(executable)
        guard try NormalCaptureArtifactReader.codeHash(bundle.bundleURL) == cdhash.map({String(format:"%02x",$0)}).joined() else {throw RoutedQualificationFailure.installationChanged}
        let helper = bundle.bundleURL.appendingPathComponent("Contents/Helpers/YNXBackendStartGate")
        guard let expectedHelper = bundle.object(forInfoDictionaryKey: "YNXBackendStartGateSHA256") as? String,
              expectedHelper.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else { throw RoutedQualificationFailure.helperNotBound }
        var helperRequirement: SecRequirement?
        let helperRule = RoutedIsolationConfiguration.requirement(team: team, identifier: "com.ynxweb4.browser.route-start-gate")
        guard SecRequirementCreateWithString(helperRule as CFString, [], &helperRequirement) == errSecSuccess, let helperRequirement else { throw RoutedQualificationFailure.invalidSignature }
        try checkSeal(helper, requirement: helperRequirement)
        let helperHash = try digestFile(helper)
        guard helperHash.utf8.elementsEqual(expectedHelper.utf8) else { throw RoutedQualificationFailure.helperNotBound }
        try checkSeal(bundle.bundleURL, requirement: requirement)
        guard SecCodeCheckValidity(own, [], requirement) == errSecSuccess else { throw RoutedQualificationFailure.invalidSignature }
        return .init(mode: mode, team: team, bundleID: identifier, browserSHA256: browserHash,
                     browserCodeHash: cdhash.map { String(format: "%02x", $0) }.joined(), helperSHA256: helperHash,
                     osBuild: ProcessInfo.processInfo.operatingSystemVersionString)
    }
    static func checkSeal(_ path: URL, requirement: SecRequirement) throws {
        guard path.isFileURL, path.standardizedFileURL == path, path.resolvingSymlinksInPath() == path else { throw RoutedQualificationFailure.installationChanged }
        var code: SecStaticCode?
        let flags = SecCSFlags(rawValue: kSecCSStrictValidate | kSecCSCheckAllArchitectures)
        guard SecStaticCodeCreateWithPath(path as CFURL, [], &code) == errSecSuccess, let code,
              SecStaticCodeCheckValidity(code, flags, requirement) == errSecSuccess else { throw RoutedQualificationFailure.invalidSignature }
    }
    static func digestFile(_ path: URL) throws -> String {
        do { return try NormalCaptureArtifactReader.digest(path) }
        catch { throw RoutedQualificationFailure.installationChanged }
    }
}


enum NormalCaptureCustodyFailure:Error {case invalidAdoption, staleAcquisition}
/// Internal ownership scheduling only. It cannot construct a capture, authenticate
/// an issuer, or grant permission. Partial/UNKNOWN owners remain strongly held.
@MainActor final class NormalCaptureAcquisitionCustody<Value:AnyObject & Sendable> {
    private(set) var held:Value?
    private var worker:Task<Value,Error>?
    private(set) var firstFailure:Error?
    private var generation:UInt64=0
    func acquire(canReplace:@escaping @MainActor (Value)->Bool,
                 validate:@escaping @MainActor (Value)throws->Void,
                 refresh:@escaping @MainActor (Value)async throws->Void,
                 create:@escaping @MainActor (@escaping @MainActor (Value)throws->Void)async throws->Value) async throws->Value {
        if let worker {
            let value=try await worker.value
            try Task.checkCancellation();try validate(value);return value
        }
        if let held,canReplace(held) {self.held=nil;generation &+= 1}
        let original=held,expected=generation
        let work=Task { @MainActor [self] ()throws->Value in
            do {
                let value:Value
                if let original {
                    try validate(original);try await refresh(original);value=original
                } else {
                    value=try await create { [self] partial in
                        guard generation==expected,held==nil else {throw NormalCaptureCustodyFailure.invalidAdoption}
                        held=partial // Before the first resource/IPC effect in the real factory.
                    }
                }
                guard generation==expected,held===value else {throw NormalCaptureCustodyFailure.staleAcquisition}
                try validate(value);return value
            } catch {if firstFailure==nil {firstFailure=error};throw error}
        }
        worker=work
        defer {worker=nil}
        let value=try await work.value
        try Task.checkCancellation();try validate(value);return value
    }
}
public enum RoutedNormalCaptureRetirement: Sendable { case observedRetired, unknown }
/// An opaque owner of non-authority artifact DATA, with no qualification accessor.
@MainActor public final class RoutedNormalArtifactCapture {
    public private(set) var observation: RoutedNormalArtifactObservation?
    public private(set) var firstFailure: RoutedNormalCaptureFailure?
    public private(set) var retirementResult:RoutedNormalCaptureRetirement?
    public var localChannelDisposed: Bool { !transport.isOpen }
    private let mode: PrivacyRouteMode, installation: RoutedQualificationInstallation
    private let binding: NormalArtifactBinding, token: Data
    private let captureID=UUID().uuidString, captureEpoch=UUID().uuidString
    private let deadline=ContinuousClock.now.advanced(by:.seconds(5))
    private let transport: NormalCaptureTransport
    private var sequence:UInt64=0, revision:UInt64=0
    private var providerGeneration=NormalCaptureProviderGeneration()
    private var expiry:Task<Void,Never>?, refresh:Task<RoutedNormalArtifactObservation,Error>?
    private var retiring:Task<RoutedNormalCaptureRetirement,Never>?
    private var callbacks:[@MainActor ()->Void]=[]
    private init(mode:PrivacyRouteMode,installation:RoutedQualificationInstallation,binding:NormalArtifactBinding,token:Data) {
        self.mode=mode;self.installation=installation;self.binding=binding;self.token=token
        transport=NormalCaptureTransport(team:binding.team)
        transport.onLost={ [weak self] reason in self?.withdraw(reason) }
        let until=deadline
        expiry=Task { @MainActor [weak self] in
            do { try await ContinuousClock().sleep(until:until,tolerance:.zero) } catch { return }
            self?.withdraw(.expired)
        }
    }
    fileprivate static func begin(mode:PrivacyRouteMode,adopt:@MainActor (RoutedNormalArtifactCapture)throws->Void) async throws -> RoutedNormalArtifactCapture {
        let identity=try RoutedQualificationIdentity.inspect(mode:mode) // NoTeam first; no files/IPC first.
        try NormalCaptureRolePolicy.requireNormal(role:Bundle.main.object(forInfoDictionaryKey:"YNXNormalArtifactCaptureRole"),bundleIdentifier:Bundle.main.bundleIdentifier,mode:mode == .tor ? .tor:.nym)
        guard let provider=Bundle.main.object(forInfoDictionaryKey:"YNXRouteFilterProviderSHA256") as? String,
              provider.range(of:"^[a-f0-9]{64}$",options:.regularExpression) != nil else { throw RoutedNormalCaptureFailure.missingProviderPin }
        let binding=NormalArtifactBinding(mode:mode == .tor ? .tor : .nym,team:identity.team,bundleID:identity.bundleID,
            browserSHA256:identity.browserSHA256,browserCodeHash:identity.browserCodeHash,helperSHA256:identity.helperSHA256,
            providerSHA256:provider,osBuild:identity.osBuild)
        let owner=RoutedNormalArtifactCapture(mode:mode,installation:identity,binding:binding,token:try RoutedOwnAuditToken.copy())
        do {
            try adopt(owner) // Custody precedes open and any asynchronous callback.
            try owner.transport.open()
            _=try await owner.request("capture")
            return owner
        } catch {
            // Channel ownership was adopted before its first asynchronous request.
            owner.rejectPostAcquire(error)
            throw owner.firstFailure ?? error
        }
    }
    fileprivate func requireLocalCurrent(installation current:RoutedQualificationInstallation) throws {
        if let firstFailure { throw firstFailure }
        guard ContinuousClock.now<deadline else { withdraw(.expired);throw RoutedNormalCaptureFailure.expired }
        guard current==installation,
              Bundle.main.object(forInfoDictionaryKey:"YNXNormalArtifactCaptureRole") as? String == "normal-artifact-observation-v1",
              (Bundle.main.object(forInfoDictionaryKey:"YNXRouteFilterProviderSHA256") as? String)?.utf8.elementsEqual(binding.providerSHA256.utf8)==true else {
            withdraw(.wrongArtifact);throw RoutedNormalCaptureFailure.wrongArtifact
        }
    }
    fileprivate func requireActualCurrent() throws {
        do {try requireLocalCurrent(installation:RoutedQualificationIdentity.inspect(mode:mode))}
        catch {rejectPostAcquire(error);throw firstFailure ?? error}
    }
    fileprivate func rejectPostAcquire(_ error:Error) {
        withdraw((error as? RoutedNormalCaptureFailure) ?? (error is CancellationError ? .cancelled:.wrongArtifact))
    }
    public func requireCurrent() async throws -> RoutedNormalArtifactObservation {
        if let firstFailure { throw firstFailure }
        if let refresh {
            let result=try await refresh.value
            try Task.checkCancellation();try requireActualCurrent();return result
        }
        let work=Task { @MainActor [self] in try await request("current") };refresh=work
        defer { refresh=nil }
        let result=try await work.value
        try Task.checkCancellation();try requireActualCurrent();return result
    }
    /// Observers withdraw only. There is no public supplier/setter/ready switch.
    public func installRevocationHandler(_ callback:@escaping @MainActor ()->Void) throws {
        do { try requireActualCurrent() }
        catch { callback();throw error }
        callbacks.append(callback)
    }
    public func retire() async -> RoutedNormalCaptureRetirement {
        if let retiring {let result=await retiring.value;retirementResult=result;return result}
        let pending=refresh
        // Revoke future reads before awaiting any remote retire acknowledgement.
        revision &+= 1;if firstFailure==nil {firstFailure = .retired};observation=nil
        // The in-flight read and its retirement acknowledgement use one channel.
        // Cancelling the read would invalidate that channel. Its reply is bounded
        // by the transport timeout and cannot restore the observation after withdrawal.
        expiry?.cancel();expiry=nil
        let handlers=callbacks;callbacks.removeAll();for handler in handlers {handler()}
        let work=Task { @MainActor [self] ()->RoutedNormalCaptureRetirement in
            if let pending { _=await pending.result }
            defer {transport.close()}
            do {
                guard transport.isOpen else {return .unknown}
                sequence += 1
                let q=makeRequest("retire")
                let bytes=try await transport.call(q)
                let reply=try consume(bytes,request:q,retiring:true)
                return reply.state=="retired" ? .observedRetired : .unknown
            } catch {return .unknown}
        }
        retiring=work
        let result=await work.value;retirementResult=result;return result
    }
    private func makeRequest(_ operation:String)->NormalArtifactRequest {
        .init(schema:"P05_NORMAL_ARTIFACT_REQUEST_V1",captureID:captureID,captureEpoch:captureEpoch,nonce:UUID().uuidString,
            sequence:sequence,operation:operation,auditTokenHex:token.map({String(format:"%02x",$0)}).joined(),binding:binding)
    }
    private func request(_ operation:String) async throws -> RoutedNormalArtifactObservation {
        do {
            try Task.checkCancellation()
            try requireActualCurrent()
            let expected=revision;sequence += 1;let q=makeRequest(operation)
            let bytes=try await transport.call(q)
            try Task.checkCancellation()
            try requireActualCurrent()
            guard expected==revision else {throw RoutedNormalCaptureFailure.retired}
            let result=try consume(bytes,request:q,retiring:false);observation=result;return result
        } catch {rejectPostAcquire(error);throw firstFailure ?? error}
    }
    private func consume(_ bytes:Data,request q:NormalArtifactRequest,retiring:Bool) throws -> RoutedNormalArtifactObservation {
        let result=try NormalCaptureReplyBinding(artifact:binding,ownerToken:token,captureID:captureID,captureEpoch:captureEpoch)
            .consume(bytes,request:q,retiring:retiring,knownProviderGeneration:providerGeneration.value)
        try providerGeneration.accept(result.providerGeneration)
        return result
    }
    private func withdraw(_ reason:RoutedNormalCaptureFailure) {
        guard firstFailure==nil else {return}
        firstFailure=reason;revision &+= 1;observation=nil;expiry?.cancel();expiry=nil
        transport.close()
        let handlers=callbacks;callbacks.removeAll();for handler in handlers {handler()}
    }
    deinit {expiry?.cancel()}
}

// A nonactor box owns NSXPC lifetime for Swift6.0-compatible physical invalidation.
private final class NormalCaptureConnectionLifetime {
    let connection:NSXPCConnection
    init(_ connection:NSXPCConnection){self.connection=connection}
    deinit {connection.invalidate()}
}
@MainActor private final class NormalCaptureTransport {
    let team:String
    private var lifetime:NormalCaptureConnectionLifetime?,proxy:ScopedNormalCaptureControl?
    private var pending:NormalCapturePending?
    var onLost:(@MainActor (RoutedNormalCaptureFailure)->Void)?
    private(set) var isOpen=false
    init(team:String){self.team=team}
    func open() throws {
        let connection=NSXPCConnection(machServiceName:"\(team).com.ynxweb4.browser.routefilter.provider",options:.privileged)
        connection.setCodeSigningRequirement(RoutedIsolationConfiguration.requirement(team:team,identifier:"com.ynxweb4.browser.routefilter.provider"))
        connection.remoteObjectInterface=NSXPCInterface(with:ScopedNormalCaptureControl.self)
        let lost:@Sendable ()->Void={ [weak self] in Task { @MainActor in guard let self,self.isOpen else{return};self.close();self.onLost?(.transportLost) } }
        connection.invalidationHandler=lost;connection.interruptionHandler=lost
        lifetime=NormalCaptureConnectionLifetime(connection);isOpen=true
        guard let proxy=connection.remoteObjectProxyWithErrorHandler({_ in lost()}) as? ScopedNormalCaptureControl else {close();throw RoutedNormalCaptureFailure.transportLost}
        self.proxy=proxy;connection.resume()
    }
    func close(_ reason:RoutedNormalCaptureFailure = .transportLost){isOpen=false;pending?.finish(.failure(reason));pending=nil;proxy=nil;lifetime?.connection.invalidate();lifetime=nil}
    func call(_ q:NormalArtifactRequest) async throws -> Data {
        guard isOpen,let proxy,pending==nil else{throw RoutedNormalCaptureFailure.transportLost}
        let data=try NormalCaptureWire.encode(q)
        return try await withTaskCancellationHandler(operation:{
            try await withCheckedThrowingContinuation { continuation in
                let item=NormalCapturePending(continuation);pending=item
                item.timeout=Task { @MainActor [weak self,weak item] in
                    do {try await Task.sleep(for:.seconds(1))}catch{return}
                    item?.finish(.failure(RoutedNormalCaptureFailure.replyTimeout));self?.close(.replyTimeout);self?.onLost?(.replyTimeout)
                }
                let reply:(Data?,String?)->Void={ [weak self] bytes,error in Task { @MainActor in
                    guard let self,self.isOpen,self.pending===item else {item.finish(.failure(RoutedNormalCaptureFailure.transportLost));return}
                    self.pending=nil
                    if let error {
                        let reason=RoutedNormalCaptureFailure(rawValue:error) ?? .invalidReply
                        item.finish(.failure(reason));self.close(reason);self.onLost?(reason);return
                    }
                    guard let bytes,!bytes.isEmpty,bytes.count<=8192 else{item.finish(.failure(RoutedNormalCaptureFailure.invalidReply));self.close(.invalidReply);self.onLost?(.invalidReply);return}
                    item.finish(.success(bytes))
                } }
                switch q.operation {
                case "capture":proxy.captureNormalArtifact(data,withReply:reply)
                case "current":proxy.currentNormalArtifact(data,withReply:reply)
                case "retire":proxy.retireNormalArtifact(data,withReply:reply)
                default:pending=nil;item.finish(.failure(RoutedNormalCaptureFailure.invalidRequest))
                }
            }
        },onCancel:{ [weak self] in Task { @MainActor in self?.close(.cancelled);self?.onLost?(.cancelled) } })
    }
}
@MainActor private final class NormalCapturePending {
    private var continuation:CheckedContinuation<Data,Error>?
    var timeout:Task<Void,Never>?
    init(_ value:CheckedContinuation<Data,Error>){continuation=value}
    func finish(_ result:Result<Data,Error>){guard let value=continuation else{return};continuation=nil;timeout?.cancel();timeout=nil;value.resume(with:result)}
}


public enum ControlledMeasurementError: Error {
    case separateNymStagesRequired, ownerLost, destinationMismatch, alreadyUsed, deadline
}

/// Exists only after the signed, device-bound scope was consumed by the daemon,
/// the Provider confirmed the same root and the capture retired successfully.
@MainActor public final class ControlledNetworkMeasurement {
    private let channel: RouteMeasurementChannel
    private let binding: NetworkMeasurementBinding
    public let preparation: RoutedRootPreparation
    private var claimed = false, finished = false
    private var cancellation: (@MainActor () -> Void)?
    private var timer: Task<Void,Never>?
    public var scopeID:UUID { binding.action }
    public var operation:String { binding.scope.purpose }
    public var components:[String:String] { binding.scope.componentSHA256 }
    public var host:String { binding.scope.host }
    public var bodyDigest:String { binding.scope.responseSHA256 }
    public var questionDigest:String { binding.questionSHA256 }
    public var commitDigest:String { binding.commitSHA256 }
    public let deadline:ContinuousClock.Instant
    private var proposed = false
    public var scopeDigest:String { binding.scopeSHA256 }
    public var authorizedNymStage:Data? { binding.scope.nymStage }

    /// Create a DATA draft with an exact successor binding. Input digests and
    /// the previous authenticated exit are checked again in Native and the
    /// Provider. No prior scope can authorize a new launch.
    fileprivate func propose(after receipt:RootControlClosureReceipt, stage:Data, purpose:String,
                             peers:[String]) throws -> (encoded:Data,digest:String) {
        guard finished, !proposed, binding.scope.mode == "nym", !channel.isOpen,
              let original = preparation.receipt, receipt.schema == "P05_OBSERVED_CONTROL_CLOSURE_V1",
              receipt.state == .closedDenyOnly, receipt.ownerControlClosed, receipt.preparationControlClosed,
              receipt.runID == original.runID, receipt.mode == .nym, receipt.epoch == original.epoch,
              receipt.providerGeneration == original.providerGeneration,
              receipt.rootAuditTokenSHA256 == original.rootAuditTokenSHA256,
              ContinuousClock.now < deadline else { throw RoutedMeasurementFailure.invalidBinding }
        proposed = true
        let old = binding.scope
        let next = NetworkMeasurementBinding.Scope(schema:old.schema,scopeID:UUID().uuidString.lowercased(),
            mode:old.mode,buildNumber:old.buildNumber,deviceBinding:old.deviceBinding,bindingSHA256:old.bindingSHA256,
            parentCodeHash:old.parentCodeHash,componentSHA256:old.componentSHA256,
            decisionPublicKeySHA256:old.decisionPublicKeySHA256,reviewPublicKeySHA256:old.reviewPublicKeySHA256,
            host:old.host,surface:old.surface,purpose:purpose,issuedAt:old.issuedAt,expiresAt:old.expiresAt,
            peers:peers,responseSHA256:old.responseSHA256,nymStage:stage)
        let bytes = try NormalCaptureWire.encode(next)
        guard next.shapeOK, (1...8192).contains(bytes.count), peers.count <= 32, peers == Set(peers).sorted(),
              let body = try JSONSerialization.jsonObject(with:stage) as? [String:Any],
              body["previousRootClosureSHA256"] as? String == ProtectionLease.hash(try NormalCaptureWire.encode(receipt)),
              body["operation"] as? String == purpose, body["components"] as? [String:String] == old.componentSHA256
        else { throw RoutedMeasurementFailure.invalidScope }
        return (try NormalCaptureWire.encode(NetworkMeasurementBinding.Submission(
            previousQuestion:binding.question,proposal:bytes)),ProtectionLease.hash(bytes))
    }

    fileprivate init(channel:RouteMeasurementChannel,binding:NetworkMeasurementBinding,
                     root:RoutedRootPreparation,chainDeadline:ContinuousClock.Instant?) throws {
        deadline = min(binding.deadline,chainDeadline ?? binding.deadline)
        self.channel = channel
        self.binding = binding
        self.preparation = root
        try requireLive()
        try channel.onLost { [weak self] in self?.close() }
        timer = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                do {
                    try await Task.sleep(for:.milliseconds(100))
                    guard let self else { return }
                    try self.requireLive()
                } catch { self?.close(); return }
            }
        }
    }
    public func requireLive() throws {
        guard !finished, channel.isOpen else { throw ControlledMeasurementError.ownerLost }
        let now = Date().timeIntervalSince1970
        guard now >= Double(binding.scope.issuedAt), now < Double(binding.scope.expiresAt),
              ContinuousClock.now < deadline else { close(); throw ControlledMeasurementError.deadline }
    }
    public func installCancellation(_ body:@escaping @MainActor () -> Void) throws {
        try requireLive()
        guard cancellation == nil else { throw ControlledMeasurementError.alreadyUsed }
        cancellation = body
    }
    public func requirePeers(_ list:[String]) throws {
        try requireLive()
        guard list == binding.scope.peers else { close(); throw ControlledMeasurementError.destinationMismatch }
    }
    public func consumeRequest() throws {
        try requireLive()
        guard binding.scope.purpose == "single-https-get", preparation.configuration.mode == .tor,
              !claimed else { close(); throw ControlledMeasurementError.alreadyUsed }
        claimed = true
    }
    public func close() {
        guard !finished else { return }
        finished = true; timer?.cancel(); timer = nil
        let callback = cancellation
        cancellation = nil
        channel.close()
        preparation.close()
        callback?()
    }
}
