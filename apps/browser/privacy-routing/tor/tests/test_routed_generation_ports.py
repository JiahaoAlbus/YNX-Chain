#!/usr/bin/env python3
"""Actual normal-window setup/factory + port ledger with controlled qualification/listeners.

No socket, backend, WebKit or authority is created. Occupancy is an injected failed
listener-owner admission, not a claim about OS port reservation or packet isolation.
"""
import argparse
import hashlib
import json
from pathlib import Path
import platform

from test_r2_path_sample import run
from test_worker_ownership import segment

FIXTURE = r'''
import Foundation
import Darwin

enum PrivacyRouteMode { case tor, nym }
enum ProtectionLeaseFailure: String, Error { case signingNotConfigured }
enum RouteApprovalRejection: Error { case capture, evidence, protection, signer, unavailable }
@MainActor enum RouteApprovalInventory { static let missingPackageInputs: [String] = [] }
enum RoutedQualificationFailure: String, Error {
    case signingNotConfigured, qualificationIssuerNotSupplied, invalidSignature, closed, revoked
}
@MainActor final class Label { var stringValue = "" }
@MainActor final class Button { var isEnabled = true }
@MainActor final class Page { func block(_ reason: String) {} }
@MainActor final class PrivacyRouteSession { func block(_ reason: String) async {} }
@MainActor final class Bundle {
    static let main = Bundle()
    func object(forInfoDictionaryKey key: String) -> Any? { String(repeating: "a", count: 64) }
    var bundleIdentifier: String? { "controlled-fixture" }
}
@MainActor protocol Provider: AnyObject { var port: UInt16 { get } }
@MainActor final class BrowserRouteProtection {
    static var noTeam = false
    static var foreignPorts: Set<UInt16> = []
    static var observedPorts: [UInt16] = []
    static var refusedForeign = 0
    static var acquireHook: (@MainActor () -> Void)?
    static var lastAcquired: BrowserRouteProtection?
    static var suspendAcquire = false
    static var acquireWaiting = false
    static var acquireContinuation: CheckedContinuation<Void, Never>?
    static func acquire(mode: PrivacyRouteMode, onLeaseLost: @escaping @MainActor (ProtectionLeaseFailure) -> Void) async throws -> BrowserRouteProtection {
        let owner = try BrowserRouteProtection(mode: mode, onLeaseLost: onLeaseLost)
        lastAcquired = owner
        if suspendAcquire {
            await withCheckedContinuation { continuation in
                acquireContinuation = continuation; acquireWaiting = true
            }
        }
        acquireHook?()
        return owner
    }
    var closed = false
    init(mode: PrivacyRouteMode, onLeaseLost: @escaping @MainActor (ProtectionLeaseFailure) -> Void) throws {
        if Self.noTeam { throw ProtectionLeaseFailure.signingNotConfigured }
    }
    func close() { closed = true }
    func requireBackendStartupQualification(mode: PrivacyRouteMode) throws {
        if closed { throw RoutedQualificationFailure.closed }
    }
    func makeSession(provider: any Provider) throws -> PrivacyRouteSession {
        Self.observedPorts.append(provider.port)
        if Self.foreignPorts.contains(provider.port) {
            Self.refusedForeign += 1; throw RoutedQualificationFailure.closed
        }
        return PrivacyRouteSession()
    }
}
@MainActor final class TorProtectedRouteProvider: Provider {
    let port: UInt16
    var firstFailure: RoutedQualificationFailure? { nil }
    init(protection: BrowserRouteProtection, helperSHA256: String, explicitUserAction: UUID, entryPort: UInt16 = 19150) {
        port = entryPort
    }
    func awaitCleanupConfirmation() async -> Bool { true }
}
struct NymCodeSignatureIdentity {}
@MainActor final class NymModeRouteSupplier {
    init(bundle: Bundle, userAction: UUID) {}
}
@MainActor final class NymProtectedRouteProvider: Provider {
    let port: UInt16
    var firstFailure: RoutedQualificationFailure? { nil }
    static func validateIdentityInputs(team: String, identifier: String?, helperSHA256: String) throws {}
    init(protection: BrowserRouteProtection, helperSHA256: String, expectedPackageIdentity: NymCodeSignatureIdentity,
         profile: String?, port: UInt16 = 19160, explicitUserAction: UUID, bundle: Bundle, modeSupplier: NymModeRouteSupplier) {
        self.port = port
    }
    func awaitCleanupConfirmation() async -> Bool { true }
}
@MainActor enum NymModeRouteFactory {
__FACTORY__
    private static func reviewedIdentity(_ bundle: Bundle) throws -> NymCodeSignatureIdentity { .init() }
}
__LEDGER__
@MainActor final class ActualWindowSetup {
    let mode: PrivacyRouteMode
    var protection: BrowserRouteProtection?
    var session: PrivacyRouteSession?
    var page: Page?
    var startupRefused = false
    var reconnectTask: Task<Void, Never>?
    var cleanup: @MainActor () async -> Bool = { true }
    var backendFailureDetail: @MainActor () -> String? = { nil }
    var refreshReadiness: @MainActor () -> Void = {}
    let reconnectButton = Button()
    init(_ mode: PrivacyRouteMode) { self.mode = mode }
    var current = true
    func isCurrentAttempt(_ expected: UUID) -> Bool { current }
    func retireCurrentPages(_ reason: String) { page?.block(reason) }
    func setStatus(_ value: String) {}
    func recordRefusal(_ failure: RoutedQualificationFailure) {}
    static func failureMessage(_ value: String, mode: PrivacyRouteMode) -> String { value }
    func configure() async {
        let expected = UUID()
__SETUP__
        _ = protectionDetail
    }
}
@main struct Probe {
    @MainActor static func main() async throws {
        var checks: [String: Bool] = [:]
        let full = RoutedGenerationSOCKSPorts.Ledger(start: 65535)
        var fullSet: Set<UInt16> = []
        var order: [UInt16] = []
        for _ in 0..<16384 {
            let value = try full.take(); fullSet.insert(value)
            if order.count < 3 { order.append(value) }
        }
        var exhaustion = false
        do { _ = try full.take() } catch RoutedGenerationSOCKSPorts.Failure.exhausted { exhaustion = true }
        checks["fullRangeOnceWrapAndStickyExhaustion"] = fullSet.count == 16384 && order == [65535,49152,49153] && exhaustion
        let singleton = RoutedGenerationSOCKSPorts.Ledger(range: 65535...65535)
        let last = try singleton.take()
        var lastRefused = false
        do { _ = try singleton.take() } catch { lastRefused = true }
        checks["upperBoundNoOverflowOrReset"] = last == 65535 && lastRefused

        let before = try RoutedGenerationSOCKSPorts.process.take()
        BrowserRouteProtection.noTeam = true
        let noTeam = ActualWindowSetup(.tor); await noTeam.configure()
        BrowserRouteProtection.noTeam = false
        let after = try RoutedGenerationSOCKSPorts.process.take()
        func successor(_ p: UInt16) -> UInt16 { p == 65535 ? 49152 : p + 1 }
        checks["noTeamBeforeAllocationOrProvider"] = noTeam.session == nil && BrowserRouteProtection.observedPorts.isEmpty && after == successor(before)

        // Qualification completion belongs to the same attempt. Inject delivery
        // after revocation/cancel; no port or provider may be created afterward.
        let staleBefore = try RoutedGenerationSOCKSPorts.process.take()
        let stale = ActualWindowSetup(.tor)
        BrowserRouteProtection.acquireHook = { stale.current = false }
        await stale.configure()
        BrowserRouteProtection.acquireHook = nil
        let staleOwner = BrowserRouteProtection.lastAcquired
        let staleAfter = try RoutedGenerationSOCKSPorts.process.take()
        checks["staleAcquisitionClosesExactOwnerBeforeAllocation"] = staleOwner?.closed == true && stale.protection == nil && stale.session == nil && staleAfter == successor(staleBefore) && BrowserRouteProtection.observedPorts.isEmpty

        let cancelBefore = try RoutedGenerationSOCKSPorts.process.take()
        let cancelled = ActualWindowSetup(.nym)
        BrowserRouteProtection.suspendAcquire = true
        let task = Task { @MainActor in await cancelled.configure() }
        while !BrowserRouteProtection.acquireWaiting { await Task.yield() }
        task.cancel()
        BrowserRouteProtection.acquireContinuation?.resume()
        BrowserRouteProtection.acquireContinuation = nil
        BrowserRouteProtection.acquireWaiting = false
        await task.value
        BrowserRouteProtection.suspendAcquire = false
        let cancelOwner = BrowserRouteProtection.lastAcquired
        let cancelAfter = try RoutedGenerationSOCKSPorts.process.take()
        checks["cancelledAcquisitionClosesExactOwnerBeforeAllocation"] = cancelOwner?.closed == true && cancelled.protection == nil && cancelled.session == nil && cancelAfter == successor(cancelBefore) && BrowserRouteProtection.observedPorts.isEmpty

        let windows = [ActualWindowSetup(.tor), ActualWindowSetup(.nym), ActualWindowSetup(.tor), ActualWindowSetup(.nym)]
        for window in windows { await window.configure() }
        let normal = BrowserRouteProtection.observedPorts
        checks["bothModesShareProcessLedgerAcrossWindows"] = normal.count == 4 && Set(normal).count == 4 && windows.allSatisfy { $0.session != nil } && normal.allSatisfy { $0 >= 49152 }
        let direct = try NymModeRouteFactory.make(protection: windows[1].protection!, explicitUserAction: UUID(), port: 50432)
        let legacy = try NymModeRouteFactory.make(protection: windows[1].protection!, explicitUserAction: UUID())
        checks["actualNymFactoryForwardsAndLegacyDefaultUnchanged"] = direct.port == 50432 && legacy.port == 19160

        let expectedBusy = successor(try RoutedGenerationSOCKSPorts.process.take())
        BrowserRouteProtection.foreignPorts = [expectedBusy]
        let busy = ActualWindowSetup(.tor); await busy.configure()
        BrowserRouteProtection.foreignPorts = []
        let nextWindow = ActualWindowSetup(.nym); await nextWindow.configure()
        checks["foreignListenerRefusalBurnsNumberNoAdoption"] = busy.session == nil && busy.startupRefused && busy.protection?.closed == true && BrowserRouteProtection.refusedForeign == 1 && BrowserRouteProtection.observedPorts.suffix(2) == [expectedBusy, successor(expectedBusy)]

        while (try? RoutedGenerationSOCKSPorts.process.take()) != nil {}
        let count = BrowserRouteProtection.observedPorts.count
        let exhausted = ActualWindowSetup(.nym); await exhausted.configure()
        let again = ActualWindowSetup(.tor); await again.configure()
        checks["exhaustedNormalAttemptBlockedBeforeProviderAndRemainsClosed"] = exhausted.startupRefused && exhausted.protection?.closed == true && exhausted.session == nil && again.startupRefused && BrowserRouteProtection.observedPorts.count == count
        for name in checks.keys.sorted() { print("\(name)=\(checks[name]!)") }
        exit(checks.values.allSatisfy { $0 } ? 0 : 1)
    }
}
'''

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--baseline-window", type=Path, help="Compare the exact old normal setup against the current ledger/factory controls")
    args = parser.parse_args()
    native = Path(__file__).resolve().parents[3] / "native/Sources/YNXBrowserNative"
    inputs = {name: (native / name).read_bytes() for name in ["PrivacyRouteWindow.swift", "NymProtectedRouteProvider.swift"]}
    window = inputs["PrivacyRouteWindow.swift"].decode()
    setup_bytes = args.baseline_window.read_bytes() if args.baseline_window else inputs["PrivacyRouteWindow.swift"]
    setup_window = setup_bytes.decode()
    nym = inputs["NymProtectedRouteProvider.swift"].decode()
    ledger = segment(window, "@MainActor private enum RoutedGenerationSOCKSPorts {")
    if "    private func startProtectedAttempt(" in setup_window:
        attempt = segment(setup_window, "    private func startProtectedAttempt(")
        start = attempt.index('        var protectionDetail = ""')
        backend = segment(attempt, "        if let protection {")
        end = attempt.index("        if let protection {") + len(backend)
        setup = attempt[start:end]
        # Test the actual qualification/ownership guards and actual provider block.
        # UI formatting below this block does not govern allocation or admission.
        assert setup.count("try await BrowserRouteProtection.acquire(") == 1
        assert setup.index("try await BrowserRouteProtection.acquire(") < setup.index("RoutedGenerationSOCKSPorts.process.take()")
        assert "guard isCurrentAttempt(expected), !Task.isCancelled else { owner.close(); return }" in setup
        setup_shape = "actual async startProtectedAttempt prefix through provider admission"
    else:
        # Historical comparison retains the original synchronous setup verbatim.
        setup = setup_window[setup_window.index('        var protectionDetail = ""'):setup_window.index("        let status = statusLabel")]
        setup_shape = "historical synchronous normal setup"
        # Async-custody controls apply only to implementations that acquire asynchronously.
    factory = segment(nym[nym.index("@MainActor enum NymModeRouteFactory {"):], "    static func make(")
    fixture = FIXTURE
    if setup_shape == "historical synchronous normal setup":
        first = fixture.index("        // Qualification completion belongs")
        last = fixture.index("        let windows = [ActualWindowSetup(.tor),", first)
        fixture = fixture[:first] + fixture[last:]
    text = fixture.replace("__LEDGER__", ledger).replace("__SETUP__", setup).replace("__FACTORY__", factory)
    output = args.output.resolve(); output.mkdir(parents=True, mode=0o700, exist_ok=False)
    swift = output / "ActualGenerationPorts.swift"; swift.write_text(text)
    binary = output / "generation-ports"
    steps = {"compile": run(["/usr/bin/xcrun", "swiftc", "-swift-version", "6", "-j", "1", "-parse-as-library",
        "-target", platform.machine() + "-apple-macosx14.0", "-module-cache-path", str(output / "module-cache"), str(swift), "-o", str(binary)], output, "compile", 30)}
    if steps["compile"]["originalWait"] == 0:
        steps["probe"] = run([str(binary)], output, "probe", 5)
    drift = [name for name, data in inputs.items() if (native / name).read_bytes() != data]
    if args.baseline_window and args.baseline_window.read_bytes() != setup_bytes:
        drift.append("baseline-window")
    passed = not drift and "probe" in steps and all(step["originalWait"] == 0 and step["reaped"] for step in steps.values())
    (output / "RESULT.json").write_text(json.dumps(dict(passed=passed, steps=steps, sourceSHA256={name: hashlib.sha256(data).hexdigest() for name, data in inputs.items()}, setupSHA256=hashlib.sha256(setup_bytes).hexdigest(), baselineWindow=str(args.baseline_window) if args.baseline_window else None, sourceDrift=drift,
        setupShape=setup_shape, noNetwork=True, fixture="actual ledger/normal-window setup/Nym factory, controlled qualification and listener admission", systemReservation=False, realWKAndCrossProcess="NOT_TESTED"), indent=2) + "\n")
    raise SystemExit(0 if passed else 1)

if __name__ == "__main__":
    main()
