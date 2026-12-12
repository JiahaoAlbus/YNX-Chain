import Darwin
import Foundation

// These are notification DATA/ownership fixtures, never a gate or authority issuer.
struct BackendProcessExit {
  let pid: Int32
  let code: Int32?
  let signal: Int32?
  let childReaped: Bool
}
enum OwnedBackendLivenessLoss {
  case childExited(BackendProcessExit)
  case controlClosed
}
// PRODUCT_FAILURES
// PRODUCT_PROOF_EXIT
enum PrivacyRouteStatus: Equatable {
  case connecting, connected, blocked(String)
}

@MainActor final class OwnedBackendStartGate {
  let process = Process()
  let output = Pipe(), errors = Pipe(), control = Pipe()
  var callbacks: [@MainActor (OwnedBackendLivenessLoss) -> Void] = []
  var afterDelivery: (@MainActor () -> Void)?
  var exit: BackendProcessExit?
  var started = false, outputClosed = false, cleanupConfirmed = false
  var pollCalls = 0, notifiedCallbacks = 0
  var pid: Int32 { started ? process.processIdentifier : 0 }
  struct Prepared { let pid: Int32 }
  var reportPrepared = true
  var prepared: Prepared? { started && reportPrepared ? .init(pid: pid) : nil }

  func start(long: Bool = false, exitCode: Int32? = nil) throws {
    if let exitCode {
      precondition((0...255).contains(exitCode))
      process.executableURL = URL(fileURLWithPath: CommandLine.arguments[0])
      process.arguments = ["--owned-exit-code", String(exitCode)]
    } else {
      process.executableURL = URL(fileURLWithPath: long ? "/bin/sleep" : "/usr/bin/true")
      process.arguments = long ? ["5"] : []
    }
    process.standardInput = FileHandle.nullDevice
    process.standardOutput = output
    process.standardError = errors
    process.terminationHandler = { [weak self] _ in
      Task { @MainActor [weak self] in self?.didExit() }
    }
    try process.run()
    started = true
    try? output.fileHandleForWriting.close()
    try? errors.fileHandleForWriting.close()
  }

  private func didExit() {
    process.waitUntilExit()
    let value = BackendProcessExit(
      pid: pid,
      code: process.terminationReason == .exit ? process.terminationStatus : nil,
      signal: process.terminationReason == .uncaughtSignal ? process.terminationStatus : nil,
      childReaped: true)
    exit = value
    for callback in callbacks {
      callback(.childExited(value))
      notifiedCallbacks += 1
    }
    afterDelivery?()
  }

  func observeLivenessLoss(_ observer: @escaping @MainActor (OwnedBackendLivenessLoss) -> Void) {
    if let exit {
      observer(.childExited(exit))
      notifiedCallbacks += 1
      afterDelivery?()
    } else {
      callbacks.append(observer)
    }
  }

  func closeControlWriter() throws {
    try control.fileHandleForWriting.close()
    let bytes = try control.fileHandleForReading.read(upToCount: 1)
    precondition(bytes == nil || bytes!.isEmpty)
    for callback in callbacks {
      callback(.controlClosed)
      notifiedCallbacks += 1
    }
    afterDelivery?()
  }

  func stop() async {
    if started {
      if process.isRunning { process.terminate() }
      let deadline = ContinuousClock.now.advanced(by: .seconds(2))
      while exit == nil && ContinuousClock.now < deadline {
        try? await Task.sleep(for: .milliseconds(5))
      }
      precondition(exit?.childReaped == true, "owned normal process was not reaped")
      _ = try? output.fileHandleForReading.readToEnd()
      _ = try? errors.fileHandleForReading.readToEnd()
    }
    try? output.fileHandleForWriting.close()
    try? errors.fileHandleForWriting.close()
    try? output.fileHandleForReading.close()
    try? errors.fileHandleForReading.close()
    try? control.fileHandleForReading.close()
    try? control.fileHandleForWriting.close()
    outputClosed = true
    cleanupConfirmed = true
  }
}

@MainActor final class CloseOwner {
  var closed = false
  var onClose: (@MainActor () -> Void)?
  func close() {
    guard !closed else { return }
    closed = true
    onClose?()
  }
  func trackBackendGate(_ gate: OwnedBackendStartGate) {}
}
@MainActor final class StartupShell { func cancel() {} }

