#!/usr/bin/env python3
"""Run exact window reconnect/close methods against controlled retirement callees."""

import argparse
import hashlib
import json
from pathlib import Path
import platform

from test_r2_path_sample import run
from test_worker_ownership import segment


FIXTURE = r'''
import Darwin
import Foundation

@MainActor final class Pause {
    var reached = false
    var open = false
    private var waiters: [CheckedContinuation<Void, Never>] = []
    func wait() async {
        reached = true
        if open { return }
        await withCheckedContinuation { waiters.append($0) }
    }
    func release() {
        open = true
        let current = waiters; waiters = []
        for continuation in current { continuation.resume() }
    }
}
@MainActor final class Label { var stringValue = "" }
@MainActor final class Button { var isEnabled = true }
@MainActor final class CleanupState { var completed = false }
@MainActor final class OwnedSession {
    var stopped = 0
    var pause: Pause?
    func stop() async { stopped += 1; await pause?.wait() }
}
@MainActor final class OwnedProtection {
    var closed = 0
    func close() { closed += 1 }
    func registerDownload(_ download: WKDownload) throws -> UInt64 { 1 }
}
@MainActor final class WKDownload: NSObject {
    weak var delegate: AnyObject?
    var cancellationCount = 0
    var completions: [(Data?) -> Void] = []
    func cancel(_ completion: @escaping (Data?) -> Void) {
        cancellationCount += 1; completions.append(completion)
    }
    func completeCancellation() {
        let original = completions; completions = []
        for complete in original { complete(nil) }
    }
}
@MainActor final class RoutedDownloadFileLease {
    var cleanupFailure: NSError?
    func revoke() {}
    func cancelTransport(_ stop: (@escaping @MainActor () -> Void) -> Void) { stop({}) }
}
__RETIREMENT_CLASS__
typealias RoutedBrowserPage = OwnedPage
@MainActor final class OwnedPage: NSObject {
    var blocks = 0
    var blocked = false
    var downloadsClosed = true
    var pause: Pause?
    let protection = OwnedProtection()
    let downloadRetirement = RoutedDownloadRetirement()
    var onRetiredDownloadActivity: (@MainActor () -> Void)?
    var tickets: [ObjectIdentifier: UInt64] = [:]
    var downloads: [ObjectIdentifier: WKDownload] = [:]
    func block(_ reason: String) { blocks += 1; blocked = true }
    func awaitDownloadRetirement() async -> Bool {
        await pause?.wait()
        guard downloadsClosed else { return false }
        return await downloadRetirement.awaitClosure(timeout: .milliseconds(40))
    }
    func deliverLateDownload(_ download: WKDownload) { accept(download) }
__ACCEPT_METHOD__
}

@MainActor final class ActualWindow: NSObject {
    var session: OwnedSession? = .init()
    var protection: OwnedProtection? = .init()
    var page: OwnedPage? = .init()
    var closing = false
    var attemptID = UUID()
    var startupTask: Task<Void, Never>?
    var shutdownTask: Task<Bool, Never>?
    var reconnectTask: Task<Void, Never>?
    var lateRetirementTask: Task<Void, Never>?
    var retiredPages: [ObjectIdentifier: RoutedBrowserPage] = [:]
    var retirementRevision: UInt64 = 0
    var cleanup: @MainActor () async -> Bool = { true }
    var backendFailureDetail: @MainActor () -> String? = { nil }
    let reconnectButton = Button()
    let reasonLabel = Label()
    var started = 0
    var blockedViewShown = 0
    var labels: [String] = []
    func showBlockedView() { blockedViewShown += 1 }
    func setStatus(_ text: String) { labels.append(text) }
    func beginAttempt() {
        precondition(session == nil && page == nil && protection == nil && startupTask == nil)
        reconnectButton.isEnabled = false
        started += 1; attemptID = UUID()
        session = .init(); page = .init(); protection = .init()
    }
    func click() { requestReconnect() }
    func acceptsCallback(_ expected: UUID) -> Bool { isCurrentAttempt(expected) }
__WINDOW_METHODS__
}

@MainActor final class PrivacyRouteSession {}
@MainActor final class ActualPage: NSObject {
    var blocked = false
    var session: AnyObject = PrivacyRouteSession()
    var onReconnectRequested: (@MainActor () -> Void)?
    var reconnectButton: Button? = Button()
    func click() { requestReconnect() }
__PAGE_METHOD__
}

@main struct Probe {
    @MainActor static func until(_ predicate: @MainActor () -> Bool) async -> Bool {
        let end = ContinuousClock.now.advanced(by: .seconds(1))
        while !predicate(), ContinuousClock.now < end {
            try? await Task.sleep(for: .milliseconds(2))
        }
        return predicate()
    }
    @MainActor static func main() async {
        if CommandLine.arguments.dropFirst().contains("--late-only") {
            await lateControls()
            return
        }
        var checks: [String: Bool] = [:]
        do {
            let window = ActualWindow()
            let startup = Pause(), child = Pause(), downloads = Pause()
            let oldSession = window.session!, oldPage = window.page!, oldProtection = window.protection!
            let oldEpoch = window.attemptID
            oldSession.pause = child; oldPage.pause = downloads
            window.startupTask = Task { @MainActor in await startup.wait() }
            var cleanups = 0
            window.cleanup = { cleanups += 1; return true }
            window.click(); window.click()
            checks["fenceBeforeAwait"] = !window.acceptsCallback(oldEpoch) && oldPage.blocks == 1
                && oldProtection.closed == 1 && window.started == 0 && !window.reconnectButton.isEnabled
            _ = await until { child.reached }
            checks["noStartBeforeBackendStop"] = window.started == 0 && cleanups == 0
            child.release()
            _ = await until { startup.reached }
            checks["joinsOriginalStartup"] = window.started == 0 && cleanups == 0
            startup.release()
            _ = await until { downloads.reached }
            checks["noStartBeforeDownloadRetirement"] = window.started == 0 && cleanups == 1
            downloads.release()
            _ = await until { window.reconnectTask == nil }
            checks["freshOnlyOnceAfterRetirement"] = window.started == 1 && window.session !== oldSession
                && window.protection !== oldProtection && window.page !== oldPage
            checks["newConnectionKeepsReconnectDisabledDuringBootstrap"] = !window.reconnectButton.isEnabled
            checks["oldCallbackRejectedAfterNewAttempt"] = !window.acceptsCallback(oldEpoch)
                && window.acceptsCallback(window.attemptID)
        }
        do {
            let window = ActualWindow()
            let oldSession = window.session!, oldPage = window.page!
            let cleanupState = CleanupState()
            window.cleanup = { cleanupState.completed }
            window.click()
            _ = await until { window.reconnectTask == nil }
            checks["unknownKeepsOriginalCustody"] = window.started == 0 && window.session === oldSession
                && window.page === oldPage && window.reconnectButton.isEnabled
            cleanupState.completed = true
            window.click()
            _ = await until { window.reconnectTask == nil }
            checks["explicitRetryRechecksSameCleanup"] = window.started == 1 && oldSession.stopped == 2
        }
        do {
            let window = ActualWindow()
            window.page!.downloadsClosed = false
            window.click()
            _ = await until { window.reconnectTask == nil }
            checks["downloadUnknownBlocksNewOwner"] = window.started == 0 && window.page != nil
        }
        do {
            let window = ActualWindow(), child = Pause()
            window.session!.pause = child
            window.click()
            _ = await until { child.reached }
            let closing = Task { @MainActor in await window.shutdown() }
            _ = await until { window.closing }
            child.release()
            let closed = await closing.value
            checks["windowCloseWinsRetirementRace"] = closed && window.closing && window.started == 0
                && window.reconnectTask == nil && window.shutdownTask == nil
        }
        do {
            let page = ActualPage()
            var clicks = 0
            page.onReconnectRequested = { clicks += 1 }
            page.click()
            checks["activePageCannotReconnect"] = clicks == 0
            page.blocked = true; page.click()
            checks["blockedNormalPageRequestsReconnect"] = clicks == 1 && page.reconnectButton?.isEnabled == false
            page.session = NSObject(); page.click()
            checks["syntheticPageCannotReconnect"] = clicks == 1
        }
        print(String(decoding: try! JSONSerialization.data(withJSONObject: checks, options: [.sortedKeys]), as: UTF8.self))
        guard checks.values.allSatisfy({ $0 }) else { exit(1) }
        await lateControls()
    }

    @MainActor static func lateControls() async {
        var checks: [String: Bool] = [:]
        do {
            let window = ActualWindow()
            let first = window.page!
            window.click()
            _ = await until { window.reconnectTask == nil }
            let second = window.page!, protectedSecond = window.protection!
            let newEpoch = window.attemptID
            let late = WKDownload()
            first.deliverLateDownload(late)
            checks["lateAfterEmptyRetirementFencesCurrent"] = first.downloadRetirement.pendingCount == 1
                && second.blocks > 0 && protectedSecond.closed > 0 && !window.acceptsCallback(newEpoch)
            let revision = window.retirementRevision
            first.deliverLateDownload(late)
            checks["duplicatePendingCallbackNotReintroduced"] = window.retirementRevision == revision && late.cancellationCount == 1
            _ = await until { window.lateRetirementTask == nil }
            window.click()
            _ = await until { window.reconnectTask == nil }
            checks["pendingRetiredPagePreventsThirdAttempt"] = window.started == 1 && window.retiredPages[ObjectIdentifier(first)] === first
            late.completeCancellation()
            window.click()
            _ = await until { window.reconnectTask == nil }
            let third = window.page!, thirdEpoch = window.attemptID
            first.deliverLateDownload(late)
            checks["duplicateCompletedCallbackKeepsNewAttempt"] = window.acceptsCallback(thirdEpoch)
                && late.cancellationCount == 1 && window.lateRetirementTask == nil
            let olderLate = WKDownload()
            first.deliverLateDownload(olderLate)
            checks["olderThanPreviousGenerationStillOwned"] = window.started == 2 && third.blocks > 0
                && !window.acceptsCallback(thirdEpoch) && olderLate.cancellationCount == 1
            olderLate.completeCancellation()
            _ = await until { window.lateRetirementTask == nil }
        }
        do {
            let window = ActualWindow(), pause = Pause()
            let first = window.page!
            window.click()
            _ = await until { window.reconnectTask == nil }
            window.page!.pause = pause
            let closing = Task { @MainActor in await window.shutdown() }
            _ = await until { pause.reached }
            let late = WKDownload()
            first.deliverLateDownload(late)
            pause.release()
            let result = await closing.value
            checks["lateDuringClosePreventsConfirmedShutdown"] = !result && window.closing
                && window.started == 1 && first.downloadRetirement.pendingCount == 1
            late.completeCancellation()
            let finallyClosed = await window.shutdown()
            checks["closeCanRecheckExactRetiredSet"] = finallyClosed && window.started == 1
        }
        print(String(decoding: try! JSONSerialization.data(withJSONObject: checks, options: [.sortedKeys]), as: UTF8.self))
        exit(checks.values.allSatisfy { $0 } ? 0 : 1)
    }
}
'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--late-only", action="store_true")
    parser.add_argument("--baseline-native", type=Path)
    args = parser.parse_args()
    output = args.output.resolve()
    output.mkdir(mode=0o700, parents=True, exist_ok=False)
    native = args.baseline_native.resolve() if args.baseline_native else Path(__file__).resolve().parents[3] / "native/Sources/YNXBrowserNative"
    window = native / "PrivacyRouteWindow.swift"
    page = native / "RoutedBrowserPage.swift"
    inputs = {window: window.read_bytes(), page: page.read_bytes()}
    text = inputs[window].decode()
    methods = "\n".join(segment(text, name) for name in (
        "private func isCurrentAttempt(", "@objc private func requestReconnect(", "func shutdown() async -> Bool"))
    for name in ("private func retainRetiredPage(", "private func retiredDownloadActivity(", "private func awaitRetiredDownloads("):
        if name in text:
            methods += "\n" + segment(text, name)
    swift = output / "ActualReconnectProbe.swift"
    swift.write_text(FIXTURE.replace("__WINDOW_METHODS__", methods).replace(
        "__PAGE_METHOD__", segment(inputs[page].decode(), "@objc private func requestReconnect(")).replace(
        "__ACCEPT_METHOD__", segment(inputs[page].decode(), "private func accept(")).replace(
        "__RETIREMENT_CLASS__", segment(inputs[page].decode(), "@MainActor final class RoutedDownloadRetirement {")))
    binary = output / "reconnect-probe"
    steps = {"compile": run(["/usr/bin/xcrun", "swiftc", "-swift-version", "6", "-j", "1",
        "-target", f"{platform.machine()}-apple-macosx14.0", "-parse-as-library",
        "-module-cache-path", str(output / "module-cache"), str(swift), "-o", str(binary)], output, "compile", 30)}
    if steps["compile"]["originalWait"] == 0:
        steps["probe"] = run([str(binary)] + (["--late-only"] if args.late_only else []), output, "probe", 8)
    passed = ("probe" in steps and all(s["originalWait"] == 0 and s["reaped"] for s in steps.values())
              and all(p.read_bytes() == raw for p, raw in inputs.items()))
    (output / "RESULT.json").write_text(json.dumps({
        "status": "PASS" if passed else "FAIL", "processes": steps,
        "inputs": {str(p): hashlib.sha256(raw).hexdigest() for p, raw in inputs.items()},
        "boundaries": "Actual reconnect/close/accept/retirement methods; injected late WK delivery with synthetic downloads and 40ms cancellation-await bound; no real WebKit ordering/packet or qualification observation",
        "lateOnly": args.late_only, "baselineNative": str(args.baseline_native) if args.baseline_native else None,
        "UI": "NOT_RUN", "Tor": "NOT_RUN", "Nym": "NOT_RUN", "platformAdmission": "NOT_RUN",
    }, indent=2) + "\n")
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
