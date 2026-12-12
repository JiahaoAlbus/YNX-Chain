import CryptoKit
import Foundation
import WebKit

/// Explicit QA suites use WebKit's named persistent stores, rather than the
/// ordinary user's default store. A suite keeps the same store across launches.
@MainActor enum BrowserProfileWebsiteDataStore {
    static func identifier(profileSuite: String?) -> UUID? {
        guard let profileSuite else { return nil }
        var bytes = Array(SHA256.hash(data: Data(
            ("com.ynxweb4.browser.qa-profile-webkit.v1\u{0}" + profileSuite).utf8
        )).prefix(16))
        // A nonzero, namespaced UUID; the suite itself is never a filesystem path.
        bytes[6] = (bytes[6] & 0x0f) | 0x80
        bytes[8] = (bytes[8] & 0x3f) | 0x80
        return UUID(uuid: (bytes[0], bytes[1], bytes[2], bytes[3],
                           bytes[4], bytes[5], bytes[6], bytes[7],
                           bytes[8], bytes[9], bytes[10], bytes[11],
                           bytes[12], bytes[13], bytes[14], bytes[15]))
    }

    static func ordinary(profileSuite: String?) -> WKWebsiteDataStore {
        guard let identifier = identifier(profileSuite: profileSuite) else { return .default() }
        return WKWebsiteDataStore(forIdentifier: identifier)
    }
}