@MainActor final class CleanupBarrier {
  private var continuation: CheckedContinuation<Void, Never>?
  private var opened = false
  func wait() async {
    if opened { return }
    await withCheckedContinuation { continuation = $0 }
  }
  func open() {
    opened = true
    continuation?.resume()
    continuation = nil
  }
}

@MainActor final class Subject {
  enum Phase { case idle, starting, backendReady, connected, blocked }
  enum Cleanup { case notStarted, reaped, unknown }
  var phase = Phase.connected
  var cleanup = Cleanup.notStarted
  var generation = UUID()
  var firstFailure: NymProtectedFailure?, lastFailure: NymProtectedFailure?
  var operationStage = NymProtectedStage.connected
  var firstFailureStage: NymProtectedStage?
  var protection: CloseOwner? = CloseOwner(), preparation: CloseOwner? = CloseOwner()
  var auxiliaryProtections: [CloseOwner] = [], auxiliaryPreparations: [CloseOwner] = []
  var vendor: OwnedBackendStartGate?, proofGate: OwnedBackendStartGate?
  var vendorOutputDiscardAcknowledgement: Bool?
  var attempted: [OwnedBackendStartGate] = []
  let startup = StartupShell()
  var shutdownTask: Task<Void, Never>?
  var normalProofRegistration: CloseOwner? = CloseOwner()
  var normalProofRefresh: Task<Void, Error>?
  var cleanupBarrier: CleanupBarrier?
  var cleanupWorkerEntries = 0
  var closedBeforeCleanupWorker = false
  var pageWithdrawn = false, cleanupFinished = false

  init() {
    protection?.onClose = { [weak self] in self?.pageWithdrawn = true }
  }

  func adoptVendor(_ vendor: OwnedBackendStartGate) {
    let protection = protection!
    let expected = generation
    // ADOPT_VENDOR
  }
  func adoptProof(_ pg: OwnedBackendStartGate) {
    let protection = protection!
    let expected = generation
    // ADOPT_PROOF
  }

  func recordStartupFailure(_ failure: NymProtectedFailure) { recordFailure(failure) }

  func observedStatus() -> PrivacyRouteStatus {
    // PRODUCT_STATUS_GUARD
    _ = (protection, vendor, proofGate, preparation, vendorOutputDiscardAcknowledgement)
    return .connected
  }

  // Only cleanup dependencies are shells. The actual provider's stop/fence/
  // recordFailure/subscription methods are injected unchanged below.
  private func performStop() async {
    cleanupWorkerEntries += 1
    closedBeforeCleanupWorker = protection?.closed == true && preparation?.closed == true
      && auxiliaryProtections.allSatisfy(\.closed) && auxiliaryPreparations.allSatisfy(\.closed)
      && normalProofRegistration?.closed == true && normalProofRefresh?.isCancelled == true
    if let cleanupBarrier { await cleanupBarrier.wait() }
    normalProofRefresh?.cancel()
    normalProofRegistration?.close()
    protection?.close()
    preparation?.close()
    for owned in auxiliaryProtections { owned.close() }
    for owned in auxiliaryPreparations { owned.close() }
    if let normalProofRefresh { _ = try? await normalProofRefresh.value }
    for gate in attempted.reversed() { await gate.stop() }
    cleanupFinished = attempted.allSatisfy { $0.cleanupConfirmed }
    vendor = nil
    proofGate = nil
    attempted.removeAll()
  }
  // PRODUCT_METHODS
}

