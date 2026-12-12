import Foundation
import Darwin

@main enum NymRuntimeEndpointPortDeltaChecks {
    static func main() throws {
        if CommandLine.arguments.contains("--selection-only") {
            do { print("NORMAL_GATEWAY_SELECTION \(try NymGatewaySelectionDeltaChecks.run()) checks PASS; no network/qualification") }
            catch {
                FileHandle.standardError.write(Data((String(describing: error) + "\n").utf8))
                exit(1)
            }
            return
        }
        var checks = 0
        func check(_ condition: Bool, _ label: String) throws {
            guard condition else { throw NSError(domain: label, code: checks) }
            checks += 1
        }
        func rejected(_ label: String, _ action: () throws -> Void) throws {
            do { try action() } catch { checks += 1; return }
            throw NSError(domain: "accepted-" + label, code: checks)
        }
        let identity = String(repeating: "A", count: 43), host = "gateway.fixture.invalid"
        let selector = NymActiveDirectorySelection(entryIdentity: identity, requester: "", requesterNodeID: 0,
            epoch: 0, rotation: 0, basicSHA256: "", describedSHA256: "", epochSHA256: "", validUntil: .distantFuture)
        func input(_ basicPort: Any, _ describedPort: Any?, role: String = "EntryGateway",
                   otherHost: String? = nil, otherIdentity: String? = nil, otherIPs: [String]? = nil,
                   duplicate: Bool = false) throws -> NymLatestDirectoryInput {
            let row: [String: Any] = ["node_id": 1, "role": role, "ed25519_identity_pubkey": identity,
                                      "supported_roles": ["entry": true],
                                      "entry": ["hostname": host, "wss_port": basicPort], "ip_addresses": ["1.1.1.1"]]
            var sockets: [String: Any] = [:]
            if let describedPort { sockets["wss_port"] = describedPort }
            let detail: [String: Any] = ["node_id": 1, "description": ["host_information": [
                "hostname": otherHost ?? host, "keys": ["ed25519": otherIdentity ?? identity],
                "ip_address": otherIPs ?? ["1.1.1.1"]], "mixnet_websockets": sockets]]
            return .init(basic: try JSONSerialization.data(withJSONObject: ["nodes": ["data": [row]]]),
                         described: try JSONSerialization.data(withJSONObject: ["data": duplicate ? [detail, detail] : [detail]]))
        }
        func endpoint(_ value: String, port: UInt16, fallback: String? = nil, registered: Bool = true) throws {
            try NymModeGatewayState(registered: registered, active: true, endpoint: value, fallback: fallback).validateEndpoint(host: host, port: port)
        }
        let native = ActualNativeEndpoints()
        if CommandLine.arguments.contains("--counterexample") {
            let wrong = try native.runtimeEndpoints(latest: input(443, 9001), selection: selector)
            try check(wrong.last?.port == 443, "mismatched-described-port-accepted")
            let absent = try native.runtimeEndpoints(latest: input(443, nil), selection: selector)
            try check(absent.last?.port == 443, "missing-described-port-accepted")
            try rejected("official-default443-serialization", { try endpoint("wss://" + host + "/", port: 443) })
            try endpoint("wss://" + host + ":0443/", port: 443)
            checks += 1
            print("NATIVE_ENDPOINT_PORT_BUG_REPRODUCED \(checks) checks; actual methods, no network/profile")
            return
        }
        for port: UInt16 in [443, 9001, 65535] {
            let value = try native.runtimeEndpoints(latest: input(Int(port), Int(port)), selection: selector)
            try check(value.last?.port == port && value.last?.host == host && value.last?.addresses == ["1.1.1.1"], "same-published-nonzero-port-bound")
        }
        for pair: (Any, Any?) in [(443, 9001), (9001, 443), (443, nil), (443, NSNull()), (443, true), (true, 1),
                                  (0, 0), (-1, -1), (65536, 65536), (443, "443"), ("443", 443), (443.5, 443.5)] {
            try rejected("invalid-published-port", { _ = try native.runtimeEndpoints(latest: input(pair.0, pair.1), selection: selector) })
        }
        for value in [try input(443, 443, role: "Inactive"), try input(443, 443, otherHost: "other.fixture.invalid"),
                      try input(443, 443, otherIdentity: String(repeating: "B", count: 43)),
                      try input(443, 443, otherIPs: ["8.8.8.8"]), try input(443, 443, duplicate: true)] {
            try rejected("existing-identity-role-host-address-guard", { _ = try native.runtimeEndpoints(latest: value, selection: selector) })
        }
        for value in ["wss://" + host, "wss://" + host + "/", "wss://" + host + ":443", "wss://" + host + ":443/"] {
            try endpoint(value, port: 443); checks += 1
        }
        for value in ["wss://" + host + ":9001", "wss://" + host + ":9001/"] {
            try endpoint(value, port: 9001); checks += 1
        }
        for value in ["wss://" + host, "wss://" + host + "/", "wss://" + host + ":443/"] {
            try rejected("nondefault-port-must-be-explicit", { try endpoint(value, port: 9001) })
        }
        for value in ["wss://" + host + ":", "wss://" + host + ":/", "wss://" + host + ":0443/",
                      "wss://" + host + ":+443/", "wss://" + host + ":%34%34%33/", "wss://" + host + ":443x/",
                      "wss://" + host + ":9001/", "wss://user@" + host + "/", "wss://user:pass@" + host + "/",
                      "wss://" + host + "/#", "wss://" + host + "/?", "wss://" + host + "/other",
                      "wss://" + host + "/%2f", "wss://" + host + ".evil.invalid/", "ws://" + host + ":443/"] {
            try rejected("wrong-authority-or-url-fields", { try endpoint(value, port: 443) })
        }
        try rejected("fallback-not-allowed", { try endpoint("wss://" + host + "/", port: 443, fallback: "ws://fallback.invalid/") })
        try rejected("unregistered-not-allowed", { try endpoint("wss://" + host + "/", port: 443, registered: false) })
        checks += try NymGatewaySelectionDeltaChecks.run()
        print("NATIVE_ENDPOINT_PORT_DELTA \(checks) checks PASS; actual methods, no network/profile/admission")
    }
}
