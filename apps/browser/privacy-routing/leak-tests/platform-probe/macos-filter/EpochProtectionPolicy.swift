import Foundation

/// Provider-owned permanent tombstones for this provider generation. A failed identity read is
/// never proof of death. No epoch replacement or index rebuild removes a previously known pin.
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
        if let process = sourceProcess, let root = activeBackendOwners[process] {
            // An endpoint grant is never a capability for a different window,
            // even if a stale or inconsistent owner index still names the pin.
            guard roots.contains(root), !roots.contains(process),
                  sourceApp == process || sourceApp == root else { return .retiredOwnedDeny }
            return .activeRoot(root)
        }
        if let app = sourceApp, activeBackendOwners[app] != nil { return .retiredOwnedDeny }
        if let app = sourceApp, roots.contains(app) { return .activeRoot(app) }
        if let process = sourceProcess, roots.contains(process) { return .activeRoot(process) }
        return .unrelatedAllow
    }
}
enum EpochProtectionFailure: Error { case alreadyKnownOrQuota }
enum RootEpochReplacement {
    static func controlsClosed(owner: UUID?, preparation: UUID?) -> Bool { owner == nil && preparation == nil }
}

/// Exact process audit incarnations seen under an authenticated routed root.
/// Record only after the Provider's Apple WebKit code check. Missing/changing
/// responsibility must never turn that same observed process into unrelated
/// traffic. No PID/name lookup, liveness guess or global WebKit classification.
struct KnownWebKitResponsibility {
    private struct Owner: Equatable {
        let root: Data
        let session: UUID
    }
    private var owners: [Data: Owner] = [:]
    private var withdrawn: Set<Data> = []
    let capacity: Int
    init(capacity: Int = 8192) { self.capacity = capacity }

    func contains(_ process: Data) -> Bool { owners[process] != nil }

    mutating func remember(_ process: Data, root: Data, session: UUID) -> Bool {
        guard process.count == 32, root.count == 32, process != root, !withdrawn.contains(process) else { return false }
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
        return withdrawn.contains(sourceProcess) || sourceApp != owner.root || session != owner.session
    }

    // Only an already authenticated child can lose this authority. Preserve
    // the original owner/session so a late callback cannot revoke a successor.
    // No shared resolver or unseen WebKit process is claimed on missing data.
    mutating func withdraw(_ process: Data) -> (root: Data, session: UUID)? {
        guard let owner = owners[process], withdrawn.insert(process).inserted else { return nil }
        return (owner.root, owner.session)
    }
}