@main struct Main {
  @MainActor static func proofFailureChecks() async throws -> ([[String: Any]], Bool) {
    var rows: [[String: Any]] = []
    var passed = true
    for scenario in ["proof-response", "vendor-same-code", "unknown-exit", "early-unprepared", "prior-cause"] {
      let subject = Subject()
      subject.operationStage = .proof
      let gate = OwnedBackendStartGate()
      gate.reportPrepared = scenario != "early-unprepared"
      if scenario == "vendor-same-code" { subject.adoptVendor(gate) }
      else { subject.adoptProof(gate) }
      if scenario == "prior-cause" { subject.recordStartupFailure(.networkChanged) }
      try gate.start(exitCode: scenario == "unknown-exit" ? 78 : 83)
      await until { gate.exit != nil }
      let expected = scenario == "proof-response" ? "proofResponseRejected"
        : scenario == "prior-cause" ? "networkChanged" : "backendExited"
      let exact = subject.firstFailure?.rawValue == expected && subject.pageWithdrawn
        && subject.phase == .blocked
      await subject.stop()
      await gate.stop()
      passed = passed && exact && gate.exit?.childReaped == true && gate.outputClosed
      rows.append(["scenario": scenario, "passed": exact,
        "observedReason": subject.firstFailure?.rawValue ?? "none", "expectedReason": expected,
        "PID": gate.pid, "exitCode": gate.exit?.code ?? -1,
        "childReaped": gate.exit?.childReaped == true, "outputClosed": gate.outputClosed])
    }
    return (rows, passed)
  }

  @MainActor static func stopChecks() async throws -> ([[String: Any]], Bool) {
    var rows: [[String: Any]] = []
    var passed = true
    for scenario in ["requested-stop", "cancel-stop-waiter", "prior-failure-stop"] {
      let subject = Subject()
      subject.auxiliaryProtections = [CloseOwner()]
      subject.auxiliaryPreparations = [CloseOwner()]
      subject.normalProofRefresh = Task { try await Task.sleep(for: .seconds(5)) }
      let barrier = CleanupBarrier()
      subject.cleanupBarrier = barrier
      let gate = OwnedBackendStartGate()
      subject.adoptVendor(gate)
      try gate.start(long: true)
      if scenario == "prior-failure-stop" { subject.recordStartupFailure(.backendExited) }
      var withdrawnWhileChildLive = false
      var originalCleanupPublishedAtClose = false
      var reentrantStop: Task<Void, Never>?
      let originalClose = subject.protection?.onClose
      subject.protection?.onClose = {
        originalClose?()
        withdrawnWhileChildLive = gate.process.isRunning && !subject.cleanupFinished
        originalCleanupPublishedAtClose = subject.shutdownTask != nil
        reentrantStop = Task { @MainActor in await subject.stop() }
        try! gate.closeControlWriter() // Real owned control EOF is late after phase withdrawal.
      }
      let stop = Task { @MainActor in await subject.stop() }
      await until { subject.cleanupWorkerEntries == 1 }
      let early = subject.closedBeforeCleanupWorker && subject.pageWithdrawn
        && gate.process.isRunning && !gate.cleanupConfirmed && !subject.cleanupFinished
      let concurrentStop = Task { @MainActor in await subject.stop() }
      if scenario == "cancel-stop-waiter" { stop.cancel() }
      barrier.open()
      await stop.value
      await concurrentStop.value
      await reentrantStop?.value
      let expectedFailure: NymProtectedFailure? = scenario == "prior-failure-stop" ? .backendExited : nil
      let final = subject.cleanupWorkerEntries == 1 && subject.cleanupFinished
        && gate.exit?.childReaped == true && gate.outputClosed && !gate.process.isRunning
        && subject.shutdownTask == nil && subject.firstFailure == expectedFailure
        && withdrawnWhileChildLive && originalCleanupPublishedAtClose
      passed = passed && early && final
      rows.append([
        "scenario": scenario, "scopeClosedBeforeCleanupWorker": early,
        "withdrawnWhileOriginalChildLive": withdrawnWhileChildLive,
        "originalCleanupPublishedAtClose": originalCleanupPublishedAtClose,
        "oneOriginalCleanupWorker": subject.cleanupWorkerEntries == 1,
        "firstCauseRetained": subject.firstFailure?.rawValue ?? "none",
        "lateControlEventDelivered": gate.notifiedCallbacks > 0,
        "PID": gate.pid, "childReaped": gate.exit?.childReaped == true,
        "finalProcessFDsClosed": gate.outputClosed, "finalPassed": final,
      ])
    }
    return (rows, passed)
  }

