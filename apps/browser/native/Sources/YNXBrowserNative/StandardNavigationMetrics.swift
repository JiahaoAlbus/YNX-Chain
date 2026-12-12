import AppKit
import Darwin
import Foundation
import WebKit

/// Opt-in timing for isolated Standard QA profiles. No URL, title, query,
/// profile name, response headers, error descriptions or absolute times go to disk.
@MainActor final class StandardNavigationMetrics {
    private final class Trace {
        let id = UUID().uuidString
        let start: UInt64
        var target: URL
        var navigation: WKNavigation?
        let allowsResponseAttribution: Bool
        var loading = false
        var started = false
        var committed = false
        var finished = false
        var shown = false
        var received = false
        var redirects = 0
        init(_ target: URL, at time: DispatchTime, allowsResponseAttribution: Bool) {
            self.target = target
            start = time.uptimeNanoseconds
            self.allowsResponseAttribution = allowsResponseAttribution
        }
    }

    private let traces = NSMapTable<WKWebView, Trace>.weakToStrongObjects()
    private let storeID: UUID?
    private static let world = WKContentWorld.world(name: "YNXStandardQANavigationTiming")

    init() {
        let env = ProcessInfo.processInfo.environment
        let suite = env["YNX_BROWSER_PROFILE_SUITE"] ?? ""
        let allowed = ["com.ynxweb4.browser.qa.r71.", "com.ynxweb4.browser.qa.r72.",
                       "com.ynxweb4.browser.qa.r73.", "com.ynxweb4.browser.qa.r74."].contains {
            suite.hasPrefix($0) && suite.count > $0.count
        }
        if Bundle.main.bundleIdentifier == "com.ynxweb4.browser.macos",
           env["YNX_BROWSER_STANDARD_NAV_METRICS"] == "1", allowed {
            storeID = BrowserProfileWebsiteDataStore.identifier(profileSuite: suite)
        } else {
            storeID = nil
        }
    }

    private static func accepted(_ url: URL?) -> Bool {
        guard let url else { return false }
        return url.scheme?.lowercased() == "https" && url.host?.lowercased() == "www.bing.com"
            && (url.port == nil || url.port == 443) && url.user == nil && url.password == nil
    }

    func submitted(in view: WKWebView, url: URL, isPrivate: Bool, at: DispatchTime = .now()) {
        guard let storeID else { return }
        let previous = traces.object(forKey: view)
        traces.removeObject(forKey: view)
        guard !isPrivate, Self.accepted(url),
              view.configuration.websiteDataStore.identifier == storeID else { return }
        let trace = Trace(url, at: at, allowsResponseAttribution: previous?.loading != true || previous?.finished == true)
        traces.setObject(trace, forKey: view)
        emit("submitted", trace, at: at)
    }

    func willLoad(in view: WKWebView, url: URL) {
        guard let t = traces.object(forKey: view), t.target == url, !t.loading else { return }
        t.loading = true
        emit("loadCalled", t)
    }

    func didLoad(in view: WKWebView, navigation: WKNavigation?) {
        guard let t = traces.object(forKey: view), t.loading, t.navigation == nil else { return }
        guard let navigation else {
            emit("loadReturnedNoNavigation", t)
            invalidate(in: view)
            return
        }
        t.navigation = navigation
    }

    func didStart(in view: WKWebView, navigation: WKNavigation?) {
        guard let navigation, let t = traces.object(forKey: view) else { return }
        guard t.navigation === navigation else {
            // A separate, unmeasured navigation can replace the document while a
            // paint sample is in flight (including a reload of the identical URL).
            if t.started { invalidate(in: view) }
            return
        }
        guard !t.started else { return }
        t.started = true
        emit("started", t)
    }

    func didRedirect(in view: WKWebView, navigation: WKNavigation?, url: URL?) {
        guard let t = matching(view, navigation), !t.committed, !t.finished else { return }
        guard Self.accepted(url), let url else {
            emit("redirectOutsideMeasurement", t)
            invalidate(in: view)
            return
        }
        t.target = url
        t.redirects += 1
        if t.redirects <= 12 { emit("redirect", t) }
    }

    func didReceive(in view: WKWebView, navigation: WKNavigation?, response: WKNavigationResponse) {
        guard response.isForMainFrame, let t = matching(view, navigation), !t.finished, !t.committed,
              !t.received, let http = response.response as? HTTPURLResponse,
              Self.accepted(http.url), http.url == t.target else { return }
        // WebKit does not supply a WKNavigation in this callback. If submissions
        // overlap, even an exact matching response URL could refer to the old load.
        guard t.allowsResponseAttribution else { return }
        t.received = true
        emit("responseReceived", t, fields: ["httpStatus": http.statusCode])
    }

