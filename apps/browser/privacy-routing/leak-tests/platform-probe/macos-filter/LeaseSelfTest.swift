import Foundation
import CryptoKit
import Darwin

@main enum LeaseSelfTest {
    @MainActor static func main() async throws {
        // Real caller-only public Mach task audit token, independently checked via the existing C
        // public API bridge. No NE registration, fake signing team or system change is performed.
        let own = try RoutedOwnAuditToken.copy()
        let independentOwn = try PublicIdentity.ownToken()
        precondition(own.count == 32 && own == independentOwn)
        let name = URL(fileURLWithPath: CommandLine.arguments[0]).lastPathComponent
        let identity = try PublicIdentity.inspect(token: own, requirement: "identifier \"\(name)\"")
        precondition(identity.pid == ProcessInfo.processInfo.processIdentifier && identity.pidVersion > 0)
        do { _ = try RoutedIsolationConfiguration(teamIdentifier: "NOT_CONFIGURED", mode: .tor, runID: "lease-test", epoch: UUID(), expectedBrowserSHA256: String(repeating: "a", count: 64)); preconditionFailure("No-team setup was accepted") } catch ProtectionLeaseFailure.signingNotConfigured {}

        // FIXTURE protocol messages/reducer only. The team string below is never sent to XPC or
        // claimed as a real identity. None of these tests is an installed-filter/network verdict.
        let configuration = try RoutedIsolationConfiguration(teamIdentifier: "FIXTURE001", mode: .tor, runID: "lease-test", epoch: UUID(), expectedBrowserSHA256: String(repeating: "a", count: 64))
        let root = Data(repeating: 7, count: 32), provider = UUID().uuidString
        var lease = ProtectionLease(configuration: configuration); try lease.begin(rootToken: root); let generation = lease.generation
        func request(_ seq: UInt64, mode: RoutedIsolationMode = .tor) -> ProtectionLeaseRequest { .init(runID: configuration.runID, epoch: configuration.epoch.uuidString, mode: mode, requestNonce: UUID().uuidString, requestSequence: seq, providerGeneration: seq == 1 ? nil : provider) }
        func response(_ request: ProtectionLeaseRequest, state: String = "blocked", sequence: UInt64 = 0, nonce: String? = nil, providerID: String? = nil, rootHash: String? = nil, milliseconds: UInt32 = 750) -> ProtectionLeaseSnapshot { .init(schema: "P05_PROTECTION_LEASE_V2", runID: request.runID, epoch: request.epoch, mode: request.mode, requestNonce: nonce ?? request.requestNonce, requestSequence: request.requestSequence, providerGeneration: providerID ?? provider, rootAuditTokenSHA256: rootHash ?? ProtectionLease.hash(root), routeSequence: sequence, state: state, leaseMilliseconds: milliseconds, kernelSourceAppMatches: 0, verifiedWebKitProcessCount: 0) }
        let first = request(1)
        do { try lease.accept(response(first, state: "connected"), request: first, generation: generation, now: 1000); preconditionFailure("Enrollment self-granted connected") } catch ProtectionLeaseFailure.bindingMismatch {}
        try lease.accept(response(first), request: first, generation: generation, now: 1000)
        precondition(lease.phase == .blocked && lease.isLive(now: 2000))
        let connect = request(2)
        do { try lease.accept(response(connect, state: "connected", sequence: 1), request: connect, generation: generation, now: 2000); preconditionFailure("Heartbeat silently connected") } catch ProtectionLeaseFailure.bindingMismatch {}
        try lease.accept(response(connect, state: "connected", sequence: 1), request: connect, generation: generation, now: 2000, expectedRouteSequence: 1)
        precondition(lease.phase == .routeEntryConnected)
        let heartbeat = request(3)
        for bad in [response(heartbeat, state: "connected", sequence: 1, nonce: UUID().uuidString), response(heartbeat, state: "connected", sequence: 1, rootHash: String(repeating: "0", count: 64)), response(heartbeat, state: "connected", sequence: 1, milliseconds: 60000)] {
            do { try lease.accept(bad, request: heartbeat, generation: generation, now: 3000); preconditionFailure("Bad binding/TTL accepted") } catch ProtectionLeaseFailure.bindingMismatch {}
        }
        do { try lease.accept(response(heartbeat, state: "connected", sequence: 1, providerID: UUID().uuidString), request: heartbeat, generation: generation, now: 3000); preconditionFailure("Provider restart revived lease") } catch ProtectionLeaseFailure.providerRestarted {}
        try lease.accept(response(heartbeat, state: "connected", sequence: 1), request: heartbeat, generation: generation, now: 3000)
        let previousDeadline = lease.deadline
        do { try lease.accept(response(connect, state: "connected", sequence: 1), request: connect, generation: generation, now: 999999); preconditionFailure("Old reply extended lease") } catch ProtectionLeaseFailure.staleReply {}
        precondition(lease.deadline == previousDeadline && !lease.isLive(now: previousDeadline))
        lease.invalidate(.heartbeatExpired)
        do { try lease.accept(response(request(4), state: "connected", sequence: 1), request: request(4), generation: generation, now: 4000); preconditionFailure("Late completion revived old generation") } catch ProtectionLeaseFailure.cancelled {}
        precondition(lease.phase == .lost)
        let client = RoutedIsolationClient(configuration: configuration, onLeaseLost: { _ in preconditionFailure("Wrong-instance preflight should not begin a lease") })
        do { _ = try await client.enroll(backendReviewJSON: Data("{}".utf8)); preconditionFailure("CLI test instance entered routed XPC") } catch ProtectionLeaseFailure.wrongApplicationInstance {}
        var relay: [String: Any] = [:]
        if CommandLine.arguments.count == 5 { relay = try verifyRelay(relay: CommandLine.arguments[1], first: CommandLine.arguments[2], second: CommandLine.arguments[3], directory: CommandLine.arguments[4]) }
        let output: [String: Any] = ["schema": "P05_NATIVE_LEASE_DELTA_TEST_V1", "realOwnSwiftAndCAuditTokenMatch": true, "realOwnPidVersion": identity.pidVersion, "fixtureProtocolRegression": "PASS", "noTeamRejectedBeforeXPC": true, "wrongAppRejectedBeforeXPC": true, "ownedExecRelay": relay, "privateAuditTokenAPIUsed": false, "actualSignedXPC": "NOT_RUN", "newNECrashIsolation": "NOT_RUN", "productionRouteAdmission": false]
        print(String(data: try JSONSerialization.data(withJSONObject: output, options: [.sortedKeys]), encoding: .utf8)!)
    }
    @MainActor private static func verifyRelay(relay: String, first: String, second: String, directory: String) throws -> [String: Any] {
        let folder = URL(fileURLWithPath: directory), target = folder.appendingPathComponent("LeaseBackendFixture"), ticketURL = folder.appendingPathComponent("ticket.json")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700]); try FileManager.default.copyItem(at: URL(fileURLWithPath: first), to: target)
        let expected = ProtectionLease.hash(try Data(contentsOf: target)), epoch = UUID(), runID = "owned-relay-delta"
        func arguments(hash: String) -> [String] { ["--target", target.path, "--sha256", hash, "--ticket", ticketURL.path, "--run-id", runID, "--epoch", epoch.uuidString, "--"] }
        let process = Process(), pipe = Pipe(); process.executableURL = URL(fileURLWithPath: relay); process.arguments = arguments(hash: expected); process.standardOutput = pipe; process.standardError = Pipe(); try process.run()
        defer { if process.isRunning { process.terminate(); process.waitUntilExit() } }
        func ready() throws -> [String: Any] {
            var descriptor = pollfd(fd: pipe.fileHandleForReading.fileDescriptor, events: Int16(POLLIN), revents: 0)
            guard poll(&descriptor, 1, 3000) > 0 else { throw FilterFailure.rejected("Owned relay fixture did not become ready") }
            var buffer = [UInt8](repeating: 0, count: 1024); let count = read(descriptor.fd, &buffer, buffer.count)
            guard count > 0, let value = try JSONSerialization.jsonObject(with: Data(buffer.prefix(count))) as? [String: Any] else { throw FilterFailure.rejected("Owned backend ready output missing") }; return value
        }
        let initial = try ready(); precondition(initial["variant"] as? Int == 1 && initial["pid"] as? Int == Int(process.processIdentifier))
        let ticket = try JSONDecoder().decode(BackendLaunchIdentityTicket.self, from: Data(contentsOf: ticketURL))
        do { _ = try ticket.processPinJSON(runID: runID, epoch: epoch, launchedPID: process.processIdentifier, expectedPath: target.path, expectedSHA256: expected, requirement: "identifier \"LeaseBackendFixture\""); preconditionFailure("Pre-exec ticket exposed a runtime pin") } catch ProtectionLeaseFailure.identityUnavailable {}
        let oldPin = ProcessPin(auditTokenHex: ticket.auditTokenHex, pid: ticket.pid, pidVersion: ticket.pidVersion, path: target.path, sha256: expected, requirement: "identifier \"LeaseBackendFixture\"")
        precondition((try? oldPin.verifyLive()) == nil) // Recorded old relay failure is not hidden.
        var copied = [UInt8](repeating: 0, count: 32), nameStatus: Int32 = 0, infoStatus: Int32 = 0
        let probe = YNXCopyAuditViaTaskName(process.processIdentifier, &copied, copied.count, &nameStatus, &infoStatus)
        guard probe == 0 else {
            process.terminate(); process.waitUntilExit()
            return ["taskNameStatus": nameStatus, "taskInfoAuditStatus": infoStatus, "postExecTokenRead": false, "preExecTokenRejected": true, "ownedPID": process.processIdentifier, "ownedExitSignal": process.terminationStatus, "requiresKernelFlowTokenOrCalleeSelfReporter": true, "actualNECallback": "NOT_RUN"]
        }
        let swiftInput = try OwnedBackendAuditReader.readReviewPin(for: process, expectedPath: target.path, expectedSHA256: expected, codeRequirement: "identifier \"LeaseBackendFixture\"")
        let postToken = Data(copied), actual = try PublicIdentity.inspect(token: postToken, requirement: "identifier \"LeaseBackendFixture\"")
        let pin = try JSONDecoder().decode(ProcessPin.self, from: swiftInput)
        precondition(pin.token == postToken)
        _ = try pin.verifyLive()
        precondition(actual.pid == process.processIdentifier && actual.pidVersion != ticket.pidVersion)
        let cache = try VerifiedPinCache(pins: [pin]); precondition(cache.isCurrent(pin))
        let endpoint = FilterEndpoint(host: "127.0.0.1", port: UInt16(initial["port"] as! Int), transport: 6); precondition(cache.ownsListener(pin, endpoint))
        let replacement = try Data(contentsOf: URL(fileURLWithPath: second)); precondition(ProtectionLease.hash(replacement) != expected)
        try replacement.write(to: target, options: .atomic); precondition(chmod(target.path, 0o755) == 0)
        precondition(kill(process.processIdentifier, SIGUSR1) == 0); let changed = try ready(); precondition(changed["variant"] as? Int == 2 && changed["pid"] as? Int == Int(process.processIdentifier))
        precondition(!cache.isCurrent(pin)) // Same PID/path after exec cannot reuse the old code pin.
        process.terminate(); process.waitUntilExit()
        let reject = Process(); reject.executableURL = URL(fileURLWithPath: relay); reject.arguments = arguments(hash: ProtectionLease.hash(replacement)); reject.standardOutput = Pipe(); reject.standardError = Pipe(); try reject.run(); reject.waitUntilExit(); precondition(reject.terminationStatus == 78)
        return ["taskNameStatus": nameStatus, "taskInfoAuditStatus": infoStatus, "postExecTokenRead": true, "preExecTokenRejected": true, "livePostExecTokenPathSecCodeSHA256Verified": true, "entryListenerOwnedByPinnedProcess": true, "samePIDSamePathReplacementRejected": true, "existingTicketRejected": true, "ownedPID": process.processIdentifier, "ownedExitSignal": process.terminationStatus, "sourceAppResponsibility": "UNKNOWN_NOT_AN_NE_CALLBACK", "networkExtensionInstalled": false]
    }
}