  @MainActor static func statusChecks() -> ([[String: Any]], Bool) {
    var rows: [[String: Any]] = []
    var passed = true
    for first in [NymProtectedFailure.helperControlClosed, .backendExited] {
      let subject = Subject()
      subject.phase = .blocked
      // The real startup catch can run after a liveness fence invalidates its
      // generation. Its cancellation is secondary, not the original loss.
      subject.recordStartupFailure(first)
      subject.recordStartupFailure(.cancelled)
      let status = subject.observedStatus()
      let kept = status == .blocked(first.rawValue)
      passed = passed && kept
      rows.append([
        "scenario": "blocked-first-" + first.rawValue + "-late-cancelled",
        "firstCauseRetained": kept, "actualStatus": String(describing: status),
        "lastFailure": subject.lastFailure?.rawValue ?? "none",
      ])
    }
    let cancelled = Subject()
    cancelled.phase = .blocked
    cancelled.recordStartupFailure(.cancelled)
    let cancelledOK = cancelled.observedStatus() == .blocked("cancelled")
    let starting = Subject()
    starting.phase = .starting
    let startingOK = starting.observedStatus() == .connecting
    passed = passed && cancelledOK && startingOK
    rows.append(["scenario": "cancellation-only", "unchanged": cancelledOK])
    rows.append(["scenario": "starting-without-failure", "unchanged": startingOK])
    return (rows, passed)
  }

  @MainActor static func until(_ condition: () -> Bool) async {
    let deadline = ContinuousClock.now.advanced(by: .seconds(2))
    while !condition() && ContinuousClock.now < deadline {
      try? await Task.sleep(for: .milliseconds(5))
    }
    precondition(condition(), "normal process event deadline")
  }

  @MainActor static func snapshot(_ subject: Subject, _ gate: OwnedBackendStartGate) -> [String:
    Any]
  {
    [
      "pageWithdrawn": subject.pageWithdrawn, "providerBlocked": subject.phase == .blocked,
      "cleanupFinished": subject.cleanupFinished, "outputClosed": gate.outputClosed,
      "pollCalls": gate.pollCalls, "childStillRunning": gate.process.isRunning,
      "failure": subject.firstFailure?.rawValue ?? "none",
    ]
  }

