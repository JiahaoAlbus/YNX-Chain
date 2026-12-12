import Foundation
import Network
import CryptoKit
import Darwin

// PRODUCT_DECLARATIONS
// PRODUCT_TRANSFER

private extension NymProofTransfer {
    func fixtureCompletedResponse() throws -> Data {
        // PRODUCT_RESPONSE_TAIL
    }
}
private enum Producer {
    static func terminalCode(for error: Error) -> Int32 {
        // PRODUCT_TERMINAL_CATCH
    }
    static func validate(_ body: Data, request: NymProofHelper.Request) throws {
        // PRODUCT_BODY_VALIDATION
    }
}
// PRODUCT_DECODER

@main struct Main {
    static func main() throws {
        let url = URL(string: "https://proof.example.org/ynx-route-probe/diagnostic/proof")!
        let body = Data("generated-public-proof-fixture\n".utf8)
        let hash = SHA256.hash(data: body).map { String(format: "%02x", $0) }.joined()
        let proof = try NymControlledProbe(url: url, responseSHA256: hash, runID: "diagnostic",
            reviewedOrigin: URL(string: "https://proof.example.org")!)
        let request = NymProofHelper.Request(port: 19160, proof: proof)
        // These URLSession tasks are never resumed. Only real delegate/reducer bodies run.
        let session = URLSession(configuration: .ephemeral)
        defer { session.invalidateAndCancel() }
        var rows: [[String: Any]] = []
        var passed = true
        for scenario in ["accepted-data", "http403", "wrong-url", "header-too-large", "body-too-large",
                         "redirect", "tls-error", "transport-error", "timeout", "cancelled", "http-before-cancel", "body-mismatch"] {
            let transfer = NymProofTransfer(request: request)
            let task = session.dataTask(with: url)
            defer { task.cancel() }
            let status = ["http403", "http-before-cancel"].contains(scenario) ? 403 : 200
            let target = scenario == "wrong-url" ? url.appendingPathComponent("other") : url
            let length = scenario == "header-too-large" ? 4097 : body.count
            let response = HTTPURLResponse(url: target, statusCode: status, httpVersion: "HTTP/1.1",
                headerFields: ["Content-Length": String(length)])!
            if scenario == "cancelled" { transfer.cancel() }
            if scenario == "redirect" {
                let redirect = HTTPURLResponse(url: url, statusCode: 302, httpVersion: nil, headerFields: nil)!
                transfer.urlSession(session, task: task, willPerformHTTPRedirection: redirect,
                    newRequest: URLRequest(url: target)) { _ in }
            } else if !["tls-error", "transport-error", "timeout", "cancelled"].contains(scenario) {
                transfer.urlSession(session, dataTask: task, didReceive: response) { _ in }
                if status == 200 && target == url && length <= 4096 {
                    transfer.urlSession(session, dataTask: task, didReceive: scenario == "body-too-large"
                        ? Data(repeating: 1, count: 4097) : scenario == "body-mismatch" ? Data("different-generated-bytes".utf8) : body)
                }
            }
            let error: Error?
            switch scenario {
            case "tls-error": error = NSError(domain: NSURLErrorDomain, code: NSURLErrorServerCertificateUntrusted)
            case "transport-error": error = NSError(domain: NSURLErrorDomain, code: NSURLErrorCannotConnectToHost)
            case "timeout": error = NSError(domain: NSURLErrorDomain, code: NSURLErrorTimedOut)
            case "cancelled", "http-before-cancel": error = NSError(domain: NSURLErrorDomain, code: NSURLErrorCancelled)
            default: error = nil
            }
            transfer.urlSession(session, task: task, didCompleteWithError: error)
            var code: Int32 = 0
            var validated = false
            do {
                let bytes = try transfer.fixtureCompletedResponse()
                try Producer.validate(bytes, request: request)
                validated = bytes == body
            } catch { code = Producer.terminalCode(for: error) }
            let expected: String?
            switch scenario {
            case "accepted-data": expected = nil
            case "http403", "wrong-url", "http-before-cancel": expected = "proofResponseRejected"
            case "header-too-large", "body-too-large": expected = "proofBodyTooLarge"
            case "redirect": expected = "proofRedirectRejected"
            case "tls-error": expected = "proofTLSFailed"
            case "transport-error": expected = "proofTransportFailed"
            case "timeout": expected = "proofTimedOut"
            case "cancelled": expected = "cancelled"
            default: expected = "proofBodyMismatch"
            }
            let exit = BackendProcessExit(pid: 1234, code: code, signal: nil, childReaped: true)
            let observed = decodeReason(exit, expectedPID: 1234)
            let exact = expected == nil ? validated && code == 0 : !validated && observed == expected
            passed = passed && exact
            rows.append(["scenario": scenario, "passed": exact, "exitCode": code,
                "observedReason": observed ?? "unknown", "expectedReason": expected ?? "valid-generated-data-only"])
        }
        for (name, error, expected) in [
            ("scope-revoked", RoutedNormalProofFailure.revoked as Error, "proofScopeLost"),
            ("scope-identity", RoutedNormalProofFailure.invalidSignature as Error, "identityRejected"),
            ("qualification-expired", RoutedQualificationFailure.expired as Error, "qualificationLost"),
            ("task-cancelled", CancellationError() as Error, "cancelled"),
            ("missing-provider-pin", RoutedNormalProofFailure.missingProviderPin as Error, "proofScopeNotSupplied"),
            ("invalid-scope", RoutedNormalProofFailure.invalidScope as Error, "proofFailed"),
            ("missing-issuer", RoutedQualificationFailure.qualificationIssuerNotSupplied as Error, "qualificationNotSupplied"),
            ("missing-team", ProtectionLeaseFailure.signingNotConfigured as Error, "signingNotConfigured"),
            ("control-lost", ProtectionLeaseFailure.transportLost as Error, "controlLeaseLost")
        ] {
            let code = Producer.terminalCode(for: error)
            let actual = decodeReason(.init(pid: 1234, code: code, signal: nil, childReaped: true), expectedPID: 1234)
            let exact = actual == expected
            passed = passed && exact
            rows.append(["scenario": name, "passed": exact, "observedReason": actual ?? "unknown"])
        }
        let unknown = Producer.terminalCode(for: NSError(domain: "fixture-unknown", code: 1)) == 78
        let refused = [
            decodeReason(.init(pid: 1234, code: 83, signal: nil, childReaped: true), expectedPID: nil),
            decodeReason(.init(pid: 1234, code: 83, signal: nil, childReaped: true), expectedPID: 2345),
            decodeReason(.init(pid: 1234, code: 83, signal: 15, childReaped: true), expectedPID: 1234),
            decodeReason(.init(pid: 1234, code: 83, signal: nil, childReaped: false), expectedPID: 1234),
            decodeReason(.init(pid: 1234, code: 78, signal: nil, childReaped: true), expectedPID: 1234),
            decodeReason(.init(pid: 1234, code: 0, signal: nil, childReaped: true), expectedPID: 1234)
        ].allSatisfy { $0 == nil }
        passed = passed && unknown && refused
        rows.append(["scenario": "unknown-and-unbound-exits-refused", "passed": unknown && refused])
        print(String(decoding: try JSONSerialization.data(withJSONObject: ["passed": passed, "rows": rows,
            "tasksResumed": false, "network": false, "actualTLSHandshake": false, "authorityConstructed": false,
            "scope": "Actual delegate/reducer/hash validator and terminal catch; controlled callback data is not real HTTPS."], options: [.sortedKeys]), as: UTF8.self))
        if !passed { exit(1) }
    }
}
