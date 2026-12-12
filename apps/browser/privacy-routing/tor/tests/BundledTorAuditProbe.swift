import Foundation
import Darwin

/// One actual pinned, unmodified hardened Arti process. Deferred bootstrap, no SOCKS requests.
@main enum BundledTorAuditProbe {
    @MainActor static func main() async throws {
        guard CommandLine.arguments.count == 3 else { throw BundledTorBackend.Failure.resourcesMissing }
        let supply = try BundledTorBackend.load(resourceDirectory: URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true))
        let output = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)
        let fm = FileManager.default
        guard !fm.fileExists(atPath: output.path) else { throw BundledTorBackend.Failure.unsafeProfile }
        try fm.createDirectory(at: output, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        let profile = URL(fileURLWithPath: "/private/tmp", isDirectory: true).appendingPathComponent("ynx-tor-audit-" + UUID().uuidString, isDirectory: true)
        try fm.createDirectory(at: profile, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        let config = try ArtiProcessAdapter.configuration(port: 63779, sessionDirectory: profile, deferBootstrap: true)
        guard config.contains("permit_debugging = false"), config.contains("defer_bootstrap = true") else { throw BundledTorBackend.Failure.unsafeProfile }
        try config.write(to: profile.appendingPathComponent("arti.toml"), atomically: true, encoding: .utf8)
        try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: profile.appendingPathComponent("arti.toml").path)
        let log = output.appendingPathComponent("arti.stderr")
        guard fm.createFile(atPath: log.path, contents: nil, attributes: [.posixPermissions: 0o600]) else { throw BundledTorBackend.Failure.unsafeFile }
        let diagnostics = try FileHandle(forWritingTo: log)
        defer { try? diagnostics.close() }
        let process = Process(); process.executableURL = supply.pin.executable
        process.arguments = ["proxy", "--config", profile.appendingPathComponent("arti.toml").path, "--log-level", "info"]
        process.environment = ["PATH": "/usr/bin:/bin", "HOME": profile.path]
        process.currentDirectoryURL = profile
        process.standardInput = FileHandle.nullDevice; process.standardOutput = FileHandle.nullDevice; process.standardError = diagnostics
        var receipt: [String: Any] = ["schema": "ynx-pinned-arti-postexec-review-v1", "permitDebugging": false, "deferBootstrap": true, "networkTargets": [], "productionAdmission": false, "profile": profile.path, "binarySHA256": supply.pin.binarySHA256]
        try process.run(); receipt["pid"] = process.processIdentifier
        var deferred = false
        let deadline = ContinuousClock.now.advanced(by: .seconds(10))
        while process.isRunning && ContinuousClock.now < deadline {
            var parser = ArtiBootstrapSignalParser()
            let data = (try? Data(contentsOf: log)) ?? Data()
            if parser.consume(data).contains(.deferred) { deferred = true; break }
            try? await Task.sleep(for: .milliseconds(100))
        }
        receipt["deferredAcknowledged"] = deferred
        if deferred && process.isRunning {
            do {
                // This exact designated requirement was read from the unchanged artifact before launch.
                let review = try OwnedBackendAuditReader.readReviewPin(for: process, expectedPath: supply.pin.executable.path, expectedSHA256: supply.pin.binarySHA256, codeRequirement: "cdhash H\"73d808f90f87dbbb18de5473104f78bf82231aa8\"")
                try review.write(to: output.appendingPathComponent("review-pin.json"), options: .withoutOverwriting)
                receipt["postexecRead"] = "REVIEW_PIN_ONLY_NOT_ENROLLMENT"
            } catch let failure as BackendAuditReadFailure {
                receipt["postexecRead"] = "BLOCKED"; receipt["operation"] = failure.operation; receipt["status"] = failure.status
            } catch { receipt["postexecRead"] = "BLOCKED"; receipt["error"] = String(describing: error) }
        } else { receipt["postexecRead"] = "NOT_RUN_PROCESS_NOT_DEFERRED" }
        if process.isRunning { process.interrupt() }
        let stop = ContinuousClock.now.advanced(by: .seconds(12))
        while process.isRunning && ContinuousClock.now < stop { try? await Task.sleep(for: .milliseconds(100)) }
        if process.isRunning { _ = Darwin.kill(process.processIdentifier, SIGKILL) }
        process.waitUntilExit()
        receipt["exitStatus"] = process.terminationStatus; receipt["reaped"] = !process.isRunning
        try JSONSerialization.data(withJSONObject: receipt, options: [.prettyPrinted, .sortedKeys]).write(to: output.appendingPathComponent("postexec-result.json"), options: .atomic)
        print("ACTUAL pinned hardened Arti deferred=\(deferred), postexec=\(receipt["postexecRead"] ?? "unknown"), reaped=\(!process.isRunning), production=false")
        // Preserve this generated synthetic profile/config and negative stderr as first-cause evidence.
    }
}
