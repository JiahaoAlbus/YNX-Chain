import Foundation
import NetworkExtension
import SystemExtensions
import CoreFoundation
#if FILTER_SETUP_PROBE
import AppKit
#endif

@main @MainActor enum HostCommandClassificationProbe {
    static func main() async {
        #if FILTER_SETUP_PROBE
        if CommandLine.arguments == [CommandLine.arguments[0], "--setup-only"] { await setupChecks(); return }
        #endif
        if CommandLine.arguments.count == 3, CommandLine.arguments[1] == "--read-manifest-fixture" {
            do {
                let bytes = try readManifestFixture(CommandLine.arguments[2])
                print(bytes.count)
            } catch {
                print(error)
                exit(78)
            }
            return
        }
        let provider = "com.ynxweb4.browser.routefilter.provider"
        typealias Evidence = ReviewedFilterHostEvidence
        var passed = 0

        func check(_ name: String, _ condition: Bool) {
            guard condition else {
                print("FAIL \(name)")
                exit(1)
            }
            print("PASS \(name)")
            passed += 1
        }

        func configured() -> NEFilterProviderConfiguration {
            let configuration = NEFilterProviderConfiguration()
            configuration.filterDataProviderBundleIdentifier = provider
            configuration.filterSockets = true
            return configuration
        }

        func action(
            _ configuration: NEFilterProviderConfiguration?, enabled: Bool = true,
            grade: NEFilterManager.Grade = .firewall, description: String? = Evidence.filterDescription,
            disablesEncryptedDNS: Bool = false
        ) -> Evidence.PreferenceAction {
            Evidence.preferenceAction(configuration, enabled: enabled, grade: grade, description: description,
                                      disablesEncryptedDNS: disablesEncryptedDNS, providerIdentifier: provider)
        }

        check("first explicit configuration", action(nil, enabled: false, description: nil) == .create)
        check("unexpected enabled state with no provider", action(nil) == .refuse)
        check("identical enabled configuration", action(configured()) == .alreadyConfigured)
        check("existing disabled configuration retained", action(configured(), enabled: false) == .refuse)
        check("conflicting grade", action(configured(), grade: .inspector) == .refuse)
        check("conflicting label", action(configured(), description: "Custom filter") == .refuse)
        check("conflicting encrypted DNS setting", action(configured(), disablesEncryptedDNS: true) == .refuse)
        check("encrypted DNS setting retained during first configuration",
              action(nil, enabled: false, disablesEncryptedDNS: true) == .refuse)

        let conflicts: [(String, (NEFilterProviderConfiguration) -> Void)] = [
            ("implicit default provider", { $0.filterDataProviderBundleIdentifier = nil }),
            ("foreign data provider", { $0.filterDataProviderBundleIdentifier = "com.example.foreign" }),
            ("packet filtering", { $0.filterPackets = true }),
            ("explicit packet provider", { $0.filterPacketProviderBundleIdentifier = "com.example.packet" }),
            ("socket filter disabled", { $0.filterSockets = false }),
            ("vendor configuration", { $0.vendorConfiguration = ["setting": true] }),
            ("server setting", { $0.serverAddress = "invalid.example" }),
            ("username setting", { $0.username = "fixture" }),
            ("organization setting", { $0.organization = "fixture" }),
            ("password reference", { $0.passwordReference = Data([0]) }),
            ("identity reference", { $0.identityReference = Data([0]) }),
        ]
        for (name, mutate) in conflicts {
            let configuration = configured()
            mutate(configuration)
            check(name, action(configuration) == .refuse)
        }

        for (result, state, finished, reboot) in [
            (OSSystemExtensionRequest.Result.completed, "completed", true, false),
            (.willCompleteAfterReboot, "pending-reboot", false, true),
        ] {
            let receipt = Evidence.ActivationState(result).receipt(result: result)
            check("activation receipt \(state)", receipt["activationResult"] as? Int == result.rawValue &&
                  receipt["activationState"] as? String == state && receipt["acceptedByOS"] as? Bool == true &&
                  receipt["activationCompleted"] as? Bool == finished && receipt["requiresReboot"] as? Bool == reboot &&
                  receipt["productionRouteAdmission"] as? Bool == false &&
                  receipt["networkAcceptance"] as? String == "NOT_RUN")
        }
        print("\(passed) Host classification checks passed")
    }
}
#if FILTER_SETUP_PROBE
@MainActor final class SetupActionSpy: ReviewedFilterSetupActions {
    var valid = true, activations = 0, inspections = 0, saves = 0, preferenceReads = 0
    var current: (@MainActor () -> Bool)?
    var receive: (@MainActor (ReviewedFilterSetupUpdate) -> Void)?
    func validate() throws { if !valid { throw ReviewedFilterSetupFailure.invalidHost } }
    func activate(current: @escaping @MainActor () -> Bool, receive: @escaping @MainActor (ReviewedFilterSetupUpdate) -> Void) {
        guard current() else { return }; activations += 1; self.current = current; self.receive = receive
    }
    func inspectActivation(current: @escaping @MainActor () -> Bool, receive: @escaping @MainActor (ReviewedFilterSetupUpdate) -> Void) {
        guard current() else { return }; inspections += 1; self.current = current; self.receive = receive
    }
    func preferences(save: Bool, current: @escaping @MainActor () -> Bool, receive: @escaping @MainActor (ReviewedFilterSetupUpdate) -> Void) {
        guard current() else { return }; if save { saves += 1 } else { preferenceReads += 1 }; self.current = current; self.receive = receive
    }
}
#endif