    func didCommit(in view: WKWebView, navigation: WKNavigation?) {
        guard let t = matching(view, navigation), !t.finished, !t.committed else { return }
        guard Self.accepted(view.url), let url = view.url else { invalidate(in: view); return }
        t.committed = true
        t.target = url
        emit("didCommit", t, fields: ["responseObserved": t.received])
        sample(view, t, stage: "commit")
        didShow(in: view)
    }

    func didShow(in view: WKWebView) {
        guard let t = traces.object(forKey: view), t.committed, !t.shown,
              view.url == t.target, isShown(view) else { return }
        t.shown = true
        emit("committedViewVisible", t)
        sample(view, t, stage: "foreground")
    }

    func didFinish(in view: WKWebView, navigation: WKNavigation?) {
        guard let t = matching(view, navigation), !t.finished else { return }
        t.finished = true
        emit("finished", t)
        guard t.committed, view.url == t.target else { return }
        didShow(in: view)
        sample(view, t, stage: "finish")
    }

    func didFail(in view: WKWebView, navigation: WKNavigation?, error: Error) {
        guard let t = matching(view, navigation), !t.finished else { return }
        emit("failed", t, fields: ["errorCode": (error as NSError).code])
        invalidate(in: view)
    }

    func invalidate(in view: WKWebView) { traces.removeObject(forKey: view) }

    private func matching(_ view: WKWebView, _ navigation: WKNavigation?) -> Trace? {
        guard let navigation, let trace = traces.object(forKey: view), trace.navigation === navigation else { return nil }
        return trace
    }

    private func isShown(_ view: WKWebView) -> Bool {
        guard let window = view.window else { return false }
        return window.isVisible && !window.isMiniaturized && window.occlusionState.contains(.visible)
            && !view.isHiddenOrHasHiddenAncestor && !view.visibleRect.isEmpty
    }

    private func emit(_ event: String, _ t: Trace, at: DispatchTime = .now(), fields: [String: Any] = [:]) {
        let stamp = at.uptimeNanoseconds
        guard stamp >= t.start else { return }
        var row = fields
        row["navigationID"] = t.id
        row["event"] = event
        row["sinceSubmissionMs"] = Double(stamp - t.start) / 1_000_000
        guard var data = try? JSONSerialization.data(withJSONObject: row), data.count <= 2048 else { return }
        data.append(10)
        StandardMetricsFile.shared.append(data)
    }

    // timeOrigin-relative browser readings and submission-relative native readings
    // have different origins. Never subtract one clock from the other.
    private func sample(_ view: WKWebView, _ t: Trace, stage: String) {
        let args = ["target": t.target.absoluteString, "token": t.id, "stage": stage]
        view.callAsyncJavaScript(Self.timingScript, arguments: args, in: nil, in: Self.world) {
            [weak self, weak view, weak t] result in
            guard let self, let view, let t,
                  self.traces.object(forKey: view) === t, view.url == t.target else { return }
            guard case let .success(value) = result, let values = value as? [String: Any],
                  values["valid"] as? Bool == true else {
                self.emit("documentTimingUnavailable", t, fields: ["stage": stage])
                return
            }
            var fields: [String: Any] = ["stage": stage, "nativeViewVisible": self.isShown(view),
                                         "documentVisible": values["documentVisible"] as? Bool == true]
            for key in ["firstContentfulPaintMs", "foregroundFrameOpportunityMs", "domainLookupMs", "connectMs",
                        "tlsMs", "requestToFirstByteMs", "responseBodyMs", "redirectMs", "sampleTimeMs",
                        "fetchStartMs", "lookupStartMs", "lookupEndMs", "connectStartMs", "connectEndMs",
                        "requestStartMs", "responseStartMs", "responseEndMs"] {
                if let n = values[key] as? Double, n.isFinite, n >= 0 { fields[key] = n }
                else { fields[key] = NSNull() }
            }
            if !self.isShown(view) || values["documentVisible"] as? Bool != true {
                fields["foregroundFrameOpportunityMs"] = NSNull()
            }
            self.emit("documentTiming", t, fields: fields)
        }
    }