  @MainActor static func main() async throws {
    if CommandLine.arguments.count == 3, CommandLine.arguments[1] == "--owned-exit-code",
       let code = Int32(CommandLine.arguments[2]), (0...255).contains(code) { exit(code) }
    if CommandLine.arguments.contains("--proof-failure-only") {
      let (rows, passed) = try await proofFailureChecks()
      print(String(decoding: try JSONSerialization.data(withJSONObject: [
        "passed": passed, "rows": rows, "network": false, "formalAuthority": false,
        "scope": "Actual consumer loss/fence bodies with real harmless finite child exits; gate/authority bridge is a fixture.",
      ], options: [.sortedKeys]), as: UTF8.self))
      return
    }
    if CommandLine.arguments.contains("--stop-only") {
      let (rows, passed) = try await stopChecks()
      print(String(decoding: try JSONSerialization.data(withJSONObject: [
        "passed": passed, "rows": rows, "network": false,
        "formalAuthority": false, "realNormalProvider": false,
        "cleanupScope": "Actual stop body; harmless owned Process/pipes. Scope and final cleanup dependencies are fixtures, not NE/root acknowledgement.",
      ], options: [.sortedKeys]), as: UTF8.self))
      return
    }
    var (rows, passed) = statusChecks()
    if CommandLine.arguments.contains("--status-only") {
      print(String(decoding: try JSONSerialization.data(withJSONObject: [
        "passed": passed, "rows": rows, "network": false,
        "formalAuthority": false, "realNormalProvider": false,
      ], options: [.sortedKeys]), as: UTF8.self))
      return
    }
    let (stopRows, stopPassed) = try await stopChecks()
    rows.append(contentsOf: stopRows)
    passed = passed && stopPassed
    let (proofRows, proofPassed) = try await proofFailureChecks()
    rows.append(contentsOf: proofRows)
    passed = passed && proofPassed
    for role in ["vendor", "persistent-proof"] {
      let subject = Subject()
      let gate = OwnedBackendStartGate()
      var early: [String: Any]?
      gate.afterDelivery = { if early == nil { early = snapshot(subject, gate) } }
      if role == "vendor" { subject.adoptVendor(gate) } else { subject.adoptProof(gate) }
      try gate.start()
      await until { gate.exit != nil }
      let immediate =
        early?["pageWithdrawn"] as? Bool == true
        && early?["providerBlocked"] as? Bool == true
        && early?["cleanupFinished"] as? Bool == false
        && early?["outputClosed"] as? Bool == false
        && early?["failure"] as? String == "backendExited"
      passed = passed && immediate
      await subject.stop()
      await gate.stop()
      rows.append([
        "scenario": role + "-normal-exit0", "immediateFenceBeforeCleanup": immediate,
        "early": early ?? [:], "PID": gate.pid, "code": gate.exit?.code ?? -1,
        "childReaped": gate.exit?.childReaped == true, "finalProcessFDsClosed": gate.outputClosed,
      ])
    }
    do {
      let subject = Subject()
      let gate = OwnedBackendStartGate()
      subject.adoptVendor(gate)
      try gate.start(long: true)
      var early: [String: Any]?
      gate.afterDelivery = { if early == nil { early = snapshot(subject, gate) } }
      try gate.closeControlWriter()
      let exact =
        early?["failure"] as? String == "helperControlClosed"
        && early?["childStillRunning"] as? Bool == true
        && early?["pageWithdrawn"] as? Bool == true
        && early?["cleanupFinished"] as? Bool == false
      passed = passed && exact
      await subject.stop()
      await gate.stop()
      rows.append([
        "scenario": "real-control-EOF-while-child-live", "distinctUnknownChildCause": exact,
        "early": early ?? [:], "PID": gate.pid, "childReaped": gate.exit?.childReaped == true,
        "firstCauseRetained": subject.firstFailure?.rawValue ?? "none",
      ])
    }
    do {
      let subject = Subject()
      let gate = OwnedBackendStartGate()
      subject.adoptVendor(gate)
      try gate.start(long: true)
      await subject.stop()
      let cleanCancel = subject.firstFailure == nil && subject.cleanupFinished && gate.outputClosed
      passed = passed && cleanCancel
      rows.append([
        "scenario": "requested-stop-cancel", "noUnexpectedLoss": cleanCancel,
        "PID": gate.pid, "childReaped": gate.exit?.childReaped == true,
      ])
    }
    do {
      let subject = Subject()
      let gate = OwnedBackendStartGate()
      let replacement = OwnedBackendStartGate()
      subject.adoptVendor(gate)
      subject.vendor = replacement
      try gate.start()
      await until { gate.exit != nil }
      let ignored = subject.firstFailure == nil && !subject.pageWithdrawn
      passed = passed && ignored
      await subject.stop()
      await gate.stop()
      await replacement.stop()
      rows.append([
        "scenario": "old-gate-object-same-generation", "ignored": ignored, "PID": gate.pid,
      ])
    }
    do {
      let subject = Subject()
      let gate = OwnedBackendStartGate()
      try gate.start()
      await until { gate.exit != nil }
      subject.phase = .starting
      subject.adoptVendor(gate)
      let replayed = subject.pageWithdrawn && subject.firstFailure?.rawValue == "backendExited"
      passed = passed && replayed
      await subject.stop()
      await gate.stop()
      rows.append([
        "scenario": "late-registration-replays-cached-exit", "synchronousFence": replayed,
        "PID": gate.pid,
      ])
    }
    do {
      let subject = Subject()
      let gate = OwnedBackendStartGate()
      try gate.start()
      await until { gate.exit != nil }
      let finiteOK = subject.firstFailure == nil && gate.callbacks.isEmpty
      passed = passed && finiteOK
      await gate.stop()
      rows.append([
        "scenario": "finite-unsubscribed-auxiliary-exit0", "notALoss": finiteOK, "PID": gate.pid,
      ])
    }
    let result: [String: Any] = [
      "passed": passed, "rows": rows, "network": false,
      "formalAuthority": false, "realNormalProvider": false,
      "cleanupScope":
        "Original harmless Process and its real pipes only; not NE/root closure acknowledgement",
    ]
    print(
      String(
        data: try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]),
        encoding: .utf8)!)
  }
}
