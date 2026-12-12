import Darwin
import Foundation

enum PrivacyRouteError: Error { case stale, blocked }
enum NymProtectedFailure: Error { case identityRejected, ownershipConflict }
struct PrivacyRouteEndpoint: Equatable {
    let port: UInt16
    init(port: UInt16) throws { self.port = port }
}
enum BundledNymSupply {
    static let runtimeSHA256 = "controlled-test-runtime"
    static let runtimeRequirement = "controlled-test-requirement"
}
enum NymProtectedGraph {
    struct Pin {
        let auditTokenHex: String
        let pid: Int32
        let pidVersion: Int32
        let path: String
        let sha256 = BundledNymSupply.runtimeSHA256
        let requirement = BundledNymSupply.runtimeRequirement
    }
}
enum ProbeMode { case nym, tor }
struct BackendGraphAcknowledgement {
    var mode = ProbeMode.nym
    let runID: String, epoch: String, providerGeneration: String, rootAuditTokenSHA256: String
    let graphRevision: UInt64
    let backendAuditTokenSHA256: [String]
}
struct FakeRoot {
    var configuration: (runID: String, epoch: UUID)
    var receipt: BackendGraphAcknowledgement?
    func requireValidPreparation() throws {}
}
@MainActor final class FakeProtection {
    enum Phase { case routeEntryConnected, blocked }
    var current: (providerGeneration: String, phase: Phase)
    var bootstrapControlLease: (providerGeneration: String, phase: Phase) { get throws { current } }
    var qualified = true
    init(generation: String) { current = (generation, .routeEntryConnected) }
    func authorizeNewRequest() throws { if !qualified { throw PrivacyRouteError.blocked } }
}
struct FakeGate {
    struct Prepared { var pid: Int32 }
    var prepared: Prepared?
    var observedExit: Int32?
}
struct FakeDiscard {
    let runID: String, epoch: String, providerGeneration: String, backendTokenSHA256: String
    let pid: Int32
}

// SOURCE DECLARATIONS

@MainActor final class NymProtectedRouteProvider {
    enum Phase { case idle, starting, backendReady, connected, blocked }
    // SOURCE PROPERTIES
    var normalProofRegistration: Int? = 1
    var generation = UUID()
    var vendor: FakeGate?, proofGate: FakeGate?
    var preparation: FakeRoot?, protection: FakeProtection?
    var vendorOutputDiscardAcknowledgement: FakeDiscard?
    var selectionDeadline: Date? = .now.addingTimeInterval(360)
    var suspend = false
    var waiter: CheckedContinuation<Void, Never>?
    let port: UInt16
    init(pin: NymProtectedGraph.Pin, port: UInt16, socket: UInt64) {
        self.port = port
        let epoch = UUID()
        let generation = UUID().uuidString
        let graph = BackendGraphAcknowledgement(runID: "controlled-run", epoch: epoch.uuidString,
            providerGeneration: generation, rootAuditTokenSHA256: "controlled-root",
            graphRevision: 2, backendAuditTokenSHA256: ["controlled-token"])
        protection = .init(generation: generation)
        preparation = .init(configuration: (graph.runID, epoch), receipt: graph)
        torListener = (pin, graph, socket)
        vendor = .init(prepared: .init(pid: pin.pid))
        proofGate = .init()
        vendorOutputDiscardAcknowledgement = .init(runID: graph.runID, epoch: graph.epoch,
            providerGeneration: generation, backendTokenSHA256: graph.backendAuditTokenSHA256[0], pid: pin.pid)
        phase = .connected
    }
    func transition(_ next: Phase) { phase = next }
    func requireNormalProofRegistration() async throws {
        if suspend { await withCheckedContinuation { waiter = $0 } }
    }
    // SOURCE METHODS
}

