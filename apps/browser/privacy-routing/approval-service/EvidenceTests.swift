// Isolated executable: swiftc -swift-version 6 -parse-as-library Evidence.swift EvidenceTests.swift -o <temp>/evidence-tests
// Only rejection cases. There is no reviewer private key, grant, signed report, production log or network action.
import CryptoKit
import Foundation

@main private struct EvidenceTests {
    typealias Object = [String: Any]
    struct TestFailure: Error { let name: String }
    static let ancient = Date(timeIntervalSince1970: 2001)
    static let notADevice = String(repeating: "0", count: 64)
    static let binding: [String: String] = [
        "mode":"nym", "team":"TEST000000", "bundleID":"com.ynxweb4.browser.route.nym",
        "browserSHA256":String(repeating:"1",count:64), "helperSHA256":String(repeating:"2",count:64),
        "providerSHA256":String(repeating:"3",count:64), "browserCodeHash":String(repeating:"4",count:40),
        "osBuild":"rejection-test"
    ]
    // RFC 8032 section 7.1 public test vector for an empty message. No secret key is used.
    static func hex(_ value: String) -> Data {
        var result = Data()
        var index = value.startIndex
        while index < value.endIndex {
            let next = value.index(index, offsetBy: 2)
            result.append(UInt8(value[index..<next], radix:16)!)
            index = next
        }
        return result
    }
    static let publicKey = hex("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a")
    static let unrelatedSignature = hex("e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e06522490155" +
                                        "5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b")

