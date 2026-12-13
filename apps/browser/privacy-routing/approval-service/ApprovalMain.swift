import Foundation
import Darwin
import Security

@objc private protocol YNXRouteApprovalRPC {
    func proposeNymStage(_ request: Data, auditToken: Data, withReply reply: @escaping (Data?) -> Void)
    func nymProposalStatus(_ digest: Data, withReply reply: @escaping (Data?) -> Void)
    func reviewNetworkMeasurement(_ request: Data, auditToken: Data, withReply reply: @escaping (Data?) -> Void)
    func reviewMeasurementSession(_ request: Data, auditToken: Data, withReply reply: @escaping (Data?) -> Void)
    func reviewRouteSession(_ request: Data, auditToken: Data, withReply reply: @escaping (Data?) -> Void)
}

@objc private protocol ApprovalObservationRPC {
    func observeNetworkMeasurementRoot(_ request: Data, withReply reply: @escaping (Data?) -> Void)
    func commitNetworkMeasurement(_ request: Data, withReply reply: @escaping (Data?) -> Void)
    func refreshNetworkMeasurement(_ request: Data, withReply reply: @escaping (Data?) -> Void)
    func observeMeasurementRoot(_ request: Data, withReply reply: @escaping (Data?) -> Void)
    func observeApprovalCapture(_ request: Data, withReply reply: @escaping (Data?) -> Void)
}

private final class ObservationAnswer: @unchecked Sendable {
    private let lock = NSLock()
    private let signal = DispatchSemaphore(value: 0)
    private var completed = false
    private var data: Data?
    func finish(_ value: Data?) {
        lock.withLock {
            guard !completed else { return }
            completed = true
            data = value
            signal.signal()
        }
    }
    func matches(_ request: Data) -> Bool {
        guard signal.wait(timeout: .now() + .milliseconds(320)) == .success else { return false }
        return lock.withLock { data == Data(Wire.hash(request).utf8) }
    }
}

// Authenticated filter channel. The network operation has a separate scope, commit and liveness check.
final class ApprovalObservation: @unchecked Sendable {
    private let channel: NSXPCConnection
    private let lock = NSLock()
    private var lost = false
    private var pin: String?
    var alive: Bool { lock.withLock { !lost } }
    init(team: String) {
        let id = "com.ynxweb4.browser.routefilter.provider"
        channel = NSXPCConnection(machServiceName: team + "." + id, options: .privileged)
        channel.setCodeSigningRequirement("anchor apple generic and identifier \"\(id)\" and certificate leaf[subject.OU] = \"\(team)\" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists")
        channel.remoteObjectInterface = NSXPCInterface(with: ApprovalObservationRPC.self)
        channel.interruptionHandler = { [weak self] in self?.stop() }
        channel.invalidationHandler = { [weak self] in self?.stop() }
        channel.resume()
    }
    func stop() {
        let first = lock.withLock { let first = !lost; lost = true; return first }
        if first { channel.invalidate() }
    }
    deinit { channel.invalidate() }
    enum NetworkOperation { case observe, commit, refresh }
    func network(_ op: NetworkOperation, _ bytes: Data) throws {
        guard alive, pin == nil else { throw MeasurementError.protection }
        let box = ObservationAnswer()
        guard let remote = channel.remoteObjectProxyWithErrorHandler({ _ in box.finish(nil) }) as? ApprovalObservationRPC
            else { throw MeasurementError.protection }
        switch op {
        case .observe: remote.observeNetworkMeasurementRoot(bytes) { box.finish($0) }
        case .commit: remote.commitNetworkMeasurement(bytes) { box.finish($0) }
        case .refresh: remote.refreshNetworkMeasurement(bytes) { box.finish($0) }
        }
        guard box.matches(bytes), alive else { throw MeasurementError.protection }
    }
    func confirmMeasurement(_ bytes: Data) throws {
        guard alive, pin == nil else { throw MeasurementError.protection }
        let box = ObservationAnswer()
        guard let remote = channel.remoteObjectProxyWithErrorHandler({ _ in box.finish(nil) }) as? ApprovalObservationRPC
            else { throw MeasurementError.protection }
        remote.observeMeasurementRoot(bytes) { value in box.finish(value) }
        guard box.matches(bytes), alive else { throw MeasurementError.protection }
    }
    func confirm(_ bytes: Data, provider: String) throws {
        guard alive, pin == nil || pin == provider else { throw ApprovalFailure.rejected }
        let box = ObservationAnswer()
        guard let remote = channel.remoteObjectProxyWithErrorHandler({ _ in box.finish(nil) }) as? ApprovalObservationRPC
            else { throw ApprovalFailure.rejected }
        remote.observeApprovalCapture(bytes) { value in box.finish(value) }
        guard box.matches(bytes), alive else { throw ApprovalFailure.rejected }
        pin = provider
    }
}

private final class SessionHandler: NSObject, YNXRouteApprovalRPC, @unchecked Sendable {
    weak var client: NSXPCConnection?
    private let source: ApprovalSource
    private let observer: ApprovalObservation
    private let lock = NSLock()
    private var session = ApprovalSession()
    private var boundToken: Data?

