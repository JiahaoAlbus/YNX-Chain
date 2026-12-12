import XCTest
import CryptoKit
@testable import YNXBrowserCore

final class BundledNymSupplyTests: XCTestCase {
    private let files = ["keys.private_identity_key_file":"private_identity.pem", "keys.public_identity_key_file":"public_identity.pem", "keys.private_encryption_key_file":"private_encryption.pem", "keys.public_encryption_key_file":"public_encryption.pem", "keys.ack_key_file":"ack_key.pem", "credentials_database":"credentials_database.db", "credential_requests_database":"credential_requests.db", "reply_surb_database":"persistent_reply_store.sqlite", "gateway_registrations":"gateways_registrations.sqlite"]
    private func hash(_ bytes: Data) -> String { SHA256.hash(data: bytes).map { String(format:"%02x",$0) }.joined() }
    private func temporary() throws -> URL {
        let base = ProcessInfo.processInfo.environment["YNX_NYM_TEST_WORK_ROOT"].map { URL(fileURLWithPath:$0) } ?? FileManager.default.temporaryDirectory
        let root = base.appendingPathComponent(UUID().uuidString).resolvingSymlinksInPath()
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories:true, attributes:[.posixPermissions:0o700]); return root
    }
    private var manifest: URL {
        URL(fileURLWithPath:#filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("privacy-routing/nym/bundled-supply-manifest.json")
    }
    func testPinnedManifestAndNoCachedDirectoryOrOfficialOriginalClaim() throws {
        let data = try Data(contentsOf:manifest); try BundledNymSupply.validateManifest(data)
        let original = try JSONSerialization.jsonObject(with:data) as! [String:Any]
        for (key,value) in [("artifactClass","OFFICIAL_ORIGINAL"),("runtimeFile","../../profile/keys"),("runtimeSHA256",String(repeating:"0",count:64))] {
            var invalid=original; invalid[key]=value
            XCTAssertThrowsError(try BundledNymSupply.validateManifest(JSONSerialization.data(withJSONObject:invalid)))
        }
        var cached=original; cached["directoryEpoch"]=34700
        XCTAssertThrowsError(try BundledNymSupply.validateManifest(JSONSerialization.data(withJSONObject:cached)))
    }
    func testV2PinsClosedResolverContractAndPreservesOriginalLockProvenance() throws {
        let value = try JSONSerialization.jsonObject(with: Data(contentsOf: manifest)) as! [String: Any]
        XCTAssertEqual(value["schema"] as? String, "YNX_BUNDLED_NYM_SUPPLY_V2")
        XCTAssertEqual(value["runtimeContract"] as? String, "ynx-protected-numeric-v2")
        if let team = BundledNymBuildPins.team {
            XCTAssertEqual(value["sourceFileCount"] as? Int, 6612)
            XCTAssertEqual(value["preSignRuntimeSHA256"] as? String, "bfcf8838bf48e452917d543554c5366c750c10ccd4bd2619b5d038a10bf0a928")
            XCTAssertEqual(value["runtimeTeamIdentifier"] as? String, team)
            XCTAssertNotEqual(BundledNymSupply.runtimeSHA256, value["preSignRuntimeSHA256"] as? String)
        } else {
            XCTAssertEqual(value["sourceFileCount"] as? Int, 6611)
            XCTAssertEqual(value["runtimeSHA256"] as? String, "9cf0324880bdb8d8b8909581c81b91f750174b6ff0569e4f5270426c0dacb5a6")
        }
        XCTAssertNotEqual(value["cargoLockSHA256"] as? String, "467c16dec695795084b23a28d76411b3955f993fb9cf17965ee5825faacfa695")
    }
    func testDedicatedNamespaceNeverSelectsHistoricalB1OrTraversal() {
        for id in ["ynx-route-free-test-20261031-b1","ynx-route-test","../../keys","ynx-route-bundled-not-a-uuid"] {
            XCTAssertThrowsError(try NymDedicatedProfile(id:id,configSHA256:String(repeating:"a",count:64)))
        }
    }
    private func profile(_ parent: URL, replacement: String? = nil) throws -> (NymDedicatedProfile,URL) {
        let id="ynx-route-bundled-"+UUID().uuidString.lowercased(); let root=parent.appendingPathComponent(id)
        for dir in [root,root.appendingPathComponent("data"),root.appendingPathComponent("config")] {
            try FileManager.default.createDirectory(at:dir,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
        }
        var text="[core.client]\nid = '\(id)'\n[storage_paths]\n"
        for (key,name) in files.sorted(by:{$0.key<$1.key}) {
            let value=(key=="keys.private_identity_key_file" ? replacement : nil) ?? root.appendingPathComponent("data/\(name)").path
            text += "\(key) = '\(value)'\n"
            let file=root.appendingPathComponent("data/\(name)")
            // Public parser/permission fixtures only. No key generation, B1 read or Nym init.
            try Data("PUBLIC NON-KEY VALIDATION FIXTURE".utf8).write(to:file)
            try FileManager.default.setAttributes([.posixPermissions:0o600],ofItemAtPath:file.path)
        }
        let bytes=Data(text.utf8),config=root.appendingPathComponent("config/config.toml");try bytes.write(to:config)
        try FileManager.default.setAttributes([.posixPermissions:0o600],ofItemAtPath:config.path)
        return (try NymDedicatedProfile(id:id,configSHA256:hash(bytes)),root)
    }
    func testProfileValidationIsReadOnlyAndCannotReferenceOtherIdentity() throws {
        let root=try temporary();defer{try? FileManager.default.removeItem(at:root)}
        let (valid,profileRoot)=try profile(root);let config=profileRoot.appendingPathComponent("config/config.toml");let before=try Data(contentsOf:config)
        try BundledNymSupply.validateProfile(valid,profilesRoot:root)
        XCTAssertEqual(try Data(contentsOf:config),before)
        let (outside,_)=try profile(root,replacement:"/unread/ynx-route-free-test-20261031-b1/private_identity.pem")
        XCTAssertThrowsError(try BundledNymSupply.validateProfile(outside,profilesRoot:root))
    }
    func testProfileRejectsLoosePermissionAndSymlinkWithoutReadingKeyBody() throws {
        let root=try temporary();defer{try? FileManager.default.removeItem(at:root)}
        let (profile,dir)=try profile(root);let key=dir.appendingPathComponent("data/private_identity.pem")
        try FileManager.default.setAttributes([.posixPermissions:0o644],ofItemAtPath:key.path)
        XCTAssertThrowsError(try BundledNymSupply.validateProfile(profile,profilesRoot:root))
        try FileManager.default.removeItem(at:key);try FileManager.default.createSymbolicLink(atPath:key.path,withDestinationPath:"/unread/synthetic-key")
        XCTAssertThrowsError(try BundledNymSupply.validateProfile(profile,profilesRoot:root))
    }
    func testDanglingOptionalDatabaseSymlinkCannotEscapeProfile() throws {
        let root=try temporary();defer{try? FileManager.default.removeItem(at:root)}
        let (profile,dir)=try profile(root)
        let database=dir.appendingPathComponent("data/credentials_database.db")
        try FileManager.default.removeItem(at:database)
        let absent=root.appendingPathComponent("outside-must-not-be-created.db")
        try FileManager.default.createSymbolicLink(atPath:database.path,withDestinationPath:absent.path)
        XCTAssertFalse(FileManager.default.fileExists(atPath:database.path))
        XCTAssertThrowsError(try BundledNymSupply.validateProfile(profile,profilesRoot:root))
        XCTAssertFalse(FileManager.default.fileExists(atPath:absent.path))
    }
    func testResourceLayoutRejectsKeyMaterialAndSymlink() throws {
        let root=try temporary();defer{try? FileManager.default.removeItem(at:root)}
        for name in BundledNymSupply.resourceNames {try Data("fixture".utf8).write(to:root.appendingPathComponent(name))}
        try BundledNymSupply.validateLayout(root)
        let key=root.appendingPathComponent("private_identity.pem");try Data("PUBLIC FIXTURE".utf8).write(to:key)
        XCTAssertThrowsError(try BundledNymSupply.validateLayout(root));try FileManager.default.removeItem(at:key)
        let manifest=root.appendingPathComponent("manifest.json");try FileManager.default.removeItem(at:manifest)
        try FileManager.default.createSymbolicLink(atPath:manifest.path,withDestinationPath:"/unread/manifest")
        XCTAssertThrowsError(try BundledNymSupply.validateLayout(root))
    }
    private func signedFixture(_ root: URL) throws -> URL {
        guard let source=ProcessInfo.processInfo.environment["YNX_NYM_SUPPLY_TEST_DIRECTORY"] else {throw XCTSkip("Actual fixed Nym supply not supplied to this offline artifact test")}
        let app=root.appendingPathComponent("SupplyFixture.app"),contents=app.appendingPathComponent("Contents"),mac=contents.appendingPathComponent("MacOS")
        try FileManager.default.createDirectory(at:mac,withIntermediateDirectories:true)
        try FileManager.default.createDirectory(at:contents.appendingPathComponent("Resources"),withIntermediateDirectories:true)
        try FileManager.default.copyItem(at:URL(fileURLWithPath:source),to:app.appendingPathComponent(BundledNymSupply.resourcePath))
        try FileManager.default.copyItem(at:URL(fileURLWithPath:"/usr/bin/true"),to:mac.appendingPathComponent("SupplyTestHost"))
        let info:[String:Any]=["CFBundleIdentifier":"com.ynx.tests.nymsupply","CFBundleExecutable":"SupplyTestHost","CFBundlePackageType":"APPL","CFBundleVersion":"1"]
        try PropertyListSerialization.data(fromPropertyList:info,format:.xml,options:0).write(to:contents.appendingPathComponent("Info.plist"))
        let signer=Process();signer.executableURL=URL(fileURLWithPath:"/usr/bin/codesign");signer.arguments=["--force","--sign","-",app.path]
        signer.standardOutput=FileHandle.nullDevice;signer.standardError=FileHandle.nullDevice;try signer.run();signer.waitUntilExit();XCTAssertEqual(signer.terminationStatus,0)
        return app
    }
    func testRealPinnedRuntimeWithinLocallySignedFixtureAndPackageIdentityMismatch() throws {
        let root=try temporary();defer{try? FileManager.default.removeItem(at:root)}
        let app=try signedFixture(root),identity=try BundledNymSupply.signatureIdentity(at:app)
        let supply=try BundledNymSupply.load(application:app,expectedPackageIdentity:identity)
        XCTAssertEqual(supply.artifactClass,"YNX_NYM_OVERLAY_NOT_OFFICIAL_ORIGINAL")
        XCTAssertEqual(try Data(contentsOf:supply.executable).count,BundledNymSupply.runtimeBytes)
        let wrong=try NymCodeSignatureIdentity(identifier:identity.identifier,codeDirectoryHash:String(repeating:"0",count:40),teamIdentifier:identity.teamIdentifier)
        XCTAssertThrowsError(try BundledNymSupply.load(application:app,expectedPackageIdentity:wrong))
        let profile=try NymDedicatedProfile(id:"ynx-route-bundled-"+UUID().uuidString.lowercased(),configSHA256:String(repeating:"a",count:64))
        let stale=NymLatestDirectoryInput(basic:Data(),described:Data(),epoch:Data(),receivedAt:Date().addingTimeInterval(-121))
        XCTAssertThrowsError(try supply.makePlan(profile:profile,latestDirectory:stale,port:1087)) {XCTAssertEqual($0 as? BundledNymSupplyError,.staleDirectory)}
    }
    func testResourceTamperingAfterSigningNeverLoads() throws {
        let root=try temporary();defer{try? FileManager.default.removeItem(at:root)}
        let app=try signedFixture(root),identity=try BundledNymSupply.signatureIdentity(at:app)
        try Data("tampered".utf8).write(to:app.appendingPathComponent(BundledNymSupply.resourcePath+"/manifest.json"))
        XCTAssertThrowsError(try BundledNymSupply.load(application:app,expectedPackageIdentity:identity))
    }
}
