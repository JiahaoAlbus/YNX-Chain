import Foundation
import CryptoKit
import Darwin

public enum RoutedIsolationMode: String, Codable, Sendable {
    case tor, nym
    public var bundleIdentifier: String { "com.ynxweb4.browser.route.\(rawValue)" }
}
public enum ProtectionLeaseFailure: String, Error, Codable, Sendable {
    case signingNotConfigured, invalidConfiguration, wrongApplicationInstance, identityUnavailable
    case transportLost, replyTimeout, malformedReply, bindingMismatch, providerRestarted
    case heartbeatExpired, providerBlocked, staleReply, cancelled, systemSleep, closed
}
public struct RoutedIsolationConfiguration: Sendable {
    public let teamIdentifier: String
    public let mode: RoutedIsolationMode
    public let runID: String
    public let epoch: UUID
    public let expectedBrowserSHA256: String
    public let lifetimeSeconds: UInt32
    public init(teamIdentifier: String, mode: RoutedIsolationMode, runID: String, epoch: UUID, expectedBrowserSHA256: String, lifetimeSeconds: UInt32 = 300) throws {
        guard teamIdentifier.range(of: "^[A-Z0-9]{10}$", options: .regularExpression) != nil else { throw ProtectionLeaseFailure.signingNotConfigured }
        guard runID.range(of: "^[a-z0-9-]{1,40}$", options: .regularExpression) != nil, expectedBrowserSHA256.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil, (10...600).contains(lifetimeSeconds) else { throw ProtectionLeaseFailure.invalidConfiguration }
        self.teamIdentifier = teamIdentifier; self.mode = mode; self.runID = runID; self.epoch = epoch; self.expectedBrowserSHA256 = expectedBrowserSHA256; self.lifetimeSeconds = lifetimeSeconds
    }
    public var providerService: String { "\(teamIdentifier).com.ynxweb4.browser.routefilter.provider" }
    public var providerRequirement: String { Self.requirement(team: teamIdentifier, identifier: "com.ynxweb4.browser.routefilter.provider") }
    public var browserRequirement: String { Self.requirement(team: teamIdentifier, identifier: mode.bundleIdentifier) }
    public static func requirement(team: String, identifier: String) -> String { "anchor apple generic and certificate leaf[subject.OU] = \"\(team)\" and identifier \"\(identifier)\"" }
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
struct ProtectionRouteRequest: Codable {
    let lease: ProtectionLeaseRequest
    let routeSequence: UInt64
    let state: String
    let userActionReference: String?
}
public struct ProtectionLeaseView: Sendable {
    public enum Phase: String, Sendable { case idle, enrolling, blocked, routeEntryConnected, lost, closed }
    public let generation: UInt64
    public let phase: Phase
    public let providerGeneration: String?
    public let routeSequence: UInt64
    public let failure: ProtectionLeaseFailure?
}

// Pure health reducer. A healthy control channel never grants WebKit/network admission.
struct ProtectionLease {
    // Lease deadlines are local. Sleep consumes their remaining duration.
    static var clockNow: UInt64 { clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW) }
    let configuration: RoutedIsolationConfiguration
    private(set) var generation: UInt64 = 0
    private(set) var phase: ProtectionLeaseView.Phase = .idle
    private(set) var providerGeneration: String?
    private(set) var rootHash = ""
    private(set) var routeSequence: UInt64 = 0
    private(set) var lastReplySequence: UInt64 = 0
    private(set) var deadline: UInt64 = 0
    private(set) var failure: ProtectionLeaseFailure?
    var view: ProtectionLeaseView { .init(generation: generation, phase: phase, providerGeneration: providerGeneration, routeSequence: routeSequence, failure: failure) }
    mutating func begin(rootToken: Data) throws {
        guard phase == .idle, rootToken.count == 32 else { throw ProtectionLeaseFailure.invalidConfiguration }
        generation += 1; rootHash = Self.hash(rootToken); phase = .enrolling
    }
    mutating func accept(_ snapshot: ProtectionLeaseSnapshot, request: ProtectionLeaseRequest, generation expected: UInt64, now: UInt64, expectedRouteSequence: UInt64? = nil) throws {
        guard generation == expected, ![.lost, .closed, .idle].contains(phase) else { throw ProtectionLeaseFailure.cancelled }
        guard phase == .enrolling || isLive(now: now) else { throw ProtectionLeaseFailure.heartbeatExpired }
        guard snapshot.requestSequence > lastReplySequence || phase == .enrolling else { throw ProtectionLeaseFailure.staleReply }
        guard snapshot.schema == "P05_PROTECTION_LEASE_V2", snapshot.runID == configuration.runID, snapshot.epoch == configuration.epoch.uuidString, snapshot.mode == configuration.mode, snapshot.requestNonce == request.requestNonce, snapshot.requestSequence == request.requestSequence, snapshot.rootAuditTokenSHA256 == rootHash, UUID(uuidString: snapshot.providerGeneration) != nil, snapshot.leaseMilliseconds > 0, snapshot.leaseMilliseconds <= 1000, ["blocked", "connected"].contains(snapshot.state), snapshot.routeSequence >= routeSequence else { throw ProtectionLeaseFailure.bindingMismatch }
        guard snapshot.routeSequence == (expectedRouteSequence ?? routeSequence), !(phase == .enrolling && snapshot.state != "blocked"), !(phase == .blocked && snapshot.state == "connected" && expectedRouteSequence == nil) else { throw ProtectionLeaseFailure.bindingMismatch }
        if let known = providerGeneration, known != snapshot.providerGeneration { throw ProtectionLeaseFailure.providerRestarted }
        providerGeneration = snapshot.providerGeneration; lastReplySequence = snapshot.requestSequence; routeSequence = snapshot.routeSequence
        deadline = now + UInt64(snapshot.leaseMilliseconds) * 1_000_000
        phase = snapshot.state == "connected" ? .routeEntryConnected : .blocked
    }
    mutating func invalidate(_ reason: ProtectionLeaseFailure) { guard phase != .closed else { return }; generation += 1; phase = reason == .closed ? .closed : .lost; deadline = 0; failure = reason }
    func isLive(now: UInt64) -> Bool { [.blocked, .routeEntryConnected].contains(phase) && now < deadline }
    static func hash(_ value: Data) -> String { SHA256.hash(data: value).map { String(format: "%02x", $0) }.joined() }
}

public enum RoutedOwnAuditToken {
    /// Only the caller's own public Mach task token. It is not a responsible-app token claim.
    public static func copy() throws -> Data {
        var token = audit_token_t(); var count = mach_msg_type_number_t(MemoryLayout<audit_token_t>.size / MemoryLayout<integer_t>.size)
        let status = withUnsafeMutablePointer(to: &token) { pointer in pointer.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { task_info(mach_task_self_, task_flavor_t(TASK_AUDIT_TOKEN), $0, &count) } }
        guard status == KERN_SUCCESS, MemoryLayout<audit_token_t>.size == 32 else { throw ProtectionLeaseFailure.identityUnavailable }
        return withUnsafeBytes(of: token) { Data($0) }
    }
}
