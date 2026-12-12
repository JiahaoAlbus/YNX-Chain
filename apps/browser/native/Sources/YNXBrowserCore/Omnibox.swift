import Foundation

public enum BrowserOmniboxError: Error, Equatable {
    case emptyInput, unsafeScheme, invalidURL, invalidProvider
}

public struct BrowserSearchProvider: Codable, Equatable, Sendable {
    public let name: String
    public let template: String
    public static let duckDuckGo = try! BrowserSearchProvider(name: "DuckDuckGo", template: "https://duckduckgo.com/?q={query}")


    public enum Scope: String, Sendable {
        case standard, tor, nym, nymTor
        // A preference namespace does not confer network capability.
        public var torSearch: Bool { self == .tor || self == .nymTor }
    }
    // DuckDuckGo publishes this v3 hostname in its own help source:
    // https://raw.githubusercontent.com/duckduckgo/duckduckgo-help-pages/master/_docs/privacy/no-tracking.md
    public static let duckOnionHost = "duckduckgogg42xjoc72x3sjasowoarfbgcmvfimaftt6twagswzczad.onion"
    public static let duckOnion = try! Self(name: "DuckDuckGo · onion", template: "https://\(duckOnionHost)/?q={query}")
    public static let bing = try! Self(name: "Bing", template: "https://www.bing.com/search?q={query}")
    public static let google = try! Self(name: "Google", template: "https://www.google.com/search?q={query}")
    public static let yandex = try! Self(name: "Yandex", template: "https://yandex.com/search/?text={query}")

    public static func builtins(for scope: Scope) -> [Self] {
        (scope.torSearch ? [.duckOnion] : []) + [.duckDuckGo, .bing, .google, .yandex]
    }

    public init(name: String, template: String) throws {
        let token = "{query}"
        guard !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              template.components(separatedBy: token).count == 2,
              template.rangeOfCharacter(from: .whitespacesAndNewlines) == nil,
              // Parse a URL-valid spelling of the token. Raw braces make Foundation repair
              // the entire string, which can double-escape an existing %71 query name and
              // hide its collision with q. Substitution below preserves the original template.
              let parts = URLComponents(string: template.replacingOccurrences(of: token, with: "%7Bquery%7D")),
              parts.scheme?.lowercased() == "https", let host = parts.host, !host.isEmpty,
              parts.user == nil, parts.password == nil, parts.fragment == nil,
              // Require the literal placeholder in the original URL. A static percent-encoded
              // token must never authorize interpolation in a path or another parameter.
              let query = template.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false).dropFirst().first,
              query.split(separator: "&").contains(where: { item in
                  guard let equals = item.firstIndex(of: "=") else { return false }
                  return item[item.index(after: equals)...] == token
              }),
              let queryItems = parts.queryItems,
              queryItems.filter({ $0.value == token }).count == 1,
              queryItems.allSatisfy({ !$0.name.isEmpty && !$0.name.contains(token) }),
              Set(queryItems.map(\.name)).count == queryItems.count,
              parts.port.map({ (1...65535).contains($0) }) ?? true else {
            throw BrowserOmniboxError.invalidProvider
        }
        self.name = name
        self.template = template
    }

    private enum CodingKeys: String, CodingKey { case name, template }

    /// Saved preferences cross the same validation boundary as an explicit user selection.
    /// Synthesized decoding would otherwise bypass the HTTPS/template initializer above.
    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        try self.init(name: values.decode(String.self, forKey: .name),
                      template: values.decode(String.self, forKey: .template))
    }

    public var destinationHost: String { URLComponents(string: template)?.host ?? "" }

    public func searchURL(_ query: String) throws -> URL {
        let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~")
        guard let encoded = query.addingPercentEncoding(withAllowedCharacters: allowed),
              let url = URL(string: template.replacingOccurrences(of: "{query}", with: encoded)) else {
            throw BrowserOmniboxError.invalidProvider
        }
        return url
    }
}

public enum BrowserOmnibox {
    public static let localSearchDefaultPort: UInt16 = 4318

    /// The process listening on a local search port can change after a window closes.
    /// Preserve the tab but never resend a saved query to a new listener automatically.
    public static func requiresLocalSearchConfirmation(_ url: URL) -> Bool {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.scheme?.lowercased() == "http", parts.host == "127.0.0.1",
              parts.path == "/" || parts.path.isEmpty else { return false }
        return parts.queryItems?.contains(where: { $0.name == "q" }) == true
    }

