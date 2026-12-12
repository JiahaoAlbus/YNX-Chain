import Foundation

@main enum BackendEvidenceProbe {
    static func main() throws {
        guard CommandLine.arguments.count <= 2 else { throw CocoaError(.fileReadInvalidFileName) }
        let metrics: [String: Any], body: Data, url: URL
        if CommandLine.arguments.count == 2 {
            let old = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
            metrics = try JSONSerialization.jsonObject(with: Data(contentsOf: old.appendingPathComponent("ddg.curl.json"))) as! [String: Any]
            body = try Data(contentsOf: old.appendingPathComponent("ddg.body"))
            url = URL(string: metrics["url_effective"] as! String)!
        } else {
            // Deliberately synthetic and minimal: CI needs no local browsing/evidence or network.
            metrics = ["http_code": 200, "proxy_used": true, "remote_ip": "127.0.0.1", "ssl_verify_result": 0]
            body = Data("<html data-errorpage=\"true\"><title>Synthetic service refusal fixture</title></html>".utf8)
            url = URL(string: "https://duckduckgo.com/static-pages/home-error/418.html")!
        }
        precondition(TorBackendResponse.classify(exit: 0, metrics: metrics, url: url, body: body, routeReady: true) == "service-refused", "real HTTP200/error418 regression")
        precondition(!TorBackendResponse.hasSearchResult(body), "real error page is not result proof")
        let normal = URL(string: "https://duckduckgo.com/?q=YNX")!
        precondition(TorBackendResponse.classify(exit: 0, metrics: metrics, url: normal, body: body, routeReady: false) == "route-lost")
        precondition(TorBackendResponse.classify(exit: 97, metrics: [:], url: normal, body: Data(), routeReady: true) == "socks-connect-failed")
        precondition(TorBackendResponse.classify(exit: 60, metrics: [:], url: normal, body: Data(), routeReady: true) == "tls-failed")
        precondition(TorBackendResponse.classify(exit: 28, metrics: [:], url: normal, body: Data(), routeReady: true) == "timeout")
        precondition(TorBackendResponse.redirect("http://duckduckgo.com/", from: normal) == nil)
        precondition(TorBackendResponse.redirect("https://127.0.0.1/", from: normal) == nil)
        precondition(TorBackendResponse.redirect("https://duckduckgo.com.evil.test/", from: normal) == nil)
        precondition(TorBackendResponse.redirect("https://user@duckduckgo.com/", from: normal) == nil)
        precondition(TorBackendResponse.redirect("/static-pages/home-error/418.html", from: normal).map { TorBackendResponse.serviceRefusal(url: $0, body: Data()) } == true)
        precondition(!TorBackendResponse.hasSearchResult(Data("<a href='https://example.com/'>About</a>".utf8)))
        precondition(TorBackendResponse.hasSearchResult(Data("<a class='result__a' href='https://example.com/'>Example</a>".utf8)))
        precondition(TorBackendResponse.hasSearchResult(Data("<a href='https://example.com/' data-testid='result-title-a'>Example</a>".utf8)))
        precondition(TorBackendResponse.stylesheet(in: Data("<link rel='stylesheet' href='https://evil.test/x.css'><link rel='stylesheet' href='/good.css'>".utf8), base: normal)?.absoluteString == "https://duckduckgo.com/good.css")
        var good: [String: Any] = ["http_code": 200, "proxy_used": true, "remote_ip": "127.0.0.1", "ssl_verify_result": 0]
        precondition(TorBackendResponse.classify(exit: 0, metrics: good, url: normal, body: Data("ok".utf8), routeReady: true) == "https-body-received")
        good["proxy_used"] = false
        precondition(TorBackendResponse.classify(exit: 0, metrics: good, url: normal, body: Data("ok".utf8), routeReady: true) == "proxy-or-tls-evidence-missing")
        print("PASS 17 backend evidence checks; \(CommandLine.arguments.count == 2 ? "original real HTTP200/error418 receipt" : "synthetic CI refusal fixture"); no process/network/profile access")
    }
}
