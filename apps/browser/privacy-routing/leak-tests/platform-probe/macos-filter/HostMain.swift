import Foundation
import NetworkExtension
import SystemExtensions
import CryptoKit
import Darwin
import AppKit
import CoreFoundation

private func privateData(_ path: String, limit: Int) throws -> Data {
    guard path.hasPrefix("/") else { throw FilterFailure.rejected("Absolute owned review path required") }
    let fd = Darwin.open(path, O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC)
    guard fd >= 0 else { throw FilterFailure.rejected("Review open failed: \(errno)") }
    defer { Darwin.close(fd) }
    var before = stat(), after = stat(), atPath = stat()
    guard fstat(fd, &before) == 0, before.st_mode & S_IFMT == S_IFREG, before.st_uid == getuid(),
          before.st_mode & 0o022 == 0, before.st_size > 0, before.st_size <= limit
    else { throw FilterFailure.rejected("Review must be a bounded current-user owned regular non-writable file") }
    let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: false)
    var bytes = Data()
    let size = Int(before.st_size)
    while bytes.count < size {
        let count = min(size - bytes.count, 16_384)
        guard let chunk = try handle.read(upToCount: count), !chunk.isEmpty, chunk.count <= count
        else { throw FilterFailure.rejected("Review ended before its observed size") }
        bytes.append(chunk)
    }
    let extra = try handle.read(upToCount: 1)
    guard extra?.isEmpty != false, fstat(fd, &after) == 0, lstat(path, &atPath) == 0,
          sameReviewFile(before, after), sameReviewFile(before, atPath)
    else { throw FilterFailure.rejected("Review changed during read") }
    return bytes
}

private func sameReviewFile(_ before: stat, _ after: stat) -> Bool {
    before.st_dev == after.st_dev && before.st_ino == after.st_ino &&
        before.st_mode == after.st_mode && before.st_uid == after.st_uid &&
        before.st_size == after.st_size &&
        before.st_mtimespec.tv_sec == after.st_mtimespec.tv_sec &&
        before.st_mtimespec.tv_nsec == after.st_mtimespec.tv_nsec &&
        before.st_ctimespec.tv_sec == after.st_ctimespec.tv_sec &&
        before.st_ctimespec.tv_nsec == after.st_ctimespec.tv_nsec
}
private func digest(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }
private func emit(_ dictionary: [String: Any]) { if let data = try? JSONSerialization.data(withJSONObject: dictionary, options: [.sortedKeys]), let text = String(data: data, encoding: .utf8) { print(text); fflush(stdout) } }
private func spin(until predicate: () -> Bool, seconds: TimeInterval = 30) throws { let until = Date().addingTimeInterval(seconds); while !predicate() && Date() < until { RunLoop.current.run(until: Date().addingTimeInterval(0.05)) }; guard predicate() else { throw FilterFailure.rejected("Bounded system operation timed out") } }

enum ReviewedFilterHostEvidence {
    static func requestsSetupWindow(_ args: [String]) -> Bool {
        args.isEmpty || args == ["--show-filter-setup"] ||
            (args.count == 1 && args[0].range(of: "^-psn_[0-9]+_[0-9]+$", options: .regularExpression) != nil)
    }
    static func supportsSetupVersion(_ value: Any?) -> Bool {
        guard let value = value as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID(),
              ["c", "s", "i", "l", "q", "C", "S", "I", "L", "Q"].contains(String(cString: value.objCType)) else { return false }
        return value.int64Value == 1
    }
    static func setupRequirement(_ base: String) -> String {
        base + " and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"
    }
    enum PreferenceAction: String, Sendable { case create, alreadyConfigured, refuse }
    enum InstalledState: Sendable { case active, absent, approvalPending, conflicting }
    enum ActivationState: String, Sendable {
        case completed
        case pendingReboot = "pending-reboot"
        case unknown

        init(_ result: OSSystemExtensionRequest.Result) {
            switch result {
            case .completed: self = .completed
            case .willCompleteAfterReboot: self = .pendingReboot
            @unknown default: self = .unknown
            }
        }

