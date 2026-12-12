import Foundation

/// Same policy is used at enrollment and on blocked graph updates. Only existing exact backend
/// identities may acquire verified loopback edges; external peer authority cannot be learned.
enum BootstrapGraphPolicy {
    static func validate(current: ReviewedFilterRun, proposed: RoutedBackendReview, connected: Bool, live: (ProcessPin) -> Bool, listener: (ProcessPin, FilterEndpoint) -> Bool) throws -> ReviewedFilterRun {
        guard !connected, proposed.entryOwner == current.entryOwner, proposed.entries == current.entries, Set(proposed.backends.map { $0.process }) == Set(current.backends.map { $0.process }) else { throw FilterFailure.rejected("Only blocked existing-instance graph updates are permitted") }
        for candidate in proposed.backends {
            guard let old = current.backends.first(where: { $0.process == candidate.process }), old.role == candidate.role, old.responsibleAppTokens == candidate.responsibleAppTokens else { throw FilterFailure.rejected("Backend identity/role authority cannot change in a graph update") }
            try candidate.validate()
            let remote: (FilterEndpoint) -> Bool = { !["127.0.0.1", "::1"].contains($0.host) }
            guard Set(candidate.destinations.filter(remote)) == Set(old.destinations.filter(remote)), live(candidate.process) else { throw FilterFailure.rejected("Cannot learn arbitrary remote peers or replace a running backend") }
            for endpoint in candidate.listeningEntries ?? [] { guard listener(candidate.process, endpoint) else { throw FilterFailure.rejected("Declared listener is not owned by the pinned backend") } }
            for destination in candidate.destinations where !remote(destination) {
                guard destination.transport == 6, proposed.backends.contains(where: { $0.process != candidate.process && ($0.listeningEntries ?? []).contains(destination) && listener($0.process, destination) }) else { throw FilterFailure.rejected("Loopback edge must end at another registered backend's actual listener") }
            }
        }
        let replacement = ReviewedFilterRun(schema: current.schema, runID: current.runID, epoch: current.epoch, expiresAt: current.expiresAt, browser: current.browser, entryOwner: proposed.entryOwner, entries: proposed.entries, backends: proposed.backends)
        try replacement.validate(); return replacement
    }
}
