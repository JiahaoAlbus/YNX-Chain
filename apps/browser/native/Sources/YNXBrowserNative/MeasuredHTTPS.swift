import Foundation
import CryptoKit
import Security
import Darwin

enum MeasuredHTTPSFailure: String, Error {
    case invalidRequest, alreadyUsed, cancelled, timedOut, socketFailed
    case socksRejected, tlsFailed, tlsTrustRejected, httpRejected, responseMismatch, responseTooLarge
}

/// One request, on one explicit SOCKS socket. No URLSession, DNS resolver,
/// system proxy, redirects, credentials, retries or production qualification.
@MainActor final class MeasuredHTTPS {
    private var used = false
    private var connection: MeasuredHTTPSSocket?
    private var worker: Task<Data, Error>?
    private var timeout: Task<Void, Never>?
    private var pending: CheckedContinuation<Data, Error>?

    init() {}

    func get(port: UInt16, host: String, scopeID: UUID, responseSHA256: String) async throws -> Data {
        guard !used else { throw MeasuredHTTPSFailure.alreadyUsed }
        used = true
        try Task.checkCancellation()
        let request = try MeasuredHTTPSRequest(port: port, host: host, scopeID: scopeID, responseSHA256: responseSHA256)
        let socket = MeasuredHTTPSSocket()
        connection = socket
        return try await withTaskCancellationHandler {
            try Task.checkCancellation()
            return try await withCheckedThrowingContinuation { continuation in
                pending = continuation
                timeout = Task { @MainActor [weak self] in
                    do { try await Task.sleep(for: .seconds(20)) } catch { return }
                    self?.finish(.failure(MeasuredHTTPSFailure.timedOut))
                }
                let work = Task.detached(priority: .userInitiated) { try socket.perform(request) }
                worker = work
                Task { @MainActor [weak self] in self?.finish(await work.result) }
            }
        } onCancel: { [weak self] in
            socket.cancel() // Close before waiting for the main actor or trust service.
            Task { @MainActor in self?.finish(.failure(MeasuredHTTPSFailure.cancelled)) }
        }
    }

    func cancel() {
        used = true
        connection?.cancel()
        finish(.failure(MeasuredHTTPSFailure.cancelled))
    }

    private func finish(_ result: Result<Data, Error>) {
        connection?.cancel(); connection = nil
        worker?.cancel(); worker = nil
        timeout?.cancel(); timeout = nil
        guard let pending else { return }
        self.pending = nil
        pending.resume(with: result)
    }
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

/// All socket syscalls which can use the descriptor run under the lock. cancel
/// shuts down AND closes it; a worker waking from poll can never use a recycled FD.
/// TLS/context state is confined to the one detached worker.
private final class MeasuredHTTPSSocket: @unchecked Sendable {
    private let lock = NSLock()
    private var descriptor: Int32 = -1
    private var failure: MeasuredHTTPSFailure?
    private var alarm: DispatchSourceTimer?
    private let deadline = ContinuousClock.now.advanced(by: .seconds(20))
    private var wantedEvents = Int16(POLLIN) // Worker only, including TLS callbacks.

