import Foundation
import CryptoKit
import Security
import Darwin
import Network

enum MeasuredHTTPSFailure: String, Error {
    case invalidRequest, alreadyUsed, cancelled, timedOut, socketFailed
    case socksRejected, tlsFailed, tlsTrustRejected, httpRejected, responseMismatch, responseTooLarge
}

/// One request, on one explicit SOCKS socket. No URLSession, DNS resolver,
/// system proxy, redirects, credentials, retries or production qualification.
@MainActor final class MeasuredHTTPS {
    private var used = false
    private var exchange: MeasuredHTTPSExchange?
    init() {}
    func get(port: UInt16, host: String, scopeID: UUID, responseSHA256: String) async throws -> Data {
        guard !used else { throw MeasuredHTTPSFailure.alreadyUsed }
        used = true
        try Task.checkCancellation()
        let request = try MeasuredHTTPSRequest(port: port, host: host, scopeID: scopeID, responseSHA256: responseSHA256)
        let operation = MeasuredHTTPSExchange(request)
        exchange = operation
        defer { exchange = nil }
        return try await withTaskCancellationHandler {
            try Task.checkCancellation()
            return try await withCheckedThrowingContinuation { continuation in
                operation.start { continuation.resume(with: $0) }
            }
        } onCancel: { operation.cancel() }
    }
    func cancel() { used = true; exchange?.cancel() }
}

struct MeasuredHTTPSRequest: Sendable {
    let port: UInt16
    let host, responseSHA256: String
    let scopeID: UUID
    init(port: UInt16, host: String, scopeID: UUID, responseSHA256: String) throws {
        let labels = host.split(separator: ".", omittingEmptySubsequences: false)
        var address = in_addr(), address6 = in6_addr()
        guard port >= 1024, host.utf8.count <= 253, labels.count >= 2,
              host == host.lowercased(), labels.allSatisfy({ label in
                  !label.isEmpty && label.utf8.count <= 63 && label.first != "-" && label.last != "-" &&
                  label.utf8.allSatisfy { (97...122).contains($0) || (48...57).contains($0) || $0 == 45 }
              }), inet_pton(AF_INET, host, &address) != 1, inet_pton(AF_INET6, host, &address6) != 1,
              responseSHA256.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil
        else { throw MeasuredHTTPSFailure.invalidRequest }
        self.port = port; self.host = host; self.scopeID = scopeID; self.responseSHA256 = responseSHA256
    }
    var socksConnect: Data {
        Data([5, 1, 0, 3, UInt8(host.utf8.count)]) + Data(host.utf8) + Data([1, 187])
    }
    var http: Data {
        Data(("GET /ynx-route-probe/" + scopeID.uuidString.lowercased() + "/proof HTTP/1.1\r\nHost: " + host +
              "\r\nAccept: application/octet-stream\r\nAccept-Encoding: identity\r\nConnection: close\r\n\r\n").utf8)
    }
}

/// Strict framing for the controlled endpoint, not a general browser decoder.
struct MeasuredHTTPSResponse {
    private var bytes = Data()
    private var headerLength: Int?
    private var bodyLength: Int?
    private var finished = false
    private let expectedSHA256: String
    init(expectedSHA256: String) { self.expectedSHA256 = expectedSHA256 }
    mutating func append(_ incoming: Data) throws -> Data? {
        guard !finished else { throw MeasuredHTTPSFailure.httpRejected }
        bytes.append(incoming)
        guard bytes.count <= 8192 + 4096 else { throw MeasuredHTTPSFailure.responseTooLarge }
        if headerLength == nil {
            if let boundary = bytes.range(of: Data([13, 10, 13, 10])) {
                guard boundary.upperBound <= 8192 else { throw MeasuredHTTPSFailure.responseTooLarge }
                let raw = bytes[..<boundary.lowerBound]
                guard raw.allSatisfy({ $0 == 9 || $0 == 10 || $0 == 13 || (32...126).contains($0) }) else {
                    throw MeasuredHTTPSFailure.httpRejected
                }
                let lines = String(decoding: raw, as: UTF8.self).components(separatedBy: "\r\n")
                guard let status = lines.first, status.utf8.allSatisfy({ (32...126).contains($0) }),
                      status == "HTTP/1.1 200" || status.hasPrefix("HTTP/1.1 200 ") else {
                    throw MeasuredHTTPSFailure.httpRejected
                }
                var fields: [String: String] = [:]
                for line in lines.dropFirst() {
                    guard let colon = line.firstIndex(of: ":"), colon != line.startIndex else { throw MeasuredHTTPSFailure.httpRejected }
                    let name = String(line[..<colon]).lowercased()
                    guard name.range(of: "^[!#$%&'*+.^_`|~0-9a-z-]+$", options: .regularExpression) != nil,
                          fields[name] == nil else { throw MeasuredHTTPSFailure.httpRejected }
                    let value = String(line[line.index(after: colon)...]).trimmingCharacters(in: CharacterSet(charactersIn: " \t"))
                    guard value.utf8.allSatisfy({ $0 == 9 || (32...126).contains($0) }) else { throw MeasuredHTTPSFailure.httpRejected }
                    fields[name] = value
                }
                guard fields["transfer-encoding"] == nil,
                      fields["content-encoding"] == nil || fields["content-encoding"] == "identity",
                      let length = fields["content-length"], length.range(of: "^(0|[1-9][0-9]{0,3})$", options: .regularExpression) != nil,
                      let count = Int(length), count <= 4096 else { throw MeasuredHTTPSFailure.httpRejected }
                headerLength = boundary.upperBound; bodyLength = count
            } else {
                guard bytes.count <= 8192 else { throw MeasuredHTTPSFailure.responseTooLarge }
                return nil
            }
        }
        guard let headerLength, let bodyLength else { throw MeasuredHTTPSFailure.httpRejected }
        let actualLength = bytes.count - headerLength
        guard actualLength <= bodyLength else { throw MeasuredHTTPSFailure.httpRejected }
        guard actualLength == bodyLength else { return nil }
        let body = Data(bytes.dropFirst(headerLength))
        let digest = SHA256.hash(data: body).map { String(format: "%02x", $0) }.joined()
        guard digest == expectedSHA256 else { throw MeasuredHTTPSFailure.responseMismatch }
        finished = true
        return body
    }
}

