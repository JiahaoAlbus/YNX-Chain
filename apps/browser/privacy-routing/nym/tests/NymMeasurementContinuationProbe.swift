// DATA-only scope/Gate/SDK doubles. Actual continuation and receipt/journal methods
// operate only on the fixture's new private files. No cryptographic keys are made.
@MainActor final class BrowserRouteProtection {
    let scopeID = UUID()
    let runID = UUID().uuidString.lowercased()
    let operation: String
    let expectedBinding: Data?
    var alive = true
    var root: RoutedRootPreparation?
    init(operation: String = "nym-directory-only", binding: Data? = nil) { self.operation = operation; expectedBinding = binding }
    func requireMeasurementBackendStartup(mode: TestMode) throws {
        guard alive else { throw NymProtectedFailure.controlLeaseLost }
    }
    func measurementScopeID() throws -> UUID { scopeID }
    func measurementRunID() throws -> String { runID }
    func measurementOperation() throws -> String { operation }
    func measurementComponents() throws -> [String: String] { Fixture.components }
    func requireMeasurementPeers(_ peers: [String]) throws {
        if let expectedBinding {
            let value = try JSONSerialization.jsonObject(with: expectedBinding) as! [String: Any]
            if value["operation"] as? String == "nym-gateway-list" { precondition(peers.isEmpty) }
        }
    }
    func beginMeasurementDirectory(stage: NymMeasurementStageRequest,
                                   onAcknowledged: (RoutedRootPreparation) -> Void) async throws -> RoutedRootPreparation {
        guard operation == "nym-directory-only" else { throw NymProtectedFailure.controlLeaseLost }
        return try begin(stage: stage, onAcknowledged: onAcknowledged)
    }
    func beginMeasurementNymStage(stage: NymMeasurementStageRequest, priorClosure: RootControlClosureReceipt,
                                 onAcknowledged: (RoutedRootPreparation) -> Void) async throws -> RoutedRootPreparation {
        guard stage.measurementPurpose == operation, try stage.continuationBinding() == expectedBinding,
              priorClosure.state == .closedDenyOnly, priorClosure.runID != runID else { throw NymProtectedFailure.identityRejected }
        return try begin(stage: stage, onAcknowledged: onAcknowledged)
    }
    private func begin(stage: NymMeasurementStageRequest, onAcknowledged: (RoutedRootPreparation) -> Void) throws -> RoutedRootPreparation {
        guard root == nil, stage.stageNonce == runID else { throw NymProtectedFailure.ownershipConflict }
        let value = RoutedRootPreparation(runID: runID)
        root = value; onAcknowledged(value); Fixture.events.append("ack")
        return value
    }
    func trackBackendGate(_ child: OwnedBackendStartGate) { Fixture.events.append("track") }
    func enrollBootstrapGraph(review: Data) async throws -> Int {
        let value = try JSONSerialization.jsonObject(with: review) as! [String: Any]
        let backends = value["backends"] as! [[String: Any]]
        precondition(backends.count == 1 && (backends[0]["listeningEntries"] as! [Any]).isEmpty)
        let destinations = backends[0]["destinations"] as! [Any]
        if operation == "nym-gateway-list" { precondition(destinations.isEmpty) }
        else { precondition(destinations.count == (operation == "nym-directory-only" ? 5 : 6)) }
        Fixture.events.append("enroll")
        return 1
    }
    var bootstrapControlLease: TestLease { get throws { try requireMeasurementBackendStartup(mode: .nym); return TestLease() } }
    func observeNymStageExit(stage: NymMeasurementStageRequest, gate: OwnedBackendStartGate,
                            exit: BackendProcessExit) async throws { Fixture.events.append("exit-observed") }
    func close() { Fixture.events.append("owner-close"); alive = false; root?.close() }
    func sealDirectory(stage: NymMeasurementStageRequest, gate: OwnedBackendStartGate, exit: BackendProcessExit) throws {
        try sealNymStage(stage: stage, gate: gate, exit: exit)
    }
    func sealNymStage(stage: NymMeasurementStageRequest, gate: OwnedBackendStartGate, exit: BackendProcessExit) throws {
        try requireMeasurementBackendStartup(mode: .nym)
        guard gate.prepared?.pid == exit.pid, exit.childReaped, exit.code == 0, exit.signal == nil else { throw NymProtectedFailure.identityRejected }
        Fixture.events.append("sealed"); close()
    }
}