        func receipt(result: OSSystemExtensionRequest.Result) -> [String: Any] {
            [
                "activationResult": result.rawValue,
                "activationState": rawValue,
                "acceptedByOS": self != .unknown,
                "activationCompleted": self == .completed,
                "requiresReboot": self == .pendingReboot,
                "networkAcceptance": "NOT_RUN",
                "productionRouteAdmission": false,
            ]
        }
    }

    static let filterDescription = "YNX dedicated Browser route fence"

    static func preferenceAction(
        _ configuration: NEFilterProviderConfiguration?,
        enabled: Bool,
        grade: NEFilterManager.Grade,
        description: String?,
        disablesEncryptedDNS: Bool,
        providerIdentifier: String
    ) -> PreferenceAction {
        guard !disablesEncryptedDNS else { return .refuse }
        guard let configuration else { return enabled ? .refuse : .create }
        guard configuration.filterDataProviderBundleIdentifier == providerIdentifier,
              configuration.filterSockets, !configuration.filterPackets,
              configuration.filterPacketProviderBundleIdentifier == nil,
              configuration.vendorConfiguration?.isEmpty != false,
              configuration.serverAddress == nil,
              configuration.username == nil,
              configuration.organization == nil,
              configuration.passwordReference == nil,
              configuration.identityReference == nil,
              enabled, grade == .firewall, description == filterDescription
        else { return .refuse }
        return .alreadyConfigured
    }
}

private final class Activation: NSObject, OSSystemExtensionRequestDelegate {
    var done = false, error: Error?
    var onUpdate: ((ReviewedFilterSetupUpdate) -> Void)?
    func request(_ request: OSSystemExtensionRequest, didFailWithError error: Error) { self.error = error; done = true; onUpdate?(.failed(.system(error))) }
    func request(_ request: OSSystemExtensionRequest, didFinishWithResult result: OSSystemExtensionRequest.Result) {
        let state = ReviewedFilterHostEvidence.ActivationState(result)
        emit(state.receipt(result: result))
        if state == .unknown {
            error = FilterFailure.rejected("Unrecognized activation result")
        }
        done = true; onUpdate?(.activation(state))
    }
    func requestNeedsUserApproval(_ request: OSSystemExtensionRequest) { emit(["systemUserApprovalRequired": true, "provider": FilterBuild.providerIdentifier]); onUpdate?(.approvalRequired) }
    func request(_ request: OSSystemExtensionRequest, actionForReplacingExtension existing: OSSystemExtensionProperties, withExtension ext: OSSystemExtensionProperties) -> OSSystemExtensionRequest.ReplacementAction { .cancel } // Never silently replace an installed owner version.
}

private final class InstalledExtensionQuery: NSObject, OSSystemExtensionRequestDelegate {
    var reply: ((Result<ReviewedFilterHostEvidence.InstalledState, ReviewedFilterSetupFailure>) -> Void)?

    private func finish(_ result: Result<ReviewedFilterHostEvidence.InstalledState, ReviewedFilterSetupFailure>) {
        let callback = reply
        reply = nil
        callback?(result)
    }
    func request(_ request: OSSystemExtensionRequest, foundProperties properties: [OSSystemExtensionProperties]) {
        guard !properties.isEmpty else { finish(.success(.absent)); return }
        guard properties.count == 1, let item = properties.first,
              item.bundleIdentifier == FilterBuild.providerIdentifier, !item.isUninstalling,
              Self.matchesEmbeddedProvider(item) else { finish(.success(.conflicting)); return }
        if item.isAwaitingUserApproval { finish(.success(.approvalPending)) }
        else { finish(.success(item.isEnabled ? .active : .conflicting)) }
    }
    private static func matchesEmbeddedProvider(_ item: OSSystemExtensionProperties) -> Bool {
        let identifier = FilterBuild.providerIdentifier
        let embedded = Bundle.main.bundleURL.appendingPathComponent("Contents/Library/SystemExtensions/\(identifier).systemextension")
        guard item.url.isFileURL, let shipped = Bundle(url: embedded), let installed = Bundle(url: item.url),
              shipped.bundleIdentifier == identifier, installed.bundleIdentifier == identifier,
              shipped.object(forInfoDictionaryKey: "CFBundleVersion") as? String == item.bundleVersion,
              shipped.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String == item.bundleShortVersion,
              let shippedExe = shipped.executableURL, let installedExe = installed.executableURL else { return false }
        let rule = ReviewedFilterHostEvidence.setupRequirement(FilterBuild.requirement(identifier: identifier))
        do {
            try NormalCaptureArtifactReader.seal(embedded, requirement: rule)
            try NormalCaptureArtifactReader.seal(item.url, requirement: rule)
            return try NormalCaptureArtifactReader.codeHash(embedded) == NormalCaptureArtifactReader.codeHash(item.url) &&
                NormalCaptureArtifactReader.digest(shippedExe) == NormalCaptureArtifactReader.digest(installedExe)
        } catch { return false }
    }
    func request(_ request: OSSystemExtensionRequest, didFailWithError error: Error) { finish(.failure(.system(error))) }
    func request(_ request: OSSystemExtensionRequest, didFinishWithResult result: OSSystemExtensionRequest.Result) {
        // Only foundProperties identifies which binary is installed. A generic completion
        // without a property list expires at the caller's deadline.
    }
    func requestNeedsUserApproval(_ request: OSSystemExtensionRequest) { finish(.failure(.systemOperationFailed)) }
    func request(_ request: OSSystemExtensionRequest, actionForReplacingExtension existing: OSSystemExtensionProperties,
                 withExtension ext: OSSystemExtensionProperties) -> OSSystemExtensionRequest.ReplacementAction { .cancel }
}

