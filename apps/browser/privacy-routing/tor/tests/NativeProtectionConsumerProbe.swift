import Foundation
import WebKit
import YNXBrowserCore

/// Consumer preflight only. It never creates a WKWebView, route child, XPC connection or window.
@main enum NativeProtectionConsumerProbe {
    @MainActor static func main() throws {
        let endpoint = try PrivacyRouteEndpoint(port: 19150)
        let fixtureAdmission = RoutedPlatformIsolationAdmission(permitsWebContent: true, reason: "Internal negative consumer fixture only")
        do {
            _ = try TorRoutedWebViewFactory.makeWebView(endpoint: endpoint, admission: fixtureAdmission)
            preconditionFailure("Missing control client created WebKit")
        } catch TorPlatformError.webKitIsolationNotVerified {}
        let config = try RoutedIsolationConfiguration(teamIdentifier: "FIXTURE001", mode: .tor, runID: "native-consumer", epoch: UUID(), expectedBrowserSHA256: String(repeating: "a", count: 64))
        let client = RoutedIsolationClient(configuration: config, onLeaseLost: { _ in })
        do {
            _ = try TorRoutedWebViewFactory.makeWebView(endpoint: endpoint, admission: fixtureAdmission, protection: client)
            preconditionFailure("Idle control client created WebKit")
        } catch ProtectionLeaseFailure.heartbeatExpired {}
        do {
            _ = try BrowserRouteProtection(mode: .tor, onLeaseLost: { _ in })
            preconditionFailure("Unsigned CLI constructed the Native route bridge")
        } catch ProtectionLeaseFailure.signingNotConfigured {}
        precondition(!RoutedPlatformIsolationAdmission.current.permitsWebContent)
        // Optional delegate methods can silently fall back to WebKit's permissive redirect
        // default. Verify actual Objective-C dispatch without constructing a page or WebKit.
        precondition(RoutedBrowserPage.instancesRespond(to: #selector(WKDownloadDelegate.download(_:willPerformHTTPRedirection:newRequest:decisionHandler:))))
        precondition(RoutedBrowserPage.instancesRespond(to: #selector(WKDownloadDelegate.download(_:didReceive:completionHandler:))))
        print("PASS Native preflight3 + actual download delegate selectors2; production gate remains false; no WebKit/process/XPC created")
    }
}