struct BundledNymSupply {
    static let runtimeSHA256 = String(repeating: "b", count: 64)
    static let runtimeRequirement = "DATA-only"
    let executable = URL(fileURLWithPath: "/DATA/nym-socks5-client")
    let packageIdentity = 1
    @MainActor func makePlan(profile: NymDedicatedProfile, latestDirectory: NymLatestDirectoryInput, port: UInt16) throws -> NymRouteLaunchPlan {
        let config = Fixture.home.appendingPathComponent(".nym/socks5-clients/" + profile.id + "/config/config.toml")
        guard NymModeProfileReceipt.hash(try Data(contentsOf: config)) == profile.configSHA256 else { throw NymProtectedFailure.invalidProfileReceipt }
        let selected = try NymActiveDirectorySelector.select(basic: latestDirectory.basic, described: latestDirectory.described, epoch: latestDirectory.epoch)
        return .init(profileID: profile.id, provider: selected.requester, port: port)
    }
}
@MainActor struct NymMeasurementInputs {
    let owner: BrowserRouteProtection
    let bundle = Bundle.main
    let gateSHA256 = String(repeating: "a", count: 64)
    let supply = BundledNymSupply()
    var runID: String { owner.scopeID.uuidString.lowercased() }
    var proof: NymControlledProbe {
        get {
            let origin = URL(string: "https://proof.example.org")!
            return try! .init(url: origin.appendingPathComponent("ynx-route-probe/" + runID + "/proof"),
                responseSHA256: String(repeating: "e", count: 64), runID: runID, reviewedOrigin: origin)
        }
    }
    func requireCurrent(protection: BrowserRouteProtection) throws {
        guard owner === protection else { throw NymProtectedFailure.identityRejected }
        try owner.requireMeasurementBackendStartup(mode: .nym)
    }
}
@MainActor enum NymModeRouteFactory {
    static func prepareMeasurement(protection: BrowserRouteProtection, explicitUserAction: UUID, bundle: Bundle) throws -> NymMeasurementInputs {
        try protection.requireMeasurementBackendStartup(mode: .nym)
        return .init(owner: protection)
    }
}
@MainActor final class NymProtectedRouteProvider {
    var measurementStage: NymMeasurementStageRequest?
    var measurementPriorClosure: RootControlClosureReceipt?
    let measurementProcessResumed = false, measurementBootstrapObserved = false, cleanupConfirmed = false
    let measurementResponseSHA256: String? = nil, measurementProofObservationSHA256: String? = nil
    let measurementResponseBytes: Int? = nil
    let measurementRootClosure: RootControlClosureReceipt? = nil
    init(protection: BrowserRouteProtection, helperSHA256: String, expectedPackageIdentity: Int, profile: NymDedicatedProfile?,
         port: UInt16, explicitUserAction: UUID, bundle: Bundle,
         inputs: @escaping () throws -> (NymLatestDirectoryInput, NymNumericBootstrapPlan, NymControlledProbe, String, URL)) {}
    func start() async throws -> UInt16 { throw NymProtectedFailure.proofScopeNotSupplied }
    func stop() async {}
    // PRODUCT_CLEANUP_CHECK
}
struct NymNumericBootstrapPlan {
    enum Purpose: String { case directoryHTTPS, chainRPC, gatewayWSS }
    struct Peer { let purpose: Purpose; let host: String; let port: UInt16; let transport: Int32; let hostname: String? }
    let peers: [Peer]
    let directoryEpoch: UInt64
    let directorySHA256: [String]
    let receivedAt: Date
    let validUntil: Date
}

