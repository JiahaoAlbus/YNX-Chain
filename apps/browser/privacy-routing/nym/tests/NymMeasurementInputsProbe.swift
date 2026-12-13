// Actual input/codec methods with explicit DATA readback doubles, not a signed
// application, measurement authority, Provider, proof transport or network test.
import Foundation
import CryptoKit
import Darwin

// PRODUCT_ERRORS
enum NymRouteAdapterError: Error { case invalidConfiguration, probeFailed }
struct NymRouteLaunchPlan {
    let profileID: String
    let provider: String
    let port: UInt16
    // PRODUCT_DOMAIN
    // PRODUCT_RUN_ARGUMENTS
}
// PRODUCT_CONTROLLED_PROBE
// PRODUCT_GATEWAY_ENDPOINT
// PRODUCT_MEASUREMENT_BINDING
struct NymReviewedNetworkPolicy {
    struct Endpoint: Codable {
        let purpose: String
        let scheme: String
        let host: String
        let port: UInt16
        let addresses: [String]
    }
}
// PRODUCT_OPERATION_ARGUMENTS
// PRODUCT_STAGE_REQUEST
@MainActor // PRODUCT_STAGE_LEDGER

@MainActor enum BundledNymBuildPins {
    static let preSignRuntimeSHA256: String? = "bfcf8838bf48e452917d543554c5366c750c10ccd4bd2619b5d038a10bf0a928"
    static let successorPatchSHA256: String? = "bd7e793d89ad0beb0647be9de00be1e147ae462229a3a7fe9be1258502aae761"
    static let team: String? = "DATA000001"
}
struct TestPackageIdentity { let teamIdentifier: String? }
@MainActor struct BundledNymSupply {
    static let manifestSHA256 = String(repeating: "a", count: 64)
    static let runtimeSHA256 = String(repeating: "b", count: 64)
    var application = URL(fileURLWithPath: "/DATA-not-installed.app")
    let packageIdentity = TestPackageIdentity(teamIdentifier: "DATA000001")
    static var loadRejected = false
    static func load(application: URL, expectedPackageIdentity: TestPackageIdentity) throws -> Self {
        if loadRejected { throw BundledNymSupplyError.invalidSignature }
        return Self()
    }
    // PRODUCT_COMPONENTS
    // PRODUCT_COMPONENT_CHECK
}
@MainActor enum NymModeRouteFactory {
    // PRODUCT_MEASUREMENT_TARGET
}
enum NymProofHelper {
    struct Pin { let executable: URL; let sha256: String; let requirement: String }
    @MainActor static var pin = Pin(executable: URL(fileURLWithPath: "/DATA-probe"),
                         sha256: String(repeating: "c", count: 64), requirement: "DATA-not-a-code-requirement")
    @MainActor static func pinnedExecutable(in bundle: Bundle) throws -> Pin { pin }
    static let flag = "--ynx-nym-proof-v1"
    // PRODUCT_PROOF_REQUEST
    // PRODUCT_PROOF_PARSE
}
enum NymMeasurementProofHelper {
    static let flag = "--ynx-nym-measurement-proof-v1"
    // PRODUCT_MEASUREMENT_CLAIMS
    // PRODUCT_MEASUREMENT_ARGUMENTS
    // PRODUCT_MEASUREMENT_PARSE
}
@MainActor final class BrowserRouteProtection {
    let scopeID = UUID(uuidString: "550e8400-e29b-41d4-a716-446655440000")!
    var alive = true
    var peersAllowed = true
    var components: [String: String]
    var host = "proof.example.org"
    var response = SHA256.hash(data: Data("fixture proof\n".utf8)).map { String(format: "%02x", $0) }.joined()
    init(components: [String: String]) { self.components = components }
    func requireMeasurementBackendStartup(mode: Mode) throws {
        guard alive, mode == .nym else { throw NymProtectedFailure.controlLeaseLost }
    }
    enum Mode { case nym }
    func measurementScopeID() throws -> UUID { scopeID }
    func measurementRunID() throws -> String { "550e8400-e29b-41d4-a716-446655440001" }
    func measurementDestination() throws -> (host: String, responseSHA256: String) { (host, response) }
    func measurementComponents() throws -> [String: String] { components }
    func requireMeasurementPeers(_ endpoints: [String]) throws {
        guard peersAllowed, endpoints == NymMeasurementStageRequest.measurementBootstrapEndpoints.flatMap({ endpoint in
            endpoint.addresses.map { address in
                (address.contains(":") ? "[" + address + "]" : address) + ":" + String(endpoint.port)
            }
        }).sorted() else { throw NymProtectedFailure.identityRejected }
    }
}
@MainActor private final class NymMeasurementDirectoryOperation {
    let processResumed = false
    let cleanupConfirmed = true
    var result: NymMeasurementStageResult? { nil }
    func run(inputs: NymMeasurementInputs, stage: NymMeasurementStageRequest) async throws -> String {
        throw NymProtectedFailure.controlLeaseLost // Input-only controls never execute a gate.
    }
}
@MainActor final class NymMeasurementStageResult {}
// PRODUCT_REQUEST
// PRODUCT_INPUTS

