import Darwin
import Foundation

@MainActor private func checkPathFence() async {
    var calls: [NymPublicRuntimeFailure] = []
    let fence = NymPublicRouteFence { failure in
        calls.append(failure)
    }
    precondition(!fence.hasUsablePath)
    fence.observePath(available: true)
    precondition(fence.hasUsablePath && calls.isEmpty)
    // A callback waiting for the MainActor must not make a stale lease live.
    DispatchQueue.global().sync { fence.observePath(available: true) }
    precondition(!fence.hasUsablePath && fence.failure == .networkChanged && calls.isEmpty)
    fence.deliverIfNeeded()
    fence.revoke(.systemWake)
    fence.deliverIfNeeded()
    precondition(calls == [.networkChanged])

    let offline = NymPublicRouteFence { calls.append($0) }
    offline.observePath(available: false)
    offline.observePath(available: true)
    offline.deliverIfNeeded()
    precondition(!offline.hasUsablePath && calls == [.networkChanged, .networkUnavailable])

    let closed = NymPublicRouteFence { _ in preconditionFailure("late callback after explicit stop") }
    closed.observePath(available: true)
    closed.close()
    closed.revoke(.childExited)
    closed.observePath(available: false)
    closed.deliverIfNeeded()
    precondition(!closed.hasUsablePath && closed.failure == nil)
}

@MainActor private func checkOwnedChild(fixture: URL) async throws {
    let child = NymPublicOwnedProcess(limit: 4096)
    var calls: [NymPublicRuntimeFailure] = []
    let fence = NymPublicRouteFence { calls.append($0) }
    fence.observePath(available: true)
    try child.launch(executable: fixture, arguments: [], environment: [:],
                     onTermination: { fence.revoke(.childExited) })
    guard let pid = child.originalPID else { preconditionFailure("missing original fixture PID") }
    let deadline = ContinuousClock.now.advanced(by: .seconds(2))
    while calls.isEmpty, ContinuousClock.now < deadline {
        try await Task.sleep(for: .milliseconds(20))
    }
    let closed = await child.stop()
    let receipt = child.receipt
    precondition(closed && child.descriptorsClosed && !child.forcedStop)
    precondition(calls == [.childExited] && fence.failure == .childExited && !fence.hasUsablePath)
    precondition(receipt?.pid == pid && receipt?.code == 7 && receipt?.signal == nil && receipt?.childReaped == true)
    let bytes = try child.output.completedDirectoryCapture(expectedPID: pid)
    precondition(bytes.0.isEmpty && bytes.1.isEmpty, "non-zero fixture must be rejected")
}

private func checkEpochRollover() throws {
    let now = ISO8601DateFormatter().date(from: "2026-11-21T07:28:50Z")!
    let report: [String: Any] = [
        "schema": "YNX_NYM_QA_EPOCH_DIAGNOSTIC_V1", "runID": "not-a-permit",
        "reason": "epoch_id_mismatch_or_missing", "legacyError": "qa-directory-stale-epoch",
        "diagnosticOnly": true, "NoProductionAuthority": true, "minimumRemainingSeconds": 300,
        "basicAbsoluteEpochID": 35197, "totalElapsedEpochs": 35198, "epochLengthSeconds": 3600, "epochLengthNanos": 0,
        "currentEpochStartUTC": "2026-11-21T07:26:19Z", "refreshedAtUTC": "2026-11-21T07:22:28.916226125Z"
    ]
    func classify(_ differences: [String: Any] = [:], code: Int32 = 1, copies: Int = 1,
                  complete: Bool = true, usedBodyRecovery: Bool = false) throws -> NymPublicProcessOutput.PreviousEpochAction {
        let data = try JSONSerialization.data(withJSONObject: report.merging(differences) { _, new in new })
        let line = Data("YNX_NYM_QA_EPOCH_DIAGNOSTIC_V1 ".utf8) + data + Data([10])
        let output = NymPublicProcessOutput(limit: 4096, captureDirectoryStderr: true)
        if usedBodyRecovery { output.append(Data("YNX_NYM_QA_BODY_RECOVERY_V1 {}\n".utf8), stdout: false) }
        for _ in 0..<copies { output.append(line, stdout: false) }
        output.append(Data(), stdout: true)
        if complete { output.append(Data(), stdout: false) }
        output.terminated(pid: 7, code: code, signal: nil)
        return output.previousEpochAction(expectedPID: 7, now: now)
    }
    let positive = try classify()
    let recoverySpent = try classify(usedBodyRecovery: true)
    precondition(positive == .retry && recoverySpent == .stop)
    let wrongFrames = try [classify(code: 0), classify(copies: 2), classify(complete: false),
                           classify(["totalElapsedEpochs": NSNull()]), classify(["totalElapsedEpochs": 35199]),
                           classify(["refreshedAtUTC": "2026-11-21T07:28:00Z"]),
                           classify(["currentEpochStartUTC": "2026-11-21T06:29:00Z"])]
    precondition(wrongFrames.allSatisfy { $0 == .notObserved })
}

private func checkTerminalDirectoryBodyFailure() throws {
    let run = "qa-dir-" + String(repeating: "a", count: 32)
    func classify(_ reason: String, prefix: String = "YNX_NYM_QA_BODY_FAILURE_V1", runID: String? = nil,
                  complete: Bool = true, code: Int32 = 1, pid: Int32 = 8, copies: Int = 1,
                  received: Int = 27390) throws -> NymPublicRuntimeFailure? {
        let report: [String: Any] = ["schema": "YNX_NYM_QA_BODY_FAILURE_V1", "runID": runID ?? run,
            "resource": "basic", "page": 0, "reason": reason, "expectedBodyBytes": NSNull(),
            "receivedBodyBytes": received, "sessionBodyBytes": 27390, "nonemptyChunks": 7]
        let payload = try JSONSerialization.data(withJSONObject: report)
        let line = Data((prefix + " ").utf8) + payload + Data([10])
        let output = NymPublicProcessOutput(limit: 4096, captureDirectoryStderr: true)
        for _ in 0..<copies { output.append(line, stdout: false) }
        output.append(Data(), stdout: true)
        if complete { output.append(Data(), stdout: false) }
        output.terminated(pid: 8, code: code, signal: nil)
        return output.directoryBodyFailure(expectedPID: pid, runID: run)
    }
    let idle = "qa-directory-body-idle"
    let results = try [classify(idle), classify("qa-directory-body-transport"), classify("qa-directory-expired")]
    precondition(results == [.directoryBodyIdle, .directoryBodyTransport, .directoryDeadlineExpired])
    let unrelated = try [classify(idle, prefix: "YNX_NYM_QA_BODY_RECOVERY_V1"), classify(idle, runID: "previous"),
                         classify(idle, complete: false), classify(idle, code: 0), classify(idle, copies: 2),
                         classify(idle, pid: 7), classify(idle, received: 27391),
                         classify(idle, received: 20_000_000), classify("unrecognized")]
    precondition(unrelated.allSatisfy { $0 == nil })
}

@main struct NymPublicRouteLossChecks {
    @MainActor static func main() async throws {
        try checkEpochRollover()
        try checkTerminalDirectoryBodyFailure()
        await checkPathFence()
        do {
            try await checkOwnedChild(fixture: URL(fileURLWithPath: CommandLine.arguments[1]))
            preconditionFailure("expected non-zero original child to reject capture")
        } catch NymPublicRuntimeFailure.childExited {}
        print("PASS Nym PUBLIC path loss, child exit, first failure, stale callback and original reap")
    }
}
