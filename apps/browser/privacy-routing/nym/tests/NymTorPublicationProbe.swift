enum PrivacyRouteError: Error { case stale, blocked }
struct ProbeEndpoint { let port: UInt16 = 12345 }
struct NymTorUpstreamBinding {
    let runID = "controlled-run", epoch = UUID(), providerGeneration = UUID().uuidString
    let rootAuditTokenSHA256 = String(repeating: "1", count: 64)
    let processAuditTokenSHA256 = String(repeating: "2", count: 64)
    let runtimeSHA256 = String(repeating: "3", count: 64)
    let graphRevision: UInt64 = 2, socketGeneration: UInt64 = 7
    let pid: Int32 = 11, pidVersion: Int32 = 9
    let endpoint = ProbeEndpoint()
}

@MainActor final class NymTorUpstreamLease {
    var closed = false
    var onClose: (() -> Void)?
    let binding = NymTorUpstreamBinding()
    func requireCurrent() throws -> NymTorUpstreamBinding {
        if closed { throw PrivacyRouteError.stale }
        return binding
    }
    func close() {
        if !closed { closed = true; onClose?() }
    }
}

// No Mach service, filter effect, signing material or production switch in this test.
private final class NymTorPublisherConnection: @unchecked Sendable {
    let xpc = ControlledPublisher()
    var closed: Bool { xpc.closed }
    init(team: String) { precondition(team == "TEST") }
    func close() { xpc.invalidate() }
}

private final class ControlledPublisher: NSObject, NymTorListenerRPC, @unchecked Sendable {
    struct State: Sendable {
        var changes = [String: String]()
        var requestCount = 0
        var active = 0
        var keep = false
    }
    final class Controls: @unchecked Sendable {
        let lock = NSLock()
        var state = State()
        func reset(_ changes: [String:String] = [:], keep: Bool = false) {
            lock.withLock { state = State(changes: changes, keep: keep) }
        }
        func active(_ delta: Int) { lock.withLock { state.active += delta } }
        func read() -> State { lock.withLock { state } }
        func request() -> State {
            lock.withLock { state.requestCount += 1; return state }
        }
    }
    static let controls = Controls()
    private static let peerPin = String(repeating: "e", count: 64)
    private let lock = NSLock()
    private var dead = false
    var closed: Bool { lock.withLock { dead } }
    var interruptionHandler: (@Sendable () -> Void)?
    var invalidationHandler: (@Sendable () -> Void)?
    let id = UUID().uuidString
    override init() { super.init(); Self.controls.active(1) }
    func remoteObjectProxyWithErrorHandler(_ error: @escaping @Sendable (Error) -> Void) -> Any { self }
    func resume() {}
    func invalidate() {
        let first = lock.withLock { let first = !dead; dead = true; return first }
        if first { Self.controls.active(-1); invalidationHandler?() }
    }
    func updateNymTorListener(_ data: Data, withReply reply: @escaping (Data?, String?) -> Void) {
        let state = Self.controls.request()
        if state.keep { return }
        let q = try! JSONSerialization.jsonObject(with: data) as! [String: Any]
        precondition(Set(q.keys) == ["schema","operation","pairingID","sessionID","nonce","sequence","listener"])
        precondition(q["operation"] as? String == (state.requestCount == 1 ? "publish" : "refresh"))
        let expected = ["runID","epoch","providerGeneration","rootAuditTokenSHA256","processAuditTokenSHA256",
                        "runtimeSHA256","graphRevision","socketGeneration","pid","pidVersion","port"]
        precondition(Set((q["listener"] as! [String:Any]).keys) == Set(expected))
        var r: [String: Any] = ["schema":"P05_NYM_TOR_LISTENER_REPLY_1","state":"observed",
            "publicationID":id,"pairingID":q["pairingID"]!,"sessionID":q["sessionID"]!,"nonce":q["nonce"]!,
            "sequence":q["sequence"]!,"leaseMilliseconds":700,"providerSHA256":Self.peerPin,
            "questionSHA256":SHA256.hash(data:data).map{String(format: "%02x",$0)}.joined()]
        for (key,value) in state.changes {
            if key == "changeOnRefresh" { if state.requestCount > 1 { r["publicationID"] = UUID().uuidString }; continue }
            if key == "stallOnRefresh" { if state.requestCount > 1 { return }; continue }
            if key == "interruptOnRefresh" { if state.requestCount > 1 { interruptionHandler?(); return }; continue }
            if key == "leaseMilliseconds" { r[key] = Int(value)! }
            else { r[key] = value }
        }
        reply(try! JSONSerialization.data(withJSONObject:r), nil)
    }
}

@main @MainActor private struct Probe {
    static let pin = String(repeating:"e",count:64)
    static func open(_ changes: [String:String] = [:]) async throws -> (NymTorListenerPublication,NymTorUpstreamLease) {
        ControlledPublisher.controls.reset(changes)
        let downstream = NymTorListenerPublication(pairingID: UUID(), providerPin: pin, onRevoked: {})
        let upstream = NymTorUpstreamLease()
        upstream.onClose = { [weak downstream] in downstream?.close() }
        do { try await downstream.start(upstream, team: "TEST"); return (downstream,upstream) }
        catch { downstream.close(); throw error }
    }
    static func assertClosed(_ p: NymTorListenerPublication, _ u: NymTorUpstreamLease) {
        do { _ = try p.requireCurrent(); fatalError("stale publication survived") } catch {}
        precondition(ControlledPublisher.controls.read().active == 0 && u.closed)
    }
    static func main() async throws {
        let (pub, upstream) = try await open()
        let id = try pub.requireCurrent()
        try await Task.sleep(for:.milliseconds(430))
        let next = try pub.requireCurrent()
        precondition(id == next && ControlledPublisher.controls.read().requestCount >= 2)
        upstream.close()
        assertClosed(pub,upstream)
        for (key,value) in ["schema":"bad","questionSHA256":"bad","providerSHA256":"bad","nonce":"bad",
                             "sessionID":"bad","pairingID":"bad","sequence":"1","publicationID":"bad",
                             "state":"approved","extra":"bad","leaseMilliseconds":"751"] {
            do { _ = try await open([key:value]); fatalError("unexpected acceptance of " + key) } catch {}
            precondition(ControlledPublisher.controls.read().active == 0)
        }
        for changes in [["changeOnRefresh":"1"],["interruptOnRefresh":"1"],["leaseMilliseconds":"40"],
                        ["stallOnRefresh":"1","leaseMilliseconds":"320"]] {
            let (test, owner) = try await open(changes)
            try await Task.sleep(for: .milliseconds(420))
            assertClosed(test,owner)
        }
        let retired = try await open()
        retired.0.close()
        assertClosed(retired.0,retired.1)
        print("PASS publication request/readback, replay/binding/expiry refusal, refresh identity, interruption, peer withdrawal")
    }
}
