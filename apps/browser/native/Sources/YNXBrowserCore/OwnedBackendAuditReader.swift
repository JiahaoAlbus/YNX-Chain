import Foundation
import Security
import CryptoKit
import Darwin

public struct BackendAuditReadFailure: Error, Sendable {
    public let operation: String
    public let status: Int32
}
/// Optional fourth Native file. Only a Process handle actually launched/owned by the caller is
/// accepted. No debugger port, task_for_pid, privilege escalation or global process search.
@MainActor public enum OwnedBackendAuditReader {
    public static func readReviewPin(for ownedProcess: Process, expectedPath: String, expectedSHA256: String, codeRequirement: String) throws -> Data {
        guard ownedProcess.isRunning, ownedProcess.processIdentifier > 1, expectedPath.hasPrefix("/"), URL(fileURLWithPath: expectedPath).resolvingSymlinksInPath().path == expectedPath, expectedSHA256.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil, !codeRequirement.isEmpty else { throw BackendAuditReadFailure(operation: "owned-launch-input", status: 22) }
        let pid = ownedProcess.processIdentifier
        var name = mach_port_t(MACH_PORT_NULL)
        let nameStatus = task_name_for_pid(mach_task_self_, pid, &name)
        guard nameStatus == KERN_SUCCESS else { throw BackendAuditReadFailure(operation: "task_name_for_pid", status: nameStatus) }
        defer { mach_port_deallocate(mach_task_self_, name) }
        var token = audit_token_t(), count = mach_msg_type_number_t(MemoryLayout<audit_token_t>.size / MemoryLayout<integer_t>.size)
        let infoStatus = withUnsafeMutablePointer(to: &token) { pointer in pointer.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { task_info(name, task_flavor_t(TASK_AUDIT_TOKEN), $0, &count) } }
        guard infoStatus == KERN_SUCCESS, MemoryLayout<audit_token_t>.size == 32 else { throw BackendAuditReadFailure(operation: "task_info(TASK_AUDIT_TOKEN)", status: infoStatus) }
        let opaque = withUnsafeBytes(of: token) { Data($0) }
        var code: SecCode?
        let attributes = [kSecGuestAttributeAudit as String: opaque] as CFDictionary
        let guest = SecCodeCopyGuestWithAttributes(nil, attributes, SecCSFlags(), &code)
        guard guest == errSecSuccess, let code else { throw BackendAuditReadFailure(operation: "SecCodeCopyGuestWithAudit", status: guest) }
        var requirement: SecRequirement?
        let parsed = SecRequirementCreateWithString(codeRequirement as CFString, SecCSFlags(), &requirement)
        guard parsed == errSecSuccess, let requirement else { throw BackendAuditReadFailure(operation: "SecRequirement", status: parsed) }
        let validity = SecCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSStrictValidate), requirement)
        guard validity == errSecSuccess else { throw BackendAuditReadFailure(operation: "live-SecCode", status: validity) }
        var staticCode: SecStaticCode?
        let copyStatus = SecCodeCopyStaticCode(code, SecCSFlags(), &staticCode)
        guard copyStatus == errSecSuccess, let staticCode else { throw BackendAuditReadFailure(operation: "static-code-from-live-guest", status: copyStatus) }
        var information: CFDictionary?
        let status = SecCodeCopySigningInformation(staticCode, SecCSFlags(rawValue: kSecCSSigningInformation), &information)
        guard status == errSecSuccess, let info = information as? [String: Any], let actual = info[kSecCodeInfoMainExecutable as String] as? URL, actual.resolvingSymlinksInPath().path == expectedPath else { throw BackendAuditReadFailure(operation: "live-executable-path", status: status) }
        let descriptor = open(expectedPath, O_RDONLY | O_NOFOLLOW | O_CLOEXEC); guard descriptor >= 0 else { throw BackendAuditReadFailure(operation: "binary-open", status: errno) }; defer { close(descriptor) }
        var before = stat(), after = stat()
        guard fstat(descriptor, &before) == 0, before.st_mode & S_IFMT == S_IFREG, before.st_size <= 512 * 1024 * 1024 else { throw BackendAuditReadFailure(operation: "binary-stat", status: errno) }
        let bytes = try FileHandle(fileDescriptor: descriptor, closeOnDealloc: false).readToEnd() ?? Data()
        guard fstat(descriptor, &after) == 0, before.st_ino == after.st_ino, before.st_size == after.st_size, before.st_mtimespec.tv_sec == after.st_mtimespec.tv_sec, before.st_mtimespec.tv_nsec == after.st_mtimespec.tv_nsec, ProtectionLease.hash(bytes) == expectedSHA256, ownedProcess.isRunning else { throw BackendAuditReadFailure(operation: "binary-SHA256-or-lifecycle", status: 70) }
        // Public Mach audit_token_t ABI fields are descriptive JSON only. The provider independently
        // decodes/validates the COMPLETE opaque token with public libbsm and SecCode; these integers
        // can never authorize a process by themselves. No wrapper/pre-exec token is reused.
        guard token.val.5 == UInt32(pid), token.val.7 > 0 else { throw BackendAuditReadFailure(operation: "audit-incarnation", status: 22) }
        return try JSONSerialization.data(withJSONObject: ["auditTokenHex": opaque.map { String(format: "%02x", $0) }.joined(), "pid": pid, "pidVersion": token.val.7, "path": expectedPath, "sha256": expectedSHA256, "requirement": codeRequirement], options: [.sortedKeys])
    }
}
