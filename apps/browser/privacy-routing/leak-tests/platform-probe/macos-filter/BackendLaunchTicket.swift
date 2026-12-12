import Foundation

public struct BackendLaunchIdentityTicket: Decodable, Sendable {
    public let schema: String, runID: String, epoch: String, auditTokenHex: String
    public let pid: Int32, pidVersion: Int32
    public let targetPath: String, targetSHA256: String
    public let beforeExec: Bool
    public let sourceAppResponsibilityClaimed: Bool
    /// Kept only to decode the preserved failed experiment. macOS exec changes the audit
    /// incarnation; this pre-exec ticket MUST NOT be converted into a runtime backend pin.
    public func processPinJSON(runID: String, epoch: UUID, launchedPID: Int32, expectedPath: String, expectedSHA256: String, requirement: String) throws -> Data {
        throw ProtectionLeaseFailure.identityUnavailable
    }
}