    init() {
        let timer = DispatchSource.makeTimerSource(queue: .global(qos: .userInitiated))
        alarm = timer
        timer.setEventHandler { [weak self] in self?.terminate(.timedOut) }
        timer.schedule(deadline: .now() + .seconds(20))
        timer.resume()
    }
    func cancel() { terminate(.cancelled) }
    private func terminate(_ reason: MeasuredHTTPSFailure) {
        let timer = lock.withLock { () -> DispatchSourceTimer? in
            if failure == nil { failure = reason }
            if descriptor >= 0 { _ = shutdown(descriptor, SHUT_RDWR); _ = Darwin.close(descriptor); descriptor = -1 }
            let timer = alarm; alarm = nil; return timer
        }
        timer?.cancel()
    }
    deinit { cancel() }
    private func check() throws {
        if let reason = lock.withLock({ failure }) { throw reason }
        guard ContinuousClock.now < deadline else { throw MeasuredHTTPSFailure.timedOut }
    }
    private func use<T>(_ body: (Int32) throws -> T) throws -> T {
        try lock.withLock {
            if let failure { throw failure }
            guard descriptor >= 0 else { throw MeasuredHTTPSFailure.cancelled }
            guard ContinuousClock.now < deadline else { throw MeasuredHTTPSFailure.timedOut }
            return try body(descriptor)
        }
    }
    private func wait(_ events: Int16) throws {
        while true {
            try check()
            let fd = try use { $0 }
            var event = pollfd(fd: fd, events: events, revents: 0)
            let result = Darwin.poll(&event, 1, 50)
            try check()
            if result < 0 { if errno == EINTR { continue }; throw MeasuredHTTPSFailure.socketFailed }
            if result == 0 { continue }
            guard event.revents & Int16(POLLNVAL | POLLERR) == 0 else { throw MeasuredHTTPSFailure.socketFailed }
            if event.revents & (events | Int16(POLLHUP)) != 0 { return }
        }
    }
    private func writePlain(_ data: Data) throws {
        var offset = 0
        while offset < data.count {
            let count = try data.withUnsafeBytes { bytes in try use { Darwin.send($0, bytes.baseAddress!.advanced(by: offset), data.count - offset, 0) } }
            if count > 0 { offset += count; continue }
            guard count < 0, [EINTR, EAGAIN, EWOULDBLOCK].contains(errno) else { throw MeasuredHTTPSFailure.socketFailed }
            try wait(Int16(POLLOUT))
        }
    }
    private func readPlain(_ length: Int) throws -> Data {
        var data = Data()
        while data.count < length {
            var buffer = [UInt8](repeating: 0, count: length - data.count)
            let count = try use { Darwin.recv($0, &buffer, buffer.count, 0) }
            if count > 0 { data.append(contentsOf: buffer.prefix(count)); continue }
            guard count < 0, [EINTR, EAGAIN, EWOULDBLOCK].contains(errno) else { throw MeasuredHTTPSFailure.socksRejected }
            try wait(Int16(POLLIN))
        }
        return data
    }
    func perform(_ request: MeasuredHTTPSRequest) throws -> Data {
        defer { cancel() }
        try check()
        let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { throw MeasuredHTTPSFailure.socketFailed }
        let adopted = lock.withLock { () -> Bool in
            guard failure == nil else { return false }; descriptor = fd; return true
        }
        guard adopted else { _ = Darwin.close(fd); throw MeasuredHTTPSFailure.cancelled }
        try use { fd in
            var one: Int32 = 1
            let flags = fcntl(fd, F_GETFL)
            guard flags >= 0, fcntl(fd, F_SETFL, flags | O_NONBLOCK) == 0,
                  setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout.size(ofValue: one))) == 0 else {
                throw MeasuredHTTPSFailure.socketFailed
            }
            var address = sockaddr_in(); address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
            address.sin_family = sa_family_t(AF_INET); address.sin_port = request.port.bigEndian
            address.sin_addr = in_addr(s_addr: UInt32(0x7f000001).bigEndian)
            var local = address; local.sin_port = 0
            let bound = withUnsafePointer(to: &local) { p in p.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
            var localLength = socklen_t(MemoryLayout<sockaddr_in>.size)
            let inspected = withUnsafeMutablePointer(to: &local) { p in p.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(fd, $0, &localLength) } }
            guard bound == 0, inspected == 0, localLength == MemoryLayout<sockaddr_in>.size,
                  local.sin_family == sa_family_t(AF_INET), local.sin_addr.s_addr == address.sin_addr.s_addr,
                  local.sin_port != 0, local.sin_port != address.sin_port else { throw MeasuredHTTPSFailure.socketFailed }
            let result = withUnsafePointer(to: &address) { p in p.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
            guard result == 0 || errno == EINPROGRESS else { throw MeasuredHTTPSFailure.socketFailed }
        }
        try wait(Int16(POLLOUT))
        try use { fd in
            var error: Int32 = 0, length = socklen_t(MemoryLayout<Int32>.size)
            guard getsockopt(fd, SOL_SOCKET, SO_ERROR, &error, &length) == 0, error == 0 else { throw MeasuredHTTPSFailure.socketFailed }
        }
        try writePlain(Data([5, 1, 0]))
        guard try readPlain(2) == Data([5, 0]) else { throw MeasuredHTTPSFailure.socksRejected }
        try writePlain(request.socksConnect)
        let reply = try readPlain(4)
        guard reply[0] == 5, reply[1] == 0, reply[2] == 0 else { throw MeasuredHTTPSFailure.socksRejected }
        switch reply[3] {
        case 1: _ = try readPlain(6)
        case 4: _ = try readPlain(18)
        case 3:
            let length = Int(try readPlain(1)[0])
            guard length > 0 else { throw MeasuredHTTPSFailure.socksRejected }
            _ = try readPlain(length + 2) // Opaque BND.ADDR, never resolved or connected.
        default: throw MeasuredHTTPSFailure.socksRejected
        }
        return try tls(request)
    }