/// The only network endpoint is literal loopback. SOCKS runs BELOW TLS in
/// this connection's protocol stack, so the destination name is never resolved
/// by Network.framework and the first plaintext bytes remain the SOCKS greeting.
private final class MeasuredSOCKSContext: @unchecked Sendable {
    let request: MeasuredHTTPSRequest
    private let lock = NSLock()
    private var stopped = false
    private var firstFailure: MeasuredHTTPSFailure?
    private var socksStarted = false, socks = false, trust = false
    init(_ request: MeasuredHTTPSRequest) { self.request = request }
    var live: Bool { lock.withLock { !stopped } }
    var failure: MeasuredHTTPSFailure? { lock.withLock { firstFailure } }
    var authenticated: Bool { lock.withLock { !stopped && socks && trust } }
    var socksReady: Bool { lock.withLock { socks } }
    var handshakeStarted: Bool { lock.withLock { socksStarted } }
    func fail(_ failure: MeasuredHTTPSFailure) { lock.withLock { if firstFailure == nil { firstFailure = failure } } }
    func close() { lock.withLock { stopped = true } }
    func markSOCKS() { lock.withLock { if !stopped { socks = true } } }
    func markStarted() { lock.withLock { if !stopped { socksStarted = true } } }
    func verify(_ incoming: sec_trust_t) -> Bool {
        guard live else { return false }
        let value = sec_trust_copy_ref(incoming).takeRetainedValue()
        guard let offline = SecPolicyCreateRevocation(kSecRevocationUseAnyAvailableMethod | kSecRevocationNetworkAccessDisabled),
              SecTrustSetPolicies(value, [SecPolicyCreateSSL(true, request.host as CFString), offline] as CFArray) == errSecSuccess,
              SecTrustSetNetworkFetchAllowed(value, false) == errSecSuccess,
              SecTrustEvaluateWithError(value, nil) else { fail(.tlsTrustRejected); return false }
        return lock.withLock { guard !stopped else { return false }; trust = true; return true }
    }
}