    static func bytes(_ object: Object) throws -> Data {
        try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys, .withoutEscapingSlashes])
    }

    // Deliberately obsolete timestamps and no valid signature. These rows exist only in memory.
    static func report(_ edit: (inout Object, inout [Object]) -> Void) throws -> Data {
        let hash = SHA256.hash(data: try bytes(binding)).map { String(format:"%02x",$0) }.joined()
        var rows: [Object] = OfflineEvidenceReport.requiredSurfaces.map {
            ["surface":$0, "result":"PASS", "source":"installed-production", "deviceBinding":notADevice,
             "bindingSHA256":hash,"observationSHA256":String(repeating:"e",count:64),
             "observedAt":1999, "firstCause":["state":"none"]]
        }
        var object: Object = ["schema":"P05_ROUTE_EVIDENCE_1","source":"installed-production",
                              "deviceBinding":notADevice,"binding":binding,"issuedAt":2000,"expiresAt":2002]
        edit(&object,&rows)
        object["checks"] = rows
        return try bytes(object)
    }
    static func envelope(_ payload: Data, signature: Data = unrelatedSignature) throws -> Data {
        try bytes(["schema":"P05_ROUTE_EVIDENCE_ENVELOPE_1","payload":payload.base64EncodedString(),
                   "signature":signature.base64EncodedString()])
    }
    static func rejected(_ name: String, _ expected: ApprovalEvidenceError, _ run: () throws -> Void) throws {
        do {
            try run()
        } catch let error as ApprovalEvidenceError where error == expected {
            return
        }
        throw TestFailure(name: name)
    }
    static func reportRejected(_ name: String, _ expected: ApprovalEvidenceError = .unqualified, now: Date = ancient,
                               _ edit: (inout Object, inout [Object]) -> Void) throws {
        let payload = try report(edit)
        try rejected(name, expected) {
            let parsed = try JSONDecoder().decode(OfflineEvidenceReport.self, from: payload)
            try parsed.validate(payload: payload, now: now)
        }
    }

    static func main() throws {
        let expiredPayload = try report { _,_ in }
        let outer = try envelope(expiredPayload)
        try rejected("unsigned decoding must never create ReviewedEvidence", .untrustedSignature) {
            _ = try JSONDecoder().decode(ReviewedEvidence.self, from: expiredPayload)
        }
        try rejected("signature for unrelated message", .untrustedSignature) {
            _ = try ReviewedEvidence.verify(envelope: outer, publicKey: publicKey, now: ancient)
        }
        try rejected("missing offline reviewer key", .untrustedSignature) {
            _ = try ReviewedEvidence.verify(envelope: outer, publicKey: Data(), now: ancient)
        }
        try rejected("unprovisioned all-zero reviewer key", .untrustedSignature) {
            _ = try ReviewedEvidence.verify(envelope: outer, publicKey: Data(repeating:0,count:32), now: ancient)
        }
        try rejected("truncated signature", .malformed) {
            _ = try ReviewedEvidence.verify(envelope: try envelope(expiredPayload, signature: Data(repeating:0,count:63)),
                                            publicKey: publicKey, now: ancient)
        }
        try rejected("outer size", .malformed) {
            _ = try ReviewedEvidence.verify(envelope: Data(repeating:0,count:131073), publicKey: publicKey, now: ancient)
        }
        try rejected("decoded size", .malformed) {
            _ = try ReviewedEvidence.verify(envelope: try envelope(Data(repeating:0,count:65537)),
                                            publicKey: publicKey, now: ancient)
        }
        try rejected("in-band key or extension", .malformed) {
            var object = try JSONSerialization.jsonObject(with: outer) as! Object
            object["publicKey"] = publicKey.base64EncodedString()
            _ = try ReviewedEvidence.verify(envelope: try bytes(object), publicKey: publicKey, now: ancient)
        }
        try reportRejected("expired", .expired, now: Date(timeIntervalSince1970:2002)) { _,_ in }
        try reportRejected("future issue", .expired, now: Date(timeIntervalSince1970:1999)) { _,_ in }
        try reportRejected("lossy epoch", .expired) { o,_ in o["expiresAt"] = Int64.max }
        try reportRejected("synthetic report") { o,_ in o["source"] = "synthetic" }
        try reportRejected("test build identifier", .wrongArtifact) { o,_ in
            var changed = binding; changed["bundleID"] = "com.ynxweb4.browser.qa.nym"; o["binding"] = changed
        }
        try reportRejected("wrong mode", .wrongArtifact) { o,_ in var changed = binding; changed["mode"] = "tor"; o["binding"] = changed }
        try reportRejected("extra artifact field", .malformed) { o,_ in
            var changed = binding; changed["capability"] = "allowed"; o["binding"] = changed
        }
        try reportRejected("per-check QA") { _,c in c[0]["source"] = "QA" }
        try reportRejected("per-check build mismatch") { _,c in c[0]["bindingSHA256"] = notADevice }
        try reportRejected("per-check device mismatch") { _,c in c[0]["deviceBinding"] = String(repeating:"f",count:64) }
        try reportRejected("observation after report issue") { _,c in c[0]["observedAt"] = 2001 }
        try reportRejected("unmeasured item") { _,c in c[0]["result"] = "UNKNOWN" }
        try reportRejected("failed item") { _,c in c[0]["result"] = "FAIL" }
        try reportRejected("missing surface") { _,c in _ = c.removeLast() }
        try reportRejected("duplicate replaces required surface") { _,c in c[0]["surface"] = c[1]["surface"] }
        try reportRejected("missing receipt digest") { _,c in c[0]["observationSHA256"] = "" }
        try reportRejected("unresolved first cause") { _,c in c[0]["firstCause"] = ["state":"open"] }
        try reportRejected("resolution without first failure") { _,c in c[0]["firstCause"] = ["state":"resolved"] }
        try reportRejected("resolution refers to same failure") { _,c in
            c[0]["firstCause"] = ["state":"resolved","recordSHA256":notADevice,"resolutionSHA256":notADevice]
        }
        try reportRejected("unknown cause data", .malformed) { _,c in c[0]["firstCause"] = ["state":"none","ignoredField":"x"] }
        try rejected("duplicate signed JSON key", .malformed) {
            let duplicate = Data("{\"source\":\"synthetic\",".utf8) + expiredPayload.dropFirst()
            let raw = try JSONDecoder().decode(OfflineEvidenceReport.self, from: duplicate)
            try raw.validate(payload: duplicate, now: ancient)
        }
        print("PASS offline evidence negative controls, including signatures, canonical bindings, time, all surfaces and first-cause receipts")
    }
}