@main @MainActor struct Probe {
    static func openListener(_ port: UInt16) -> (Int32, UInt16) {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        var address = sockaddr_in()
        address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        address.sin_family = sa_family_t(AF_INET)
        address.sin_addr.s_addr = UInt32(INADDR_LOOPBACK).bigEndian
        address.sin_port = port.bigEndian
        var length = socklen_t(address.sin_len)
        precondition(fd >= 0)
        withUnsafeMutablePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                precondition(bind(fd, $0, length) == 0 && listen(fd, 1) == 0)
                precondition(getsockname(fd, $0, &length) == 0)
            }
        }
        return (fd, UInt16(bigEndian: address.sin_port))
    }

    static func expectError(_ body: () async throws -> Void) async {
        do { try await body(); fatalError("Unexpected admission") } catch {}
    }

    static func main() async throws {
        var token = audit_token_t()
        var count = mach_msg_type_number_t(MemoryLayout<audit_token_t>.size / MemoryLayout<integer_t>.size)
        let result = withUnsafeMutablePointer(to: &token) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                task_info(mach_task_self_, task_flavor_t(TASK_AUDIT_TOKEN), $0, &count)
            }
        }
        precondition(result == KERN_SUCCESS)
        let hex = withUnsafeBytes(of: token) { $0.map { String(format: "%02x", $0) }.joined() }
        var path = [CChar](repeating: 0, count: 4096)
        precondition(proc_pidpath(getpid(), &path, UInt32(path.count)) > 0)
        let pin = NymProtectedGraph.Pin(auditTokenHex: hex, pid: getpid(), pidVersion: Int32(token.val.7),
            path: path.withUnsafeBufferPointer { String(cString: $0.baseAddress!) })
        let (first, port) = openListener(0)
        let firstSocket = try NymTorListenerObservation.generation(pin: pin, port: port)
        func route() -> NymProtectedRouteProvider { .init(pin: pin, port: port, socket: firstSocket) }
        let upstream = route()
        var losses = 0
        let lease = try await upstream.acquireTorUpstream { losses += 1 }
        let binding = try lease.requireCurrent()
        precondition(binding.endpoint.port == port && binding.socketGeneration == firstSocket && binding.pid == getpid())
        await expectError { _ = try await upstream.acquireTorUpstream {} }
        lease.close()
        lease.close()
        precondition(losses == 1 && upstream.phase == .connected)
        await expectError { _ = try lease.requireCurrent() }

        let secondLease = try await upstream.acquireTorUpstream { losses += 1 }
        upstream.transition(.blocked)
        precondition(losses == 2)
        await expectError { _ = try secondLease.requireCurrent() }

        for stage in [NymProtectedRouteProvider.Phase.idle, .starting, .backendReady, .blocked] {
            let test = route()
            test.transition(stage)
            await expectError { _ = try await test.acquireTorUpstream {} }
        }
        let synthetic = route()
        synthetic.normalProofRegistration = nil
        await expectError { _ = try await synthetic.acquireTorUpstream {} }

        let race = route()
        race.suspend = true
        let pending = Task { try await race.acquireTorUpstream {} }
        while race.waiter == nil { await Task.yield() }
        race.transition(.blocked)
        race.generation = UUID()
        race.waiter?.resume()
        await expectError { _ = try await pending.value }

        for change in 0..<5 {
            let full = route()
            var revoked = false
            let observed = try await full.acquireTorUpstream { revoked = true }
            switch change {
            case 0: full.protection?.qualified = false
            case 1: full.protection?.current.providerGeneration = UUID().uuidString
            case 2: full.selectionDeadline = .distantPast
            case 3: full.proofGate?.observedExit = 1
            default: full.protection?.current.phase = .blocked
            }
            await expectError { _ = try observed.requireCurrent() }
            precondition(revoked)
        }
        let replacement = route()
        let held = try await replacement.acquireTorUpstream { losses += 1 }
        precondition(close(first) == 0)
        let (next, rebound) = openListener(port)
        defer { close(next) }
        let secondSocket = try NymTorListenerObservation.generation(pin: pin, port: port)
        precondition(rebound == port && firstSocket != secondSocket)
        await expectError { _ = try held.requireCurrent() }
        await expectError { _ = try await replacement.acquireTorUpstream {} }
        precondition(losses == 3)
        print("PASS real IPv4 loopback socket/rebind, single consumer, callback, stale acquisition, normal-only and control loss")
    }
}
