// Actual directory operation plus DATA-only Root/Gate doubles and real local spool I/O.
// No process, Root, signature, network authority or Provider is created by this fixture.
import Foundation
import CryptoKit
import Darwin

// PRODUCT_ERRORS
// PRODUCT_ADAPTER_ERRORS
// PRODUCT_SELECTION
// PRODUCT_GATEWAY
// PRODUCT_SELECTOR
// PRODUCT_LATEST_DIRECTORY
// PRODUCT_DIRECTORY_SNAPSHOT
// PRODUCT_OUTPUT_IDENTITY
// PRODUCT_NETWORK_POLICY
// PRODUCT_STAGE_REQUEST
struct NymRouteLaunchPlan {
    let profileID: String, provider: String
    let port: UInt16
    // PRODUCT_RUN_ARGUMENTS
}
// PRODUCT_OPERATION_ARGUMENTS
enum NymModeProfileReceipt {
    // PRODUCT_PRIVATE_DIRECTORY
    // PRODUCT_READ
    // PRODUCT_WRITE
    // PRODUCT_HASH
}
enum NymProtectedGraph {
    // PRODUCT_PIN
}
@MainActor enum NymProtectedRouteProvider {
    // PRODUCT_CLEANUP_CHECK
}
struct BackendProcessExit { let pid: Int32; let code: Int32?; let signal: Int32?; let childReaped: Bool }
struct PreparedBackendIdentity { let pid: Int32; let processPinJSON: Data }
enum TestMode: String, Codable { case nym }
struct TestConfiguration { let mode = TestMode.nym; let runID: String; let epoch = UUID() }
struct TestRootReceipt {
    let rootAuditTokenSHA256: String
    let providerGeneration = "A50D2EA8-D31F-4AA6-9C79-465EF2A1BE68"
}
struct RootControlClosureReceipt: Encodable {
    enum State: String, Codable { case closedDenyOnly = "closed-deny-only" }
    let schema = "P05_OBSERVED_CONTROL_CLOSURE_V1"
    let state = State.closedDenyOnly
    let ownerControlClosed = true, preparationControlClosed = true
    let runID, epoch, providerGeneration, rootAuditTokenSHA256: String
    let mode = TestMode.nym
}
@MainActor final class RoutedRootPreparation {
    let configuration: TestConfiguration
    let receipt: TestRootReceipt? = TestRootReceipt(rootAuditTokenSHA256: NymModeProfileReceipt.hash(Data(repeating: 1, count: 32)))
    var closed = false
    init(runID: String) { configuration = .init(runID: runID) }
    func requireValidPreparation() throws {
        guard !closed else { throw NymProtectedFailure.controlLeaseLost }
    }
    func close() { closed = true }
}
enum RoutedOwnAuditToken { static func copy() throws -> Data { Data(repeating: 1, count: 32) } }
struct TestLease { enum Phase { case blocked }; let phase = Phase.blocked }
@MainActor enum RootClosureObserver {
    static func awaitClosed(preparation: RoutedRootPreparation) async throws -> RootControlClosureReceipt {
        Fixture.events.append("root-observed")
        if Fixture.scenario == "cancel-after-seal" { try await Task.sleep(for: .milliseconds(100)) }
        guard preparation.closed, Fixture.scenario != "root-unknown" else { throw NymProtectedFailure.cleanupUnconfirmed }
        return .init(runID: preparation.configuration.runID, epoch: preparation.configuration.epoch.uuidString,
            providerGeneration: preparation.receipt!.providerGeneration, rootAuditTokenSHA256: preparation.receipt!.rootAuditTokenSHA256)
    }
}
@MainActor final class BrowserRouteProtection {
    let scopeID = UUID(uuidString: "550e8400-e29b-41d4-a716-446655440000")!
    let runID = "550e8400-e29b-41d4-a716-446655440001"
    var alive = true
    var root: RoutedRootPreparation?
    func requireMeasurementBackendStartup(mode: TestMode) throws {
        guard alive else { throw NymProtectedFailure.controlLeaseLost }
    }
    func measurementScopeID() throws -> UUID { scopeID }
    func measurementRunID() throws -> String { runID }
    func measurementOperation() throws -> String { "nym-directory-only" }
    func measurementComponents() throws -> [String: String] { Fixture.components }
    func requireMeasurementPeers(_ peers: [String]) throws {
        guard peers == Fixture.stage(owner: self).numericPeers else { throw NymProtectedFailure.identityRejected }
    }
    func beginMeasurementDirectory(stage: NymMeasurementStageRequest,
                                   onAcknowledged: (RoutedRootPreparation) -> Void) async throws -> RoutedRootPreparation {
        guard root == nil, stage.stageNonce == runID else { throw NymProtectedFailure.ownershipConflict }
        let value = RoutedRootPreparation(runID: runID)
        root = value
        onAcknowledged(value)
        Fixture.events.append("ack")
        if Fixture.scenario == "ack-failure" { throw CancellationError() }
        return value
    }
    func beginMeasurementNymStage(stage: NymMeasurementStageRequest, priorClosure: RootControlClosureReceipt,
                                 onAcknowledged: (RoutedRootPreparation) -> Void) async throws -> RoutedRootPreparation {
        throw NymProtectedFailure.unsupportedRuntime // This driver tests only directory.
    }
    func observeNymStageExit(stage: NymMeasurementStageRequest, gate: OwnedBackendStartGate,
                            exit: BackendProcessExit) async throws { Fixture.events.append("exit-observed") }
    func sealNymStage(stage: NymMeasurementStageRequest, gate: OwnedBackendStartGate, exit: BackendProcessExit) throws {
        throw NymProtectedFailure.unsupportedRuntime
    }
    func trackBackendGate(_ child: OwnedBackendStartGate) { Fixture.events.append("track") }
    func enrollBootstrapGraph(review: Data) async throws -> Int {
        let value = try JSONSerialization.jsonObject(with: review) as! [String: Any]
        let backends = value["backends"] as! [[String: Any]]
        precondition(backends.count == 1 && backends[0]["role"] as? String == "nym")
        precondition((backends[0]["listeningEntries"] as! [Any]).isEmpty)
        precondition((backends[0]["destinations"] as! [Any]).count == 5)
        precondition((value["entries"] as! [Any]).count == 1)
        Fixture.events.append("enroll")
        return 1
    }
    var bootstrapControlLease: TestLease { get throws { try requireMeasurementBackendStartup(mode: .nym); return TestLease() } }
    func close() { Fixture.events.append("owner-close"); alive = false; root?.close() }
    func sealDirectory(stage: NymMeasurementStageRequest, gate: OwnedBackendStartGate, exit: BackendProcessExit) throws {
        try requireMeasurementBackendStartup(mode: .nym)
        if Fixture.scenario == "seal-rejected" { throw NymProtectedFailure.controlLeaseLost }
        guard stage.stageNonce == runID, gate.prepared?.pid == exit.pid,
              exit.childReaped, exit.code == 0, exit.signal == nil else { throw NymProtectedFailure.identityRejected }
        Fixture.events.append("sealed")
        close()
    }
}
struct BundledNymSupply {
    static let runtimeSHA256 = String(repeating: "b", count: 64)
    static let runtimeRequirement = "DATA-only"
    let executable = URL(fileURLWithPath: "/DATA/nym-socks5-client")
}
struct TestSpecification {
    enum Output { case standardOutput }
    let executable: URL
    let executableSHA256: String
    let codeRequirement: String
    let arguments: [String]
    let environment: [String: String]
    let output: Output
    let outputCaptureLimit: Int
}
@MainActor final class OwnedBackendStartGate {
    static let helperRelativePath = "Contents/Helpers/YNXBackendStartGate"
    var prepared: PreparedBackendIdentity?
    var cleanupChildPID: Int32?
    var cleanupConfirmed = false
    var confirmedNeverStarted: Bool { prepared == nil && cleanupConfirmed }
    var backendOutput: FileHandle
    private let writer: FileHandle
    private var didStop = false
    private var resumed = false
    private let directory: URL
    init(helperExecutable: URL, helperSHA256: String, preparation: RoutedRootPreparation, directory: URL) throws {
        self.directory = directory
        Fixture.paths.append(directory.deletingLastPathComponent())
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
        let spool = directory.appendingPathComponent("fixture-spool")
        FileManager.default.createFile(atPath: spool.path, contents: nil, attributes: [.posixPermissions: 0o600])
        writer = try FileHandle(forWritingTo: spool)
        backendOutput = try FileHandle(forReadingFrom: spool)
        Fixture.gates.append(self)
    }
    func prepare(specification: TestSpecification) async throws -> PreparedBackendIdentity {
        Fixture.events.append("prepare")
        precondition(specification.arguments.last == "ynx-reviewed-directory" && specification.arguments.count == 8)
        precondition(specification.outputCaptureLimit == 16_777_216)
        let pin: [String: Any] = ["auditTokenHex": String(repeating: "a", count: 64), "pid": 4242,
            "pidVersion": 1, "path": specification.executable.path, "sha256": specification.executableSHA256,
            "requirement": specification.codeRequirement]
        let value = PreparedBackendIdentity(pid: 4242, processPinJSON: try JSONSerialization.data(withJSONObject: pin))
        prepared = value; cleanupChildPID = value.pid
        return value
    }
    func resume(after acknowledgement: Int, lease: TestLease) async throws {
        Fixture.events.append("resume")
        resumed = true
        try writer.write(contentsOf: Fixture.body.prefix(16))
    }
    func poll() async throws -> BackendProcessExit? {
        if Fixture.scenario == "cancel" && !didStop { try await Task.sleep(for: .milliseconds(100)) }
        return BackendProcessExit(pid: 4242, code: Fixture.scenario == "nonzero" ? 1 : 0, signal: nil, childReaped: true)
    }
    func stop() async {
        guard !didStop else { return }
        Fixture.events.append("gate-stop")
        didStop = true
        if resumed { try? writer.write(contentsOf: Fixture.body.dropFirst(16)) }
        try? writer.close(); try? backendOutput.close()
        cleanupConfirmed = true
    }
    func requireCompleteOutputCapture() throws {
        guard didStop, Fixture.scenario != "capture-incomplete" else { throw NymProtectedFailure.outputCaptureIncomplete }
    }
}
@MainActor struct NymMeasurementInputs {
    let owner: BrowserRouteProtection
    let bundle = Bundle.main
    let gateSHA256 = String(repeating: "a", count: 64)
    let supply = BundledNymSupply()
    func requireCurrent(protection: BrowserRouteProtection) throws {
        guard owner === protection else { throw NymProtectedFailure.identityRejected }
        try owner.requireMeasurementBackendStartup(mode: .nym)
    }
}
@MainActor final class NymMeasurementProfileContext {
    func releaseAfterConfirmedCleanup() {}
}
struct NymModeGatewayState {}
@MainActor final class NymMeasurementStageResult {
    let directory: NymMeasurementDirectorySnapshot
    init(request: NymMeasurementStageRequest, directory: NymMeasurementDirectorySnapshot,
         profile: NymMeasurementProfileContext?, gateway: NymModeGatewayState?, closure: RootControlClosureReceipt,
         resultSHA256: String, supply: BundledNymSupply, bundle: Bundle, gateSHA256: String) { self.directory = directory }
}
@MainActor final class NymMeasurementContinuation {
    let sequence = UInt64(2)
    let prior: NymMeasurementStageResult
    let priorClosure: RootControlClosureReceipt
    let profile = NymMeasurementProfileContext()
    init(prior: NymMeasurementStageResult, closure: RootControlClosureReceipt) { self.prior = prior; priorClosure = closure }
    func requireCurrent() throws { throw NymProtectedFailure.unsupportedRuntime }
    func beforeResume(scopeID: String) throws { throw NymProtectedFailure.unsupportedRuntime }
    func complete(bytes: Data, exit: BackendProcessExit, stage: NymMeasurementStageRequest,
                  closure: RootControlClosureReceipt) throws -> NymMeasurementStageResult { throw NymProtectedFailure.unsupportedRuntime }
}
@MainActor // PRODUCT_DIRECTORY_OPERATION