    private static let timingScript = """
    if (location.href !== target || location.origin !== "https://www.bing.com") return {valid:false};
    if (stage === "commit") globalThis.ynxQANavigation = token;
    const current = () => globalThis.ynxQANavigation === token && location.href === target;
    if (!current()) return {valid:false};
    let frame = null;
    if (stage === "foreground" && document.visibilityState === "visible") {
        frame = await new Promise(resolve => {
            let first = 0, second = 0;
            const timeout = setTimeout(() => {
                cancelAnimationFrame(first); cancelAnimationFrame(second); resolve(null);
            }, 1500);
            first = requestAnimationFrame(() => {
                second = requestAnimationFrame(time => { clearTimeout(timeout); resolve(time); });
            });
        });
    }
    if (!current()) return {valid:false};
    const nav = performance.getEntriesByType("navigation")[0];
    const fcp = performance.getEntriesByName("first-contentful-paint", "paint")[0];
    // A collapsed DNS/connect interval can mean reuse, cache or reduced timer
    // precision. Only a positive interval is evidence of measurable work here.
    const span = (a,b) => Number.isFinite(a) && a > 0 && Number.isFinite(b) && b > a ? b-a : null;
    return {valid:true, documentVisible:document.visibilityState === "visible", sampleTimeMs:performance.now(),
        firstContentfulPaintMs:fcp?.startTime ?? null, foregroundFrameOpportunityMs:frame,
        // The offsets allow us to locate gaps without calling them DNS or TLS.
        // Zero or coincident boundaries may also indicate connection reuse.
        fetchStartMs:nav?.fetchStart, lookupStartMs:nav?.domainLookupStart, lookupEndMs:nav?.domainLookupEnd,
        connectStartMs:nav?.connectStart, connectEndMs:nav?.connectEnd,
        requestStartMs:nav?.requestStart, responseStartMs:nav?.responseStart, responseEndMs:nav?.responseEnd,
        domainLookupMs:span(nav?.domainLookupStart,nav?.domainLookupEnd),
        connectMs:span(nav?.connectStart,nav?.connectEnd), tlsMs:span(nav?.secureConnectionStart,nav?.connectEnd),
        requestToFirstByteMs:span(nav?.requestStart,nav?.responseStart),
        responseBodyMs:span(nav?.responseStart,nav?.responseEnd), redirectMs:span(nav?.redirectStart,nav?.redirectEnd)};
    """
}

/// One serial, bounded sink per process. Open beneath the user's cache directory
/// with no symlink traversal into the QA directory or an existing output file.
private final class StandardMetricsFile: @unchecked Sendable {
    static let shared = StandardMetricsFile()
    private let queue = DispatchQueue(label: "YNX.StandardNavigationMetrics.file", qos: .utility)
    private var descriptor: Int32 = -1
    private var attempted = false
    private var bytes = 0

    func append(_ data: Data) {
        queue.async {
            if !self.attempted {
                self.attempted = true
                self.descriptor = Self.createFile(in: FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first)
            }
            guard self.descriptor >= 0, self.bytes + data.count <= 512 * 1024 else { return }
            let written = data.withUnsafeBytes { buffer -> Int in
                guard let base = buffer.baseAddress else { return 0 }
                var offset = 0
                while offset < buffer.count {
                    let n = Darwin.write(self.descriptor, base.advanced(by: offset), buffer.count - offset)
                    if n < 0 && errno == EINTR { continue }
                    guard n > 0 else { break }
                    offset += n
                }
                return offset
            }
            self.bytes += written
            if written < data.count { close(self.descriptor); self.descriptor = -1 }
        }
    }

    private static func createFile(in cache: URL?) -> Int32 {
        guard let cache else { return -1 }
        let options = O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW
        let parent = open(cache.path, options)
        guard parent >= 0 else { return -1 }
        defer { close(parent) }
        let name = "YNXBrowserStandardQA"
        guard mkdirat(parent, name, 0o700) == 0 || errno == EEXIST else { return -1 }
        let directory = openat(parent, name, options)
        guard directory >= 0 else { return -1 }
        defer { close(directory) }
        var attributes = stat()
        guard fstat(directory, &attributes) == 0, attributes.st_uid == getuid(),
              attributes.st_mode & 0o777 == 0o700, flock(directory, LOCK_EX | LOCK_NB) == 0 else { return -1 }
        defer { flock(directory, LOCK_UN) }
        let copy = dup(directory)
        guard copy >= 0 else { return -1 }
        guard let stream = fdopendir(copy) else { close(copy); return -1 }
        defer { closedir(stream) }
        var count = 0
        while readdir(stream) != nil { count += 1; if count >= 34 { return -1 } }
        return openat(directory, UUID().uuidString + ".jsonl", O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW, 0o600)
    }
}
