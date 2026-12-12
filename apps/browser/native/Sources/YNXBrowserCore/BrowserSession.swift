import Foundation

public struct BrowserSessionTab: Codable, Equatable, Sendable {
    public let id: UUID
    public var url: String
    public var title: String
    public let isPrivate: Bool
    public var crashed: Bool
    public var group: String?
    /// True only after committing a known body-free GET. False and legacy nil retain
    /// the saved address/title but must not turn an unavailable form request into GET.
    /// No request method, body, headers or credentials are persisted for restoration.
    public var allowsAutomaticRestore: Bool?

    public init(id: UUID, url: String, title: String, isPrivate: Bool, crashed: Bool = false, group: String? = nil, allowsAutomaticRestore: Bool? = nil) {
        self.id = id; self.url = url; self.title = title; self.isPrivate = isPrivate; self.crashed = crashed; self.group = group
        self.allowsAutomaticRestore = allowsAutomaticRestore
    }
}

public struct BrowserVisitRecord: Codable, Sendable {
    public let url: String
    public let title: String
    public let visitedAt: Date
}

/// Reuses the original local profile keys. Temporary page selections and permissions never enter session data.
public enum BrowserLocalProfile {
    public static let homeURL = "ynx-browser://newtab"
    public static let activeTabKey = "activeTabID"
    public static func persistTabs(_ tabs: [BrowserSessionTab], activeTabID: UUID? = nil, defaults: UserDefaults) {
        let records = ordinaryTabs(tabs)
        guard let data = try? JSONEncoder().encode(records) else { return }
        // Keep the existing array readable by older versions. Selection contains only
        // an ordinary tab identifier and is always checked against that saved array.
        defaults.set(data, forKey: "tabs")
        if let activeTabID, records.contains(where: { $0.id == activeTabID }) {
            defaults.set(activeTabID.uuidString, forKey: activeTabKey)
        } else {
            defaults.removeObject(forKey: activeTabKey)
        }
    }

    public static func restoreBrowserSession(defaults: UserDefaults) -> [BrowserSessionTab] {
        guard let data = defaults.data(forKey: "tabs"), let tabs = try? JSONDecoder().decode([BrowserSessionTab].self, from: data) else { return [] }
        return ordinaryTabs(tabs)
    }

    public static func restoredActiveTabID(in tabs: [BrowserSessionTab], defaults: UserDefaults) -> UUID? {
        let records = ordinaryTabs(tabs)
        if let value = defaults.object(forKey: activeTabKey) as? String,
           let id = UUID(uuidString: value), records.contains(where: { $0.id == id }) {
            return id
        }
        // Legacy profiles, stale identifiers and malformed metadata retain the
        // previous last-tab fallback without changing any saved request semantics.
        return records.last?.id
    }

    fileprivate static func ordinaryTabs(_ tabs: [BrowserSessionTab]) -> [BrowserSessionTab] {
        var seen = Set<UUID>()
        return tabs.filter { isOrdinaryTab($0) && seen.insert($0.id).inserted }
    }

    fileprivate static func isOrdinaryTab(_ tab: BrowserSessionTab) -> Bool {
        !tab.isPrivate && (tab.url == homeURL || URL(string: tab.url).map(BrowserOmnibox.isNavigable) == true)
    }

    public static func recordVisit(_ tab: BrowserSessionTab, defaults: UserDefaults, at date: Date = Date()) {
        guard !tab.isPrivate, let url = URL(string: tab.url), BrowserOmnibox.isNavigable(url) else { return }
        var values = (try? JSONDecoder().decode([BrowserVisitRecord].self, from: defaults.data(forKey: "history") ?? Data())) ?? []
        let trimmedTitle = tab.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let visit = BrowserVisitRecord(url: tab.url, title: trimmedTitle.isEmpty ? (url.host ?? tab.url) : trimmedTitle, visitedAt: date)
        if values.first?.url == tab.url {
            // Repeated completion callbacks update this visit; earlier records remain untouched.
            values[0] = visit
        } else {
            values.insert(visit, at: 0)
            values = Array(values.prefix(5000))
        }
        if let data = try? JSONEncoder().encode(values) { defaults.set(data, forKey: "history") }
    }

    /// A late document-title notification updates metadata, not the time or number of visits.
    /// Only the current newest visit may change; private/background older visits never reopen.
    @discardableResult public static func refreshLatestVisitTitle(_ tab: BrowserSessionTab, defaults: UserDefaults) -> Bool {
        let title = tab.title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !tab.isPrivate, !title.isEmpty,
              let data = defaults.data(forKey: "history"),
              var values = try? JSONDecoder().decode([BrowserVisitRecord].self, from: data),
              let first = values.first, first.url == tab.url, first.title != title else { return false }
        values[0] = BrowserVisitRecord(url: first.url, title: title, visitedAt: first.visitedAt)
        guard let updated = try? JSONEncoder().encode(values) else { return false }
        defaults.set(updated, forKey: "history")
        return true
    }

    public static func canonicalBookmarkURL(_ input: String) -> String? {
        guard let url = URL(string: input), BrowserOmnibox.isNavigable(url), var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        parts.scheme = parts.scheme?.lowercased(); parts.host = parts.host?.lowercased()
        if (parts.scheme == "https" && parts.port == 443) || (parts.scheme == "http" && parts.port == 80) { parts.port = nil }
        if parts.path.isEmpty { parts.path = "/" }
        return parts.string
    }