    init(client: NSXPCConnection, source: ApprovalSource) {
        self.client = client
        self.source = source
        observer = ApprovalObservation(team:source.team)
    }
    func stop() { observer.stop() }
    private var measuring = false
    private var networkSession: NetworkMeasurementSession?
    private var proposal: NymPendingReview?
    func proposeNymStage(_ request: Data, auditToken: Data, withReply reply: @escaping (Data?) -> Void) {
        lock.lock()
        defer { lock.unlock() }
        do {
            guard let client, !measuring, boundToken == nil, observer.alive, auditToken.count == 32
            else { throw MeasurementError.replay }
            measuring = true
            let peer = try RoutePeer.authenticate(connection:client,team:source.team,auditToken:auditToken)
            let pending = try NymPendingReview.create(request,peer:peer,source:source)
            proposal = pending
            reply(Data(pending.requested.utf8))
        } catch {
            stop()
            reply(nil)
        }
    }
    func nymProposalStatus(_ digest: Data, withReply reply: @escaping (Data?) -> Void) {
        lock.lock()
        defer { lock.unlock() }
        do {
            guard let proposal, client != nil, measuring, boundToken == nil, observer.alive,
                  digest == Data(proposal.requested.utf8) else { throw MeasurementError.protection }
            let state = try proposal.poll(source)
            if state == digest { self.proposal = nil }
            reply(state)
        } catch {
            proposal = nil
            stop()
            reply(nil)
        }
    }
    private let renewalQueue = DispatchQueue(label:"com.ynxweb4.browser.measurement-renewal")
    private func renewLater() {
        renewalQueue.asyncAfter(deadline:.now() + .milliseconds(200)) { [weak self] in
            guard let self else { return }
            self.lock.lock()
            defer { self.lock.unlock() }
            do {
                guard var current = self.networkSession, self.client != nil, self.observer.alive
                else { throw MeasurementError.protection }
                try current.tick(self.source,observer:self.observer)
                self.networkSession = current
                self.renewLater()
            } catch {
                self.networkSession = nil
                self.stop()
                self.client?.invalidate()
            }
        }
    }
    func reviewNetworkMeasurement(_ request: Data, auditToken: Data, withReply reply: @escaping (Data?) -> Void) {
        lock.lock()
        defer { lock.unlock() }
        do {
            guard let client, !measuring, boundToken == nil, observer.alive, auditToken.count == 32
            else { throw MeasurementError.replay }
            measuring = true
            let peer = try RoutePeer.authenticate(connection:client,team:source.team,auditToken:auditToken)
            let (session,commit) = try NetworkMeasurementSession.acquire(request,peer:peer,source:source,observer:observer)
            guard observer.alive else { throw MeasurementError.protection }
            networkSession = session
            renewLater()
            reply(commit)
        } catch {
            stop()
            reply(nil)
        }
    }
    func reviewMeasurementSession(_ request: Data, auditToken: Data, withReply reply: @escaping (Data?) -> Void) {
        lock.lock()
        defer { lock.unlock() }
        do {
            guard let client, !measuring, boundToken == nil, observer.alive, auditToken.count == 32
            else { throw MeasurementError.replay }
            // Burn this connection before authentication. No production RPC can reuse it.
            measuring = true
            let peer = try RoutePeer.authenticate(connection: client, team: source.team, auditToken: auditToken)
            let result = try MeasurementSession.observe(request, peer: peer, source: source, observer: observer)
            guard observer.alive else { throw MeasurementError.protection }
            reply(result)
        } catch {
            stop()
            reply(nil)
        }
    }
    func reviewRouteSession(_ request: Data, auditToken: Data, withReply reply: @escaping (Data?) -> Void) {
        lock.lock()
        defer { lock.unlock() }
        do {
            guard !measuring, let client, observer.alive, auditToken.count == 32, boundToken == nil || boundToken == auditToken
                else { throw ApprovalFailure.rejected }
            let q = try ReviewQuestion.parse(request)
            let peer = try RoutePeer.authenticate(connection:client, team:source.team, auditToken:auditToken)
            boundToken = auditToken
            let result = try session.sign(request, question:q, peer:peer, source:source, observer:observer,
                                          live:{ [observer] in observer.alive })
            guard observer.alive else { throw ApprovalFailure.rejected }
            reply(result)
        } catch let reason as ApprovalDenial {
            // Only reached after authenticating this exact caller. A stopped
            // observation cannot process a second request, even before the
            // remote closes the channel after receiving the denial.
            stop()
            reply(Data(reason.rawValue.utf8))
        } catch {
            // Never return peer, keychain, proof or host details to an unauthenticated caller.
            stop()
            reply(nil)
            client?.invalidate()
        }
    }
}

private final class ApprovalListener: NSObject, NSXPCListenerDelegate {
    let source: ApprovalSource
    init(_ source: ApprovalSource) { self.source = source }
    func listener(_ listener: NSXPCListener, shouldAcceptNewConnection connection: NSXPCConnection) -> Bool {
        do { try RoutePeer.prepare(connection:connection, team:source.team) } catch { return false }
        let handler = SessionHandler(client:connection, source:source)
        connection.exportedInterface = NSXPCInterface(with: YNXRouteApprovalRPC.self)
        connection.exportedObject = handler
        connection.invalidationHandler = { [weak handler] in handler?.stop() }
        connection.interruptionHandler = { [weak handler,weak connection] in
            handler?.stop()
            connection?.invalidate()
        }
        connection.resume()
        return true
    }
}

#if !YNX_DENIAL_TESTS
@main enum ApprovalMain {
    // Retain listener and delegate for process lifetime. No arguments can enable the service.
    @MainActor private static var retained: (NSXPCListener, ApprovalListener)?
    @MainActor static func main() {
        guard CommandLine.arguments.count == 1, let pins = ApprovalPins.installed else { exit(EX_CONFIG) }
        do {
            try ApprovalSource.checkInstallation(team:pins.team)
            let source = try ApprovalSource(pins:pins)
            let listener = NSXPCListener(machServiceName:pins.team + "." + ApprovalSource.identifier)
            let delegate = ApprovalListener(source)
            retained = (listener, delegate)
            listener.delegate = delegate
            listener.resume()
            dispatchMain()
        } catch { exit(EX_NOPERM) }
    }
}
#endif