#if FILTER_SETUP_PROBE
extension HostCommandClassificationProbe {
    static func setupChecks() async {
        var passed = 0
        func check(_ name: String, _ condition: Bool) {
            guard condition else { print("FAIL \(name)"); exit(1) }
            print("PASS \(name)"); passed += 1
        }
        typealias Evidence = ReviewedFilterHostEvidence
        check("only exact setup/Finder arguments", Evidence.requestsSetupWindow([]) && Evidence.requestsSetupWindow(["--show-filter-setup"]) && Evidence.requestsSetupWindow(["-psn_0_123"]) && !Evidence.requestsSetupWindow(["--show-filter-setup", "extra"]) && !Evidence.requestsSetupWindow(["--activate-reviewed-provider"]) && !Evidence.requestsSetupWindow(["-psn_invalid"]))
        check("exact integer capability", Evidence.supportsSetupVersion(1) && !Evidence.supportsSetupVersion(true) && !Evidence.supportsSetupVersion("1") && !Evidence.supportsSetupVersion(1.0) && !Evidence.supportsSetupVersion(2) && !Evidence.supportsSetupVersion(nil))
        let requirement = Evidence.setupRequirement("anchor apple generic and identifier \"fixture\"")
        check("UI requirement narrows to Developer ID", requirement == "anchor apple generic and identifier \"fixture\" and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists")
        _ = NSApplication.shared
        let spy = SetupActionSpy()
        let setup = ReviewedFilterSetupModel(actions: spy), window = ReviewedFilterSetupWindow(model: setup)
        check("opening nonvisible actual controls has no effects", spy.activations == 0 && spy.inspections == 0 && spy.saves == 0 && window.window?.isVisible == false && !window.saveButton.isEnabled)
        setup.save(); check("direct premature save refused", spy.saves == 0)
        window.inspectButton.performClick(nil)
        check("inspect is explicit read only", spy.inspections == 1 && spy.activations == 0 && spy.saves == 0)
        spy.receive?(.inspectedActivation(.absent)); spy.receive?(.preferences(.create, saved: false))
        window.activateButton.performClick(nil); setup.activate()
        spy.receive?(.approvalRequired)
        check("pending approval deduplicates activation and no save", spy.activations == 1 && setup.operation == .activation && setup.activationText.contains("等待用户") && !window.saveButton.isEnabled)
        spy.receive?(.activation(.completed)); setup.activate(); window.activateButton.performClick(nil)
        check("completed activation cannot resubmit", spy.activations == 1 && !window.activateButton.isEnabled && window.saveButton.isEnabled && spy.saves == 0)
        window.saveButton.performClick(nil); spy.receive?(.inspectedActivation(.active)); spy.receive?(.preferences(.alreadyConfigured, saved: true))
        check("explicit save still not protection", spy.saves == 1 && setup.configurationText.contains("保护未经验证") && setup.message.contains("不等于"))
        window.inspectButton.performClick(nil); spy.receive?(.inspectedActivation(.active)); spy.receive?(.preferences(.refuse, saved: false)); setup.save()
        check("foreign settings not overwritten", spy.saves == 1 && !window.saveButton.isEnabled && setup.configurationText.contains("未更改"))
        window.windowWillClose(Notification(name: NSWindow.willCloseNotification)); setup.activate(); setup.save()
        check("close fences controls", setup.closed && spy.activations == 1 && spy.saves == 1)
        let rebootSpy = SetupActionSpy()
        let pending = ReviewedFilterSetupModel(actions: rebootSpy); pending.activate(); rebootSpy.receive?(.activation(.pendingReboot)); pending.activate(); pending.save()
        check("reboot not completed or saved", !pending.activationCompleted && !pending.canSave && !pending.canActivate && rebootSpy.activations == 1 && rebootSpy.saves == 0 && pending.activationText.contains("重新启动")); pending.close()
        let timeoutSpy = SetupActionSpy(), timeout = ReviewedFilterSetupModel(actions: timeoutSpy)
        timeout.activate(); let lateActivation = timeoutSpy.receive!, oldCurrent = timeoutSpy.current!; timeout.expire(timeout.operationID!)
        let unknownText = timeout.activationText
        lateActivation(.activation(.completed)); timeout.activate(); timeout.save()
        check("timeout fences late completed and retry", !oldCurrent() && !timeout.activationCompleted && !timeout.canActivate && timeoutSpy.activations == 1 && timeoutSpy.saves == 0 && timeout.activationText == unknownText); timeout.close()
        let closeSpy = SetupActionSpy(), closed = ReviewedFilterSetupModel(actions: closeSpy)
        closed.inspect(); let lateRead = closeSpy.receive!; closed.close(); lateRead(.preferences(.alreadyConfigured, saved: true))
        check("late read after close cannot claim saved", closed.closed && !closed.configurationText.contains("已保存") && closeSpy.current?() == false)
        let badSpy = SetupActionSpy(); badSpy.valid = false
        let bad = ReviewedFilterSetupModel(actions: badSpy); bad.activate(); bad.inspect(); bad.save()
        check("invalid host all effects blocked", !bad.identityReady && badSpy.activations == 0 && badSpy.inspections == 0 && badSpy.saves == 0); bad.close()
        let driftSpy = SetupActionSpy(), drift = ReviewedFilterSetupModel(actions: driftSpy)
        drift.activate(); driftSpy.valid = false; driftSpy.receive?(.activation(.completed)); drift.save()
        check("identity fresh after async reply", !drift.activationCompleted && !drift.identityReady && driftSpy.saves == 0); drift.close()
        let known = ReviewedFilterSetupFailure.system(NSError(domain: NEFilterErrorDomain, code: 5, userInfo: [NSLocalizedDescriptionKey: "/private/fixture-secret"]))
        let unknown = ReviewedFilterSetupFailure.system(NSError(domain: "/private/domain-secret", code: 77, userInfo: [NSLocalizedDescriptionKey: "secret"]))
        check("system code retained without raw error", known.message.contains(NEFilterErrorDomain) && known.message.contains("5") && !known.message.contains("fixture-secret") && unknown.message.contains("77") && !unknown.message.contains("domain-secret") && !unknown.message.contains("secret"))

        inspectionReadbackChecks(check)

        // The actual asynchronous preferences method is compiled with only its manager acquisition
        // replaced by an inert boundary. No real NE manager/preferences are contacted.
        let system = ReviewedSystemSetupActions()
        var live = true, updates = 0
        let boundary = SetupPreferencesBoundary.shared(); boundary.reset()
        system.preferences(save: true, current: { live }, receive: { _ in updates += 1 })
        live = false; boundary.completeLoad(nil); await drain()
        check("actual preferences late load never mutates or saves", boundary.loads == 1 && boundary.saves == 0 && boundary.providerConfiguration == nil && updates == 0)
        boundary.reset(); live = true
        system.preferences(save: false, current: { live }, receive: { _ in updates += 1 })
        boundary.completeLoad(nil); await drain()
        check("actual refresh never writes settings", boundary.loads == 1 && boundary.saves == 0 && boundary.providerConfiguration == nil && updates == 1)
        boundary.reset(); updates = 0
        let foreign = NEFilterProviderConfiguration(); foreign.filterDataProviderBundleIdentifier = "example.foreign"; boundary.providerConfiguration = foreign
        system.preferences(save: true, current: { live }, receive: { update in if case .preferences(.refuse, saved: false) = update { updates += 1 } })
        boundary.completeLoad(nil); await drain()
        check("actual conflicting manager untouched", boundary.providerConfiguration === foreign && boundary.saves == 0 && updates == 1)
        boundary.reset(); updates = 0
        system.preferences(save: true, current: { live }, receive: { _ in updates += 1 })
        boundary.completeLoad(nil); await drain()
        check("actual explicit configuration has original exact fields", boundary.saves == 1 && boundary.providerConfiguration?.filterDataProviderBundleIdentifier == FilterBuild.providerIdentifier && boundary.providerConfiguration?.filterSockets == true && boundary.providerConfiguration?.filterPackets == false && boundary.isEnabled && boundary.grade == .firewall && boundary.localizedDescription == Evidence.filterDescription)
        live = false; boundary.completeSave(nil); await drain()
        check("actual save late completion cannot report success", updates == 0)

        // A save callback acknowledges a write. The next read determines whether
        // these are still the selected preferences. Each case gets one write.
        for scenario in ["matching", "missing", "replaced", "disabled", "read-error", "retired"] {
            boundary.reset(); live = true
            var replies: [ReviewedFilterSetupUpdate] = []
            system.preferences(save: true, current: { live }, receive: { replies.append($0) })
            boundary.completeLoad(nil); await drain()
            boundary.completeSave(nil); await drain()
            check("save awaits a fresh read (\(scenario))", boundary.loads == 2 && boundary.saves == 1 && replies.isEmpty)
            switch scenario {
            case "missing": boundary.providerConfiguration = nil; boundary.isEnabled = false
            case "replaced": boundary.providerConfiguration = foreign
            case "disabled": boundary.isEnabled = false
            case "retired": live = false
            default: break
            }
            let readError = scenario == "read-error" ? NSError(domain: NEFilterErrorDomain, code: 5) : nil
            boundary.completeLoad(readError); await drain()
            check("readback never resaves (\(scenario))", boundary.saves == 1 && boundary.loads == 2)
            if scenario == "retired" {
                check("late readback cannot change closed UI", replies.isEmpty)
            } else {
                guard replies.count == 1, let reply = replies.first else { check("one terminal readback", false); return }
                switch (scenario, reply) {
                case ("matching", .preferences(.alreadyConfigured, saved: true)),
                     ("read-error", .failed(.systemFailure(_, 5))),
                     ("replaced", .failed), ("disabled", .failed), ("missing", .failed): break
                default: check("unexpected configuration receipt (\(scenario))", false)
                }
            }
        }
        print("\(passed) explicit setup checks passed; OS activation/preferences NOT_RUN; nonvisible AppKit controls only")
    }
    /// Current production model, with explicit controlled callback delivery. No OS requests.
    private static func inspectionReadbackChecks(_ check: (String, Bool) -> Void) {
        let spy = SetupActionSpy(), model = ReviewedFilterSetupModel(actions: spy)
        model.inspect(); let token = model.operationID
        spy.receive?(.inspectedActivation(.active))
        check("active readback is nonterminal and never writes", model.operation == .inspection && model.operationID == token && !model.canSave && spy.activations == 0 && spy.saves == 0)
        spy.receive?(.preferences(.create, saved: false))
        check("reopened active extension permits only explicit save", model.activationCompleted && model.canSave && !model.canActivate && spy.activations == 0 && spy.saves == 0)
        model.inspect()
        check("new inspect synchronously withdraws completed cache", !model.activationCompleted && !model.canSave)
        spy.receive?(.inspectedActivation(.absent)); spy.receive?(.preferences(.create, saved: false))
        check("absent readback withdraws previous active observation", !model.activationCompleted && !model.canSave && model.canActivate && spy.saves == 0)
        model.close()

        for state in [ReviewedFilterHostEvidence.InstalledState.approvalPending, .conflicting] {
            let spy = SetupActionSpy(), model = ReviewedFilterSetupModel(actions: spy)
            model.inspect(); spy.receive?(.inspectedActivation(state)); spy.receive?(.preferences(.create, saved: false))
            model.activate(); model.save()
            check("installed \(state) blocks activation and saving", !model.activationCompleted && !model.canActivate && !model.canSave && spy.activations == 0 && spy.saves == 0)
            model.inspect(); spy.receive?(.inspectedActivation(.active)); spy.receive?(.preferences(.alreadyConfigured, saved: false))
            check("fresh active readback can resolve \(state) without a write", model.activationCompleted && model.canSave && spy.activations == 0 && spy.saves == 0 && !model.configurationText.contains("已保存"))
            model.close()
        }
        for outcome in [ReviewedFilterHostEvidence.ActivationState.unknown, .pendingReboot] {
            let spy = SetupActionSpy(), model = ReviewedFilterSetupModel(actions: spy)
            model.activate(); spy.receive?(.activation(outcome))
            model.inspect(); spy.receive?(.inspectedActivation(.absent)); spy.receive?(.preferences(.create, saved: false))
            model.activate(); model.save()
            check("absent readback preserves same-window \(outcome)", !model.activationCompleted && !model.canActivate && !model.canSave && spy.activations == 1 && spy.saves == 0 && model.activationText.contains(outcome == .pendingReboot ? "重新启动" : "确认"))
            model.inspect(); spy.receive?(.inspectedActivation(.active)); spy.receive?(.preferences(.create, saved: false))
            check("active readback resolves same-window \(outcome)", model.activationCompleted && model.canSave && spy.activations == 1 && spy.saves == 0)
            model.close()
        }
        let lateSpy = SetupActionSpy(), late = ReviewedFilterSetupModel(actions: lateSpy)
        late.inspect(); let oldReply = lateSpy.receive!, oldCurrent = lateSpy.current!
        late.expire(late.operationID!); late.inspect()
        oldReply(.inspectedActivation(.active)); oldReply(.preferences(.alreadyConfigured, saved: false))
        check("old inspection cannot finish or authorize new token", !oldCurrent() && late.operation == .inspection && !late.activationCompleted && !late.canSave)
        lateSpy.receive?(.inspectedActivation(.absent)); lateSpy.receive?(.preferences(.create, saved: false))
        check("current absent readback remains authoritative over late active", !late.activationCompleted && !late.canSave && late.canActivate)
        late.inspect(); let closingReply = lateSpy.receive!; late.close()
        closingReply(.inspectedActivation(.active)); closingReply(.preferences(.alreadyConfigured, saved: false))
        check("closed setup ignores installed state and preference callbacks", late.closed && !late.activationCompleted && !late.canSave && lateSpy.saves == 0)

        for state in [ReviewedFilterHostEvidence.InstalledState.active, .absent, .approvalPending, .conflicting] {
            let spy = SetupActionSpy(), model = ReviewedFilterSetupModel(actions: spy)
            model.activate(); spy.receive?(.activation(.completed)); model.save()
            check("explicit save first rechecks extension (\(state))", model.operation == .configuration && spy.saves == 0 && spy.inspections == 1 && !model.activationCompleted)
            spy.receive?(.inspectedActivation(state))
            if state == .active {
                check("save requires fresh active extension before write", spy.saves == 1 && model.operation == .configuration)
                spy.receive?(.preferences(.alreadyConfigured, saved: true))
                check("fresh active explicit save completes", model.operation == nil && model.configurationText.contains("本次保存"))
            } else {
                check("nonactive fresh state prevents requested save (\(state))", spy.saves == 0 && !model.canSave && model.operation == nil)
            }
            model.close()
        }
        for timeout in [false, true] {
            let spy = SetupActionSpy(), model = ReviewedFilterSetupModel(actions: spy)
            model.inspect(); spy.receive?(.inspectedActivation(.active))
            let latePreference = spy.receive!
            if timeout { model.expire(model.operationID!) }
            else { spy.receive?(.failed(.systemOperationFailed)) }
            let saveWasBlocked = !model.canSave, inspectionsBeforeSave = spy.inspections
            model.save(); latePreference(.preferences(.alreadyConfigured, saved: true))
            check("active then preference failure remains blocked (timeout=\(timeout))", saveWasBlocked && !model.canSave && spy.inspections == inspectionsBeforeSave && spy.saves == 0 && !model.configurationText.contains("本次保存"))
            model.inspect(); spy.receive?(.inspectedActivation(.active)); spy.receive?(.preferences(.create, saved: false))
            check("fresh successful inspection clears preference uncertainty (timeout=\(timeout))", model.canSave && spy.saves == 0)
            model.close()
        }
        let errorSpy = SetupActionSpy(), failed = ReviewedFilterSetupModel(actions: errorSpy)
        failed.activate(); errorSpy.receive?(.activation(.completed)); failed.inspect()
        errorSpy.receive?(.failed(.systemOperationFailed)); failed.save()
        check("failed fresh inspection cannot reuse earlier completion", !failed.activationCompleted && !failed.canSave && errorSpy.saves == 0)
        failed.close()
        let driftSpy = SetupActionSpy(), drift = ReviewedFilterSetupModel(actions: driftSpy)
        drift.inspect(); driftSpy.valid = false; driftSpy.receive?(.inspectedActivation(.active)); driftSpy.receive?(.preferences(.create, saved: false))
        check("activation readback rechecks current host identity", !drift.identityReady && !drift.activationCompleted && !drift.canSave && driftSpy.saves == 0)
        drift.close()
    }
    private static func drain() async { for _ in 0..<20 { await Task.yield() }; try? await Task.sleep(for: .milliseconds(15)) }
}
#endif
