import Foundation
import Darwin
import CryptoKit

// Only typed state delivery is synthetic. The reader operates actual fresh FDs.
@MainActor final class OwnedBackendStartGate {
    let backendOutput: FileHandle
    var cleanupChildPID: Int32? = 123
    var observedExit: BackendProcessExit?
    var isRunning = true
    init(fd: Int32) { backendOutput = FileHandle(fileDescriptor: fd, closeOnDealloc: false) }
    func poll() async throws -> BackendProcessExit? { observedExit }
}
struct BackendProcessExit { let pid: Int32, code: Int32?, signal: Int32?, childReaped: Bool }
enum OutputLeasePhase { case blocked, connected }
struct OutputLease { let phase: OutputLeasePhase }
@MainActor final class BrowserRouteProtection {
    var phase = OutputLeasePhase.blocked
    var bootstrapControlLease: OutputLease { get throws { .init(phase: phase) } }
}
@MainActor final class OutputPT {
    enum State { case protocolAvailable }
    var polls = 0
    var onPoll: (@MainActor () -> Void)?
    func poll(onFailure: @MainActor (Error) -> Void) async throws -> State {
        polls += 1
        await Task.yield()
        onPoll?()
        return .protocolAvailable
    }
}
@main @MainActor enum BootstrapOutputProbe {
    static let ready = Data("2026-10-31T12:59:51Z  INFO arti::subcommands::proxy: Sufficiently bootstrapped; proxy now functional.\n".utf8)
    static var checks = [String: Bool]()
    static func expect(_ label: String, _ value: Bool) { checks[label] = value }
    static func make(_ fd: Int32) -> (ActualBootstrapProvider, OwnedBackendStartGate) {
        let gate = OwnedBackendStartGate(fd: fd), owner = ActualBootstrapProvider()
        owner.artiGate = gate; return (owner, gate)
    }
    static func result(_ owner: ActualBootstrapProvider, _ gate: OwnedBackendStartGate) async -> String {
        let task = Task { @MainActor in await owner.observe(gate: gate, expected: owner.generation) }
        return await task.value
    }
    static func main() async throws {
        let root = URL(fileURLWithPath: CommandLine.arguments[1])
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false,
                                               attributes: [.posixPermissions: 0o700])
        defer { try? FileManager.default.removeItem(at: root) }
        let digest = SHA256.hash(data: ready.dropLast()).map { String(format: "%02x", $0) }.joined()
        // Actual gate transport is an unlinked regular spool, not a direct pipe.
        // Its current EOF must allow later writes while the same child is healthy.
        do {
            let path = root.appendingPathComponent("owned-spool")
            let writeFD = open(path.path, O_CREAT | O_EXCL | O_RDWR | O_CLOEXEC, 0o600)
            guard writeFD >= 0 else { throw CocoaError(.fileWriteUnknown) }
            let readFD = open(path.path, O_RDONLY | O_CLOEXEC)
            guard readFD >= 0 else { throw CocoaError(.fileReadUnknown) }
            defer { close(writeFD); close(readFD) }
            unlink(path.path)
            var statValue = stat(), byte: UInt8 = 0
            expect("actual-unlinked-regular-current-EOF", fstat(readFD, &statValue) == 0 &&
                statValue.st_mode & S_IFMT == S_IFREG && read(readFD, &byte, 1) == 0)
            let (owner, gate) = make(readFD)
            let append = Task { @MainActor in
                try await Task.sleep(for: .milliseconds(130))
                return ready.withUnsafeBytes { write(writeFD, $0.baseAddress!, $0.count) }
            }
            let outcome = await result(owner, gate)
            let written = try await append.value
            expect("regular-EOF-then-append-official-marker", outcome == "ready:" + digest && written == ready.count)
        }
        // Real EAGAIN: a deliberately held anonymous pipe, solely to exercise
        // the existing nonblocking error branch. No production pipe support added.
        do {
            var fds: [Int32] = [-1, -1]; guard pipe(&fds) == 0 else { throw CocoaError(.fileReadUnknown) }
            defer { close(fds[0]); close(fds[1]) }
            guard fcntl(fds[0], F_SETFL, O_NONBLOCK) == 0 else { throw CocoaError(.fileReadUnknown) }
            var byte: UInt8 = 0; let n = read(fds[0], &byte, 1); let saved = errno
            expect("actual-held-pipe-EAGAIN", n == -1 && (saved == EAGAIN || saved == EWOULDBLOCK))
            let (owner, gate) = make(fds[0])
            let append = Task { @MainActor in
                try await Task.sleep(for: .milliseconds(130))
                return ready.withUnsafeBytes { write(fds[1], $0.baseAddress!, $0.count) }
            }
            let outcome = await result(owner, gate); let written = try await append.value
            expect("temporary-unreadability-retries-marker", outcome == "ready:" + digest && written == ready.count)
        }
        // An invalid retained descriptor makes F_GETFL fail, without any waitpid.
        let originalFD = open(root.path, O_RDONLY | O_CLOEXEC)
        guard originalFD >= 0 else { throw CocoaError(.fileReadUnknown) }
        let doomed = fcntl(originalFD, F_DUPFD_CLOEXEC, 128); close(originalFD)
        guard doomed >= 0 else { throw CocoaError(.fileReadUnknown) }
        let (badFlags, badFlagsGate) = make(doomed); close(doomed)
        expect("fcntl-failure-not-process-exit", await result(badFlags, badFlagsGate) == "bootstrapOutputReadFailed")
        let directoryFD = open(root.path, O_RDONLY | O_CLOEXEC)
        guard directoryFD >= 0 else { throw CocoaError(.fileReadUnknown) }
        defer { close(directoryFD) }
        let (badRead, badReadGate) = make(directoryFD)
        expect("actual-read-EISDIR-not-process-exit", await result(badRead, badReadGate) == "bootstrapOutputReadFailed")
        // Already-delivered exact child terminal evidence takes precedence over I/O errors.
        for (label, event, expected) in [
            ("zero", BackendProcessExit(pid: 123, code: 0, signal: nil, childReaped: true), "processExited"),
            ("nonzero", BackendProcessExit(pid: 123, code: 7, signal: nil, childReaped: true), "artiExitNonzero"),
            ("signal", BackendProcessExit(pid: 123, code: nil, signal: 15, childReaped: true), "artiTerminatedBySignal"),
            ("wrong-pid", BackendProcessExit(pid: 124, code: 0, signal: nil, childReaped: true), "artiHealthUnconfirmed"),
            ("not-reaped", BackendProcessExit(pid: 123, code: 0, signal: nil, childReaped: false), "artiHealthUnconfirmed")
        ] {
            let (before, beforeGate) = make(doomed); beforeGate.observedExit = event
            expect("terminal-before-fcntl/" + label, await result(before, beforeGate) == expected)
            let (during, duringGate) = make(directoryFD)
            during.transport.onPoll = { duringGate.observedExit = event }
            expect("terminal-during-PT-poll/" + label, await result(during, duringGate) == expected)
        }
        let (unknown, unknownGate) = make(doomed); unknownGate.isRunning = false
        expect("no-wait-means-health-unknown", await result(unknown, unknownGate) == "artiHealthUnconfirmed")
        let (cancelled, cancelledGate) = make(doomed)
        let cancelledTask = Task { @MainActor in await cancelled.observe(gate: cancelledGate, expected: cancelled.generation) }
        cancelledTask.cancel()
        expect("already-cancelled-before-FD-access", await cancelledTask.value == "cancelled")
        for change in ["generation", "gate", "cancel"] {
            let (owner, gate) = make(directoryFD)
            owner.transport.onPoll = {
                switch change {
                case "generation": owner.generation = UUID()
                case "gate": owner.artiGate = OwnedBackendStartGate(fd: directoryFD)
                default: withUnsafeCurrentTask { $0?.cancel() }
                }
            }
            expect("postawait-owner-fence/" + change, await result(owner, gate) == "cancelled")
        }
        let (lease, leaseGate) = make(directoryFD); lease.protection.phase = .connected
        expect("nonblocked-protection-still-rejected", await result(lease, leaseGate) == "protectionLost")
        // Only this component fixture substitutes a short dependency deadline;
        // production's fixed 600-second bound and parser limits stay unchanged.
        let empty = root.appendingPathComponent("empty-spool")
        _ = FileManager.default.createFile(atPath: empty.path, contents: Data())
        let emptyFD = open(empty.path, O_RDONLY | O_CLOEXEC)
        guard emptyFD >= 0 else { throw CocoaError(.fileReadUnknown) }; defer { close(emptyFD) }
        let (timeout, timeoutGate) = make(emptyFD)
        expect("healthy-empty-regular-reaches-original-deadline-branch", await result(timeout, timeoutGate) == "bootstrapTimedOut")
        print(String(decoding: try JSONSerialization.data(withJSONObject: checks, options: [.sortedKeys]), as: UTF8.self))
        exit(checks.values.allSatisfy { $0 } ? 0 : 1)
    }
}