// Setup status is presentation only. It never creates a Browser qualification or a control lease.
enum ReviewedFilterSetupFailure: Error, Sendable {
    case signingNotConfigured, invalidHost, systemOperationFailed, conflictingConfiguration, savedConfigurationUnconfirmed
    case systemFailure(domain: String?, code: Int)
    static func system(_ error: Error) -> Self {
        let error = error as NSError
        let known = [OSSystemExtensionErrorDomain, NEFilterErrorDomain, NSCocoaErrorDomain, NSPOSIXErrorDomain, NSOSStatusErrorDomain]
        return .systemFailure(domain: known.contains(error.domain) ? error.domain : nil, code: error.code)
    }
    var message: String {
        switch self {
        case .signingNotConfigured: return "尚未配置经核准的团队签名；未申请激活或保存设置。"
        case .invalidHost: return "当前应用身份或 LaunchServices 宿主不匹配；未申请系统操作。"
        case .systemOperationFailed: return "系统操作失败或返回未确认；请检查系统授权后重新检查状态。"
        case .systemFailure(let domain, let code): return "系统操作失败：\(domain.map { $0 + " " } ?? "")错误码 \(code)；保护未经验证。"
        case .conflictingConfiguration: return "已有过滤设置属于其他配置或所有者；不会覆盖。"
        case .savedConfigurationUnconfirmed: return "保存后读取的过滤设置与本次请求不符。请检查系统设置。"
        }
    }
}
enum ReviewedFilterSetupUpdate: Sendable {
    case approvalRequired
    case activation(ReviewedFilterHostEvidence.ActivationState)
    case inspectedActivation(ReviewedFilterHostEvidence.InstalledState)
    case preferences(ReviewedFilterHostEvidence.PreferenceAction, saved: Bool)
    case failed(ReviewedFilterSetupFailure)
}
@MainActor protocol ReviewedFilterSetupActions: AnyObject {
    func validate() throws
    func inspectActivation(current: @escaping @MainActor () -> Bool, receive: @escaping @MainActor (ReviewedFilterSetupUpdate) -> Void)
    func activate(current: @escaping @MainActor () -> Bool, receive: @escaping @MainActor (ReviewedFilterSetupUpdate) -> Void)
    func preferences(save: Bool, current: @escaping @MainActor () -> Bool, receive: @escaping @MainActor (ReviewedFilterSetupUpdate) -> Void)
}
@MainActor final class ReviewedFilterSetupModel {
    enum Operation { case activation, inspection, configuration }
    let actions: any ReviewedFilterSetupActions
    private(set) var identityReady = false
    private(set) var closed = false
    private(set) var operation: Operation?
    private(set) var operationID: UUID?
    private var deadline: ContinuousClock.Instant?
    private var timer: Task<Void, Never>?
    private(set) var activationCompleted = false
    private var rebootRequired = false
    private var activationUnknown = false
    private var installedStateUncertain = false
    private var waitingForProperties = false
    private var configurationUnknown = false
    private var conflictingConfiguration = false
    private(set) var activationText = "本次尚未请求系统扩展激活。"
    private(set) var configurationText = "尚未检查过滤设置。"
    private(set) var message = "先检查状态；只有点击激活或保存按钮才会申请系统变更。"
    var onChange: (() -> Void)?
    init(actions: any ReviewedFilterSetupActions) { self.actions = actions; _ = validateFresh() }
    var canInspect: Bool { identityReady && !closed && operation == nil }
    var canActivate: Bool { canInspect && !activationCompleted && !rebootRequired && !activationUnknown && !installedStateUncertain }
    var canSave: Bool { canInspect && activationCompleted && !configurationUnknown && !conflictingConfiguration }
    @discardableResult private func validateFresh() -> Bool {
        do { try actions.validate(); identityReady = true; return true }
        catch { identityReady = false; message = ((error as? ReviewedFilterSetupFailure) ?? .invalidHost).message; return false }
    }
    func inspect() { begin(.inspection) }
    func activate() { begin(.activation) }
    func save() { begin(.configuration) }
    private func begin(_ next: Operation) {
        guard !closed, operation == nil else { return }
        guard validateFresh() else { onChange?(); return }
        if next == .activation && !canActivate { return }
        if next == .configuration && (!activationCompleted || configurationUnknown || conflictingConfiguration) {
            message = "请先检查已启用的系统扩展和过滤设置。"; onChange?(); return
        }
        let token = UUID(); operationID = token; operation = next
        waitingForProperties = next != .activation
        if waitingForProperties {
            activationCompleted = false
            installedStateUncertain = true
            configurationUnknown = true
            activationText = "正在向系统读取已安装的过滤扩展。"
        }
        let seconds = next == .activation ? 120 : 30
        deadline = .now.advanced(by: .seconds(seconds))
        message = next == .activation ? "正在申请系统扩展激活。" : next == .configuration ? "正在检查并保存过滤设置。" : "正在只读检查过滤设置。"
        timer = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(seconds)) } catch { return }
            self?.expire(token)
        }
        onChange?()
        let current: @MainActor () -> Bool = { [weak self] in self?.isCurrent(token) == true }
        let receive: @MainActor (ReviewedFilterSetupUpdate) -> Void = { [weak self] update in self?.receive(update, token: token) }
        if next == .activation { actions.activate(current: current, receive: receive) }
        else { actions.inspectActivation(current: current, receive: receive) }
    }
    func isCurrent(_ token: UUID) -> Bool {
        guard !closed, operationID == token, let deadline else { return false }
        guard ContinuousClock.now < deadline else { expire(token); return false }
        return true
    }
    func expire(_ token: UUID) {
        guard !closed, operationID == token else { return }
        if operation == .activation { activationUnknown = true; activationCompleted = false; activationText = "激活结果未确认；系统请求可能仍在等待授权。" }
        else if operation == .configuration { configurationUnknown = true; configurationText = "保存结果未确认；请先重新检查设置，不会自动重试。" }
        message = "系统操作等待超时；保护仍未经验证。"; finish(); onChange?()
    }
    private func receive(_ update: ReviewedFilterSetupUpdate, token: UUID) {
        guard isCurrent(token) else { return }
        // Identity is rechecked after every asynchronous system reply, not cached as authority.
        guard validateFresh() else { finish(); onChange?(); return }
        switch update {
        case .approvalRequired:
            guard operation == .activation else { return }
            activationText = "等待用户在系统设置中批准系统扩展。"; message = "尚未完成激活；不会自动保存过滤设置。"; onChange?(); return
        case .activation(let state):
            guard operation == .activation else { return }
            activationCompleted = state == .completed; rebootRequired = state == .pendingReboot
            activationUnknown = state == .unknown
            activationText = state == .completed ? "系统已报告激活完成；过滤设置和保护仍需检查。" : state == .pendingReboot ? "系统要求重新启动后才完成激活。" : "系统激活状态未知。"
            message = state == .completed ? "可显式保存过滤设置；不会自动开始浏览。" : "尚不能保存过滤设置或声称保护生效。"
        case .inspectedActivation(let state):
            guard waitingForProperties, let operation, operation != .activation else { return }
            waitingForProperties = false
            installedStateUncertain = state == .approvalPending || state == .conflicting
            activationCompleted = state == .active
            switch state {
            case .active:
                activationUnknown = false; rebootRequired = false
                activationText = "系统已启用与本安装包签名和内容匹配的过滤扩展。"
            case .absent:
                activationText = rebootRequired ? "系统要求重新启动后再检查激活。" :
                    activationUnknown ? "上次激活结果仍待确认。" : "系统未报告已安装的过滤扩展。"
            case .approvalPending: activationText = "系统扩展正在等待用户批准。"
            case .conflicting: activationText = "系统扩展未启用、正在变更，或与本安装包不匹配。"
            }
            if operation == .configuration && !activationCompleted {
                message = "扩展状态已变化，未保存过滤设置。请重新检查。"
                finish(); onChange?(); return
            }
            onChange?()
            guard isCurrent(token) else { return }
            actions.preferences(save: operation == .configuration, current: { [weak self] in self?.isCurrent(token) == true },
                                receive: { [weak self] in self?.receive($0, token: token) })
            return
        case .preferences(let action, let saved):
            guard operation != .activation, !waitingForProperties else { return }
            conflictingConfiguration = action == .refuse; configurationUnknown = false
            if action == .refuse { configurationText = "已有过滤配置不匹配；未更改。"; message = ReviewedFilterSetupFailure.conflictingConfiguration.message }
            else if saved { configurationText = "已从系统读回本次保存的过滤设置，保护未经验证。"; message = "可能仍需系统用户授权；保存不等于过滤已运行。" }
            else if action == .alreadyConfigured { configurationText = "已存在匹配且启用的过滤设置；未重新保存。"; message = "设置状态不证明扩展运行或整窗保护通过。" }
            else { configurationText = "尚无过滤设置；未保存。"; message = activationCompleted ? "已确认扩展，可点击保存过滤设置。" : "请先完成系统扩展激活。" }
        case .failed(let failure):
            message = failure.message
            if operation == .activation { activationCompleted = false; activationText = "系统扩展激活失败或未确认。" }
            if operation == .configuration { configurationUnknown = true; configurationText = "过滤设置保存失败或未确认；请先检查。" }
        }
        finish(); onChange?()
    }
    private func finish() { timer?.cancel(); timer = nil; operation = nil; operationID = nil; deadline = nil }
    func close() { guard !closed else { return }; closed = true; finish(); onChange?() }
}
@MainActor final class ReviewedFilterSetupWindow: NSWindowController, NSWindowDelegate {
    let model: ReviewedFilterSetupModel
    let inspectButton = NSButton(title: "检查设置", target: nil, action: nil)
    let activateButton = NSButton(title: "申请激活系统扩展", target: nil, action: nil)
    let saveButton = NSButton(title: "保存过滤设置", target: nil, action: nil)
    let activationLabel = NSTextField(wrappingLabelWithString: "")
    let configurationLabel = NSTextField(wrappingLabelWithString: "")
    let messageLabel = NSTextField(wrappingLabelWithString: "")
    var onClose: (() -> Void)?
    init(model: ReviewedFilterSetupModel) {
        self.model = model
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 640, height: 300), styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
        window.title = "YNX 路由过滤设置"; window.isReleasedWhenClosed = false
        super.init(window: window); window.delegate = self
        inspectButton.target = self; inspectButton.action = #selector(inspect)
        activateButton.target = self; activateButton.action = #selector(activate)
        saveButton.target = self; saveButton.action = #selector(save)
        let buttons = NSStackView(views: [inspectButton, activateButton, saveButton]); buttons.orientation = .horizontal; buttons.spacing = 10
        let note = NSTextField(wrappingLabelWithString: "请将同版 Browser 与 Filter Host 一起放入 Applications 文件夹后操作；本窗口不代为安装。这些状态不是保护验收或 Tor/Nym 使用资格。关闭窗口不会撤回已提交的系统请求；不会自动重试或打开网页。")
        let stack = NSStackView(views: [activationLabel, configurationLabel, messageLabel, buttons, note]); stack.orientation = .vertical; stack.alignment = .leading; stack.spacing = 16; stack.translatesAutoresizingMaskIntoConstraints = false
        window.contentView!.addSubview(stack)
        NSLayoutConstraint.activate([stack.leadingAnchor.constraint(equalTo: window.contentView!.leadingAnchor, constant: 20), stack.trailingAnchor.constraint(equalTo: window.contentView!.trailingAnchor, constant: -20), stack.topAnchor.constraint(equalTo: window.contentView!.topAnchor, constant: 20), stack.bottomAnchor.constraint(lessThanOrEqualTo: window.contentView!.bottomAnchor, constant: -20)])
        model.onChange = { [weak self] in self?.render() }; render()
    }
    required init?(coder: NSCoder) { fatalError("No archive restoration") }
    @objc private func inspect() { model.inspect() }
    @objc private func activate() { model.activate() }
    @objc private func save() { model.save() }
    private func render() {
        activationLabel.stringValue = model.activationText; configurationLabel.stringValue = model.configurationText; messageLabel.stringValue = model.message
        inspectButton.isEnabled = model.canInspect; activateButton.isEnabled = model.canActivate; saveButton.isEnabled = model.canSave
    }
    func windowWillClose(_ notification: Notification) { model.close(); onClose?() }
}
@MainActor private final class ReviewedSystemSetupActions: ReviewedFilterSetupActions {
    private var activation: Activation?
    private var installedQuery: InstalledExtensionQuery?
    private var preferencesManager: NEFilterManager?
    private let requireDeveloperID: Bool
    init(requireDeveloperID: Bool = false) { self.requireDeveloperID = requireDeveloperID }
    func validate() throws { try HostMain.requireRegisteredHost(developerID: requireDeveloperID) }
    func inspectActivation(current: @escaping @MainActor () -> Bool, receive: @escaping @MainActor (ReviewedFilterSetupUpdate) -> Void) {
        guard current() else { return }
        do { try validate() } catch { receive(.failed((error as? ReviewedFilterSetupFailure) ?? .invalidHost)); return }
        let query = InstalledExtensionQuery()
        query.reply = { [weak self, weak query] result in Task { @MainActor in
            guard let self, let query, self.installedQuery === query else { return }
            self.installedQuery = nil
            guard current() else { return }
            switch result {
            case .success(let state): receive(.inspectedActivation(state))
            case .failure(let failure): receive(.failed(failure))
            }
        } }
        installedQuery = query
        let request = OSSystemExtensionRequest.propertiesRequest(forExtensionWithIdentifier: FilterBuild.providerIdentifier, queue: .main)
        request.delegate = query
        OSSystemExtensionManager.shared.submitRequest(request)
    }
    func activate(current: @escaping @MainActor () -> Bool, receive: @escaping @MainActor (ReviewedFilterSetupUpdate) -> Void) {
        guard current() else { return }
        do { try validate() } catch { receive(.failed((error as? ReviewedFilterSetupFailure) ?? .invalidHost)); return }
        let delegate = Activation()
        delegate.onUpdate = { [weak self] update in Task { @MainActor in
            guard let self, current() else { return }
            if case .approvalRequired = update {} else { self.activation = nil }
            receive(update)
        } }
        activation = delegate
        let request = OSSystemExtensionRequest.activationRequest(forExtensionWithIdentifier: FilterBuild.providerIdentifier, queue: .main)
        request.delegate = delegate
        guard current() else { activation = nil; return }
        OSSystemExtensionManager.shared.submitRequest(request)
    }
    func preferences(save: Bool, current: @escaping @MainActor () -> Bool, receive: @escaping @MainActor (ReviewedFilterSetupUpdate) -> Void) {
        guard current() else { return }
        do { try validate() } catch { receive(.failed((error as? ReviewedFilterSetupFailure) ?? .invalidHost)); return }
        let manager = NEFilterManager.shared()
        preferencesManager = manager
        manager.loadFromPreferences { [weak self] error in Task { @MainActor in
            guard let self, current(), let manager = self.preferencesManager else { return }
            if let error { receive(.failed(.system(error))); return }
            do { try self.validate() } catch { receive(.failed((error as? ReviewedFilterSetupFailure) ?? .invalidHost)); return }
            var disablesEncryptedDNS = false
            if #available(macOS 15.0, *) { disablesEncryptedDNS = manager.disableEncryptedDNSSettings }
            let action = ReviewedFilterHostEvidence.preferenceAction(manager.providerConfiguration, enabled: manager.isEnabled, grade: manager.grade, description: manager.localizedDescription, disablesEncryptedDNS: disablesEncryptedDNS, providerIdentifier: FilterBuild.providerIdentifier)
            guard save, action == .create else { receive(.preferences(action, saved: false)); return }
            guard current() else { return }
            let configuration = NEFilterProviderConfiguration(); configuration.filterSockets = true; configuration.filterPackets = false; configuration.filterDataProviderBundleIdentifier = FilterBuild.providerIdentifier
            manager.providerConfiguration = configuration; manager.localizedDescription = ReviewedFilterHostEvidence.filterDescription; manager.grade = .firewall; manager.isEnabled = true
            guard current() else { return }
            manager.saveToPreferences { [weak self] error in Task { @MainActor in
                guard let self, current() else { return }
                do { try self.validate() } catch { receive(.failed((error as? ReviewedFilterSetupFailure) ?? .invalidHost)); return }
                if let error { receive(.failed(.system(error))); return }
                // NEFilterManager still contains our proposed values. Load the
                // persisted preferences through the inspection path before reporting success.
                self.preferences(save: false, current: current) { observation in
                    switch observation {
                    case .preferences(.alreadyConfigured, saved: false):
                        receive(.preferences(.alreadyConfigured, saved: true))
                    case .failed:
                        receive(observation)
                    default:
                        receive(.failed(.savedConfigurationUnconfirmed))
                    }
                }
            } }
        } }
    }
}

