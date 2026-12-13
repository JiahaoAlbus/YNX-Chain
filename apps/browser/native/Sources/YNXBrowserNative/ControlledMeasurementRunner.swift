import Foundation
import CryptoKit
import Darwin
import AppKit
import Network
import YNXBrowserCore

/// A signed scope covers one operation. A new Root and another independent
/// signature are required even for a local gateway read. No WebKit capability
/// or production decision can be returned by the measurement path.
@MainActor enum ControlledMeasurementRunner {
    struct Step: Encodable {
        let ordinal: UInt64
        let operation, scopeSHA256, questionSHA256, commitSHA256: String
        let entered: Double
        var processResumed = false, cleanupConfirmed = false
        var outputSHA256: String?
        var closedAt: Double?
        @MainActor init(_ grant:ControlledNetworkMeasurement, _ index:UInt64) {
            ordinal = index
            operation = grant.operation
            scopeSHA256 = grant.scopeDigest
            questionSHA256 = grant.questionDigest
            commitSHA256 = grant.commitDigest
            entered = Date().timeIntervalSince1970
        }
    }
    struct Record: Encodable {
        let schema = "P05_CONTROLLED_GET_OBSERVATION_1"
        let mode,scopeSHA256,build:String
        let started = Date().timeIntervalSince1970
        var stage = "admission"
        var firstFailure:String?
        var steps = [Step]()
        var requestedNymStages = false
        var questionSHA256:String?
        var commitSHA256:String?
        var processResumed = false
        var bootstrapObserved = false
        var verifiedResponseSHA256:String?
        var directorySHA256:String?
        var stageSHA256:String?
        var bytes:Int?
        var rootClosure = "not-observed"
        var backendCleanup = "not-started"
        var ended:Double?
        let webViewLoaded = false
        let productionQualified = false
        let independentlyObserved = false
    }

    // No live Root is retained while waiting for the next review. Guard the
    // gap too: an old directory, profile or pending signature cannot cross
    // sleep, loss of reachability or a change to the active network path.
    @MainActor private final class ChainMonitor {
        private let monitor = NWPathMonitor()
        private var observers: [NSObjectProtocol] = []
        private var baseline = false
        private(set) var reason:String?
        private var cancel:(() -> Void)?
        func start(cancel:@escaping () -> Void) {
            self.cancel = cancel
            monitor.pathUpdateHandler = { [weak self] path in
                let up = path.status == .satisfied
                Task { @MainActor in
                    guard let self else { return }
                    if self.baseline || !up { self.interrupt(up ? "network-path-changed":"offline") }
                    self.baseline = true
                }
            }
            monitor.start(queue:.main)
            let center = NSWorkspace.shared.notificationCenter
            for event in [NSWorkspace.willSleepNotification, NSWorkspace.didWakeNotification] {
                observers.append(center.addObserver(forName:event,object:nil,queue:.main) { [weak self] _ in
                    MainActor.assumeIsolated { self?.interrupt("system-sleep-or-wake") }
                })
            }
        }
        func interrupt(_ cause:String) {
            guard reason == nil, let cancel else { return }
            reason = cause
            cancel()
        }
        func stop() {
            cancel = nil
            monitor.cancel()
            for observer in observers { NSWorkspace.shared.notificationCenter.removeObserver(observer) }
            observers.removeAll()
        }
    }

