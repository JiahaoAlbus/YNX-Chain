import Foundation
import Darwin

/// Actual adapter, original profile, bounded official public targets. Never a WebKit admission.
@main enum BackendRouteProbe {
    @MainActor static func main() async {
        do { try await run() }
        catch { FileHandle.standardError.write(Data("TOR_BACKEND_NOT_VERIFIED: \(error)\n".utf8)); exit(1) }
    }
    @MainActor static func run() async throws {
        guard CommandLine.arguments.count == 6 else { throw TorPlatformError.invalidPin }
        let args = CommandLine.arguments
        let binary = URL(fileURLWithPath: args[1]), transport = URL(fileURLWithPath: args[2])
        let published = try JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: args[3]))) as? [String: Any]
        guard let lists = published?["bridges"] as? [String: Any], let lines = lists["obfs4"] as? [String] else { throw TorPlatformError.invalidPin }
        let profile = URL(fileURLWithPath: args[4], isDirectory: true), output = URL(fileURLWithPath: args[5], isDirectory: true)
        // Missing original profile is an intake error, never an opportunity to regenerate it.
        guard FileManager.default.fileExists(atPath: profile.appendingPathComponent("arti.toml").path),
              !FileManager.default.fileExists(atPath: output.path) else { throw PrivacyRouteError.stale }
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        let pin = ArtiProcessAdapter.BinaryPin(executable: binary, binarySHA256: "fbb7d956875f58b5bf25f329c3066d437d9a223098d450a1c7209970634d8e6a", sourceArchiveSHA256: "a567e05cf614b579609d958e41b54602eea6983bccfec46d1e933a45605dd813", version: "2.7.0")
        let bridge = ArtiProcessAdapter.BridgeConfiguration(lines: lines, transport: transport, transportSHA256: "7c0ac55caec0d0977477cbe3fcba4ea35867d84876af7d61c7f7373b1f2f3e1d")
        let adapter = ArtiProcessAdapter()
        var receipt: [String: Any] = ["schema": "ynx-tor-backend-probe-v2", "port": 63778, "nativeAdapter": true, "bootstrapReady": false, "productionAdmission": false, "webKitAcceptance": "NOT_RUN", "ddgSearch": "NOT_RUN", "startedAt": Date().timeIntervalSince1970]
        func write() throws {
            try JSONSerialization.data(withJSONObject: receipt, options: [.sortedKeys, .prettyPrinted]).write(to: output.appendingPathComponent("backend-route.json"), options: .atomic)
        }
        try write()
        do {
            try adapter.start(pin: pin, port: 63778, sessionDirectory: profile, deferBootstrap: false, bridge: bridge)
            guard let pid = adapter.processIdentifier else { throw PrivacyRouteError.blocked }
            receipt["pid"] = pid; try write(); print("STARTED actual Native adapter PID \(pid)")
            let deadline = ContinuousClock.now.advanced(by: .seconds(600))
            while adapter.pollProcess() != .bootstrapReady {
                try Task.checkCancellation()
                let state = adapter.pollProcess()
                guard ContinuousClock.now < deadline, state != .stopped, state != .stopping else { throw PrivacyRouteError.blocked }
                if case .exited = state { throw PrivacyRouteError.blocked }
                try await Task.sleep(for: .milliseconds(100))
            }
            receipt["bootstrapReady"] = true; receipt["readyAt"] = Date().timeIntervalSince1970; try write()
            print("READY actual Native adapter; public backend requests, no WebKit")
            var results: [[String: Any]] = []
            let page = try await request(name: "tor-page", url: URL(string: "https://www.torproject.org/")!, output: output, adapter: adapter)
            results.append(page.receipt); receipt["requests"] = results; try write()
            if page.receipt["outcome"] as? String == "https-body-received",
               let asset = TorBackendResponse.stylesheet(in: page.body, base: page.url) {
                let resource = try await request(name: "tor-resource", url: asset, output: output, adapter: adapter)
                results.append(resource.receipt); receipt["requests"] = results; try write()
            }
            let download = try await request(name: "publisher-checksums-download", url: URL(string: "https://dist.torproject.org/torbrowser/16.0/sha256sums-signed-build.txt")!, output: output, adapter: adapter)
            results.append(download.receipt)
            receipt["downloadReadback"] = download.receipt["outcome"] as? String == "https-body-received" &&
                String(decoding: download.body, as: UTF8.self).range(of: #"(?m)^[0-9a-f]{64}\s+\S+"#, options: .regularExpression) != nil
            receipt["downloadMeaning"] = "HTTPS bytes saved/read back/hash only; no signature or Browser download claim"
            receipt["requests"] = results; try write()
            let search = try await request(name: "ddg", url: URL(string: "https://duckduckgo.com/?q=YNX%20browser%20privacy")!, output: output, adapter: adapter)
            results.append(search.receipt); receipt["requests"] = results
            let outcome = search.receipt["outcome"] as? String ?? "unverified"
            receipt["ddgSearch"] = outcome == "https-body-received" ?
                (TorBackendResponse.hasSearchResult(search.body) ? "RESULT_ANCHORS_RECEIVED_NOT_RENDERED" : "NO_RESULT_PROOF") : outcome
            // No retries/identity rotation/alternate endpoint/challenge actions on refusal.
            try write()
        } catch {
            receipt["error"] = String(describing: error); receipt["stateAtFailure"] = String(describing: adapter.pollProcess())
        }
        adapter.stop()
        let stopDeadline = ContinuousClock.now.advanced(by: .seconds(20))
        while adapter.processIdentifier != nil && ContinuousClock.now < stopDeadline {
            _ = adapter.pollProcess(); try? await Task.sleep(for: .milliseconds(100))
        }
        receipt["stoppedAt"] = Date().timeIntervalSince1970; receipt["stopReason"] = adapter.lastStopReason ?? "not-started-or-exited"
        receipt["reaped"] = adapter.processIdentifier == nil; receipt["state"] = String(describing: adapter.pollProcess()); try write()
        guard adapter.processIdentifier == nil, receipt["error"] == nil else { throw PrivacyRouteError.blocked }
        print("FINISHED original process stopped, DDG=\(receipt["ddgSearch"] ?? "unknown"); production admission=false")
    }

    struct Transfer { let receipt: [String: Any]; let body: Data; let url: URL }
    @MainActor static func request(name: String, url: URL, output: URL, adapter: ArtiProcessAdapter) async throws -> Transfer {
        var target = url
        var hops: [[String: Any]] = []
        for hop in 0...3 {
            guard TorBackendResponse.allowed(target), adapter.pollProcess() == .bootstrapReady else { throw PrivacyRouteError.blocked }
            let stem = "\(name)-hop\(hop)"
            func file(_ suffix: String) throws -> FileHandle {
                let path = output.appendingPathComponent(stem + suffix)
                guard FileManager.default.createFile(atPath: path.path, contents: nil, attributes: [.posixPermissions: 0o600]) else { throw PrivacyRouteError.blocked }
                return try FileHandle(forWritingTo: path)
            }
            let bodyFile = try file(".body"), headers = try file(".headers"), metricsFile = try file(".curl.json"), errors = try file(".stderr")
            defer { try? bodyFile.close(); try? headers.close(); try? metricsFile.close(); try? errors.close() }
            let task = Process(); task.executableURL = URL(fileURLWithPath: "/usr/bin/curl")
            task.arguments = ["--disable", "--silent", "--show-error", "--noproxy", "", "--proxy", "socks5h://127.0.0.1:63778", "--proto", "=https", "--proto-redir", "=https", "--connect-timeout", "30", "--max-time", "90", "--max-filesize", "1048576", "--output", output.appendingPathComponent(stem + ".body").path, "--dump-header", output.appendingPathComponent(stem + ".headers").path, "--write-out", "%{json}", target.absoluteString]
            task.environment = ["PATH": "/usr/bin:/bin"]
            task.standardInput = FileHandle.nullDevice; task.standardOutput = metricsFile; task.standardError = errors
            try task.run()
            let started = ContinuousClock.now
            var fenced = false
            var interruptedAt: ContinuousClock.Instant?
            while task.isRunning {
                if adapter.pollProcess() != .bootstrapReady || Task.isCancelled || ContinuousClock.now >= started.advanced(by: .seconds(95)) {
                    fenced = true
                    if interruptedAt == nil { task.interrupt(); interruptedAt = ContinuousClock.now }
                    if let interruptedAt, ContinuousClock.now >= interruptedAt.advanced(by: .seconds(2)) { _ = Darwin.kill(task.processIdentifier, SIGKILL) }
                }
                try? await Task.sleep(for: .milliseconds(100))
            }
            try metricsFile.synchronize(); try bodyFile.synchronize(); try headers.synchronize()
            let body = try Data(contentsOf: output.appendingPathComponent(stem + ".body"))
            let raw = try Data(contentsOf: output.appendingPathComponent(stem + ".curl.json"))
            let metrics = (try? JSONSerialization.jsonObject(with: raw)) as? [String: Any] ?? [:]
            var outcome = TorBackendResponse.classify(exit: task.terminationStatus, metrics: metrics, url: target, body: body, routeReady: !fenced && adapter.pollProcess() == .bootstrapReady)
            let location = metrics["redirect_url"] as? String ?? ""
            if outcome == "redirect", let next = TorBackendResponse.redirect(location, from: target), TorBackendResponse.serviceRefusal(url: next, body: Data()) { outcome = "service-refused" }
            hops.append(["url": target.absoluteString, "curlExit": task.terminationStatus, "outcome": outcome, "httpCode": metrics["http_code"] ?? 0, "bytes": body.count, "sha256": TorBackendResponse.sha256(body), "elapsedSeconds": metrics["time_total"] ?? 0, "remoteIP": metrics["remote_ip"] ?? "", "sslVerifyResult": metrics["ssl_verify_result"] ?? -1, "redirect": location])
            print("\(name) hop\(hop) \(outcome), bytes=\(body.count)")
            if outcome == "redirect", hop < 3, let next = TorBackendResponse.redirect(location, from: target) { target = next; continue }
            if outcome == "redirect" { outcome = "redirect-rejected-or-limit" }
            return Transfer(receipt: ["name": name, "outcome": outcome, "hops": hops, "bodyFile": stem + ".body", "readbackSHA256": TorBackendResponse.sha256(body)], body: body, url: target)
        }
        throw PrivacyRouteError.blocked
    }
}