@MainActor final class OwnedBackendStartGate {
    static let helperRelativePath = "Contents/Helpers/YNXBackendStartGate"
    var prepared: PreparedBackendIdentity?
    var cleanupChildPID: Int32?
    var cleanupConfirmed = false
    var confirmedNeverStarted: Bool { prepared == nil && cleanupConfirmed }
    var backendOutput: FileHandle
    private let writer: FileHandle
    private var stopped = false
    private var output = Data()
    private var command = ""
    init(helperExecutable: URL, helperSHA256: String, preparation: RoutedRootPreparation, directory: URL) throws {
        Fixture.paths.append(directory.deletingLastPathComponent())
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
        let spool = directory.appendingPathComponent("fixture-spool")
        FileManager.default.createFile(atPath: spool.path, contents: nil, attributes: [.posixPermissions: 0o600])
        writer = try FileHandle(forWritingTo: spool); backendOutput = try FileHandle(forReadingFrom: spool)
    }
    func prepare(specification: TestSpecification) async throws -> PreparedBackendIdentity {
        let args = specification.arguments
        let tail = args.count > 7 && args[1] == "--ynx-reviewed-network" ? Array(args.dropFirst(7)) : Array(args.dropFirst())
        command = tail[0]
        if command == "list-gateways" { precondition(args.count == 6 && specification.outputCaptureLimit == 1_048_576) }
        else { precondition(args[1] == "--ynx-reviewed-network") }
        Fixture.lastArguments = tail
        Fixture.events.append("prepare:" + command)
        let pin: [String: Any] = ["auditTokenHex": String(repeating: "a", count: 64), "pid": 4242, "pidVersion": 1,
            "path": specification.executable.path, "sha256": specification.executableSHA256, "requirement": specification.codeRequirement]
        let value = PreparedBackendIdentity(pid: 4242, processPinJSON: try JSONSerialization.data(withJSONObject: pin))
        prepared = value; cleanupChildPID = value.pid
        return value
    }
    func resume(after acknowledgement: Int, lease: TestLease) async throws {
        Fixture.events.append("resume:" + command)
        let args = Fixture.lastArguments
        if command == "ynx-reviewed-directory" { output = Fixture.body }
        else if command == "init" {
            let id = args[2], gateway = args[6]
            let config = Fixture.home.appendingPathComponent(".nym/socks5-clients/" + id + "/config/config.toml")
            let bytes = Data(("public synthetic config for " + id).utf8)
            try bytes.write(to: config); try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: config.path)
            output = try JSONSerialization.data(withJSONObject: ["id": id, "gateway_id": gateway, "version": "1.1.88", "fallback_listener": NSNull()])
        } else if command == "list-gateways" {
            var rows: [[String: Any]] = []
            if Fixture.registered {
                rows = [["identity": try NymModeGatewayState.publicIdentityBytes(String(repeating: "A", count: 43)),
                    "typ": "remote", "active": Fixture.active, "endpoint": "wss://gateway.example.org/", "fallback_endpoint": NSNull()]]
            }
            output = try JSONSerialization.data(withJSONObject: rows)
        } else {
            Fixture.registered = true; Fixture.active = true
            output = Data() // Real switch may have no stdout; exit is not active-state proof.
        }
        try writer.write(contentsOf: output.prefix(16))
    }
    func poll() async throws -> BackendProcessExit? {
        if Fixture.scenario == "cancel-init" && command == "init" && !stopped { try await Task.sleep(for: .milliseconds(100)) }
        return .init(pid: 4242, code: 0, signal: nil, childReaped: true)
    }
    func stop() async {
        guard !stopped else { return }
        stopped = true
        try? writer.write(contentsOf: output.dropFirst(16)); try? writer.close(); try? backendOutput.close()
        cleanupConfirmed = true
    }
    func requireCompleteOutputCapture() throws { precondition(stopped) }
}

