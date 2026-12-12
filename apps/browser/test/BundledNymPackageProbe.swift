import Foundation

/// Reads the packaging owner's external receipt, then validates the actual sealed app resources.
/// No app/backend is launched; these signatures are QA identities, never platform admission.
@main enum BundledNymPackageProbe {
    static func main() throws {
        guard CommandLine.arguments.count == 2,
              let receipt = try JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))) as? [String: Any],
              let application = receipt["application"] as? String,
              let identities = receipt["codeSignatures"] as? [String: [String: Any]],
              let bundled = receipt["bundledBackends"] as? [String: Any] else { throw CocoaError(.fileReadCorruptFile) }
        guard bundled["nym"] != nil else { print("NOT_RUN Nym resource intake: no offline supply requested for this package"); return }
        for (role, path) in [("ordinary", application), ("nym", application + "/Contents/Helpers/YNX Nym Route.app")] {
            guard let fields = identities[role], let identifier = fields["identifier"] as? String, let hash = fields["codeDirectoryHash"] as? String else { throw CocoaError(.fileReadCorruptFile) }
            let expected = try NymCodeSignatureIdentity(identifier: identifier, codeDirectoryHash: hash, teamIdentifier: fields["teamIdentifier"] as? String)
            let supply = try BundledNymSupply.load(application: URL(fileURLWithPath: path), expectedPackageIdentity: expected)
            precondition(supply.artifactClass == "YNX_NYM_OVERLAY_NOT_OFFICIAL_ORIGINAL")
        }
        precondition(!RoutedPlatformIsolationAdmission.current.permitsWebContent)
        print("PASS actual ordinary/Nym helper sealed resource intake against packaging receipt; no keys/profile/backend/network accessed")
    }
}