    /// Ordinary address fields accept a bare website as well as search words.
    public static func resolveAddressBarInput(_ input: String, provider: BrowserSearchProvider = .duckDuckGo,
                                              localSearchPort: UInt16? = nil) throws -> (url: URL, isSearch: Bool) {
        try resolve(input, provider: provider, allowTorOnion: false, recognizeBareAddress: true,
                    localSearchPort: localSearchPort)
    }

    public static func resolveOmnibox(_ input: String, provider: BrowserSearchProvider = .duckDuckGo,
                                      allowTorOnion: Bool = false) throws -> URL {
        try resolve(input, provider: provider, allowTorOnion: allowTorOnion, recognizeBareAddress: false).url
    }

    /// Local classification only, including onion authorities pasted into text.
    /// Never send a private hostname to suggestions, local search or a third party.
    public static func isOnionInput(_ input: String) -> Bool {
        // Tolerate a stray '%' elsewhere in pasted text without missing an encoded separator.
        let normalized = input.replacingOccurrences(of: #"%(?![0-9A-Fa-f]{2})"#, with: "%25", options: .regularExpression)
        let text = (normalized.removingPercentEncoding ?? input).precomposedStringWithCompatibilityMapping
        return text.range(of: #"[.。．｡]onion(?=$|[^A-Za-z0-9_-])"#, options: [.regularExpression, .caseInsensitive]) != nil
    }

    private static func resolve(_ input: String, provider: BrowserSearchProvider, allowTorOnion: Bool,
                                recognizeBareAddress: Bool, localSearchPort: UInt16? = nil) throws -> (url: URL, isSearch: Bool) {
        let value = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty else { throw BrowserOmniboxError.emptyInput }
        // Consume onion-shaped address input before the search-provider branch.
        let address = value.split(whereSeparator: \.isWhitespace).first.map(String.init) ?? value
        let onionAddress: String
        if address.range(of: "^[A-Za-z][A-Za-z0-9+.-]*://", options: .regularExpression) != nil {
            onionAddress = address
        } else if address.hasPrefix("//") {
            onionAddress = "http:" + address
        } else {
            onionAddress = "http://" + address
        }
        let authority = onionAddress.range(of: "://").flatMap { separator in
            onionAddress[separator.upperBound...].split(whereSeparator: { "/?#\\".contains($0) }).first
        } ?? ""
        let authorityHost = authority.split(whereSeparator: { ":@".contains($0) }).first.map(String.init) ?? ""
        let candidate = URLComponents(string: onionAddress)
        if isOnionHost(candidate?.host) || isOnionHost(authorityHost.removingPercentEncoding ?? authorityHost) {
            guard allowTorOnion, address == value, let candidate, isOnionHost(candidate.host), let url = candidate.url,
                  isNavigable(url, allowTorOnion: true) else { throw BrowserOmniboxError.invalidURL }
            return (url, false)
        }
        guard !isOnionInput(value) else { throw BrowserOmniboxError.invalidURL }
        if recognizeBareAddress {
            let hasAuthorityPrefix = value.hasPrefix("//")
            let address = hasAuthorityPrefix ? value.dropFirst(2) : value[...]
            if let site = try inferredHTTPSURL(address, hasAuthorityPrefix: hasAuthorityPrefix) {
                return (site, false)
            }
            // A pasted network-path reference can contain private paths or credentials.
            // An invalid authority must not turn the entire reference into a search.
            if hasAuthorityPrefix { throw BrowserOmniboxError.invalidURL }
        }
        var isSearchModifier = false
        if let colon = value.firstIndex(of: ":") {
            let prefix = String(value[..<colon])
            // Explicit search modifiers are query text, not URL schemes. Keep
            // their entire value in the provider's existing percent encoder.
            // A scheme-shaped spelling still follows the strict URL path.
            isSearchModifier = ["site", "filetype", "intitle", "inurl"].contains(prefix.lowercased())
                && !value[value.index(after: colon)...].hasPrefix("//")
            if !isSearchModifier, prefix.range(of: "^[A-Za-z][A-Za-z0-9+.-]*$", options: .regularExpression) != nil {
                guard ["http", "https"].contains(prefix.lowercased()) else { throw BrowserOmniboxError.unsafeScheme }
                guard let url = recognizeBareAddress ? webURLPreservingEscapes(value) : URL(string: value),
                      isNavigable(url, allowTorOnion: allowTorOnion),
                      value.rangeOfCharacter(from: .whitespacesAndNewlines) == nil else { throw BrowserOmniboxError.invalidURL }
                return (url, false)
            }
        }
        // Local paths pasted from Finder or a terminal can contain private names.
        // Classify the spelling without touching the filesystem or a search provider.
        let path = value.trimmingCharacters(in: CharacterSet(charactersIn: "\"'"))
        let localPrefixes = ["/", "~/", "./", "../", #"\\"#, #".\"#, #"..\"#]
        if localPrefixes.contains(where: path.hasPrefix) ||
            path.range(of: #"^[A-Za-z]:[/\\]"#, options: .regularExpression) != nil {
            throw BrowserOmniboxError.invalidURL
        }
        // A bare mailbox can be a query. A login followed by a URL path, query
        // or fragment can include private data and must never reach a provider.
        if !isSearchModifier, address == value, let candidate, candidate.user != nil,
           candidate.host?.isEmpty == false,
           !candidate.percentEncodedPath.isEmpty || candidate.query != nil || candidate.fragment != nil {
            throw BrowserOmniboxError.invalidURL
        }
        // Local Search is available only from an explicitly opted-in ordinary window.
        // Keep saved/custom providers HTTPS-only and leave routed queries on their own path.
        if let port = localSearchPort {
            guard port > 0 else { throw BrowserOmniboxError.invalidProvider }
            var parts = URLComponents()
            parts.scheme = "http"
            parts.host = "127.0.0.1"
            parts.port = Int(port)
            parts.path = "/"
            parts.queryItems = [URLQueryItem(name: "q", value: value)]
            parts.percentEncodedQuery = parts.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
            guard let url = parts.url, isNavigable(url) else { throw BrowserOmniboxError.invalidProvider }
            return (url, true)
        }
        let search = try provider.searchURL(value)
        guard isNavigable(search, allowTorOnion: allowTorOnion) else { throw BrowserOmniboxError.invalidProvider }
        return (search, true)
    }

    /// Classify the authority locally. Preserve the path/query escapes when adding the scheme.
    private static func inferredHTTPSURL(_ value: Substring, hasAuthorityPrefix: Bool) throws -> URL? {
        guard !value.contains(where: \.isWhitespace) else { return nil }
        let authority = value.prefix { !"/?#".contains($0) }
        let host: Substring
        if authority.hasPrefix("["), let end = authority.firstIndex(of: "]"), authority[..<end].contains(":") {
            host = authority[...end]
            var address = in6_addr()
            guard inet_pton(AF_INET6, String(host.dropFirst().dropLast()), &address) == 1 else {
                throw BrowserOmniboxError.invalidURL
            }
        } else {
            host = authority.prefix { $0 != ":" }
            // IDNA recognizes these three Unicode characters as domain label separators.
            let separators = ".。．｡"
            guard !host.isEmpty, host.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "-" || separators.contains($0) }),
                  let ascii = URL(string: "https://" + host)?.host(percentEncoded: false) else { return nil }
            let name = ascii.hasSuffix(".") ? ascii.dropLast() : ascii[...]
            let labels = name.split(separator: ".", omittingEmptySubsequences: false)
            // An explicit port disambiguates native numeric IPv4 spellings from
            // version queries. Check every ASCII byte before a C parser, which
            // must not accept only a prefix before whitespace, NUL or junk.
            let ipv4Numbers = (1...4).contains(labels.count) && labels.allSatisfy { label in
                let hex = label.hasPrefix("0x") || label.hasPrefix("0X")
                let digits = hex ? label.dropFirst(2) : label
                return !digits.isEmpty && digits.utf8.allSatisfy { byte in
                    (48...57).contains(byte) || (hex && ((65...70).contains(byte) || (97...102).contains(byte)))
                }
            }
            var nativeIPv4 = in_addr()
            let ipv4WithPort = authority.count > host.count && ipv4Numbers && inet_aton(String(name), &nativeIPv4) != 0
            guard hasAuthorityPrefix || name.lowercased() == "localhost" || labels.count > 1 || ipv4WithPort else { return nil }
            if name.allSatisfy({ $0.isNumber || $0 == "." }) {
                var address = in_addr()
                guard ipv4WithPort || inet_pton(AF_INET, String(name), &address) == 1 else {
                    // A numeric version alone can be a query. With an explicit
                    // authority, port or URL suffix, a malformed IPv4 spelling
                    // must not send its potentially private path to search.
                    let addressContext = hasAuthorityPrefix || authority.count > host.count || value.count > authority.count
                    if labels.count == 4 && addressContext { throw BrowserOmniboxError.invalidURL }
                    return nil
                }
            } else {
                guard ipv4WithPort || (name.utf8.count <= 253 && labels.last?.first?.isLetter == true &&
                      labels.allSatisfy({ !$0.isEmpty && $0.utf8.count <= 63 && $0.first != "-" && $0.last != "-" })) else { return nil }
            }
        }
        let port = authority.dropFirst(host.count)
        if !port.isEmpty {
            guard port.first == ":", port.dropFirst().allSatisfy({ ("0"..."9").contains($0) }),
                  let number = UInt16(port.dropFirst()), number != 0 else { throw BrowserOmniboxError.invalidURL }
        }
        guard !value.contains("\\"), value.rangeOfCharacter(from: .controlCharacters) == nil,
              let url = webURLPreservingEscapes("https://" + value), isNavigable(url) else { throw BrowserOmniboxError.invalidURL }
        return url
    }

    /// Shared URL assembly only; callers retain their own host/protocol policy.
    /// Foundation repairs a mixed Unicode/escaped URL as a whole, escaping existing
    /// percent triplets again. Normalize only the authority (including IDNA), then
    /// encode each remaining component while preserving its already encoded bytes.
    static func webURLPreservingEscapes(_ value: String) -> URL? {
        guard let separator = value.range(of: "://") else { return nil }
        let authorityEnd = value[separator.upperBound...].firstIndex(where: { "/?#".contains($0) }) ?? value.endIndex
        guard let authority = URL(string: String(value[..<authorityEnd])) else { return nil }
        let suffix = value[authorityEnd...]
        let fragmentStart = suffix.firstIndex(of: "#") ?? suffix.endIndex
        let beforeFragment = suffix[..<fragmentStart]
        let queryStart = beforeFragment.firstIndex(of: "?") ?? beforeFragment.endIndex
        let ascii = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~:/?[]@!$&'()*+,;=%")
        func encoded(_ text: Substring, allowed: CharacterSet) -> String? {
            guard let result = text.addingPercentEncoding(withAllowedCharacters: allowed.intersection(ascii).union(CharacterSet(charactersIn: "%"))) else { return nil }
            // Keep literal malformed percent signs usable without changing valid
            // triplets or letting a repaired character trigger whole-URL repair.
            return result.replacingOccurrences(of: "%(?![0-9A-Fa-f]{2})", with: "%25", options: .regularExpression)
        }
        guard let path = encoded(beforeFragment[..<queryStart], allowed: .urlPathAllowed) else { return nil }
        var result = authority.absoluteString + path
        if queryStart != beforeFragment.endIndex {
            guard let query = encoded(beforeFragment[beforeFragment.index(after: queryStart)...], allowed: .urlQueryAllowed) else { return nil }
            result += "?" + query
        }
        if fragmentStart != suffix.endIndex {
            guard let fragment = encoded(suffix[suffix.index(after: fragmentStart)...], allowed: .urlFragmentAllowed) else { return nil }
            result += "#" + fragment
        }
        return URL(string: result, encodingInvalidCharacters: false)
    }

    static func isOnionHost(_ host: String?) -> Bool {
        guard let host else { return false }
        let name = host.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "."))
        return name == "onion" || name.hasSuffix(".onion")
    }

    public static func isNavigable(_ url: URL) -> Bool {
        isNavigable(url, allowTorOnion: false)
    }

    public static func isNavigable(_ url: URL, allowTorOnion: Bool) -> Bool {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              ["http", "https"].contains(parts.scheme?.lowercased() ?? ""),
              let host = parts.host, !host.isEmpty, parts.user == nil, parts.password == nil,
              allowTorOnion || !isOnionHost(host) else { return false }
        return parts.port.map { (1...65535).contains($0) } ?? true
    }

    public static func isSameOriginBlobDownload(_ url: URL, documentURL: URL?, allowTorOnion: Bool = false) -> Bool {
        guard url.scheme?.lowercased() == "blob", let documentURL, isNavigable(documentURL, allowTorOnion: allowTorOnion),
              let embedded = URL(string: String(url.absoluteString.dropFirst(5))), isNavigable(embedded, allowTorOnion: allowTorOnion) else { return false }
        func origin(_ value: URL) -> String {
            let scheme = value.scheme!.lowercased(); let host = value.host!.lowercased()
            return "\(scheme)://\(host):\(value.port ?? (scheme == "https" ? 443 : 80))"
        }
        return origin(embedded) == origin(documentURL)
    }
}