private final class ReviewedController {
    let connection: NSXPCConnection
    let proxy: ScopedFilterControl
    var lost = false
    init() throws {
        guard FilterBuild.configured else { throw FilterFailure.rejected("No reviewed Developer ID team configured") }
        connection = NSXPCConnection(machServiceName: FilterBuild.service, options: .privileged)
        connection.setCodeSigningRequirement(FilterBuild.requirement(identifier: FilterBuild.providerIdentifier))
        connection.remoteObjectInterface = NSXPCInterface(with: ScopedFilterControl.self)
        guard let proxy = connection.remoteObjectProxyWithErrorHandler({ error in emit(["controlError": String(describing: error), "routeMustRemainBlocked": true]) }) as? ScopedFilterControl else { throw FilterFailure.rejected("Public NSXPC interface unavailable") }
        self.proxy = proxy
        connection.invalidationHandler = { [weak self] in self?.lost = true }; connection.interruptionHandler = { [weak self] in self?.lost = true }; connection.resume()
    }
    func invoke(_ action: (@escaping (Data?, String?) -> Void) -> Void) throws -> Data {
        var done = false, result: Data?, failure: String?
        action { data, error in result = data; failure = error; done = true }
        try spin(until: { done || self.lost }, seconds: 10)
        guard !lost, failure == nil, let result else { throw FilterFailure.rejected(failure ?? "Authenticated provider connection lost") }; return result
    }
    deinit { connection.invalidate() }
}