@main struct Probe {
    @MainActor static func main() throws {
        var checks = 0
        func expect(_ body: () throws -> Bool) throws {
            let value = try body()
            precondition(value)
            checks += 1
        }
        func reject(_ body: () throws -> Void) {
            do { try body(); fatalError("DATA accepted invalid input") }
            catch { checks += 1 }
        }
        let supply = BundledNymSupply()
        let body = Data("fixture proof\n".utf8)
        let hash = SHA256.hash(data: body).map { String(format: "%02x", $0) }.joined()
        let components = try supply.measurementComponentSHA256(probeSHA256: NymProofHelper.pin.sha256,
                                                              proofResponseSHA256: hash)
        try expect { components.count == 5 && components["proofResponse"] == hash }
        func checked(_ value: [String: String], preSign: String? = BundledNymBuildPins.preSignRuntimeSHA256,
                     team: String? = "DATA000001", package: String? = "DATA000001") throws {
            _ = try BundledNymSupply.checkedMeasurementComponents(value, preSignRuntimeSHA256: preSign,
                                                                  runtimeTeam: team, packageTeam: package)
        }
        reject { try checked(components, preSign: nil) }
        reject { try checked(components, preSign: "9cf0324880bdb8d8b8909581c81b91f750174b6ff0569e4f5270426c0dacb5a6") }
        reject { try checked(components, team: nil, package: nil) }
        reject { try checked(components, package: "OTHER00001") }
        for name in components.keys.sorted() {
            var missing = components
            missing.removeValue(forKey: name)
            reject { try checked(missing) }
        }
        var altered = components
        altered["successor"] = String(repeating: "d", count: 64)
        reject { try checked(altered) }
        altered = components
        altered["nym"] = String(repeating: "0", count: 64)
        reject { try checked(altered) }
        altered = components
        altered["unknown"] = hash
        reject { try checked(altered) }
        BundledNymSupply.loadRejected = true
        reject { _ = try supply.measurementComponentSHA256(probeSHA256: NymProofHelper.pin.sha256, proofResponseSHA256: hash) }
        BundledNymSupply.loadRejected = false

        let owner = BrowserRouteProtection(components: components)
        let runID = owner.scopeID.uuidString.lowercased()
        let proof = try NymModeRouteFactory.measurementProof(host: owner.host, responseSHA256: hash, runID: runID)
        try expect { proof.url.absoluteString == "https://proof.example.org/ynx-route-probe/" + runID + "/proof" }
        try proof.validateResponse(body)
        checks += 1
        for host in ["localhost", "127.0.0.1", "proof.local", "proof.onion", "proof.invalid", "proof.test",
                     "user@proof.example.org", "proof.example.org:444", "proof.example.org/path",
                     "proof.example.org?query=1", "proof.example.org#fragment", "PROOF.example.org"] {
            reject { _ = try NymModeRouteFactory.measurementProof(host: host, responseSHA256: hash, runID: runID) }
        }
        reject { _ = try NymModeRouteFactory.measurementProof(host: owner.host, responseSHA256: hash, runID: "not-a-scope") }
        reject { _ = try NymModeRouteFactory.measurementProof(host: owner.host,
            responseSHA256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", runID: runID) }
        let inputs = NymMeasurementInputs(supply: supply, helper: NymProofHelper.pin, proof: proof,
            runID: runID, components: components, owner: owner, bundle: .main, gateSHA256: String(repeating: "a", count: 64))
        try inputs.requireCurrent(protection: owner)
        checks += 1
        reject { try inputs.requireCurrent(protection: BrowserRouteProtection(components: components)) }
        owner.alive = false
        reject { try inputs.requireCurrent(protection: owner) }
        owner.alive = true
        owner.components["probe"] = String(repeating: "e", count: 64)
        reject { try inputs.requireCurrent(protection: owner) }
        owner.components = components
        owner.host = "different.example.org"
        reject { try inputs.requireCurrent(protection: owner) }
        owner.host = "proof.example.org"
        let oldPin = NymProofHelper.pin
        NymProofHelper.pin = .init(executable: oldPin.executable, sha256: hash, requirement: oldPin.requirement)
        reject { try inputs.requireCurrent(protection: owner) }
        NymProofHelper.pin = oldPin

        let raw = try inputs.probeRequest(port: 19160)
        let request = try NymMeasurementProbeRequest.decode(raw)
        try expect { request.scopeID == runID && request.port == 19160 && request.host == owner.host }
        reject { _ = try inputs.probeRequest(port: 80) }
        reject { _ = try NymMeasurementProbeRequest.decode(raw + Data([10])) }
        var object = try JSONSerialization.jsonObject(with: raw) as! [String: Any]
        object["qualification"] = true
        reject { _ = try NymMeasurementProbeRequest.decode(JSONSerialization.data(withJSONObject: object, options: [.sortedKeys, .withoutEscapingSlashes])) }
        object.removeValue(forKey: "qualification")
        object["responseSHA256"] = String(repeating: "f", count: 64)
        reject { _ = try NymMeasurementProbeRequest.decode(JSONSerialization.data(withJSONObject: object, options: [.sortedKeys, .withoutEscapingSlashes])) }
        reject { _ = try NymMeasurementProbeRequest.decode(Data(repeating: 32, count: 4097)) }
        let first = try inputs.firstStage()
        try expect { first.stage == .directory && first.sequence == 1 && first.stageNonce != runID
            && first.operationArguments == ["ynx-reviewed-directory"] && first.previousRequestSHA256 == nil }
        let firstBytes = try first.encoded()
        try expect { try first.encoded() == firstBytes && first.numericPeers.count == 5 }
        // Copying read-only inputs cannot duplicate its first-stage issuance.
        let copiedInputs = inputs
        reject { _ = try copiedInputs.firstStage() }
        let secondInputs = NymMeasurementInputs(supply: supply, helper: NymProofHelper.pin, proof: proof,
            runID: runID, components: components, owner: owner, bundle: .main, gateSHA256: String(repeating: "a", count: 64))
        owner.peersAllowed = false
        reject { _ = try secondInputs.firstStage() }
        owner.peersAllowed = true
        let otherFirst = try secondInputs.firstStage()
        try expect {
            let expected = try owner.measurementRunID()
            return otherFirst.stageNonce == first.stageNonce && otherFirst.stageNonce == expected
        }
        let successorWithoutAuthority = NymMeasurementStageRequest(schema: first.schema, scopeID: first.scopeID,
            stageNonce: otherFirst.stageNonce, sequence: 2, stage: .initializeProfile,
            operationArguments: ["init"], components: components, endpoints: first.endpoints,
            bootstrapSourceSHA256: nil, directoryEpoch: 1, directorySHA256: [hash, hash, hash],
            previousRequestSHA256: hash, previousRootClosureSHA256: hash)
        reject { _ = try successorWithoutAuthority.encoded() }
        let profile = "ynx-route-bundled-" + runID
        let initialize = NymBackendOperationArguments.initialize(profileID: profile, requester: "DATA-requester", gateway: "DATA-gateway", port: 19160)
        try expect { initialize == ["init", "--id", profile, "--provider", "DATA-requester", "--gateway", "DATA-gateway",
            "--host", "127.0.0.1", "--port", "19160", "--force-tls-gateway", "--enabled-credentials-mode", "false",
            "--use-reply-surbs", "true", "--output", "json"] }
        try expect { NymBackendOperationArguments.listGateways(profileID: profile) == ["list-gateways", "--id", profile, "--output", "json"] }
        try expect { NymBackendOperationArguments.addGateway(profileID: profile, gateway: "DATA-gateway") ==
            ["add-gateway", "--id", profile, "--gateway-id", "DATA-gateway", "--force-tls-gateway", "--output", "json"] }
        try expect { NymBackendOperationArguments.switchGateway(profileID: profile, gateway: "DATA-gateway") ==
            ["switch-gateway", "--id", profile, "--gateway-id", "DATA-gateway"] }
        let plan = NymRouteLaunchPlan(profileID: profile, provider: "DATA-requester", port: 19160)
        var expectedRun = plan.runArguments
        expectedRun[2] = "ynx-protected-numeric-v2"
        try expect { NymBackendOperationArguments.runtime(plan: plan) == expectedRun }
        let binding = try RoutedMeasurementProofBinding(purpose: "nym-runtime-proof",
            rootRunID: "550e8400-e29b-41d4-a716-446655440001", epoch: UUID().uuidString,
            providerGeneration: UUID().uuidString, rootAuditTokenSHA256: hash, scopeID: runID,
            scopeSHA256: hash, stageSHA256: hash)
        let proofRequest = NymProofHelper.Request(port: 19160, runID: runID,
            origin: URL(string: "https://proof.example.org")!, proof: proof)
        let argv = try ["/DATA-probe"] + NymMeasurementProofHelper.arguments(binding: binding, request: proofRequest)
        let parsed = try NymMeasurementProofHelper.parse(argv)
        try expect { parsed.0 == binding && parsed.1.proof.url == proof.url }
        try expect { NymMeasurementProofHelper.claims(argv) }
        try expect { !NymMeasurementProofHelper.claims(["/DATA-probe", "--ynx-nym-normal-proof-v1"]) }
        var mutations: [[String]] = []
        mutations.append(Array(argv.dropLast()))
        mutations.append(argv + ["extra"])
        mutations.append([argv[0], "--ynx-nym-normal-proof-v1"] + Array(argv.dropFirst(2)))
        var noncanonicalPort = argv
        noncanonicalPort[3] = "019160"
        mutations.append(noncanonicalPort)
        for changed in mutations {
            reject { _ = try NymMeasurementProofHelper.parse(changed) }
        }
        var envelope = try JSONSerialization.jsonObject(with: Data(base64Encoded: argv[2])!) as! [String: Any]
        envelope["purpose"] = "normal-nym-bootstrap-proof"
        var crossed = argv
        crossed[2] = try JSONSerialization.data(withJSONObject: envelope, options: [.sortedKeys]).base64EncodedString()
        reject { _ = try NymMeasurementProofHelper.parse(crossed) }
        print("{\"checks\":\(checks),\"authorityGranted\":false,\"networkUsed\":false}")
    }
}
