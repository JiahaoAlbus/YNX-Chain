import Foundation
import CryptoKit
import Darwin
import YNXBrowserCore

/// The dedicated installed route process performs exactly one operation. Neither
/// the results nor the signed measurement can be passed to any browser window.
@MainActor enum ControlledMeasurementRunner {
    struct Record: Encodable {
        let schema = "P05_CONTROLLED_GET_OBSERVATION_1"
        let mode,scopeSHA256,build:String
        let started = Date().timeIntervalSince1970
        var stage = "admission"
        var firstFailure:String?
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

    static func runAndExit(mode:PrivacyRouteMode,scope:String) -> Never {
        let worker = Task { @MainActor in await perform(mode:mode,scope:scope) }
        let signals = [SIGINT, SIGTERM].map { number -> DispatchSourceSignal in
            signal(number,SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal:number,queue:.main)
            source.setEventHandler { worker.cancel() }
            source.resume()
            return source
        }
        Task { @MainActor in
            let record = await worker.value
            for source in signals { source.cancel() }
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.sortedKeys,.withoutEscapingSlashes]
            do {
                let data = try encoder.encode(record)
                try FileHandle.standardOutput.write(contentsOf:data + Data([10]))
            } catch { exit(74) }
            let finished = record.mode == "tor" ? record.verifiedResponseSHA256 != nil : record.directorySHA256 != nil
            guard finished, record.firstFailure == nil,
                  record.backendCleanup == "confirmed", record.rootClosure == "closed-deny-only"
            else { exit(78) }
            exit(0)
        }
        dispatchMain()
    }

    private static func perform(mode:PrivacyRouteMode,scope:String) async -> Record {
        var record = Record(mode:mode == .tor ? "tor":"nym",scopeSHA256:scope,
                            build:Bundle.main.object(forInfoDictionaryKey:"CFBundleVersion") as? String ?? "")
        var active:ControlledNetworkMeasurement?
        var protection:BrowserRouteProtection?
        var tor:TorProtectedRouteProvider?
        var nym:NymMeasurementInputs?
        do {
            let grant = try await RoutedProductionQualification.beginControlledMeasurement(mode:mode,scopeSHA256:scope)
            active = grant
            record.questionSHA256 = grant.questionDigest
            record.commitSHA256 = grant.commitDigest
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
                record.stage = "directory-checked-no-mixnet"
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
            else { record.firstFailure = "unconfirmed-" + record.stage }
        }
        record.processResumed = tor?.measurementProcessLaunched == true || nym?.processResumed == true
        record.bootstrapObserved = tor?.measurementBootstrapObserved == true
        let root = active?.preparation
        // Stop the capability and its socket before any blocking cleanup.
        protection?.close()
        active?.close()
        let directoryClean = nym?.cleanupConfirmed == true
        let cleanup = await Task { @MainActor [tor,root] () -> (String,String) in
            var backend = "not-started", closure = "not-observed"
            if let tor {
                await tor.stop()
                backend = await tor.awaitCleanupConfirmation() ? "confirmed":"unknown"
            }
            if let root, !directoryClean {
                let observed = try? await RootClosureObserver.awaitClosed(preparation:root)
                closure = observed?.state.rawValue ?? "unknown"
            }
            return (backend,closure)
        }.value
        record.backendCleanup = cleanup.0
        record.rootClosure = cleanup.1
        if let nym {
            // The auxiliary gate owns the one closure check. Never replay it.
            record.backendCleanup = nym.cleanupConfirmed ? "confirmed":"unknown"
            if nym.cleanupConfirmed { record.rootClosure = "closed-deny-only" }
        }
        record.ended = Date().timeIntervalSince1970
        return record
    }
}