@main @MainActor enum HostMain {
    static func main() {
        do { try run(Array(CommandLine.arguments.dropFirst())) }
        catch { emit(["error": String(describing: error), "productionRouteAdmission": false, "systemIsolationAcceptance": "NOT_RUN"]); exit(78) }
    }
    static func requireRegisteredHost(developerID: Bool = false) throws {
        guard FilterBuild.configured else { throw ReviewedFilterSetupFailure.signingNotConfigured }
        let base = FilterBuild.requirement(identifier: FilterBuild.hostIdentifier)
        do { _ = try PublicIdentity.pinSelf(requirement: developerID ? ReviewedFilterHostEvidence.setupRequirement(base) : base) }
        catch { throw ReviewedFilterSetupFailure.invalidHost }
        guard Bundle.main.bundleIdentifier == FilterBuild.hostIdentifier,
              let registeredBundle = NSRunningApplication.current.bundleURL,
              registeredBundle.resolvingSymlinksInPath() == Bundle.main.bundleURL.resolvingSymlinksInPath() else { throw ReviewedFilterSetupFailure.invalidHost }
    }
    private static func showSetup() throws {
        guard Bundle.main.bundleIdentifier == FilterBuild.hostIdentifier,
              ReviewedFilterHostEvidence.supportsSetupVersion(Bundle.main.object(forInfoDictionaryKey: "YNXRouteFilterSetupVersion")) else { throw FilterFailure.rejected("This host does not advertise the normal setup interface") }
        let application = NSApplication.shared; application.setActivationPolicy(.regular); application.finishLaunching()
        let controller = ReviewedFilterSetupWindow(model: ReviewedFilterSetupModel(actions: ReviewedSystemSetupActions(requireDeveloperID: true)))
        controller.onClose = { application.stop(nil) }
        let menu = NSMenu(), item = NSMenuItem(), appMenu = NSMenu()
        appMenu.addItem(withTitle: "退出路由过滤设置", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        item.submenu = appMenu; menu.addItem(item); application.mainMenu = menu
        controller.showWindow(nil); controller.window?.center(); application.activate(ignoringOtherApps: true)
        application.run(); controller.model.close()
    }
    static func run(_ args: [String]) throws {
        if ReviewedFilterHostEvidence.requestsSetupWindow(args) { try showSetup(); return }
        if args == ["--self-identity"] {
            let identifier = Bundle.main.bundleIdentifier ?? "YNXFilterHost"
            let pin = try PublicIdentity.pinSelf(requirement: "identifier \"\(identifier)\"")
            print(String(data: try JSONEncoder().encode(pin), encoding: .utf8)!); return
        }
        guard let command = args.first else { emit(["commands": ["--self-identity", "--review-manifest PATH SHA256", "--activate-reviewed-provider PROVIDER_ID", "--configure-reviewed-filter PROVIDER_ID", "--serve-reviewed MANIFEST SHA256 STATE_FILE"], "automaticallyActivates": false]); return }
        if command == "--review-manifest", args.count == 3 {
            let bytes = try privateData(args[1], limit: 131072); guard digest(bytes) == args[2] else { throw FilterFailure.rejected("Review SHA256 mismatch") }
            let review = try JSONDecoder().decode(ReviewedFilterRun.self, from: bytes); try review.validate(); try review.verifyLive()
            emit(["runID": review.runID, "epoch": review.epoch, "livePinsVerified": true, "activated": false, "productionRouteAdmission": false]); return
        }
        try requireRegisteredHost()
        let application = NSApplication.shared; application.setActivationPolicy(.prohibited); application.finishLaunching()
        // LS association is necessary, not proof of NE source-app responsibility. Only the real
        // controlled kernel callback can validate the routed Browser's separate app audit token.
        if command == "--activate-reviewed-provider", args == [command, FilterBuild.providerIdentifier] {
            let delegate = Activation(); let request = OSSystemExtensionRequest.activationRequest(forExtensionWithIdentifier: FilterBuild.providerIdentifier, queue: .main); request.delegate = delegate
            OSSystemExtensionManager.shared.submitRequest(request); try spin(until: { delegate.done }, seconds: 120); if let error = delegate.error { throw error }; return
        }
        if command == "--configure-reviewed-filter", args == [command, FilterBuild.providerIdentifier] {
            let actions = ReviewedSystemSetupActions(); var done = false; var failure: Error?
            var live = true; let deadline = ContinuousClock.now.advanced(by: .seconds(30))
            defer { live = false }
            actions.preferences(save: true, current: { live && ContinuousClock.now < deadline }) { update in
                switch update {
                case .preferences(.refuse, _): failure = ReviewedFilterSetupFailure.conflictingConfiguration
                case .preferences(let action, let saved):
                    emit(["configurationState": saved ? "saved" : action == .alreadyConfigured ? "already-configured" : "not-configured",
                          "configurationSaved": saved, "systemUserAuthorizationMayBeRequired": saved,
                          "networkAcceptance": "NOT_RUN", "productionRouteAdmission": false])
                case .failed(let error): failure = error
                default: failure = ReviewedFilterSetupFailure.systemOperationFailed
                }
                done = true
            }
            try spin(until: { done }); if let failure { throw failure }; return
        }
        if command == "--serve-reviewed" { throw FilterFailure.rejected("Legacy state-file permission removed; use the routed app's authenticated V2 client. Host only activates/configures the filter.") }
        throw FilterFailure.rejected("Exact reviewed command/arguments required; no system action performed")
    }
}
