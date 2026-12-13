import Foundation
import CryptoKit
import Security
import Darwin

// Deliberately separate from the daemon. No selector, role or private key
// import/export path. The only persistent secret is a System.keychain item.
private enum Failure: Error { case refusal }
private func check(_ ok: Bool) throws { if !ok { throw Failure.refusal } }
private func sha(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}
private func pin(_ value: String) -> Bool {
    value.wholeMatch(of: #/^[a-f0-9]{64}$/#) != nil && !value.allSatisfy { $0 == "0" }
}
private let service = "com.ynxweb4.browser.routeapproval"
private let issuer = "/Library/PrivilegedHelperTools/" + service
private let steward = service + ".managed-key"
private let directory = "/Library/Application Support/YNX/RouteApproval/managed"
private let manager = directory + "/ynx-managed-decision-key"
private let systemKeychain = "/Library/Keychains/System.keychain"

private struct Request {
    enum Command: String { case create, publish, inspect, ready, bind, verify, retire, finishRetirement, disarmPending }
    let command: Command
    let team: String
    let toolHash: String
    let decision: String
    let daemonHash: String
    let review: String
    let build: String

    init(_ args: [String]) throws {
        guard args.count == 7, let op = Command(rawValue: args[0]),
              args[1].wholeMatch(of: #/^[A-Z0-9]{10}$/#) != nil, pin(args[2]) else { throw Failure.refusal }
        (command,team,toolHash,decision,daemonHash,review,build) = (op,args[1],args[2],args[3],args[4],args[5],args[6])
        switch op {
        case .create, .inspect: try check(args[3...] == ["-","-","-","-"])
        case .publish, .ready: try check(pin(decision) && args[4...] == ["-","-","-"])
        default:
            try check(pin(decision) && pin(daemonHash) && pin(review) && review != decision &&
                      build.wholeMatch(of: #/^[1-9][0-9]{0,3}$/#) != nil)
        }
    }
    var pending: String { "pending-decision-v1." + team }
    var active: String { "decision-v1." + team }  // ApprovalSource.sign
    var retired: String { "retired-decision-v1." + team + "." + decision }
}

private func rejectACL(_ fd: Int32) throws {
    guard let acl = acl_get_fd_np(fd, ACL_TYPE_EXTENDED) else {
        try check(errno == ENOENT)
        return
    }
    defer { acl_free(UnsafeMutableRawPointer(acl)) }
    var entry: acl_entry_t?
    try check(acl_get_entry(acl, Int32(ACL_FIRST_ENTRY.rawValue), &entry) == -1 && errno == EINVAL)
}

// Check the actual root-owned inode and its containing hierarchy. Do not
// permit execution from a developer checkout or a writable signed copy.
private func protectedDirectory(_ path: String) throws -> Int32 {
    var parent = open("/", O_DIRECTORY | O_RDONLY | O_CLOEXEC)
    guard parent >= 0 else { throw Failure.refusal }
    var part = ""
    for name in path.split(separator: "/") {
        part += "/" + name
        let next = openat(parent,String(name),O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_DIRECTORY)
        close(parent)
        var st = stat()
        let trusted = part == "/Library" || part == "/Library/Application Support"
        guard next >= 0, fstat(next,&st) == 0, st.st_uid == 0,
              st.st_mode & 0o7002 == 0, st.st_mode & 0o020 == 0 || (trusted && st.st_gid == 80),
              !part.hasPrefix("/Library/Application Support/YNX/RouteApproval") ||
                (st.st_gid == 0 && st.st_mode & 0o777 == 0o700)
        else { if next >= 0 { close(next) }; throw Failure.refusal }
        if !trusted {
            do { try rejectACL(next) } catch { close(next); throw error }
        }
        parent = next
    }
    return parent
}
private func digestFile(_ path: String) throws -> String {
    let url = URL(fileURLWithPath:path)
    let folder = try protectedDirectory(url.deletingLastPathComponent().path)
    defer { close(folder) }
    let fd = openat(folder,url.lastPathComponent,O_RDONLY | O_CLOEXEC | O_NONBLOCK | O_NOFOLLOW)
    guard fd >= 0 else { throw Failure.refusal }
    defer { close(fd) }
    var a = stat(), b = stat()
    try rejectACL(fd)
    guard fstat(fd,&a) == 0, a.st_uid == 0, a.st_mode & 0o7022 == 0, a.st_mode & 0o100 != 0,
          a.st_mode & S_IFMT == S_IFREG, a.st_nlink == 1, (1...134217728).contains(a.st_size)
    else { throw Failure.refusal }
    let file = FileHandle(fileDescriptor:fd,closeOnDealloc:false)
    guard let data = try file.read(upToCount:Int(a.st_size)), data.count == a.st_size,
          fstatat(folder,url.lastPathComponent,&b,AT_SYMLINK_NOFOLLOW) == 0,
          a.st_dev == b.st_dev, a.st_ino == b.st_ino, a.st_size == b.st_size,
          a.st_ctimespec.tv_sec == b.st_ctimespec.tv_sec, a.st_ctimespec.tv_nsec == b.st_ctimespec.tv_nsec
    else { throw Failure.refusal }
    return sha(data)
}
private func signed(_ req: Request, own: Bool) throws {
    let id = own ? steward : service, path = own ? manager : issuer
    let expected = own ? req.toolHash : req.daemonHash
    let rule = "anchor apple generic and identifier \"\(id)\" and certificate leaf[subject.OU] = \"\(req.team)\" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"
    var requirement: SecRequirement?, code: SecStaticCode?, info: CFDictionary?
    guard try digestFile(path) == expected,
          SecRequirementCreateWithString(rule as CFString,[],&requirement) == errSecSuccess, let requirement,
          SecStaticCodeCreateWithPath(URL(fileURLWithPath:path) as CFURL,[],&code) == errSecSuccess, let code,
          SecStaticCodeCheckValidity(code,SecCSFlags(rawValue:kSecCSStrictValidate | kSecCSCheckAllArchitectures),requirement) == errSecSuccess,
          SecCodeCopySigningInformation(code,SecCSFlags(rawValue:kSecCSSigningInformation),&info) == errSecSuccess,
          let values = info as? [String:Any], let cd = values[kSecCodeInfoUnique as String] as? Data,
          values[kSecCodeInfoTeamIdentifier as String] as? String == req.team,
          try digestFile(path) == expected else { throw Failure.refusal }
    if own {
        var process: SecCode?, running: SecStaticCode?, ownInfo: CFDictionary?
        guard Bundle.main.executableURL?.path == manager,
              SecCodeCopySelf([], &process) == errSecSuccess, let process,
              SecCodeCheckValidity(process, [], requirement) == errSecSuccess,
              SecCodeCopyStaticCode(process,[],&running) == errSecSuccess, let running,
              SecCodeCopySigningInformation(running,SecCSFlags(rawValue:kSecCSSigningInformation),&ownInfo) == errSecSuccess,
              let record = ownInfo as? [String:Any], record[kSecCodeInfoUnique as String] as? Data == cd
        else { throw Failure.refusal }
    } else {
        guard let plist = values[kSecCodeInfoPList as String] as? [String:Any],
              plist["CFBundleIdentifier"] as? String == service, plist["CFBundleVersion"] as? String == req.build,
              plist["YNXReviewedTeamIdentifier"] as? String == req.team,
              plist["YNXDecisionPublicKeySHA256"] as? String == req.decision,
              plist["YNXReviewPublicKeySHA256"] as? String == req.review else { throw Failure.refusal }
    }
}

private func trustedDaemon(_ req: Request) throws -> SecTrustedApplication {
    try signed(req, own:false)
    var app: SecTrustedApplication?
    guard SecTrustedApplicationCreateFromPath(issuer,&app) == errSecSuccess, let app else { throw Failure.refusal }
    try signed(req, own:false)
    return app
}

private func applicationID(_ app: SecTrustedApplication) throws -> Data {
    var data: CFData?
    guard SecTrustedApplicationCopyData(app,&data) == errSecSuccess, let data,
          CFDataGetLength(data) > 0 else { throw Failure.refusal }
    return data as Data
}

private func verifyACL(_ access: SecAccess, _ allowed: SecTrustedApplication?) throws {
    // NULL in an ACL would allow everyone. Only an explicitly empty trusted
    // list or one entry naming the installed, verified daemon is acceptable.
    var list: CFArray?
    guard SecAccessCopyACLList(access,&list) == errSecSuccess, let all = list as? [SecACL] else {
        throw Failure.refusal
    }
    var entries = [SecACL]()
    for acl in all {
        guard let tags = SecACLCopyAuthorizations(acl) as? [String], !tags.isEmpty,
              !tags.contains(kSecACLAuthorizationAny as String) else { throw Failure.refusal }
        if tags.contains(kSecACLAuthorizationDecrypt as String) { entries.append(acl) }
    }
    try check(entries.count == 1)
    var applications: CFArray?, description: CFString?
    var selector = SecKeychainPromptSelector(rawValue:0)
    guard SecACLCopyContents(entries[0],&applications,&description,&selector) == errSecSuccess,
          let actual = applications, let apps = actual as? [SecTrustedApplication],
          CFArrayGetCount(actual) == apps.count else { throw Failure.refusal }
    if let allowed {
        guard apps.count == 1, try applicationID(apps[0]) == applicationID(allowed) else { throw Failure.refusal }
    } else { try check(apps.isEmpty) }
}

private func accessFor(_ allowed: SecTrustedApplication?) throws -> SecAccess {
    var access: SecAccess?
    // SecAccess.h: NULL would implicitly select the creating application.
    // An explicit empty CFArray selects no automatic reader. This is not
    // permanent inaccessibility to the authenticated keychain administrator.
    let list = (allowed.map { [$0] } ?? [SecTrustedApplication]()) as CFArray
    guard CFArrayGetCount(list) == (allowed == nil ? 0 : 1),
          SecAccessCreate("YNX managed online decision" as CFString, list, &access) == errSecSuccess,
          let access else { throw Failure.refusal }
    try verifyACL(access,allowed)
    return access
}


private struct Row {
    let item: SecKeychainItem
    let publicBytes: Data
    var digest: String { sha(publicBytes) }
    func verify(_ target: SecTrustedApplication?) throws {
        var acl: SecAccess?
        guard SecKeychainItemCopyAccess(item, &acl) == errSecSuccess, let acl else { throw Failure.refusal }
        try verifyACL(acl,target)
    }
    func replace(_ target: SecTrustedApplication?) throws {
        let replacement = try accessFor(target)
        try check(SecKeychainItemSetAccess(item,replacement) == errSecSuccess)
        try verify(target)
    }
    // Change only this item's account. Never request, read or rewrite its secret.
    func rename(to name: String) throws {
        var bytes = Array(name.utf8)
        let status = bytes.withUnsafeMutableBytes { raw -> OSStatus in
            // kSecAccountItemAttr = 'acct' in SecKeychainItem.h (not imported by Swift).
            var change = SecKeychainAttribute(tag:0x61636374,
                                             length:UInt32(raw.count),data:raw.baseAddress)
            return withUnsafeMutablePointer(to:&change) {
                var list = SecKeychainAttributeList(count:1,attr:$0)
                return SecKeychainItemModifyAttributesAndData(item,&list,0,nil)
            }
        }
        try check(status == errSecSuccess)
    }
}

private struct Store {
    let keychain: SecKeychain
    init() throws {
        var handle: SecKeychain?, status: SecKeychainStatus = 0
        guard SecKeychainSetUserInteractionAllowed(false) == errSecSuccess,
              SecKeychainOpen(systemKeychain,&handle) == errSecSuccess, let handle,
              SecKeychainGetStatus(handle,&status) == errSecSuccess,
              status & 7 == 7 else { throw Failure.refusal }
        keychain = handle
    }
    func read(_ account: String) throws -> Row? {
        let query: [CFString:Any] = [
            kSecClass:kSecClassGenericPassword,kSecAttrService:service,kSecAttrAccount:account,
            kSecMatchSearchList:[keychain],kSecMatchLimit:kSecMatchLimitAll,
            kSecReturnAttributes:true,kSecReturnRef:true,kSecUseAuthenticationUI:kSecUseAuthenticationUIFail
        ]
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary,&result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let records = result as? [[String:Any]], records.count == 1,
              let values = records.first, values[kSecAttrAccount as String] as? String == account,
              values[kSecAttrService as String] as? String == service,
              let pub = values[kSecAttrGeneric as String] as? Data, pub.count == 32, pub.contains(where: { $0 != 0 }),
              values[kSecAttrLabel as String] as? String == "YNX managed decision v1 " + sha(pub),
              let ref = values[kSecValueRef as String],
              CFGetTypeID(ref as CFTypeRef) == SecKeychainItemGetTypeID() else { throw Failure.refusal }
        _ = try Curve25519.Signing.PublicKey(rawRepresentation:pub)
        return Row(item:ref as! SecKeychainItem,publicBytes:pub)
    }
    func checked(_ account: String, digest: String, target: SecTrustedApplication?) throws -> Row {
        guard let row = try read(account), row.digest == digest else { throw Failure.refusal }
        try row.verify(target)
        return row
    }
    func create(_ pending: String) throws -> Row {
        let access = try accessFor(nil)
        let key = Curve25519.Signing.PrivateKey()
        let pub = key.publicKey.rawRepresentation
        // The public metadata is also recoverable if a public-file write fails.
        // No private blob ever crosses a pipe, command line, log or output file.
        var raw = key.rawRepresentation
        defer { raw.resetBytes(in:0..<raw.count) }
        try check(raw.count == 32)
        let status = raw.withUnsafeMutableBytes { buffer -> OSStatus in
            let secret = Data(bytesNoCopy:buffer.baseAddress!,count:buffer.count,deallocator:.none)
            let add: [CFString:Any] = [
                kSecClass:kSecClassGenericPassword,kSecAttrService:service,kSecAttrAccount:pending,
                kSecAttrLabel:"YNX managed decision v1 " + sha(pub),kSecAttrGeneric:pub,
                kSecUseKeychain:keychain,kSecAttrAccess:access,kSecValueData:secret
            ]
            return SecItemAdd(add as CFDictionary,nil)
        }
        try check(status == errSecSuccess)
        return try checked(pending,digest:sha(pub),target:nil)
    }
}

private func exportPublic(_ row: Row, directory: Int32) throws -> String {
    let dest = "decision-" + row.digest + ".pub"
    let temporary = ".public-" + UUID().uuidString
    let fd = openat(directory,temporary,O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW | O_WRONLY,0o600)
    guard fd >= 0 else { throw Failure.refusal }
    defer { close(fd) }
    var st = stat()
    try rejectACL(fd)
    guard fstat(fd,&st) == 0, st.st_uid == 0, st.st_gid == 0, st.st_nlink == 1,
          st.st_mode & 0o777 == 0o600 else { throw Failure.refusal }
    try FileHandle(fileDescriptor:fd,closeOnDealloc:false).write(contentsOf:row.publicBytes)
    guard fsync(fd) == 0, renameatx_np(directory,temporary,directory,dest,UInt32(RENAME_EXCL)) == 0,
          fsync(directory) == 0 else { throw Failure.refusal }
    return "PUBLIC_FILE_CREATED sha256=" + row.digest
}

private func confirm(_ req: Request) throws {
    guard isatty(STDIN_FILENO) == 1, isatty(STDERR_FILENO) == 1 else { throw Failure.refusal }
    let action = "AUTHORIZE " + req.command.rawValue + " " + (req.decision == "-" ? req.toolHash : req.decision)
    FileHandle.standardError.write(Data(("Confirm reviewed local action by typing " + action + "\n").utf8))
    try check(readLine() == action)
}

private func requireUnloaded(_ team: String) throws {
    // A stopped process in a still-loaded on-demand job is not a safe cutover.
    let job = "system/" + team + "." + service
    let p = Process(), pipe = Pipe()
    p.executableURL = URL(fileURLWithPath:"/bin/launchctl")
    p.arguments = ["print",job]
    p.environment = ["LC_ALL":"C","PATH":"/usr/bin:/bin"]
    p.standardOutput = FileHandle.nullDevice
    p.standardError = pipe
    try p.run()
    let bytes = pipe.fileHandleForReading.readDataToEndOfFile()
    p.waitUntilExit()
    let message = String(decoding:bytes,as:UTF8.self)
    guard p.terminationReason == .exit, p.terminationStatus == 113,
          message.contains("Could not find service"), message.contains(team + "." + service) else {
        throw Failure.refusal
    }
}

private func present(_ dir: Int32, _ name: String) -> Bool {
    var st = stat()
    return fstatat(dir,name,&st,AT_SYMLINK_NOFOLLOW) == 0 || errno != ENOENT
}

private func writeMarker(_ dir: Int32, _ name: String, _ value: String) throws {
    let fd = openat(dir,name,O_CREAT | O_WRONLY | O_EXCL | O_NOFOLLOW | O_CLOEXEC,0o600)
    guard fd >= 0 else { throw Failure.refusal }
    defer { close(fd) }
    try rejectACL(fd)
    try FileHandle(fileDescriptor:fd,closeOnDealloc:false).write(contentsOf:Data(value.utf8))
    try check(fsync(fd) == 0 && fsync(dir) == 0)
}

private func advancing(_ req: Request) -> Bool {
    [.create,.bind,.publish].contains(req.command)
}

private func checkPending(_ dir: Int32, _ req: Request) throws {
    guard advancing(req) else { return }
    for name in ["issuer-transition.json","key-transition.json",
                 "tor-scope-transition.json","nym-scope-transition.json"] {
        try check(!present(dir,name))
    }
}

@main private enum ManagedDecisionKey {
    static func main() {
        var started = false
        do {
            let req = try Request(Array(CommandLine.arguments.dropFirst()))
            try check(geteuid() == 0 && getuid() == 0 && getgid() == 0 && getegid() == 0)
            umask(0o077)
            try signed(req,own:true)
            let dir = try protectedDirectory(directory)
            defer { close(dir) }
            // The installer holds the directory lock across its read-only
            // verification and the following launchd transaction.
            let writes = ![Request.Command.inspect,.verify,.ready].contains(req.command)
            if writes {
                try check(flock(dir,LOCK_EX | LOCK_NB) == 0)
                try checkPending(dir,req)
                try confirm(req)
            }
            try signed(req,own:true)
            if writes && req.command != .publish {
                try requireUnloaded(req.team)
            }
            let storage = try Store()
            let transaction = "key-" + UUID().uuidString
            var marker: String?
            func beginChange() throws {
                try checkPending(dir,req)
                started = true
                let path = present(dir,"key-transition.json") ? transaction + ".protecting" : "key-transition.json"
                // A protective change never consumes an older UNKNOWN.
                if advancing(req) { try check(path == "key-transition.json") }
                let value = "{\"action\":\"\(req.command.rawValue)\",\"transaction\":\"\(transaction)\"}"
                try writeMarker(dir,path,value)
                marker = path
                if !present(dir,"issuer-paused.json") {
                    try writeMarker(dir,"issuer-paused.json","P05_PAUSED_V1")
                }
            }
            let result: String
            switch req.command {
            case .inspect:
                let pending = try storage.read(req.pending), active = try storage.read(req.active)
                result = "METADATA_ONLY pending=" + (pending?.digest ?? "absent") + " active=" + (active?.digest ?? "absent")
            case .ready:
                guard try storage.read(req.active) == nil, try storage.read(req.retired) == nil else { throw Failure.refusal }
                _ = try storage.checked(req.pending,digest:req.decision,target:nil)
                result = "PENDING_NO_AUTOMATIC_READER"
            case .create:
                guard try storage.read(req.active) == nil, try storage.read(req.pending) == nil else { throw Failure.refusal }
                try beginChange()
                result = try exportPublic(storage.create(req.pending),directory:dir)
            case .publish:
                guard try storage.read(req.active) == nil else { throw Failure.refusal }
                let row = try storage.checked(req.pending,digest:req.decision,target:nil)
                started = true
                result = try exportPublic(row,directory:dir)
            case .verify:
                let daemon = try trustedDaemon(req)
                guard try storage.read(req.pending) == nil, try storage.read(req.retired) == nil else { throw Failure.refusal }
                _ = try storage.checked(req.active,digest:req.decision,target:daemon)
                result = "ACTIVE_METADATA_AND_ACL_VERIFIED"
            case .bind:
                let daemon = try trustedDaemon(req)
                guard try storage.read(req.active) == nil, try storage.read(req.retired) == nil else { throw Failure.refusal }
                let candidate = try storage.checked(req.pending,digest:req.decision,target:nil)
                try beginChange()
                // Never put the key in the live slot with the temporary ACL.
                try candidate.replace(daemon)
                try signed(req,own:false)
                try candidate.rename(to:req.active)
                guard try storage.read(req.pending) == nil else { throw Failure.refusal }
                _ = try storage.checked(req.active,digest:req.decision,target:daemon)
                try signed(req,own:false)
                result = "BOUND_AND_ACL_VERIFIED"
            case .disarmPending:
                let daemon = try trustedDaemon(req)
                guard try storage.read(req.active) == nil, try storage.read(req.retired) == nil else { throw Failure.refusal }
                let candidate = try storage.checked(req.pending,digest:req.decision,target:daemon)
                try beginChange()
                try candidate.replace(nil)
                _ = try storage.checked(req.pending,digest:req.decision,target:nil)
                result = "PENDING_NO_AUTOMATIC_READER"
            case .retire, .finishRetirement:
                let daemon = try trustedDaemon(req)
                guard try storage.read(req.pending) == nil, try storage.read(req.retired) == nil else { throw Failure.refusal }
                // A failed rename after the no-reader ACL was installed has a
                // distinct, manually reconciled path. Never retry retire blindly.
                let old = try storage.checked(req.active,digest:req.decision,target:req.command == .retire ? daemon : nil)
                try beginChange()
                if req.command == .retire { try old.replace(nil) }
                try old.rename(to:req.retired)
                guard try storage.read(req.active) == nil else { throw Failure.refusal }
                _ = try storage.checked(req.retired,digest:req.decision,target:nil)
                result = "RETIRED_NO_AUTOMATIC_READER"
            }
            if let marker {
                guard renameatx_np(dir,marker,dir,transaction + ".json",UInt32(RENAME_EXCL)) == 0,
                      fsync(dir) == 0 else { throw Failure.refusal }
            }
            print(result)
        } catch {
            FileHandle.standardError.write(Data((started ? "UNKNOWN\n" : "REFUSED\n").utf8))
            exit(started ? 2 : 1)
        }
    }
}