private final class MeasuredSOCKSFramer: NWProtocolFramerImplementation {
    static let label = "YNX single measurement SOCKS5"
    static let definition = NWProtocolFramer.Definition(implementation: MeasuredSOCKSFramer.self)
    private enum Stage { case greeting, header, domainLength, bound(Int), ready, failed }
    private let context: MeasuredSOCKSContext?
    private var stage = Stage.greeting
    required init(framer: NWProtocolFramer.Instance) { context = framer.options["context"] as? MeasuredSOCKSContext }
    func start(framer: NWProtocolFramer.Instance) -> NWProtocolFramer.StartResult {
        guard context?.live == true else { reject(framer); return .willMarkReady }
        context?.markStarted()
        framer.writeOutput(data: Data([5, 1, 0]))
        return .willMarkReady
    }
    private func reject(_ framer: NWProtocolFramer.Instance) {
        context?.fail(.socksRejected); stage = .failed
        framer.markFailed(error: .posix(.ECONNABORTED))
    }
    private func take(_ count: Int, from framer: NWProtocolFramer.Instance) -> Data? {
        var value: Data?, ended = false
        _ = framer.parseInput(minimumIncompleteLength: count, maximumLength: count) { buffer, complete in
            guard let buffer, buffer.count >= count else { ended = complete; return 0 }
            value = Data(buffer.prefix(count)); return count
        }
        if ended { reject(framer) }
        return value
    }
    func handleInput(framer: NWProtocolFramer.Instance) -> Int {
        while true {
            guard let context, context.live else { reject(framer); return 0 }
            switch stage {
            case .greeting:
                guard let bytes = take(2, from: framer) else { return 2 }
                guard bytes == Data([5, 0]),
                      case .hostPort(let local, let sourcePort)? = framer.local,
                      local == .ipv4(.loopback), sourcePort.rawValue >= 1024,
                      sourcePort.rawValue != context.request.port,
                      case .hostPort(let remote, let entryPort)? = framer.remote,
                      remote == .ipv4(.loopback), entryPort.rawValue == context.request.port else {
                    reject(framer); return 0
                }
                framer.writeOutput(data: context.request.socksConnect); stage = .header
            case .header:
                guard let bytes = take(4, from: framer) else { return 4 }
                guard bytes[0] == 5, bytes[1] == 0, bytes[2] == 0 else { reject(framer); return 0 }
                switch bytes[3] {
                case 1: stage = .bound(6)
                case 4: stage = .bound(18)
                case 3: stage = .domainLength
                default: reject(framer); return 0
                }
            case .domainLength:
                guard let bytes = take(1, from: framer) else { return 1 }
                guard bytes[0] > 0 else { reject(framer); return 0 }
                stage = .bound(Int(bytes[0]) + 2)
            case .bound(let count):
                guard take(count, from: framer) != nil else { return count }
                context.markSOCKS(); stage = .ready
                // TLS above us starts only after the complete SOCKS reply. Its
                // encrypted records pass through unchanged on this SAME connection.
                framer.passThroughInput(); framer.passThroughOutput(); framer.markReady()
                return 0
            case .ready: return 0
            case .failed: return 0
            }
        }
    }
    func handleOutput(framer: NWProtocolFramer.Instance, message: NWProtocolFramer.Message, messageLength: Int, isComplete: Bool) {
        guard case .ready = stage, context?.live == true else { reject(framer); return }
        do { try framer.writeOutputNoCopy(length: messageLength) } catch { reject(framer) }
    }
    func wakeup(framer: NWProtocolFramer.Instance) {}
    func stop(framer: NWProtocolFramer.Instance) -> Bool { context?.close(); return true }
    func cleanup(framer: NWProtocolFramer.Instance) {}
}