    static func runAndExit(mode:PrivacyRouteMode,scope:String,requestNymStages:Bool = false) -> Never {
        let monitor = requestNymStages ? ChainMonitor() : nil
        let worker = Task { @MainActor in
            await perform(mode:mode,scope:scope,requestNymStages:requestNymStages)
        }
        monitor?.start { worker.cancel() }
        let signals = [SIGINT, SIGTERM].map { number -> DispatchSourceSignal in
            signal(number,SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal:number,queue:.main)
            source.setEventHandler { worker.cancel() }
            source.resume()
            return source
        }
        Task { @MainActor in
            var record = await worker.value
            monitor?.stop()
            if let cause = monitor?.reason {
                if record.firstFailure == nil || record.firstFailure == "cancelled" { record.firstFailure = cause }
            }
            for source in signals { source.cancel() }
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.sortedKeys,.withoutEscapingSlashes]
            do {
                let data = try encoder.encode(record)
                try FileHandle.standardOutput.write(contentsOf:data + Data([10]))
            } catch { exit(74) }
            let finished = (record.mode == "tor" || requestNymStages)
                ? record.processResumed && record.bootstrapObserved && record.verifiedResponseSHA256 != nil
                : record.directorySHA256 != nil
            guard finished, record.firstFailure == nil,
                  record.backendCleanup == "confirmed", record.rootClosure == "closed-deny-only"
            else { exit(78) }
            exit(0)
        }
        dispatchMain()
    }

    private static func perform(mode:PrivacyRouteMode,scope:String,requestNymStages:Bool) async -> Record {
        var record = Record(mode:mode == .tor ? "tor":"nym",scopeSHA256:scope,
                            build:Bundle.main.object(forInfoDictionaryKey:"CFBundleVersion") as? String ?? "")
        var active:ControlledNetworkMeasurement?
        var protection:BrowserRouteProtection?
        var tor:TorProtectedRouteProvider?
        var nym:NymMeasurementInputs?
        var continuation:NymMeasurementContinuation?
        var lastConfirmedRoot:String?
        record.requestedNymStages = requestNymStages
        do {
            let grant = try await RoutedProductionQualification.beginControlledMeasurement(mode:mode,scopeSHA256:scope)
            active = grant
            record.questionSHA256 = grant.questionDigest
            record.commitSHA256 = grant.commitDigest
            record.steps.append(Step(grant,1))
            try Task.checkCancellation()
            let owner = try BrowserRouteProtection.controlled(grant) { [weak grant] _ in grant?.close() }
            protection = owner
            record.stage = "signed-supply"
            switch mode {
            case .nym:
                // A single Tor lease cannot cover directory, enrollment and proof roots.
                // Do not start an auxiliary process without its own signed stage binding.
                let inputs = try NymModeRouteFactory.prepareMeasurement(protection:owner,explicitUserAction:grant.scopeID)
                let stage = try inputs.firstStage()
                record.stageSHA256 = SHA256.hash(data:try stage.encoded()).map { String(format:"%02x",$0) }.joined()
                record.stage = "nym-directory"
                nym = inputs
                record.directorySHA256 = try await inputs.measureDirectory()
                guard let directory = inputs.completedDirectory, inputs.cleanupConfirmed,
                      directory.resultSHA256 == record.directorySHA256 else { throw NymProtectedFailure.cleanupUnconfirmed }
                lastConfirmedRoot = directory.priorClosure.runID
                record.steps[0].processResumed = inputs.processResumed
                record.steps[0].outputSHA256 = directory.resultSHA256
                record.steps[0].cleanupConfirmed = true
                record.steps[0].closedAt = Date().timeIntervalSince1970
                record.stage = "directory-checked-no-mixnet"
                if requestNymStages {
                    var current = directory
                    while current.sequence < 8 {
                        try Task.checkCancellation()
                        guard let prior = active, prior.preparation.configuration.runID == lastConfirmedRoot
                        else { throw NymProtectedFailure.cleanupUnconfirmed }
                        let plan:NymMeasurementContinuation
                        switch current.measurementPurpose {
                        case "nym-directory-only": plan = try current.prepareInitialization()
                        case "nym-profile-init","nym-gateway-add","nym-gateway-switch":
                            plan = try current.prepareGatewayList()
                        case "nym-gateway-list":
                            plan = try current.gatewayIsActive ? current.prepareRuntimeProof() : current.prepareGatewayChange()
                        default: throw ControlledMeasurementError.alreadyUsed
                        }
                        guard plan.sequence == current.sequence + 1 else { throw NymProtectedFailure.identityRejected }
                        record.stage = "review-" + plan.measurementPurpose
                        let binding = try plan.continuationBinding()
                        let next = try await RoutedProductionQualification.nextNymMeasurement(after:prior,
                            closure:plan.priorClosure,stage:binding,purpose:plan.measurementPurpose,peers:plan.numericPeers)
                        active = next
                        continuation = plan
                        record.steps.append(Step(next,plan.sequence))
                        let index = record.steps.count - 1
                        guard next.operation == plan.measurementPurpose, next.authorizedNymStage == binding,
                              next.components == grant.components, next.host == grant.host, next.bodyDigest == grant.bodyDigest
                        else { throw ControlledMeasurementError.destinationMismatch }
                        try Task.checkCancellation()
                        let owner = try BrowserRouteProtection.controlled(next) { [weak next] _ in next?.close() }
                        protection = owner
                        record.stage = plan.measurementPurpose
                        let result = try await plan.execute(protection:owner)
                        guard result.priorClosure.state == .closedDenyOnly,
                              result.priorClosure.runID == next.preparation.configuration.runID,
                              result.sequence == plan.sequence, plan.cleanupConfirmed,
                              result.measurementPurpose == plan.measurementPurpose else {
                            throw NymProtectedFailure.cleanupUnconfirmed
                        }
                        lastConfirmedRoot = result.priorClosure.runID
                        record.steps[index].processResumed = plan.processResumed
                        record.steps[index].outputSHA256 = result.resultSHA256
                        record.steps[index].cleanupConfirmed = true
                        record.steps[index].closedAt = Date().timeIntervalSince1970
                        current = result
                        if next.operation == "nym-runtime-proof" {
                            guard plan.processResumed, result.verifiedResponseSHA256 == next.bodyDigest,
                                  let count = result.verifiedResponseBytes, (1...4096).contains(count)
                            else { throw NymProtectedFailure.proofBodyMismatch }
                            // The helper envelope and the response body have different digests.
                            record.verifiedResponseSHA256 = result.verifiedResponseSHA256
                            record.bytes = count
                            record.stage = "nym-response-checked"
                            break
                        }
                    }
                    guard record.verifiedResponseSHA256 != nil else { throw NymProtectedFailure.proofFailed }
                }
            case .tor:
                let pin = Bundle.main.object(forInfoDictionaryKey:"YNXBackendStartGateSHA256") as? String ?? ""
                let provider = try TorProtectedRouteProvider(measurementProtection:owner,helperSHA256:pin,
                    explicitUserAction:grant.scopeID,entryPort:19150)
                tor = provider
                record.stage = "backend"
                let endpoint = try await provider.start()
                guard provider.measurementProcessLaunched, provider.measurementBootstrapObserved,
                      await provider.status() == .connected else { throw ProtectionLeaseFailure.providerBlocked }
                record.stage = "single-https-get"
                let data = try await owner.measureResponse(endpoint:endpoint)
                try grant.requireLive()
                let hash = SHA256.hash(data:data).map { String(format:"%02x",$0) }.joined()
                guard hash == grant.bodyDigest else { throw ControlledMeasurementError.destinationMismatch }
                record.bytes = data.count
                record.verifiedResponseSHA256 = hash
                record.stage = "response-checked"
            }
        } catch {
            // Never serialize target names, identity material, private URLs or stderr.
            if let error = error as? RoutedQualificationFailure { record.firstFailure = error.rawValue }
            else if let error = error as? ProtectionLeaseFailure { record.firstFailure = error.rawValue }
            else if let error = error as? MeasuredHTTPSFailure { record.firstFailure = error.rawValue }
            else if let error = error as? ControlledMeasurementError { record.firstFailure = String(describing:error) }
            else if let error = error as? NymProtectedFailure { record.firstFailure = error.rawValue }
            else if let error = error as? TorCoordinatorFailure { record.firstFailure = error.rawValue }
            else if error is CancellationError { record.firstFailure = "cancelled" }
            else {
                let reason = RoutedMeasurementPreflightError.reason(error)
                record.firstFailure = reason == "measurement-preflight-failed" ? "unconfirmed-" + record.stage : reason
            }
        }
        // In particular, a successful directory operation is not runtime launch.
        record.processResumed = tor?.measurementProcessLaunched == true ||
            (continuation?.measurementPurpose == "nym-runtime-proof" && continuation?.processResumed == true)
        record.bootstrapObserved = tor?.measurementBootstrapObserved == true ||
            continuation?.bootstrapObserved == true
        if !record.steps.isEmpty {
            let i = record.steps.count - 1
            record.steps[i].processResumed = continuation?.processResumed ?? nym?.processResumed ?? record.processResumed
        }
        let root = active?.preparation
        // Stop the capability and its socket before any blocking cleanup.
        protection?.close()
        active?.close()
        let acquiredRootClosed = lastConfirmedRoot != nil &&
            lastConfirmedRoot == root?.configuration.runID
        let cleanup = await Task { @MainActor [tor,root] () -> (String,String) in
            var backend = "not-started", closure = "not-observed"
            if let tor {
                await tor.stop()
                backend = await tor.awaitCleanupConfirmation() ? "confirmed":"unknown"
            }
            if let root, !acquiredRootClosed {
                let observed = try? await RootClosureObserver.awaitClosed(preparation:root)
                closure = observed?.state.rawValue ?? "unknown"
            }
            return (backend,closure)
        }.value
        record.backendCleanup = cleanup.0
        record.rootClosure = cleanup.1
        if let nym {
            let clean = continuation?.cleanupConfirmed ?? nym.cleanupConfirmed
            record.backendCleanup = clean ? "confirmed":"unknown"
            if acquiredRootClosed { record.rootClosure = "closed-deny-only" }
        }
        if !record.steps.isEmpty {
            let index = record.steps.count - 1
            if mode == .tor { record.steps[index].outputSHA256 = record.verifiedResponseSHA256 }
            if record.backendCleanup == "confirmed", record.rootClosure == "closed-deny-only" {
                record.steps[index].cleanupConfirmed = true
                record.steps[index].closedAt = record.steps[index].closedAt ?? Date().timeIntervalSince1970
            }
        }
        record.ended = Date().timeIntervalSince1970
        return record
    }
}