@MainActor enum Fixture {
    static var scenario = "success"
    static var body = Data()
    static var events: [String] = []
    static var paths: [URL] = []
    static var gates: [OwnedBackendStartGate] = []
    static let components = ["manifest": String(repeating: "a", count: 64), "nym": String(repeating: "b", count: 64),
        "probe": String(repeating: "c", count: 64), "successor": String(repeating: "d", count: 64), "proofResponse": String(repeating: "e", count: 64)]
    static func stage(owner: BrowserRouteProtection) -> NymMeasurementStageRequest {
        .init(schema: "YNX_NYM_MEASUREMENT_STAGE_REQUEST_1", scopeID: owner.scopeID.uuidString.lowercased(),
            stageNonce: owner.runID, sequence: 1, stage: .directory, operationArguments: ["ynx-reviewed-directory"],
            components: components, endpoints: NymMeasurementStageRequest.measurementBootstrapEndpoints,
            bootstrapSourceSHA256: NymMeasurementStageRequest.bootstrapSourceSHA256,
            directoryEpoch: nil, directorySHA256: nil, previousRequestSHA256: nil, previousRootClosureSHA256: nil)
    }
    static func validBody() throws -> Data {
        let now = Date()
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let refreshed = formatter.string(from: now).replacingOccurrences(of: "T", with: " ").replacingOccurrences(of: "Z", with: " +00:00:00")
        let entry = String(repeating: "A", count: 43), exit = String(repeating: "B", count: 43)
        func node(_ id: Int, _ identity: String, _ role: String) -> [String: Any] {
            ["node_id": id, "ed25519_identity_pubkey": identity, "role": role, "performance": "0.9",
             "supported_roles": ["entry": true, "exit_nr": true], "ip_addresses": ["1.1.1.1"],
             "entry": ["hostname": "gateway.example.org", "wss_port": 443]]
        }
        func desc(_ id: Int, _ identity: String) -> [String: Any] {
            ["node_id": id, "description": ["host_information": ["keys": ["ed25519": identity],
                "hostname": "gateway.example.org", "ip_address": ["1.1.1.1"]],
                "mixnet_websockets": ["wss_port": 443], "network_requester": ["address": entry + "." + entry + "@" + identity]]]
        }
        let rows = [node(1, entry, "EntryGateway"), node(2, exit, "ExitGateway")]
        let object: [String: Any] = ["schema": "YNX_NYM_DIRECTORY_V1", "basic": ["metadata": ["status": NSNull(),
            "absolute_epoch_id": 1, "rotation_id": 1, "refreshed_at": refreshed],
            "nodes": ["data": rows, "pagination": ["page": 0, "total": 2]]],
            "described": ["data": [desc(1, entry), desc(2, exit)], "pagination": ["page": 0, "total": 2]],
            "epoch": ["total_elapsed_epochs": 1, "current_epoch_start": ISO8601DateFormatter().string(from: now.addingTimeInterval(-60)),
                "epoch_length": ["secs": 3600, "nanos": 0]]]
        return try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
    }
}
@main struct Probe {
    @MainActor static func main() async throws {
        var checks = 0
        let original = try Fixture.validBody()
        for name in ["success", "nonzero", "capture-incomplete", "ack-failure", "invalid-body", "root-unknown", "cancel", "cancel-after-seal", "seal-rejected"] {
            Fixture.scenario = name
            Fixture.events = []; Fixture.paths = []; Fixture.gates = []
            Fixture.body = name == "invalid-body" ? Data("{}".utf8) : original
            let owner = BrowserRouteProtection()
            let inputs = NymMeasurementInputs(owner: owner)
            let operation = NymMeasurementDirectoryOperation()
            let work = Task { @MainActor in try await operation.run(inputs: inputs, stage: Fixture.stage(owner: owner)) }
            if name == "cancel" || name == "cancel-after-seal" {
                try await Task.sleep(for: .milliseconds(20))
                work.cancel()
            }
            let result = await work.result
            switch result {
            case .success(let digest):
                precondition(name == "success" && digest == NymModeProfileReceipt.hash(original))
            case .failure(let error):
                let reason = (error as? NymProtectedFailure)?.rawValue
                    ?? (error as? NymRouteAdapterError).map { String(describing: $0) } ?? "untyped-error"
                precondition(name != "success", "DATA scenario=" + name + " reason=" + reason + " events=" + Fixture.events.joined(separator: ","))
                if name == "nonzero" { precondition(error as? NymProtectedFailure == .directoryFailed) }
                if name == "capture-incomplete" { precondition(error as? NymProtectedFailure == .outputCaptureIncomplete) }
                if name == "cancel" || name == "cancel-after-seal" || name == "ack-failure" { precondition(error is CancellationError) }
                if name == "seal-rejected" { precondition(error as? NymProtectedFailure == .controlLeaseLost) }
            }
            checks += 1
            precondition(operation.processResumed == (name != "ack-failure"))
            precondition(operation.cleanupConfirmed == (name != "root-unknown"))
            checks += 2
            precondition(Fixture.events.filter { $0 == "enroll" }.count <= 1 && Fixture.events.filter { $0 == "resume" }.count <= 1)
            checks += 1
            let rootIndex = Fixture.events.firstIndex(of: "root-observed")!
            precondition(Fixture.events.firstIndex(of: "owner-close")! < rootIndex)
            checks += 1
            for path in Fixture.paths {
                precondition(FileManager.default.fileExists(atPath: path.path) == (name == "root-unknown"))
                if FileManager.default.fileExists(atPath: path.path) { try FileManager.default.removeItem(at: path) }
            }
            do { _ = try await operation.run(inputs: inputs, stage: Fixture.stage(owner: owner)); fatalError("replayed") }
            catch NymProtectedFailure.ownershipConflict { checks += 1 }
        }
        print("{\"checks\":\(checks),\"networkUsed\":false,\"rootAndGateAreDoubles\":true,\"realSpoolIO\":true}")
    }
}