/// Network/TLS callback state is confined to queue. The cancellation fence is
/// locked and set on its calling thread before forceCancel; completion waits for
/// Network.framework's cancelled state, including on successful exact-body reads.
private final class MeasuredHTTPSExchange: @unchecked Sendable {
    private let context: MeasuredSOCKSContext
    private let connection: NWConnection
    private let queue = DispatchQueue(label: "YNX measured HTTPS")
    private let lock = NSLock()
    private var failure: MeasuredHTTPSFailure?
    private var networkStartInvoked = false
    private var done = false
    private var completion: (@Sendable (Result<Data, Error>) -> Void)?
    private var timer: DispatchSourceTimer?
    private let deadline = ContinuousClock.now.advanced(by: .seconds(20))
    private var response: MeasuredHTTPSResponse
    private var body: Data?
    private var tlsReady = false // queue only; a viable TCP path is not TLS readiness.
    init(_ request: MeasuredHTTPSRequest) {
        context = MeasuredSOCKSContext(request)
        response = MeasuredHTTPSResponse(expectedSHA256: request.responseSHA256)
        let options = NWProtocolTLS.Options(), security = options.securityProtocolOptions
        sec_protocol_options_set_tls_server_name(security, request.host)
        sec_protocol_options_set_min_tls_protocol_version(security, .TLSv12)
        sec_protocol_options_set_max_tls_protocol_version(security, .TLSv13)
        sec_protocol_options_add_tls_application_protocol(security, "http/1.1")
        sec_protocol_options_set_tls_resumption_enabled(security, false)
        sec_protocol_options_set_tls_tickets_enabled(security, false)
        sec_protocol_options_set_tls_false_start_enabled(security, false)
        sec_protocol_options_set_tls_renegotiation_enabled(security, false)
        sec_protocol_options_set_peer_authentication_required(security, true)
        let context = self.context
        sec_protocol_options_set_verify_block(security, { _, trust, complete in
            complete(context.verify(trust))
        }, .global(qos: .userInitiated))
        sec_protocol_options_set_challenge_block(security, { _, complete in
            context.fail(.tlsTrustRejected); complete(nil) // Never select client credentials.
        }, .global(qos: .userInitiated))
        let parameters = NWParameters(tls: options, tcp: NWProtocolTCP.Options())
        let socks = NWProtocolFramer.Options(definition: MeasuredSOCKSFramer.definition)
        socks["context"] = context
        parameters.defaultProtocolStack.applicationProtocols.append(socks) // Below existing TLS.
        parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: .any)
        parameters.allowLocalEndpointReuse = false
        parameters.requiredInterfaceType = .loopback
        parameters.preferNoProxies = true
        parameters.includePeerToPeer = false
        parameters.multipathServiceType = .disabled
        connection = NWConnection(to: .hostPort(host: .ipv4(.loopback), port: NWEndpoint.Port(rawValue: request.port)!), using: parameters)
    }
    func start(_ completion: @escaping @Sendable (Result<Data, Error>) -> Void) {
        lock.withLock { self.completion = completion }
        queue.async { [self] in
            guard current() else { finish(); return }
            connection.stateUpdateHandler = { [weak self] state in self?.state(state) }
            connection.viabilityUpdateHandler = { [weak self] viable in
                guard let self, !viable else { return }
                cancel(boundaryFailure())
            }
            let timer = DispatchSource.makeTimerSource(queue: .global(qos: .userInitiated))
            timer.setEventHandler { [weak self] in self?.cancel(.timedOut) }
            timer.schedule(deadline: .now() + .seconds(20))
            lock.withLock { self.timer = timer; networkStartInvoked = true }
            timer.resume()
            connection.start(queue: queue)
            if !current() { connection.forceCancel() }
        }
    }
    func cancel(_ reason: MeasuredHTTPSFailure = .cancelled) {
        context.close()
        let started = lock.withLock { () -> Bool in
            if failure == nil { failure = ContinuousClock.now >= deadline ? .timedOut : reason }
            return networkStartInvoked
        }
        connection.forceCancel()
        if !started { queue.async { [self] in finish() } }
    }
    private func current() -> Bool {
        lock.withLock { !done && failure == nil } && context.live && ContinuousClock.now < deadline
    }
    private func state(_ state: NWConnection.State) {
        switch state {
        case .ready:
            guard current(), context.authenticated else { cancel(context.failure ?? .tlsTrustRejected); return }
            guard let metadata = connection.metadata(definition: NWProtocolTLS.definition) as? NWProtocolTLS.Metadata else {
                cancel(.tlsFailed); return
            }
            let version = sec_protocol_metadata_get_negotiated_tls_protocol_version(metadata.securityProtocolMetadata)
            guard version == .TLSv12 || version == .TLSv13 else { cancel(.tlsFailed); return }
            if let protocolName = sec_protocol_metadata_get_negotiated_protocol(metadata.securityProtocolMetadata),
               String(cString: protocolName) != "http/1.1" { cancel(.tlsFailed); return }
            tlsReady = true
            connection.send(content: context.request.http, completion: .contentProcessed { [weak self] error in
                guard let self else { return }
                guard current() else { cancel(); return }
                if error != nil { cancel(.socketFailed) } else { read() }
            })
        case .waiting: cancel(boundaryFailure()) // Preserve protocol/trust failure; never retry.
        case .failed: cancel(boundaryFailure())
        case .cancelled: finish()
        default: break
        }
    }
    private func boundaryFailure() -> MeasuredHTTPSFailure {
        if let original = context.failure { return original }
        if tlsReady { return .socketFailed }
        if context.socksReady { return .tlsFailed }
        return context.handshakeStarted ? .socksRejected : .socketFailed
    }
    private func read() {
        guard current() else { cancel(); return }
        connection.receive(minimumIncompleteLength: 1, maximumLength: 4096) { [weak self] data, _, complete, error in
            guard let self else { return }
            guard current() else { cancel(); return }
            guard error == nil else { cancel(.httpRejected); return }
            do {
                if let data, !data.isEmpty, let verified = try response.append(data) {
                    body = verified; context.close(); connection.forceCancel(); return
                }
                if complete { cancel(.httpRejected) } else { read() }
            } catch { cancel((error as? MeasuredHTTPSFailure) ?? .httpRejected) }
        }
    }
    private func finish() {
        context.close()
        let final: ((@Sendable (Result<Data, Error>) -> Void), Result<Data, Error>, DispatchSourceTimer?)? = lock.withLock {
            guard !done, let completion else { return nil }
            done = true; self.completion = nil
            let timer = self.timer; self.timer = nil
            let result: Result<Data, Error>
            if let failure { result = .failure(failure) }
            else if ContinuousClock.now >= deadline { result = .failure(MeasuredHTTPSFailure.timedOut) }
            else if let body { result = .success(body) }
            else { result = .failure(context.failure ?? .cancelled) }
            return (completion, result, timer)
        }
        if let final { final.2?.cancel(); final.0(final.1) }
    }
    deinit { connection.forceCancel(); timer?.cancel() }
}