    private static let readTLS: SSLReadFunc = { connection, data, length in
        let owner = Unmanaged<MeasuredHTTPSSocket>.fromOpaque(connection).takeUnretainedValue()
        owner.wantedEvents = Int16(POLLIN)
        let requested = length.pointee
        do {
            let count = try owner.use { Darwin.recv($0, data, requested, 0) }
            length.pointee = max(0, count)
            if count == 0 { return errSSLClosedGraceful }
            if count > 0 { return count == requested ? noErr : errSSLWouldBlock }
            return [EINTR, EAGAIN, EWOULDBLOCK].contains(errno) ? errSSLWouldBlock : errSSLClosedAbort
        } catch { length.pointee = 0; return errSSLClosedAbort }
    }
    private static let writeTLS: SSLWriteFunc = { connection, data, length in
        let owner = Unmanaged<MeasuredHTTPSSocket>.fromOpaque(connection).takeUnretainedValue()
        owner.wantedEvents = Int16(POLLOUT)
        let requested = length.pointee
        do {
            let count = try owner.use { Darwin.send($0, data, requested, 0) }
            length.pointee = max(0, count)
            if count >= 0 { return count == requested ? noErr : errSSLWouldBlock }
            return [EINTR, EAGAIN, EWOULDBLOCK].contains(errno) ? errSSLWouldBlock : errSSLClosedAbort
        } catch { length.pointee = 0; return errSSLClosedAbort }
    }
    private func tls(_ request: MeasuredHTTPSRequest) throws -> Data {
        guard let context = SSLCreateContext(nil, .clientSide, .streamType),
              SSLSetConnection(context, Unmanaged.passUnretained(self).toOpaque()) == noErr,
              SSLSetIOFuncs(context, Self.readTLS, Self.writeTLS) == noErr,
              SSLSetProtocolVersionMin(context, .tlsProtocol12) == noErr,
              SSLSetALPNProtocols(context, ["http/1.1"] as CFArray) == noErr,
              SSLSetSessionOption(context, .breakOnServerAuth, true) == noErr,
              SSLSetSessionOption(context, .breakOnCertRequested, true) == noErr,
              SSLSetSessionOption(context, .falseStart, false) == noErr,
              request.host.withCString({ SSLSetPeerDomainName(context, $0, request.host.utf8.count) }) == noErr else {
            throw MeasuredHTTPSFailure.tlsFailed
        }
        var verified = false
        while true {
            try check()
            let status = SSLHandshake(context)
            if status == errSSLPeerAuthCompleted {
                // The documented break defers all trust evaluation. Use only system
                // anchors/policy, exact hostname, no exceptions and no fetches.
                guard !verified else { throw MeasuredHTTPSFailure.tlsTrustRejected }
                var trust: SecTrust?
                guard SSLCopyPeerTrust(context, &trust) == noErr, let trust,
                      let offlineRevocation = SecPolicyCreateRevocation(kSecRevocationUseAnyAvailableMethod | kSecRevocationNetworkAccessDisabled),
                      SecTrustSetPolicies(trust, [SecPolicyCreateSSL(true, request.host as CFString), offlineRevocation] as CFArray) == errSecSuccess,
                      SecTrustSetNetworkFetchAllowed(trust, false) == errSecSuccess,
                      SecTrustEvaluateWithError(trust, nil) else { throw MeasuredHTTPSFailure.tlsTrustRejected }
                try check(); verified = true
            } else if status == errSSLWouldBlock { try wait(wantedEvents) }
            else if status == noErr { guard verified else { throw MeasuredHTTPSFailure.tlsTrustRejected }; break }
            else { try check(); throw MeasuredHTTPSFailure.tlsFailed }
        }
        var negotiated: Unmanaged<CFArray>?
        guard SSLCopyALPNProtocols(context, &negotiated) == noErr else { throw MeasuredHTTPSFailure.tlsFailed }
        if let negotiated {
            guard let protocols = negotiated.takeRetainedValue() as? [String], protocols.isEmpty || protocols == ["http/1.1"] else {
                throw MeasuredHTTPSFailure.tlsFailed
            }
        }
        var offset = 0
        while offset < request.http.count {
            try check()
            var processed = 0
            let status = request.http.withUnsafeBytes { SSLWrite(context, $0.baseAddress!.advanced(by: offset), request.http.count - offset, &processed) }
            offset += processed
            if status == errSSLWouldBlock { try wait(wantedEvents) }
            else if status != noErr { try check(); throw MeasuredHTTPSFailure.tlsFailed }
        }
        var parser = MeasuredHTTPSResponse(expectedSHA256: request.responseSHA256)
        while true {
            try check()
            var buffer = [UInt8](repeating: 0, count: 4096), processed = 0
            let status = SSLRead(context, &buffer, buffer.count, &processed)
            if processed > 0, let body = try parser.append(Data(buffer.prefix(processed))) { try check(); return body }
            if status == errSSLWouldBlock { try wait(wantedEvents) }
            else if status != noErr || processed == 0 { try check(); throw MeasuredHTTPSFailure.httpRejected }
        }
    }
}