@main struct ContinuationProbe {
    @MainActor static func main() async throws {
        let root = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("ynx-continuation-fixture-" + UUID().uuidString.lowercased(), isDirectory: true).standardizedFileURL
        try NymModeProfileReceipt.ensurePrivateDirectory(root, createExclusive: true)
        Fixture.storage = root
        defer { try? FileManager.default.removeItem(at: root) }
        var checks = 0
        for branch in ["active", "add", "switch", "cancel-init", "wrong-binding"] {
            let run = root.appendingPathComponent(branch, isDirectory: true)
            try NymModeProfileReceipt.ensurePrivateDirectory(run)
            Fixture.home = run.appendingPathComponent("home", isDirectory: true)
            Fixture.cache = run.appendingPathComponent("cache", isDirectory: true)
            try NymModeProfileReceipt.ensurePrivateDirectory(Fixture.home)
            try NymModeProfileReceipt.ensurePrivateDirectory(Fixture.cache)
            Fixture.scenario = "success"; Fixture.events = []; Fixture.paths = []
            Fixture.registered = branch != "add"; Fixture.active = branch == "active"
            Fixture.body = try Fixture.validBody()
            let firstOwner = BrowserRouteProtection()
            let directory = NymMeasurementDirectoryOperation()
            _ = try await directory.run(inputs: .init(owner: firstOwner), stage: Fixture.stage(owner: firstOwner))
            guard let first = directory.result else { fatalError("missing actual directory result") }
            let initPlan = try first.prepareInitialization()
            let binding = try initPlan.continuationBinding()
            let object = try JSONSerialization.jsonObject(with: binding) as! [String: Any]
            precondition(object["scopeID"] == nil && object["stageNonce"] == nil && object["profileSHA256"] == nil)
            precondition(object["profileID"] as? String == "ynx-route-bundled-" + firstOwner.scopeID.uuidString.lowercased())
            checks += 2
            if branch == "cancel-init" {
                Fixture.scenario = branch
                let owner = BrowserRouteProtection(operation: initPlan.measurementPurpose, binding: binding)
                let task = Task { @MainActor in try await initPlan.execute(protection: owner) }
                try await Task.sleep(for: .milliseconds(20)); task.cancel()
                do { _ = try await task.value; fatalError("cancelled init accepted") } catch is CancellationError {}
                precondition(initPlan.cleanupConfirmed && initPlan.processResumed)
                let context = initPlan.profile
                precondition(context.completed == nil)
                let unknown = try NymModeProfileReceipt.readIfPresent(context.stateDirectory.appendingPathComponent("profile-init-unknown.json"))
                precondition(unknown != nil)
                checks += 3
                continue
            }
            let initialized = try await initPlan.execute(protection: BrowserRouteProtection(operation: initPlan.measurementPurpose, binding: binding))
            precondition(initPlan.cleanupConfirmed && initPlan.processResumed && initialized.sequence == 2)
            checks += 1
            do {
                _ = try await initPlan.execute(protection: BrowserRouteProtection(operation: initPlan.measurementPurpose, binding: binding))
                fatalError("one-use initialization replay accepted")
            } catch NymProtectedFailure.ownershipConflict { checks += 1 }
            var list = try initialized.prepareGatewayList()
            precondition(list.numericPeers.isEmpty && list.sequence == 3)
            if branch == "wrong-binding" {
                Fixture.events = []
                let wrongOwner = BrowserRouteProtection(operation: list.measurementPurpose, binding: Data("{}".utf8))
                do {
                    _ = try await list.execute(protection: wrongOwner)
                    fatalError("different signed binding accepted")
                } catch NymProtectedFailure.identityRejected { checks += 1 }
                precondition(!list.processResumed && !Fixture.events.contains("enroll"))
                checks += 1
                continue
            }
            var listed = try await list.execute(protection: BrowserRouteProtection(operation: list.measurementPurpose, binding: list.continuationBinding()))
            checks += 1
            if branch != "active" {
                let change = try listed.prepareGatewayChange()
                precondition(change.measurementPurpose == (branch == "add" ? "nym-gateway-add" : "nym-gateway-switch"))
                let changed = try await change.execute(protection: BrowserRouteProtection(operation: change.measurementPurpose, binding: change.continuationBinding()))
                precondition(changed.sequence == 4)
                list = try changed.prepareGatewayList()
                listed = try await list.execute(protection: BrowserRouteProtection(operation: list.measurementPurpose, binding: list.continuationBinding()))
                precondition(listed.sequence == 5)
                checks += 3
            }
            precondition(listed.gatewayIsActive)
            let runtime = try listed.prepareRuntimeProof()
            let runtimeObject = try JSONSerialization.jsonObject(with: runtime.continuationBinding()) as! [String: Any]
            precondition(runtimeObject["operation"] as? String == "nym-runtime-proof")
            precondition((runtimeObject["operationArguments"] as! [String])[2] == "ynx-protected-numeric-v2")
            checks += 3
            do {
                _ = try await runtime.execute(protection: BrowserRouteProtection(operation: "nym-directory-only"))
                fatalError("runtime borrowed directory authorization")
            } catch NymProtectedFailure.identityRejected { checks += 1 }
            if branch == "active" {
                let context = initPlan.profile
                let config = context.profileRoot.appendingPathComponent("config/config.toml")
                let original = try Data(contentsOf: config)
                try Data("changed public DATA config".utf8).write(to: config)
                do {
                    _ = try listed.prepareRuntimeProof()
                    fatalError("changed profile config accepted")
                } catch NymProtectedFailure.invalidProfileReceipt { checks += 1 }
                try original.write(to: config)
            }
        }
        print("{\"checks\":\(checks),\"realPrivateFilesAndLocks\":true,\"networkUsed\":false,\"scopeGateSDKAreDataDoubles\":true,\"runtimeExecuted\":false}")
    }
}
