import Foundation

@main enum ProviderEpochSelfTest {
    static func main() throws {
        var checks: [String] = []
        func check(_ name: String, _ value: Bool) { precondition(value, name); checks.append(name) }
        let root = Data(repeating: 1, count: 32), old = Data(repeating: 2, count: 32), new = Data(repeating: 3, count: 32), standard = Data(repeating: 4, count: 32), other = Data(repeating: 5, count: 32)
        var ledger = KnownBackendDenyLedger(capacity: 3)
        try ledger.rememberNew([old])
        check("current-backend-active-root", ledger.scope(sourceApp: old, sourceProcess: old, activeBackendOwners: [old: root], roots: [root]) == .activeRoot(root))
        try ledger.rememberNew([new])
        let active = [new: root]
        check("old-process-token-denied-after-epoch-rebuild", ledger.scope(sourceApp: root, sourceProcess: old, activeBackendOwners: active, roots: [root]) == .retiredOwnedDeny)
        check("old-self-source-app-denied-after-epoch-rebuild", ledger.scope(sourceApp: old, sourceProcess: old, activeBackendOwners: active, roots: [root]) == .retiredOwnedDeny)
        check("missing-old-process-identity-remains-denied", ledger.scope(sourceApp: old, sourceProcess: nil, activeBackendOwners: active, roots: [root]) == .retiredOwnedDeny)
        check("retired-responsibility-denied-for-new-child", ledger.scope(sourceApp: old, sourceProcess: new, activeBackendOwners: active, roots: [root]) == .retiredOwnedDeny)
        check("unknown-liveness-never-removes-known-token", ledger.tokens.contains(old))
        check("new-registered-backend-keeps-its-own-scope", ledger.scope(sourceApp: root, sourceProcess: new, activeBackendOwners: active, roots: [root]) == .activeRoot(root))
        check("standard-app-remains-unrelated", ledger.scope(sourceApp: standard, sourceProcess: other, activeBackendOwners: active, roots: [root]) == .unrelatedAllow)
        check("root-retains-deny-context-without-backend", ledger.scope(sourceApp: root, sourceProcess: other, activeBackendOwners: [:], roots: [root]) == .activeRoot(root))
        do { try ledger.rememberNew([old]); preconditionFailure("Retired token re-enrolled") } catch { checks.append("old-token-cannot-be-recycled-into-new-epoch") }
        let before = ledger.tokens
        do { try ledger.rememberNew([other, standard]); preconditionFailure("Quota overflow accepted") } catch { check("quota-failure-atomic-no-tombstone-loss", ledger.tokens == before) }
        let owner = UUID(), prep = UUID()
        check("both-open-replacement-denied", !RootEpochReplacement.controlsClosed(owner: owner, preparation: prep))
        check("owner-close-alone-replacement-denied", !RootEpochReplacement.controlsClosed(owner: nil, preparation: prep))
        check("prep-close-alone-replacement-denied", !RootEpochReplacement.controlsClosed(owner: owner, preparation: nil))
        check("both-provider-observed-closed", RootEpochReplacement.controlsClosed(owner: nil, preparation: nil))

        let receipt = RootDenyReceipt(schema: "P05_ROOT_DENY_ACK_V1", runID: "closure-fixture", epoch: UUID().uuidString, mode: .nym, requestNonce: UUID().uuidString, requestSequence: 1, providerGeneration: UUID().uuidString, rootAuditTokenSHA256: String(repeating: "a", count: 64))
        let binding = RootClosureReplyBinding(receipt: receipt)
        func response(owner: Bool, prep: Bool, state: RootControlClosureState) throws -> Data {
            let closure = RootControlClosureReceipt(schema: "P05_OBSERVED_CONTROL_CLOSURE_V1", runID: receipt.runID, epoch: receipt.epoch, mode: receipt.mode, providerGeneration: receipt.providerGeneration, rootAuditTokenSHA256: receipt.rootAuditTokenSHA256, ownerControlClosed: owner, preparationControlClosed: prep, state: state)
            return try JSONSerialization.data(withJSONObject: ["schema": "P05_FILTER_RUNTIME_STATUS_V3", "runID": receipt.runID, "epoch": receipt.epoch, "providerGeneration": receipt.providerGeneration, "controlClosure": try JSONSerialization.jsonObject(with: JSONEncoder().encode(closure))])
        }
        check("open-status-is-not-closed", try binding.consume(response(owner: false, prep: false, state: .controlsOpen)) == nil)
        check("one-invalidation-is-not-close-ack", try binding.consume(response(owner: true, prep: false, state: .controlsOpen)) == nil)
        let closed = try response(owner: true, prep: true, state: .closedDenyOnly)
        check("exact-closed-deny-observation", try binding.consume(closed)?.state == .closedDenyOnly)
        do { _ = try binding.consume(closed, nowNanoseconds: 100, deadlineNanoseconds: 100); preconditionFailure("Late status accepted after timeout") } catch { checks.append("late-closure-after-deadline-rejected") }
        for (key, wrong) in [("runID", "different-run"), ("epoch", UUID().uuidString), ("providerGeneration", UUID().uuidString), ("rootAuditTokenSHA256", String(repeating: "b", count: 64)), ("mode", "tor")] {
            var envelope = try JSONSerialization.jsonObject(with: closed) as! [String: Any], inner = envelope["controlClosure"] as! [String: Any]
            inner[key] = wrong; envelope["controlClosure"] = inner
            do { _ = try binding.consume(JSONSerialization.data(withJSONObject: envelope)); preconditionFailure("Wrong closure binding \(key)") } catch { checks.append("closure-binding-reject-" + key) }
        }
        for value in [try response(owner: false, prep: true, state: .closedDenyOnly), try response(owner: true, prep: true, state: .controlsOpen), try response(owner: true, prep: true, state: .unknown)] {
            do { _ = try binding.consume(value); preconditionFailure("UNKNOWN/contradictory closure accepted") } catch { checks.append("unknown-or-contradictory-closure-rejected") }
        }
        func pendingResponse(owner: Bool = true, prep: Bool = true) throws -> Data {
            var envelope = try JSONSerialization.jsonObject(with: response(owner: owner, prep: prep, state: .closedDenyOnly)) as! [String: Any]
            var inner = envelope["controlClosure"] as! [String: Any]
            inner["state"] = "flow-drops-pending"
            envelope["controlClosure"] = inner
            return try JSONSerialization.data(withJSONObject: envelope)
        }
        let pending = try pendingResponse()
        check("closed-controls-pending-flow-drops-waits", try binding.consume(pending) == nil)
        check("pending-then-closed-needs-final-observation", try binding.consume(closed)?.state == .closedDenyOnly)
        for (owner, prep) in [(false, false), (false, true), (true, false)] {
            do {
                _ = try binding.consume(pendingResponse(owner: owner, prep: prep))
                preconditionFailure("Pending drops accepted without both controls closed")
            } catch ProtectionLeaseFailure.bindingMismatch {
                checks.append("pending-drops-control-binding-rejected-\(owner)-\(prep)")
            }
        }
        for (key, wrong) in [("schema", "wrong-schema"), ("runID", "different-run"), ("epoch", UUID().uuidString),
                             ("providerGeneration", UUID().uuidString), ("rootAuditTokenSHA256", String(repeating: "b", count: 64)),
                             ("mode", "tor")] {
            var envelope = try JSONSerialization.jsonObject(with: pending) as! [String: Any]
            var inner = envelope["controlClosure"] as! [String: Any]
            inner[key] = wrong
            envelope["controlClosure"] = inner
            do {
                _ = try binding.consume(JSONSerialization.data(withJSONObject: envelope))
                preconditionFailure("Pending drops accepted wrong inner binding")
            } catch ProtectionLeaseFailure.bindingMismatch {
                checks.append("pending-drops-inner-binding-rejected-" + key)
            }
        }
        for (key, wrong) in [("schema", "wrong-schema"), ("runID", "different-run"),
                             ("epoch", UUID().uuidString), ("providerGeneration", UUID().uuidString)] {
            var envelope = try JSONSerialization.jsonObject(with: pending) as! [String: Any]
            envelope[key] = wrong
            do {
                _ = try binding.consume(JSONSerialization.data(withJSONObject: envelope))
                preconditionFailure("Pending drops accepted wrong outer binding")
            } catch ProtectionLeaseFailure.bindingMismatch {
                checks.append("pending-drops-outer-binding-rejected-" + key)
            }
        }
        for now: UInt64 in [100, 101] {
            do {
                _ = try binding.consume(pending, nowNanoseconds: now, deadlineNanoseconds: 100)
                preconditionFailure("Pending drops renewed an expired deadline")
            } catch ProtectionLeaseFailure.replyTimeout {
                checks.append("pending-drops-deadline-rejected-\(now)")
            }
        }
        print(String(data: try JSONSerialization.data(withJSONObject: ["schema": "P05_PROVIDER_EPOCH_CLOSURE_SELFTEST_V1", "checks": checks, "fixtureOnlyProtocolAndScope": true, "actualXPCClosure": "NOT_RUN", "actualNEEnforcement": "NOT_RUN", "productionRouteAdmission": false], options: [.prettyPrinted, .sortedKeys]), encoding: .utf8)!)
    }
}