    @discardableResult public static func updateBookmark(defaults: UserDefaults, url: String, title: String, remove: Bool) -> Bool {
        guard let canonical = canonicalBookmarkURL(url) else { return false }
        var values = defaults.array(forKey: "bookmarks") as? [[String: String]] ?? []
        values.removeAll { canonicalBookmarkURL($0["url"] ?? "") == canonical }
        if !remove { values.insert(["url": canonical, "title": String(title.prefix(4096))], at: 0) }
        defaults.set(values, forKey: "bookmarks")
        return true
    }
}

/// Holds recently closed tab metadata for the lifetime of one ordinary window.
public struct BrowserClosedTabs: Sendable {
    private var entries: [(tab: BrowserSessionTab, index: Int)] = []
    private static let limit = 20

    public init() {}

    public var isEmpty: Bool { entries.isEmpty }

    public mutating func record(_ tab: BrowserSessionTab, at index: Int) {
        guard index >= 0, BrowserLocalProfile.isOrdinaryTab(tab) else { return }
        if entries.count == Self.limit { entries.removeFirst() }
        entries.append((tab, index))
    }

    public mutating func pop() -> (tab: BrowserSessionTab, index: Int)? {
        guard let entry = entries.popLast() else { return nil }
        // A reopened tab has its own identity. Late callbacks from its old view
        // must never gain access to the new tab or any of its downloads.
        let tab = BrowserSessionTab(id: UUID(), url: entry.tab.url, title: entry.tab.title,
                                    isPrivate: false, group: entry.tab.group,
                                    allowsAutomaticRestore: entry.tab.allowsAutomaticRestore)
        return (tab, entry.index)
    }

    public mutating func removeAll() { entries.removeAll() }
}

/// In-memory selection for the original `tabs` profile key. One instance belongs to the
/// ordinary-window coordinator; it contains no private-window snapshot or new disk schema.
/// A nil result means "leave the existing saved session alone"; [] is an intentional empty
/// session. Call BrowserLocalProfile.persistTabs only for a nonnil returned selection.
public struct BrowserSessionPersistenceSelection: Sendable {
    private var lastClosedOrdinaryTabs: [BrowserSessionTab]?
    private var selectedOrdinaryTabID: UUID?
    private var explicitlyCleared = false
    /// Local recording preference only, not an authorization capability. Guard history/title
    /// writes with this too: passive callbacks after clear must not revive cleared records.
    public var allowsRecording: Bool { !explicitlyCleared }

    public init() {}

    public mutating func selectActiveTab(_ id: UUID?, in tabs: [BrowserSessionTab]) {
        guard allowsRecording, let id,
              BrowserLocalProfile.ordinaryTabs(tabs).contains(where: { $0.id == id }) else { return }
        selectedOrdinaryTabID = id
    }

    public func activeTabID(in tabs: [BrowserSessionTab]) -> UUID? {
        guard allowsRecording else { return nil }
        let records = BrowserLocalProfile.ordinaryTabs(tabs)
        return records.first(where: { $0.id == selectedOrdinaryTabID })?.id
    }

    /// Passive persistence (including late title/completion callbacks). Live ordinary windows
    /// supersede a closed-window fallback; no-live-window callbacks must not erase it.
    public mutating func update(openOrdinaryWindows: [[BrowserSessionTab]]) -> [BrowserSessionTab]? {
        if explicitlyCleared { return [] }
        if !openOrdinaryWindows.isEmpty {
            lastClosedOrdinaryTabs = nil
            return BrowserLocalProfile.ordinaryTabs(openOrdinaryWindows.flatMap { $0 })
        }
        return lastClosedOrdinaryTabs
    }

    /// Take the closing window's detached records before the UI discards its state. Survivors
    /// must include each still-open ordinary window (even one with zero tabs), excluding all
    /// closed/private windows. Closing a private window can never establish a fallback.
    public mutating func windowClosed(tabs: [BrowserSessionTab], isPrivate: Bool,
                                      survivingOrdinaryWindows: [[BrowserSessionTab]],
                                      activeTabID: UUID? = nil) -> [BrowserSessionTab]? {
        if explicitlyCleared { return [] }
        if isPrivate || !survivingOrdinaryWindows.isEmpty {
            return update(openOrdinaryWindows: survivingOrdinaryWindows)
        }
        let selected = BrowserLocalProfile.ordinaryTabs(tabs)
        lastClosedOrdinaryTabs = selected
        selectActiveTab(activeTabID, in: selected)
        return selected
    }

    /// A last-window close followed by automatic Quit must retain that last ordinary snapshot.
    /// Direct Quit with live ordinary windows saves only those windows, not older closed ones.
    public mutating func willQuit(openOrdinaryWindows: [[BrowserSessionTab]]) -> [BrowserSessionTab]? {
        update(openOrdinaryWindows: openOrdinaryWindows)
    }

    /// Explicit new ordinary-window/session activity supersedes both a previous last-close
    /// fallback and an explicit clear. Do not call from passive/late navigation-title callbacks.
    /// This only changes selection state; it does not write or erase the existing profile.
    public mutating func beginOrdinarySession() {
        lastClosedOrdinaryTabs = nil
        explicitlyCleared = false
    }

    /// Explicitly clear saved session state using the SAME original `tabs` key. A later Quit,
    /// close, or passive callback cannot resurrect old open/closed tabs. Only a new explicit
    /// ordinary session may resume persistence, through beginOrdinarySession().
    @discardableResult public mutating func clear() -> [BrowserSessionTab] {
        lastClosedOrdinaryTabs = nil
        selectedOrdinaryTabID = nil
        explicitlyCleared = true
        return []
    }
}
