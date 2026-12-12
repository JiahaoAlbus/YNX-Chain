import Foundation
import CryptoKit

/// Actual Core selection followed by the actual Native endpoint consumer.
/// Addresses, identities and times here are public DATA fixtures, never route authority.
enum NymGatewaySelectionDeltaChecks {
    static func run() throws -> Int {
        let high = String(repeating: "A", count: 43)
        let low = String(repeating: "B", count: 43)
        let exit = String(repeating: "C", count: 43)
        let host = "gateway.fixture.invalid"
        let now = Date(timeIntervalSince1970: 1793448000)
        var checks = 0
        func check(_ value: Bool, _ label: String) throws {
            guard value else { throw NSError(domain: label, code: checks) }
            checks += 1
        }
        func page(_ rows: [[String: Any]]) -> [String: Any] {
            ["data": rows, "pagination": ["page": 0, "total": rows.count]]
        }
        func basic(_ id: Int, _ identity: String, _ role: String, _ score: String) -> [String: Any] {
            ["node_id": id, "ed25519_identity_pubkey": identity, "role": role, "performance": score,
             "supported_roles": ["entry": true, "exit_nr": true], "ip_addresses": ["1.1.1.1"],
             "entry": ["hostname": host, "wss_port": 443]]
        }
        func described(_ id: Int, _ identity: String) -> [String: Any] {
            ["node_id": id, "description": [
                "host_information": ["keys": ["ed25519": identity], "hostname": host, "ip_address": ["1.1.1.1"]],
                "mixnet_websockets": ["wss_port": 443],
                "network_requester": ["address": high + "." + low + "@" + identity]]]
        }
        for scenario in ["complete", "missing-description", "missing-wss", "null-wss", "missing-host", "invalid-host",
                         "boolean-wss", "inactive-role", "empty-eligible", "host-conflict", "port-conflict",
                         "ip-conflict", "identity-conflict", "duplicate-identity", "duplicate-description", "stale-epoch",
                         "epoch-start-boundary", "before-epoch-start", "near-epoch-end",
                         "eight-peers", "nine-peers", "repeated-peer", "253-byte-host", "254-byte-host"] {
            var nodes = [basic(1, high, "EntryGateway", "0.99"), basic(2, low, "EntryGateway", "0.8"),
                         basic(3, exit, "ExitGateway", "0.7")]
            var descriptions = [described(1, high), described(2, low), described(3, exit)]
            var detail = descriptions[0]["description"] as! [String: Any]
            var information = detail["host_information"] as! [String: Any]
            var sockets = detail["mixnet_websockets"] as! [String: Any]
            let peers = (1...8).map { "1.1.1." + String($0) }
            let maxHost = Array(repeating: String(repeating: "a", count: 63), count: 3).joined(separator: ".")
                + "." + String(repeating: "b", count: 61)
            if ["eight-peers", "nine-peers", "repeated-peer"].contains(scenario) {
                let candidate = scenario == "nine-peers" ? peers + ["1.1.1.9"]
                    : scenario == "repeated-peer" ? ["1.1.1.1", "1.1.1.1"] : peers
                nodes[0]["ip_addresses"] = candidate
                information["ip_address"] = candidate
            }
            if ["253-byte-host", "254-byte-host"].contains(scenario) {
                let name = scenario == "253-byte-host" ? maxHost : maxHost + "b"
                nodes[0]["entry"] = ["hostname": name, "wss_port": 443]
                information["hostname"] = name
            }
            if scenario == "missing-wss" || scenario == "empty-eligible" { sockets.removeValue(forKey: "wss_port") }
            if scenario == "null-wss" { sockets["wss_port"] = NSNull() }
            if scenario == "missing-host" { information.removeValue(forKey: "hostname") }
            if scenario == "invalid-host" {
                var entry = nodes[0]["entry"] as! [String: Any]
                entry["hostname"] = "bad?host"
                nodes[0]["entry"] = entry
                information["hostname"] = "bad?host"
            }
            if scenario == "boolean-wss" {
                var entry = nodes[0]["entry"] as! [String: Any]
                entry["wss_port"] = true
                nodes[0]["entry"] = entry
                sockets["wss_port"] = true
            }
            if scenario == "inactive-role" { nodes[0]["role"] = "Inactive" }
            if scenario == "host-conflict" { information["hostname"] = "other.fixture.invalid" }
            if scenario == "port-conflict" { sockets["wss_port"] = 9001 }
            if scenario == "ip-conflict" { information["ip_address"] = ["8.8.8.8"] }
            if scenario == "identity-conflict" { information["keys"] = ["ed25519": low] }
            detail["host_information"] = information
            detail["mixnet_websockets"] = sockets
            descriptions[0]["description"] = detail
            if scenario == "missing-description" { descriptions.removeFirst() }
            if scenario == "empty-eligible" {
                var other = descriptions[1]["description"] as! [String: Any]
                other["mixnet_websockets"] = [String: Any]()
                descriptions[1]["description"] = other
            }
            if scenario == "duplicate-identity" { nodes.append(basic(9, high, "Inactive", "0.5")) }
            if scenario == "duplicate-description" { descriptions.append(descriptions[1]) }
            let b: [String: Any] = ["metadata": ["status": NSNull(), "absolute_epoch_id": 1, "rotation_id": 1,
                "refreshed_at": "2026-10-31 12:00:00.000 +00:00:00"], "nodes": page(nodes)]
            let starts = ["epoch-start-boundary": "2026-10-31T12:00:00Z",
                          "before-epoch-start": "2026-10-31T12:00:01Z", "near-epoch-end": "2026-10-31T11:05:00Z"]
            let e: [String: Any] = ["total_elapsed_epochs": scenario == "stale-epoch" ? 2 : 1,
                "current_epoch_start": starts[scenario] ?? "2026-10-31T11:30:00Z", "epoch_length": ["secs": 3600, "nanos": 0]]
            let basicData = try JSONSerialization.data(withJSONObject: b)
            let describedData = try JSONSerialization.data(withJSONObject: page(descriptions))
            let epochData = try JSONSerialization.data(withJSONObject: e)
            let rejected = ["host-conflict", "port-conflict", "ip-conflict", "identity-conflict",
                            "duplicate-identity", "duplicate-description", "stale-epoch", "before-epoch-start", "near-epoch-end"]
            var observedError: String?
            var selection: NymActiveDirectorySelection?
            do { selection = try NymActiveDirectorySelector.select(basic: basicData, described: describedData, epoch: epochData, now: now) }
            catch { observedError = String(describing: error) }
            if scenario == "empty-eligible" {
                try check(observedError == "noEligibleTLSGateway", "empty-set-cause-" + (observedError ?? "accepted"))
            } else if rejected.contains(scenario) {
                try check(observedError == "invalidConfiguration", "known-conflict-not-refused-" + scenario)
            } else {
                guard let selection else { throw NSError(domain: "selection-failed-" + scenario + "-" + (observedError ?? "unknown"), code: checks) }
                let selectsHigh = ["complete", "epoch-start-boundary", "eight-peers", "253-byte-host"].contains(scenario)
                try check(selection.entryIdentity == (selectsHigh ? high : low), "wrong-entry-" + scenario)
                let endpoints = try ActualNativeEndpoints().runtimeEndpoints(
                    latest: .init(basic: basicData, described: describedData), selection: selection)
                try check(endpoints.last?.host == (scenario == "253-byte-host" ? maxHost : host) && endpoints.last?.port == 443
                    && endpoints.last?.addresses == (scenario == "eight-peers" ? peers : ["1.1.1.1"]), "prepare-execute-disagree-" + scenario)
                let hash = SHA256.hash(data: basicData).map { String(format: "%02x", $0) }.joined()
                try check(selection.basicSHA256 == hash, "whole-basic-snapshot-mutated-" + scenario)
            }
        }
        return checks
    }
}
