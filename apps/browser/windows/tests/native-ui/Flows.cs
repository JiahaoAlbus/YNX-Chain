using System;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Windows.Automation;
using A = System.Windows.Automation.AutomationElement;

namespace YNXBrowser.NativeUi;

sealed partial class Probe
{
    bool searchChallenge;
    bool independentAfterModeFailure;

    string Selected(string id)
    {
        var items = Pattern<SelectionPattern>(Field(id), SelectionPattern.Pattern).Current.GetSelection();
        Require(items.Length == 1 && items[0].Current.ProcessId == app!.Id, "SelectionUnavailable_" + id);
        return Name(items[0]);
    }

    long Submit(string value)
    {
        var editor = Pattern<ValuePattern>(Field("Address"), ValuePattern.Pattern);
        Require(!editor.Current.IsReadOnly, "AddressNotEditable");
        editor.SetValue(value);
        Wait(() => Address() == value, "AddressInputNotApplied", 2500);
        var button = Field("Go");
        Require(button.Current.ControlType == ControlType.Button && button.Current.IsEnabled && !button.Current.IsOffscreen,
                "UnavailableButton_Go");
        var action = Pattern<InvokePattern>(button, InvokePattern.Pattern);
        long submitted = watch.ElapsedMilliseconds;
        action.Invoke();
        return submitted;
    }

    long SubmitHome(string value)
    {
        var editor = Pattern<ValuePattern>(Field("HomeSearch"), ValuePattern.Pattern);
        Require(!editor.Current.IsReadOnly, "HomeSearchNotEditable");
        editor.SetValue(value);
        Wait(() => Address() == value && Pattern<ValuePattern>(Field("HomeSearch"), ValuePattern.Pattern).Current.Value == value,
            "HomeDraftNotSharedWithAddress", 2500);
        var button = Field("HomeSearchGo");
        Require(button.Current.ControlType == ControlType.Button && button.Current.IsEnabled && !button.Current.IsOffscreen,
            "HomeSubmitUnavailable");
        long submitted = watch.ElapsedMilliseconds;
        Pattern<InvokePattern>(button, InvokePattern.Pattern).Invoke();
        return submitted;
    }

    static bool IsBingHost(Uri u) => u.Scheme == Uri.UriSchemeHttps && u.IsDefaultPort &&
        u.UserInfo.Length == 0 && (u.IdnHost.Equals("bing.com", StringComparison.OrdinalIgnoreCase) ||
        u.IdnHost.EndsWith(".bing.com", StringComparison.OrdinalIgnoreCase));

    static string? Parameter(Uri url, string name)
    {
        var matches = url.Query.TrimStart('?').Split('&')
            .Where(p => p.StartsWith(name + "=", StringComparison.OrdinalIgnoreCase)).ToArray();
        return matches.Length == 1 ? Uri.UnescapeDataString(matches[0][(name.Length + 1)..].Replace('+', ' ')) : null;
    }

    static bool BingQuery(Uri u) => IsBingHost(u) &&
        u.AbsolutePath.TrimEnd('/').Equals("/search", StringComparison.OrdinalIgnoreCase) &&
        string.Equals(Parameter(u, "q"), Query, StringComparison.OrdinalIgnoreCase);

    bool IsBing()
    {
        bool parsed = Uri.TryCreate(Address(), UriKind.Absolute, out var url);
        bool host = parsed && IsBingHost(url!);
        bool query = host && BingQuery(url!);
        bool match = query && Label("Identity").Equals("普通网络 · " + url!.IdnHost, StringComparison.OrdinalIgnoreCase);
        Metric("bingAddress", match ? "matchingQueryAndIdentity" : query ? "identityPending" :
               host ? "bingOtherPathOrQuery" : parsed ? "otherSite" : "notYetUrl");
        if (host && (url!.AbsolutePath.Contains("/challenge", StringComparison.OrdinalIgnoreCase) ||
                     url!.AbsolutePath.Contains("/captcha", StringComparison.OrdinalIgnoreCase) ||
                     url!.AbsolutePath.Contains("/turing/", StringComparison.OrdinalIgnoreCase)))
        {
            searchChallenge = true;
            throw new Rejected("SiteVerificationOrRefusal");
        }
        return match;
    }

    static bool ExactIana(string value) =>
        !string.IsNullOrWhiteSpace(value) && !value.Contains('\\') && !value.Any(char.IsControl) &&
        Uri.TryCreate(value, UriKind.Absolute, out var uri) && uri.Scheme == "https" &&
        uri.IdnHost.Equals("www.iana.org", StringComparison.OrdinalIgnoreCase) && uri.IsDefaultPort &&
        uri.UserInfo.Length == 0 && (uri.AbsolutePath is "/domains/reserved" or "/domains/reserved/") &&
        uri.Query.Length == 0;

    static string CheckDestination(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return "missing";
        if (raw.Length > 8192 || raw.Any(char.IsControl) || raw.Contains('\\')) return "rejected";
        if (ExactIana(raw)) return "direct";
        if (!Uri.TryCreate(raw, UriKind.Absolute, out var link) || !IsBingHost(link) ||
            link.AbsolutePath.TrimEnd('/') != "/ck/a") return "rejected";
        // Inspect the destination of a genuine result link locally. Always
        // activate the original rendered anchor, never navigate to decoded data.
        var target = Parameter(link, "u");
        if (string.IsNullOrWhiteSpace(target)) return "rejected";
        if (ExactIana(target)) return "bingWrapped";
        if (!target.StartsWith("a1", StringComparison.Ordinal) ||
            !target[2..].All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_' or '=')) return "rejected";
        try
        {
            string b64 = target[2..].Replace('-', '+').Replace('_', '/');
            var bytes = Convert.FromBase64String(b64.PadRight((b64.Length + 3) / 4 * 4, '='));
            string destination = new UTF8Encoding(false, true).GetString(bytes);
            return ExactIana(destination) ? "bingWrapped" : "rejected";
        }
        catch (Exception error) when (error is FormatException or DecoderFallbackException) { return "rejected"; }
    }

    // Some WebView2 providers omit ValuePattern on an otherwise visible
    // hyperlink. Read its MSAA value only through the browser's own child
    // HWND, at the UIA link's own point. No desktop-wide accessibility scan,
    // clipboard, simulated input, navigation, or URL logging.
    [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
    struct LinkPoint { public int X, Y; }

    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern IntPtr WindowFromPoint(LinkPoint point);
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool IsChild(IntPtr parent, IntPtr child);
    [System.Runtime.InteropServices.DllImport("oleacc.dll")]
    static extern int AccessibleObjectFromWindow(IntPtr window, uint objectId, ref Guid iid,
        [System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.Interface)] out Accessibility.IAccessible result);

    string? ScopedLinkValue(A link)
    {
        if (link.Current.IsOffscreen || !Embedded(link) || !link.TryGetClickablePoint(out var point) ||
            !link.Current.BoundingRectangle.Contains(point) || !Root().Current.BoundingRectangle.Contains(point))
            return null;
        var location = new LinkPoint { X = (int)point.X, Y = (int)point.Y };
        var child = WindowFromPoint(location);
        if (child == IntPtr.Zero || !IsChild(main, child)) return null;
        var iid = typeof(Accessibility.IAccessible).GUID;
        if (AccessibleObjectFromWindow(child, 0xfffffffc, ref iid, out var node) != 0 || node == null)
            return null; // OBJID_CLIENT
        object id = 0;
        for (int i = 0; i < 24; i++)
        {
            if (node.get_accRole(id) is int role && role == 30) // ROLE_SYSTEM_LINK
            {
                if (!string.Equals(Plain(node.get_accName(id) ?? ""), Plain(Name(link)), StringComparison.Ordinal) ||
                    WindowFromPoint(location) != child || !IsChild(main, child) || !Embedded(link)) return null;
                return node.get_accValue(id);
            }
            object? hit = node.accHitTest(location.X, location.Y);
            if (hit is int index && index > 0 && id is int self && self == 0) { id = index; continue; }
            if (hit is not Accessibility.IAccessible inner || ReferenceEquals(inner, node)) break;
            node = inner;
            id = 0;
        }
        return null;
    }


    string Destination(A link)
    {
        string? value = link.GetCurrentPropertyValue(ValuePattern.ValueProperty, true) as string;
        if (string.IsNullOrWhiteSpace(value) && link.TryGetCurrentPattern(ValuePattern.Pattern, out var raw))
            value = ((ValuePattern)raw).Current.Value;
        if (string.IsNullOrWhiteSpace(value))
        {
            // UIA_LegacyIAccessibleValuePropertyId, when this UIA client
            // exposes it. A title or page-provided tooltip is not a URL.
            try
            {
                var legacyValue = AutomationProperty.LookupById(30093);
                if (legacyValue != null) value = link.GetCurrentPropertyValue(legacyValue, true) as string;
            }
            catch (Exception ex) when (ex is ArgumentException or NotSupportedException) { }
        }
        if (string.IsNullOrWhiteSpace(value) && !link.Current.IsOffscreen)
        {
            try
            {
                value = ScopedLinkValue(link);
                if (!string.IsNullOrWhiteSpace(value)) Metric("bingLinkValueFromAccessibleChild", true);
            }
            catch (Exception ex) when (ex is ArgumentException or NotSupportedException or InvalidOperationException or System.Runtime.InteropServices.COMException)
            { Metric("bingAccessibleChildError", Reason(ex)); }
        }
        return CheckDestination(value);
    }

    static string Plain(string value) => string.Join(' ', new string(value.Normalize(NormalizationForm.FormKC)
        .Select(c => char.IsLetterOrDigit(c) ? char.ToLowerInvariant(c) : ' ').ToArray())
        .Split(' ', StringSplitOptions.RemoveEmptyEntries));

    // Provider processes for an embedded renderer can differ from the WPF
    // process. Accept documents only in the verified application window tree.
    bool Embedded(A element)
    {
        var root = Root();
        bool withinDocument = false;
        A? current = element;
        for (int depth = 0; depth < 96 && current != null; depth++)
        {
            if (A.Equals(current, root)) return withinDocument;
            if (current.Current.ControlType == ControlType.Window) return false;
            withinDocument |= current.Current.ControlType == ControlType.Document;
            current = TreeWalker.RawViewWalker.GetParent(current);
        }
        return false;
    }

    A[] Documents() => Descendants(Root(), ControlType.Document)
        .Where(x => !x.Current.IsOffscreen && Embedded(x)).Take(4).ToArray();

    static string Body(A document)
    {
        if (document.TryGetCurrentPattern(TextPattern.Pattern, out var raw) && raw is TextPattern pattern)
        {
            string text = pattern.DocumentRange.GetText(48000);
            if (!string.IsNullOrWhiteSpace(text)) return text;
        }
        return string.Join(" ", Descendants(document, ControlType.Text).Take(250).Where(x => !x.Current.IsOffscreen).Select(Name));
    }

    static void RejectChallenge(string text)
    {
        if (new[] { "verify you are human", "verify that you are human", "one last step", "unusual traffic",
                    "complete the security check", "enter the characters you see", "access denied",
                    "请完成安全验证", "请输入验证码", "证明你是真人", "人机验证" }
                .Any(marker => text.Contains(marker, StringComparison.OrdinalIgnoreCase)))
            throw new Rejected("SiteVerificationOrRefusal");
    }

    sealed record ResultLink(A Document, A Link, string DestinationKind, bool Visible);

    int bingScrollActions;
    long nextScroll;
    int maxDocuments, maxLinks, maxTitles, maxTargets;
    bool sawOffscreen, sawUntargeted;

    bool Visible(A page, A link)
    {
        if (link.Current.IsOffscreen || page.Current.IsOffscreen) return false;
        var visible = link.Current.BoundingRectangle;
        if (visible.IsEmpty) return false;
        visible.Intersect(page.Current.BoundingRectangle);
        visible.Intersect(Root().Current.BoundingRectangle);
        return !visible.IsEmpty && visible.Width > 1 && visible.Height > 1;
    }

    void Reveal(ResultLink? item, A page)
    {
        if (bingScrollActions >= 8 || watch.ElapsedMilliseconds < nextScroll) return;
        if (item == null && bingScrollActions > 1) return;
        if (!Embedded(page) || !IsBing()) return;
        nextScroll = watch.ElapsedMilliseconds + 550;
        bingScrollActions++;
        Metric("bingRevealAttempts", bingScrollActions);
        try
        {
            if (item != null && bingScrollActions == 1 &&
                item.Link.TryGetCurrentPattern(ScrollItemPattern.Pattern, out var scroll))
            {
                Metric("bingLastReveal", "scrollItem");
                ((ScrollItemPattern)scroll).ScrollIntoView();
                return;
            }
            if (item != null && bingScrollActions <= 3 && page.TryGetCurrentPattern(TextPattern.Pattern, out var text))
            {
                try
                {
                    var range = ((TextPattern)text).RangeFromChild(item.Link);
                    if (range != null)
                    {
                        Metric("bingLastReveal", "textRange");
                        range.ScrollIntoView(true);
                        return;
                    }
                }
                catch (Exception ex) when (ex is ArgumentException or NotSupportedException or InvalidOperationException)
                { Metric("bingTextRangeUnavailable", true); }
            }
            if (page.TryGetCurrentPattern(ScrollPattern.Pattern, out var viewport) &&
                ((ScrollPattern)viewport).Current.VerticallyScrollable)
            {
                bool above = item is not null && !item.Link.Current.BoundingRectangle.IsEmpty &&
                    item.Link.Current.BoundingRectangle.Top < page.Current.BoundingRectangle.Top;
                Metric("bingLastReveal", above ? "documentUp" : "documentDown");
                ((ScrollPattern)viewport).ScrollVertical(above ? ScrollAmount.LargeDecrement : ScrollAmount.LargeIncrement);
            }
            else Metric("bingLastReveal", "noSupportedScroll");
        }
        catch (Exception ex) when (ex is ArgumentException or NotSupportedException or InvalidOperationException or System.Runtime.InteropServices.COMException)
        { Metric("bingRevealError", Reason(ex)); }
    }

    ResultLink? Result()
    {
        bool expectedSearch = IsBing();
        var documents = Documents();
        maxDocuments = Math.Max(maxDocuments, documents.Length);
        Metric("bingVisibleDocumentCountMax", maxDocuments);
        ResultLink? best = null;
        int score = 0;
        foreach (var page in documents)
        {
            var body = Name(page) + "\n" + Body(page);
            try { RejectChallenge(body); }
            catch (Rejected) { searchChallenge = true; throw; }
            if (!expectedSearch) continue;
            var links = Descendants(page, ControlType.Hyperlink);
            maxLinks = Math.Max(maxLinks, links.Length);
            int titles = 0, targets = 0;
            foreach (var link in links.Take(180))
            {
                string label = Plain(Name(link));
                bool titleMatch = label.Contains("iana managed reserved domains", StringComparison.Ordinal);
                if (titleMatch) titles++;
                if (!titleMatch && !label.Contains("iana") && !label.Contains("reserved domain")) continue;
                var destination = Destination(link);
                bool verified = destination is "direct" or "bingWrapped";
                if (verified) targets++;
                if (!verified && !titleMatch) continue;
                if (!link.Current.IsEnabled || !Embedded(link)) continue;
                bool visible = Visible(page, link);
                sawOffscreen |= !visible;
                sawUntargeted |= !verified;
                int rank = (verified ? 8 : 0) + (visible ? 4 : 0) + (titleMatch ? 2 : 0) + 1;
                if (rank > score)
                {
                    best = new ResultLink(page, link, destination, visible);
                    score = rank;
                }
            }
            maxTitles = Math.Max(maxTitles, titles);
            maxTargets = Math.Max(maxTargets, targets);
        }
        Metric("bingHyperlinksMax", maxLinks);
        Metric("bingIanaTitlesMax", maxTitles);
        Metric("bingVerifiedDestinationsMax", maxTargets);
        Metric("bingObservedOffscreen", sawOffscreen);
        Metric("bingMissingOrRejectedDestination", sawUntargeted);
        Metric("bingCandidate", best?.DestinationKind ?? "none");
        Metric("bingCandidateVisible", best?.Visible ?? false);
        if (best is { Visible: true }) return best;
        if (best != null) Reveal(best, best.Document);
        else if (expectedSearch && documents.Length == 1 && maxLinks > 0) Reveal(null, documents[0]);
        // Never assert visibility on the stale provider object returned before
        // scrolling. Poll the currently rendered tree and recheck the target.
        return null;
    }

    void Bing()
    {
        Require(Selected("Engine") == "Bing", "BingNotSelected");
        long start = watch.ElapsedMilliseconds;
        nextScroll = start + 3500;
        long submitted = SubmitHome(Query);
        Wait(() => Result() != null, "RenderedBingResultNotFound", 33000);
        Metric("bingSubmitToRenderedMs", watch.ElapsedMilliseconds - submitted);
        Metric("bingRenderedResultMs", watch.ElapsedMilliseconds - start);
    }

    void ClickResult()
    {
        InvokePattern? invoke = null;
        int[]? previous = null;
        System.Windows.Rect priorBounds = System.Windows.Rect.Empty;
        string priorKind = "";
        bool focusRequested = false;
        int settled = 0;
        long before = watch.ElapsedMilliseconds;
        Wait(() =>
        {
            var match = Result();
            if (match == null || match.DestinationKind is not ("direct" or "bingWrapped"))
            {
                previous = null;
                return false;
            }
            var anchor = match.Link;
            var bounds = anchor.Current.BoundingRectangle;
            // A live result can reflow or be replaced while Bing attaches its
            // handlers. Never invoke a cached element after scrolling or focus.
            var id = anchor.GetRuntimeId();
            bool stable = previous != null && previous.SequenceEqual(id) && priorKind == match.DestinationKind &&
                Math.Abs(bounds.Left - priorBounds.Left) < 2 && Math.Abs(bounds.Top - priorBounds.Top) < 2 &&
                Math.Abs(bounds.Height - priorBounds.Height) < 2 && Math.Abs(bounds.Width - priorBounds.Width) < 2;
            settled = stable ? settled + 1 : 0;
            previous = id;
            priorBounds = bounds;
            priorKind = match.DestinationKind;
            if (!focusRequested && anchor.Current.IsKeyboardFocusable && BrowserForeground())
            {
                focusRequested = true;
                Require(BrowserForeground() && !expired && watch.ElapsedMilliseconds < phaseEnd,
                    "BingForegroundChangedBeforeFocus");
                Metric("bingFocusRequested", true);
                anchor.SetFocus();
                return false;
            }
            bool committed = Label("Security").StartsWith("HTTPS", StringComparison.Ordinal);
            Metric("bingCommittedBeforeClick", committed);
            Metric("bingConsecutiveStableSamples", settled + 1);
            if (!committed || settled == 0) return false;
            if (!anchor.TryGetCurrentPattern(InvokePattern.Pattern, out var raw))
            {
                Metric("bingInvokePattern", false);
                return false;
            }
            Metric("bingInvokePattern", true);
            if (!IsBing() || !Embedded(anchor) || !Visible(match.Document, anchor) ||
                Destination(anchor) != match.DestinationKind) return false;
            Metric("bingResultFocused", anchor.Current.HasKeyboardFocus);
            Metric("bingClickForeground", GetForegroundWindow() == main);
            Metric("bingClickTitleMatched", Plain(Name(anchor)).Contains("iana managed reserved domains", StringComparison.Ordinal));
            Metric("bingReadyToClickMs", watch.ElapsedMilliseconds - before);
            invoke = (InvokePattern)raw;
            return true;
        }, "IanaLinkOrDestinationNotConfirmed", 9000);
        // Invoke once. No typed replacement, no redirect replay and no
        // alternative site if the provider declines the navigation.
        Metric("bingLinkAction", "invokeRequested");
        long start = watch.ElapsedMilliseconds;
        invoke!.Invoke();
        Metric("bingLinkAction", "invokeReturned");
        try { WaitForIana("resultLanding", start); }
        catch (Rejected error)
        {
            if (error.Message == "SiteVerificationOrRefusal") searchChallenge = true;
            RecordFailedLanding();
            throw;
        }
        var tabs = ReadProfileRows("state.json", 512 * 1024) ?? throw new Rejected("MissingLandingSnapshot");
        bool hasSearchTab = tabs.Any(tab =>
            Uri.TryCreate(tab.GetProperty("Url").GetString(), UriKind.Absolute, out var uri) && BingQuery(uri));
        Metric("resultLandingTab", hasSearchTab ? "ianaAndBingRetained" : "ianaOnly");
    }

    static string LandingKind(string value)
    {
        if (value == "" || value == "about:blank") return "blank";
        if (ExactIana(value)) return "iana";
        if (!Uri.TryCreate(value, UriKind.Absolute, out var url) || !IsBingHost(url)) return "other";
        if (BingQuery(url)) return "bingQuery";
        if (url.AbsolutePath.TrimEnd('/') == "/ck/a") return "bingRedirect";
        if (url.AbsolutePath.Contains("/challenge", StringComparison.OrdinalIgnoreCase) ||
            url.AbsolutePath.Contains("/captcha", StringComparison.OrdinalIgnoreCase) ||
            url.AbsolutePath.Contains("/turing/", StringComparison.OrdinalIgnoreCase)) return "verification";
        return "bingOther";
    }

    void RecordFailedLanding()
    {
        // Only coarse flags and counts. Neither provider URLs nor page text,
        // process details or the private test draft go into the evidence.
        try
        {
            var tabs = ReadProfileRows("state.json", 512 * 1024);
            if (tabs == null) { Metric("failedLandingSnapshot", "absent"); return; }
            var classes = tabs
                .Where(t => !t.GetProperty("Private").GetBoolean())
                .Select(t => LandingKind(t.GetProperty("Url").GetString() ?? "")).ToArray();
            Metric("failedLandingSavedTabs", classes.Length);
            Metric("failedLandingSavedBing", classes.Contains("bingQuery"));
            Metric("failedLandingSavedRedirect", classes.Contains("bingRedirect"));
            Metric("failedLandingSavedIana", classes.Contains("iana"));
        }
        catch { Metric("failedLandingSnapshot", "unavailable"); }
    }

    void WaitForIana(string metric, long? actionStart = null)
    {
        long start = watch.ElapsedMilliseconds;
        Wait(() =>
        {
            string address = Address();
            bool expected = ExactIana(address) && Label("Identity") == "普通网络 · www.iana.org";
            Metric(metric + "Address", expected ? "iana" :
                Uri.TryCreate(address, UriKind.Absolute, out var site) && IsBingHost(site) ? "bing" : "pendingOrUnexpected");
            bool clicked = metric == "resultLanding";
            if (clicked)
            {
                string kind = LandingKind(address);
                Metric("resultLandingSaw_" + kind, true);
                Metric("resultLandingLast", kind);
                if (kind == "verification") throw new Rejected("SiteVerificationOrRefusal");
                string status = Label("Security");
                Metric("resultLandingState", status.StartsWith("正在加载", StringComparison.Ordinal) ? "loading" :
                    status.StartsWith("HTTPS", StringComparison.Ordinal) ? "https" :
                    status.Contains("popup", StringComparison.OrdinalIgnoreCase) ? "popupFailure" :
                    status.Contains("could not finish", StringComparison.Ordinal) ? "windowFailure" :
                    status.StartsWith("网站拒绝访问", StringComparison.Ordinal) ? "httpForbidden" :
                    status.StartsWith("请求过于频繁", StringComparison.Ordinal) ? "httpRateLimited" :
                    status.StartsWith("服务器出错", StringComparison.Ordinal) ? "serverFailure" :
                    status.StartsWith("证书验证失败", StringComparison.Ordinal) ? "certificateFailure" :
                    status.StartsWith("无法解析域名", StringComparison.Ordinal) ? "dnsFailure" :
                    status.StartsWith("已停止加载", StringComparison.Ordinal) ? "userStop" :
                    status.Contains("（HTTP ", StringComparison.Ordinal) ? "httpFailure" :
                    status.StartsWith("导航未完成", StringComparison.Ordinal) ? "navigationFailure" :
                    status.StartsWith("网页组件已停止", StringComparison.Ordinal) ? "engineStopped" : "other");
            }
            var documents = clicked ? Content(Root()) : Documents();
            Metric(metric + "DocumentCount", documents.Length);
            foreach (A document in documents)
            {
                string text = Body(document);
                RejectChallenge(Name(document) + "\n" + text);
                if (clicked)
                {
                    string exposed = ExposedUrl(document) ?? "";
                    if (Uri.TryCreate(exposed, UriKind.Absolute, out _))
                    {
                        string category = LandingKind(exposed);
                        Metric("resultLandingDocument", category);
                        if (category == "verification") throw new Rejected("SiteVerificationOrRefusal");
                        if (category != "iana") continue;
                    }
                }
                if (!expected) continue;
                if ((Name(document) + "\n" + text).Contains("IANA-managed Reserved Domains", StringComparison.OrdinalIgnoreCase) &&
                    text.Contains("example.org", StringComparison.OrdinalIgnoreCase) &&
                    text.Contains("RFC 2606", StringComparison.OrdinalIgnoreCase))
                    return true;
            }
            return false;
        }, "IanaRenderedContentNotObserved", 26000);
        long rendered = watch.ElapsedMilliseconds;
        Metric(metric + "RenderedMs", rendered - start);
        if (metric == "restored" && restartLaunch > 0)
            Metric("restartLaunchToRenderedMs", rendered - restartLaunch);
        if (actionStart.HasValue)
            Metric(metric == "direct" ? "directSubmitToRenderedMs" : "resultClickToRenderedMs", rendered - actionStart.Value);
        Wait(() => Label("Security").StartsWith("HTTPS", StringComparison.Ordinal) && SnapshotHasIana(), "IanaNavigationNotCommitted", 10000);
    }

    void ReturnToLocal()
    {
        // Close each tab created by the search stage, including an optional
        // new-window result. This avoids automatically replaying Bing on restart.
        for (int i = 0; i < 4; i++)
        {
            if (Label("Identity") == "普通网络 · 新标签页" && Address() == "") return;
            string previous = Address();
            Click("CloseTab");
            Wait(() => Address() != previous || Label("Identity") == "普通网络 · 新标签页", "SearchTabDidNotClose", 5000);
            if (Address() == "")
                Wait(() => Label("Identity").StartsWith("普通网络 · ", StringComparison.Ordinal), "LocalTabNotReady", 6000);
        }
        throw new Rejected("CouldNotRetireSearchTabs");
    }

    void Direct()
    {
        Require(Label("Identity").StartsWith("普通网络 · ", StringComparison.Ordinal), "NotStandard");
        long submitted = Submit(Iana);
        WaitForIana("direct", submitted);
    }

    void CheckFailedNavigation(bool stop)
    {
        var original = SelectedModeTab();
        Require(TabCountMatches(1) && Label("Mode") == OrdinaryMode && LibraryAddress(Address()),
                "NoNormalTabBeforeFailureCheck");
        NewBlank();
        var probe = SelectedModeTab();
        Require(TabCountMatches(2) && probe != original && Label("Mode") == OrdinaryMode,
                "NoSeparateNormalFailureTab");
        using var origin = new TimingOrigin(stop ? TimingOrigin.Response.Pending : TimingOrigin.Response.Forbidden);
        long began = Submit(origin.Url);
        Wait(() => origin.ExactRequests == 1, "OwnedNavigationDidNotStart", 9000);
        string expected;
        if (stop)
        {
            Wait(() => Label("Security") == "正在加载…" &&
                Control("Stop") is { Current.IsOffscreen: false, Current.IsEnabled: true },
                "NoStopDuringPendingResponse", 4500);
            Require(SelectedModeTab() == probe && Label("Mode") == OrdinaryMode, "StopOwnerChanged");
            began = watch.ElapsedMilliseconds;
            Click("Stop");
            expected = "已停止加载。";
        }
        else expected = "网站拒绝访问（HTTP 403）。";
        Wait(() => Label("Security") == expected &&
                   Control("Reload") is { Current.IsOffscreen: false, Current.IsEnabled: true } &&
                   Control("Stop") is not { Current.IsOffscreen: false },
            stop ? "StopPresentationNotConfirmed" : "RefusalPresentationNotConfirmed", 5800);
        var kind = stop ? "manualStop" : "http403";
        Metric(kind + "ToStatusMs", watch.ElapsedMilliseconds - began);
        Require(SelectedModeTab() == probe && Label("Mode") == OrdinaryMode &&
                origin.Healthy && origin.ExactRequests == 1, "FailureTabOrRequestCountChanged");
        Click("CloseTab");
        Wait(() => TabCountMatches(1) && SelectedModeTab() == original &&
                   Label("Mode") == OrdinaryMode && LibraryAddress(Address()), "OriginalTabNotPreserved", 4000);
        foreach (string file in new[] { "history.jsonl", "state.json" })
        {
            var rows = ReadProfileRows(file, 512 * 1024);
            Require(rows is { Length: > 0 } &&
                rows.All(x => x.GetProperty("Url").GetString() != origin.Url), "FailedRequestSavedAsVisit");
        }
        Require(origin.ExactRequests == 1, "UnexpectedAutomaticReplay");
        Metric(kind + "PreservedPriorTabAndHistory", true);
    }

    void NewBlank() => NewBlank(null);

    void NewBlank(Func<bool>? selectionReady)
    {
        Click("NewTab");
        Wait(() => Label("Identity") == "普通网络 · 新标签页" && Address() == "" && Selected("Tabs") == "新标签页" &&
            (selectionReady == null || selectionReady()), "NewTabNotReady", 10000);
        Require(!Field("TabStrip").Current.IsOffscreen &&
            Pattern<ValuePattern>(Field("HomeSearch"), ValuePattern.Pattern).Current.Value == "", "NativeHomeOrTabStripUnavailable");
    }

    static int DecodeTabCount(string name, string help)
    {
        const string prefix = "全部标签页 · ";
        Require(name.StartsWith(prefix, StringComparison.Ordinal), "AllTabsCountNameMissing");
        Require(int.TryParse(name[prefix.Length..], System.Globalization.NumberStyles.None,
            System.Globalization.CultureInfo.InvariantCulture, out int count) && count is > 0 and <= 10000,
            "AllTabsCountNameInvalid");
        string digits = count.ToString(System.Globalization.CultureInfo.InvariantCulture);
        Require(name == prefix + digits, "AllTabsCountNameNoncanonical");
        Require(help == "当前窗口共 " + digits + " 个标签页。展开后可用方向键选择。", "AllTabsCountHelpMismatch");
        return count;
    }

    int NativeTabCount()
    {
        var combo = Field("Tabs");
        var bounds = combo.Current.BoundingRectangle;
        Require(combo.Current.ControlType == ControlType.ComboBox && combo.Current.IsEnabled &&
            !combo.Current.IsOffscreen && bounds.Width > 0 && bounds.Height > 0,
            "AllTabsPickerNotVisible");
        return DecodeTabCount(Name(combo), combo.Current.HelpText ?? "");
    }

    bool TabCountMatches(int expected)
    {
        try
        {
            int count = NativeTabCount();
            Metric("tabCountPeerObserved", count);
            return count == expected;
        }
        catch (Rejected error) when (error.Message is "AllTabsCountNameMissing" or "AllTabsCountNameInvalid" or
            "AllTabsCountNameNoncanonical" or "AllTabsCountHelpMismatch")
        {
            // Name and HelpText bindings can update on separate dispatcher turns.
            // The caller's finite Wait still requires both to agree, never a fallback count.
            Metric("tabCountPeerPending", error.Message);
            return false;
        }
    }

    A TabClose(A item, bool selected)
    {
        string itemId = item.Current.AutomationId;
        Require(itemId.StartsWith("Tab_", StringComparison.Ordinal), "TabCloseOwnerIdentityMissing");
        string expected = selected ? "CloseTab" : "CloseTab_" + itemId[4..];
        var buttons = Descendants(item, ControlType.Button).Where(x => x.Current.ProcessId == app!.Id).ToArray();
        Metric(selected ? "selectedTabButtonPeers" : "backgroundTabButtonPeers", buttons.Length);
        var matches = buttons.Where(x => x.Current.AutomationId == expected).ToArray();
        Require(matches.Length == 1, selected ? "SelectedTabClosePeerMissingOrAmbiguous" : "BackgroundTabClosePeerMissingOrAmbiguous");
        var close = matches[0];
        Require(Name(close) == "关闭标签页 · " + Name(item), "TabCloseAccessibleNameMismatch");
        var tabBounds = item.Current.BoundingRectangle;
        var closeBounds = close.Current.BoundingRectangle;
        Require(close.Current.IsEnabled && !close.Current.IsOffscreen && closeBounds.Width > 0 && closeBounds.Height > 0 &&
            closeBounds.Left >= tabBounds.Left && closeBounds.Right <= tabBounds.Right &&
            closeBounds.Top >= tabBounds.Top && closeBounds.Bottom <= tabBounds.Bottom,
            selected ? "CloseNotInsideSelectedTab" : "CloseNotInsideBackgroundTab");
        _ = Pattern<InvokePattern>(close, InvokePattern.Pattern);
        return close;
    }

    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern IntPtr GetWindow(IntPtr handle, uint relationship);

    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool IsWindow(IntPtr window);

    const string FinderTitle = "查找标签页 · YNX Browser";

    IntPtr OwnedTabFinder()
    {
        Root();
        uint thread = GetWindowThreadProcessId(main, out uint pid);
        Require(thread != 0 && pid == app!.Id, "FinderOwnerLost");
        var matches = new System.Collections.Generic.List<IntPtr>();
        EnumThreadWindows(thread, (window, _) => {
            if (Owns(window, (int)pid, FinderTitle)) matches.Add(window);
            return true;
        }, IntPtr.Zero);
        if (matches.Count == 0) return IntPtr.Zero;
        Require(matches.Count == 1, "MultipleFinderWindowsOnOwnerThread");
        IntPtr finder = matches[0];
        Require(GetWindow(finder, 4) == main, "FinderWindowWrongOwner");
        return finder;
    }

    void FindOwnedLocalTab(A original, A background, string draft)
    {
        Require(OwnedTabFinder() == IntPtr.Zero, "ExistingFinderBeforeRequest");
        Pattern<ExpandCollapsePattern>(Field("MoreMenu"), ExpandCollapsePattern.Pattern).Expand();
        Pattern<InvokePattern>(Field("FindTabs"), InvokePattern.Pattern).Invoke();
        IntPtr finder = IntPtr.Zero;
        Wait(() => (finder = OwnedTabFinder()) != IntPtr.Zero, "FinderWindowNotShown", 4000);
        A? window = null;
        Wait(() => {
            Require(OwnedTabFinder() == finder, "FinderClosedBeforeAutomation");
            window = A.FromHandle(finder);
            return window.Current.ProcessId == app!.Id && window.Current.NativeWindowHandle == finder.ToInt64() &&
                window.Current.ControlType == ControlType.Window && window.Current.AutomationId == "YNXTabFinderWindow" &&
                Name(window) == FinderTitle;
        }, "FinderAutomationIdentityUnavailable", 2500);
        var panelCondition = new AndCondition(new PropertyCondition(A.AutomationIdProperty, "TabFindPanel"),
            new PropertyCondition(A.ProcessIdProperty, app!.Id), new PropertyCondition(A.ControlTypeProperty, ControlType.Group));
        A? panel = null;
        try
        {
            Wait(() => {
                Require(OwnedTabFinder() == finder, "FinderClosedBeforePanel");
                panel = window!.FindFirst(TreeScope.Descendants, panelCondition);
                return panel != null && Name(panel) == "查找标签页" && !panel.Current.IsOffscreen;
            }, "OwnedFinderPanelUnavailable", 2500);
            A FinderField(string id)
            {
                Require(OwnedTabFinder() == finder, "FinderHandleChanged");
                return panel!.FindFirst(TreeScope.Descendants, new AndCondition(
                    new PropertyCondition(A.AutomationIdProperty, id), new PropertyCondition(A.ProcessIdProperty, app!.Id)))
                    ?? throw new Rejected("MissingFinderControl_" + id);
            }
            var editor = FinderField("TabFindInput");
            var value = Pattern<ValuePattern>(editor, ValuePattern.Pattern);
            Wait(() => editor.Current.HasKeyboardFocus && value.Current.Value == "", "TabFinderFocusUnavailable", 2500);
            value.SetValue(draft);
            Wait(() => !FinderField("TabFindEmpty").Current.IsOffscreen &&
                Descendants(FinderField("TabFindResults"), ControlType.ListItem).Length == 0, "UnsentDraftSearchable", 2000);
            value.SetValue("新标签页");
            string target = background.Current.AutomationId;
            string resultId = "TabFind_" + target["Tab_".Length..];
            A? result = null;
            Wait(() => (result = Descendants(FinderField("TabFindResults"), ControlType.Button)
                .SingleOrDefault(x => x.Current.ProcessId == app!.Id && x.Current.AutomationId == resultId && Name(x) == "新标签页")) != null,
                "OwnedTabResultUnavailable", 3000);
            Pattern<InvokePattern>(result!, InvokePattern.Pattern).Invoke();
            Wait(() => Pattern<SelectionPattern>(Field("TabStrip"), SelectionPattern.Pattern).Current.GetSelection()
                .Single().Current.AutomationId == target && Address() == "", "FinderDidNotActivateSelectedTab", 3000);
            Wait(() => !IsWindow(finder), "OwnedFinderDidNotClose", 2500);
            Pattern<SelectionItemPattern>(original, SelectionItemPattern.Pattern).Select();
            Wait(() => Address() == draft, "FinderDiscardedOriginalTabDraft", 3000);
            Metric("ownedLocalTabSearchAndSwitch", true);
        }
        finally
        {
            // Preserve a failed observation; only release the exact confirmed
            // app-owned finder so subsequent independent flows can proceed.
            if (IsWindow(finder) && Owns(main, app!.Id, MainTitle) && Owns(finder, app.Id, FinderTitle) &&
                GetWindow(finder, 4) == main && window!.Current.AutomationId == "YNXTabFinderWindow")
                PostMessage(finder, 0x10, IntPtr.Zero, IntPtr.Zero);
        }
    }

    // An owned local tab only. Never submit this draft or invoke a renderer.
    void VerifyOnceSearch(string draft, string tab, int count)
    {
        string original = Selected("Engine");
        var address = DocsPeer("Address", ControlType.Edit, "网址或搜索内容");
        var bounds = address.Current.BoundingRectangle;
        var button = DocsPeer("SearchOnce", ControlType.Button, "仅这一次搜索");
        Require(original == "Bing", "UnexpectedFreshSearchEngine");
        Require(address.Current.IsKeyboardFocusable && button.Current.IsKeyboardFocusable &&
            button.Current.AcceleratorKey == "Ctrl+K", "TemporarySearchEntryUnavailable");
        Require(!bounds.IsEmpty && bounds.Width >= 180, "TemporarySearchAddressTooNarrow");
        var boundsOnce = button.Current.BoundingRectangle;
        Require(!button.Current.IsOffscreen && !boundsOnce.IsEmpty && boundsOnce.Right <= bounds.Left &&
            boundsOnce.Bottom > bounds.Top && boundsOnce.Top < bounds.Bottom, "TemporarySearchPlacement");
        RecordLaunchForeground("previewSearch");
        ForegroundSample? background = null;
        if (!BrowserForeground())
        {
            background = new ForegroundSample(GetForegroundWindow());
            NotTested("temporarySearchKeyboardFocus", "BrowserKeyboardForegroundUnavailable");
            Require(SameSearchBackground(background), "TemporarySearchOwnerUnknown");
        }
        void VerifyEntry()
        {
            Require(LocalModeState(OrdinaryMode, tab, count, draft) && Selected("Engine") == original,
                "TemporarySearchTabChanged");
            CheckSearchMain(background);
        }
        void InvokeChoice(string id, string label)
        {
            var target = DocsPeer(id, ControlType.Button, label);
            var action = Pattern<InvokePattern>(target, InvokePattern.Pattern);
            VerifyEntry();
            action.Invoke();
        }
        bool FocusObserved(A peer) => BrowserForeground() && peer.Current.HasKeyboardFocus;
        if (background == null)
        {
            VerifyEntry();
            Require(BrowserForeground(), "TemporarySearchFocusLost");
            address.SetFocus();
            Wait(() => FocusObserved(address), "AddressFocusNotAcquired", 3000);
        }
        InvokeChoice("SearchOnce", "仅这一次搜索");
        bool cancelRequested = false;
        try
        {
            Wait(() => Control("SearchOnceBing") is { Current.IsKeyboardFocusable: true } bing &&
                GuideControl(bing, ControlType.Button, "SearchOnceBing", "仅这一次 · Bing") &&
                (background.HasValue || FocusObserved(bing)) &&
                Control("SearchOnceGoogle") is { Current.IsOffscreen: false, Current.IsKeyboardFocusable: true },
                "TemporarySearchChoiceUnavailable", 3500);
            InvokeChoice("SearchOnceGoogle", "仅这一次 · Google");
            Wait(() => Control("SearchOnceStatus") is { Current.IsOffscreen: false } hint &&
                Name(hint).StartsWith("本次 · Google", StringComparison.Ordinal) &&
                (background.HasValue || FocusObserved(address)),
                "TemporarySearchSelectionNotReflected", 3500);
            Require(Selected("Engine") == original && Address() == draft &&
                Pattern<ValuePattern>(Field("HomeSearch"), ValuePattern.Pattern).Current.Value == draft &&
                Label("Identity") == "普通网络 · 新标签页" &&
                address.Current.BoundingRectangle.Width >= bounds.Width - 1,
                "TemporarySearchChangedDefaultDraftOrAddressWidth");
            cancelRequested = true;
            InvokeChoice("CancelSearchOnce", "取消本次搜索引擎");
            Wait(() => Control("CancelSearchOnce") is not { Current.IsOffscreen: false } &&
                (background.HasValue || FocusObserved(address)) && Address() == draft && Selected("Engine") == original &&
                Pattern<ValuePattern>(Field("HomeSearch"), ValuePattern.Pattern).Current.Value == draft,
                "TemporarySearchCancelDidNotRestoreEditor", 3500);
            VerifyEntry();
            if (!background.HasValue) Metric("temporarySearchKeyboardFocusObserved", true);
            Metric("ownedTemporarySearchSelectionAndCancellation", true);
        }
        finally
        {
            // A failed assertion must not leave a live override for the later Bing flow.
            if (!cancelRequested && Control("CancelSearchOnce") is { Current.IsOffscreen: false, Current.IsEnabled: true })
                InvokeChoice("CancelSearchOnce", "取消本次搜索引擎");
        }
    }

    void VerifyTabStripControls(string original, string preview)
    {
        var strip = Field("TabStrip");
        var selection = Pattern<SelectionPattern>(strip, SelectionPattern.Pattern).Current.GetSelection();
        Require(selection.Length == 1, "NativeStripSelectionMissing");
        var selected = selection[0];
        string selectedId = selected.Current.AutomationId;
        Require(selectedId.StartsWith("Tab_", StringComparison.Ordinal), "TabIdentityMissing");
        var entries = Descendants(strip, ControlType.ListItem).Where(x => x.Current.ProcessId == app!.Id).ToArray();
        Require(entries.Length == 2 && selectedId == preview && original != preview &&
            entries.Select(x => x.Current.AutomationId).SequenceEqual(new[] { original, preview }) &&
            entries.All(x => Name(x) == "新标签页"), "LocalPreviewTabEntriesMismatch");
        Wait(() => TabCountMatches(entries.Length), "LocalPreviewTabCountMismatch", 4000);
        var picker = Pattern<ExpandCollapsePattern>(Field("Tabs"), ExpandCollapsePattern.Pattern);
        Require(picker.Current.ExpandCollapseState == ExpandCollapseState.Collapsed, "AllTabsPickerNotCollapsed");
        var newTab = Field("NewTab").Current.BoundingRectangle;
        var addressBounds = Field("Address").Current.BoundingRectangle;
        var mode = Field("Mode").Current.BoundingRectangle;
        var reload = Field("Reload").Current.BoundingRectangle;
        Require(!newTab.IsEmpty && !addressBounds.IsEmpty && !mode.IsEmpty && !reload.IsEmpty &&
                mode.Bottom <= addressBounds.Top && newTab.Right <= mode.Left &&
                reload.Right <= addressBounds.Left && reload.Top < addressBounds.Bottom,
                "BrowserChromeControlsNotSeparated");
        _ = TabClose(selected, true);
        var background = entries.First(x => x.Current.AutomationId != selectedId);
        var backgroundClose = TabClose(background, false);
        const string localDraft = "QA8 本地标签草稿";
        var address = Pattern<ValuePattern>(Field("Address"), ValuePattern.Pattern);
        address.SetValue(localDraft);
        Wait(() => Address() == localDraft &&
            Pattern<ValuePattern>(Field("HomeSearch"), ValuePattern.Pattern).Current.Value == localDraft,
            "LocalTabDraftNotAccepted", 4000);
        VerifyOnceSearch(localDraft, selectedId, entries.Length);
        FindOwnedLocalTab(selected, background, localDraft);
        // Exercise the real menu actions on owned local tabs without issuing a request.
        foreach (string command in new[] { "NextTab", "PreviousTab" })
        {
            Pattern<ExpandCollapsePattern>(Field("MoreMenu"), ExpandCollapsePattern.Pattern).Expand();
            var action = Field(command);
            Require(action.Current.IsEnabled && !action.Current.IsOffscreen, "TabMenuUnavailable_" + command);
            Pattern<InvokePattern>(action, InvokePattern.Pattern).Invoke();
            int selectedIndex = Array.FindIndex(entries, x => x.Current.AutomationId == selectedId);
            string expected = command == "NextTab"
                ? entries[(selectedIndex + 1) % entries.Length].Current.AutomationId : selectedId;
            Wait(() => Pattern<SelectionPattern>(Field("TabStrip"), SelectionPattern.Pattern).Current.GetSelection()
                .Single().Current.AutomationId == expected, "TabMenuSelectionMismatch_" + command, 4000);
        }
        Wait(() => Address() == localDraft &&
            Pattern<ValuePattern>(Field("HomeSearch"), ValuePattern.Pattern).Current.Value == localDraft,
            "TabMenuDiscardedLocalDraft", 4000);
        Metric("tabMenuSwitchPreservedLocalDraft", true);
        Root();
        Pattern<InvokePattern>(backgroundClose, InvokePattern.Pattern).Invoke();
        Wait(() => TabCountMatches(entries.Length - 1) &&
            Pattern<SelectionPattern>(Field("TabStrip"), SelectionPattern.Pattern).Current.GetSelection()
                .Single().Current.AutomationId == selectedId && Address() == localDraft &&
            Pattern<ValuePattern>(Field("HomeSearch"), ValuePattern.Pattern).Current.Value == localDraft,
            "BackgroundCloseChangedSelectedTabOrDraft", 4000);
        Require(Label("Identity") == "普通网络 · 新标签页", "BackgroundCloseChangedLocalIdentity");
        address.SetValue("");
        Wait(() => Address() == "" && Pattern<ValuePattern>(Field("HomeSearch"), ValuePattern.Pattern).Current.Value == "",
            "LocalPreviewDraftDidNotClear", 4000);
        Metric("nativeTabCountBeforeBackgroundClose", entries.Length);
        Metric("tabCountOwnerPeerVerified", true);
        Metric("selectedCloseWithinTab", true);
        Metric("backgroundClosePreservedLocalDraft", true);
    }

    void InvokeGuideCommand(string key, string original, string id, string label)
    {
        var menu = Field("MoreMenu");
        var toggle = Pattern<ExpandCollapsePattern>(menu, ExpandCollapsePattern.Pattern);
        Require(GuideControl(menu, ControlType.MenuItem, "MoreMenu", "浏览器菜单") &&
            toggle.Current.ExpandCollapseState == ExpandCollapseState.Collapsed, "VmGuideMenuUnavailable");
        toggle.Expand();
        A? entry = null;
        Wait(() => toggle.Current.ExpandCollapseState == ExpandCollapseState.Expanded &&
            (entry = Control(id)) != null && GuideControl(entry, ControlType.MenuItem, id, label),
            "VmGuideEntryUnavailable", 2400, 60);
        var action = Pattern<InvokePattern>(entry!, InvokePattern.Pattern);
        CheckGuideHost(original, menuOpen: true);
        Require(A.Equals(menu, Field("MoreMenu")) && toggle.Current.ExpandCollapseState == ExpandCollapseState.Expanded &&
            A.Equals(entry!, Field(id)) && GuideControl(entry!, ControlType.MenuItem, id, label) &&
            IsWindowEnabled(main) && !expired && watch.ElapsedMilliseconds < phaseEnd, "VmGuideEntryChanged");
        Metric(key + "OwnedMenu", true);
        action.Invoke();
        Wait(() => Pattern<ExpandCollapsePattern>(Field("MoreMenu"), ExpandCollapsePattern.Pattern)
            .Current.ExpandCollapseState == ExpandCollapseState.Collapsed, "VmGuideMenuStayedOpen", 1800, 60);
    }

    void VmEntryGuide()
    {
        Metric("vmGuideForegroundBefore", ForegroundKind(GetForegroundWindow()));
        Metric("vmGuideFocusInitial", ModeFocusState());
        vmFocusUnresolved = true;
        string original = SelectedModeTab();
        CheckGuideHost(original, menuOpen: false);
        Require(GuideClosed(), "VmGuideAlreadyVisible");
        initialModeTab = original;
        string address = Address(), identity = Label("Identity"), tab = Selected("Tabs");
        InvokeGuideCommand("vmGuide", original, "VmGuide", "Tor / Nym 独立虚拟机说明…");
        CheckVmGuidePanel("vmGuide", original);
        Require(LocalModeState(OrdinaryMode, original, 1, "") &&
            Address() == address && Label("Identity") == identity && Selected("Tabs") == tab,
            "VmGuideChangedCurrentPageOrMode");
        afterGuide = SampleModeButton();
        Metric("nativeVmGuideReadOnly", true);
        vmFocusUnresolved = false;
    }

    // Check the installed native menu command, not the standalone tool or
    // the browser's launcher menu. No child, file picker or keyboard input.
    void VmInstalledCheck()
    {
        const string key = "vmInstalledCheck";
        const string progress = "正在核验已装启动器… 关闭说明可取消。";
        RequireEmptyVmProfile();
        CheckInstalledVmEntry();
        int count = manifest.Keys.Count(name => name.StartsWith("RouteVM/", StringComparison.Ordinal));
        Require(count == 191, "VmInstalledCount");
        string platform = rid switch
        {
            "win-x64" => "x64",
            "win-arm64" => "ARM64",
            _ => throw new Rejected("UnsupportedArchitecture")
        };
        vmFocusUnresolved = true;
        string original = SelectedModeTab();
        Require(original == initialModeTab, "VmInstalledStartupTabChanged");
        CheckGuideHost(original, menuOpen: false);
        Require(GuideClosed(), "VmGuideAlreadyVisible");
        InvokeGuideCommand(key, original, "CheckInstalledVm", "核验已装独立启动器");
        Wait(() => Control("VmHelpPanel") is { } panel &&
            GuideControl(panel, ControlType.Group, "VmHelpPanel", "Tor / Nym 独立虚拟机说明") &&
            Control("VmCheckResult") is { } label && !label.Current.IsOffscreen && Name(label).Length > 0,
            "VmInstalledPanelUnavailable", 3000, 60);
        CheckGuideHost(original, menuOpen: false);
        var group = Field("VmHelpPanel");
        A Part(string id, ControlType type)
        {
            var matches = group.FindAll(TreeScope.Descendants, new PropertyCondition(A.AutomationIdProperty, id));
            var item = Field(id);
            Require(matches.Count == 1 && A.Equals(matches[0], item) && item.Current.ProcessId == app!.Id &&
                item.Current.ControlType == type && !item.Current.IsOffscreen && item.Current.IsEnabled &&
                item.Current.BoundingRectangle.Width > 0 && item.Current.BoundingRectangle.Height > 0,
                "VmInstalledPanelChanged");
            return item;
        }
        var result = Part("VmCheckResult", ControlType.Text);
        Wait(() => Name(result) != progress, "VmInstalledCheckTimeout", 12500, 80);
        CheckGuideHost(original, menuOpen: false);
        Require(A.Equals(group, Field("VmHelpPanel")) && A.Equals(result, Part("VmCheckResult", ControlType.Text)),
            "VmInstalledResultReplaced");
        string expected = $"启动器本次核验通过 · {platform} · {count} 个文件\n未启动。Linux 包、QEMU 和固件需另核验。";
        bool verified = Name(result).Replace("\r\n", "\n", StringComparison.Ordinal) == expected;
        var close = Part("VmHelpClose", ControlType.Button);
        var dismiss = Pattern<InvokePattern>(close, InvokePattern.Pattern);
        CheckGuideHost(original, menuOpen: false);
        Require(A.Equals(group, Field("VmHelpPanel")) && A.Equals(close, Part("VmHelpClose", ControlType.Button)) &&
            GuideControl(close, ControlType.Button, "VmHelpClose", "关闭独立虚拟机说明") &&
            IsWindowEnabled(main) && !expired && watch.ElapsedMilliseconds < phaseEnd, "VmInstalledCloseChanged");
        dismiss.Invoke();
        Wait(() => GuideClosed() && (Control("VmCheckResult") is not { } peer || peer.Current.IsOffscreen),
            "VmInstalledCheckStayedOpen", 2200, 60);
        CheckGuideHost(original, menuOpen: false);
        RequireEmptyVmProfile();
        vmFocusUnresolved = false;
        Require(verified, "VmInstalledFileCheckFailed");
        afterFileCheck = SampleModeButton();
        Metric(key + "Files", count);
        Metric(key + "Rid", rid);
        Metric(key + "ReadOnlyResult", true);
        Metric(key + "NoMediaDirectory", true);
        Metric(key + "OriginalTab", true);
    }

    string completedCsvHash = "";

    void Download()
    {
        string tab = SelectedModeTab();
        Require(Label("Mode") == OrdinaryMode && DownloadReviewWindow() == IntPtr.Zero,
            "DownloadRequiresFreshOrdinaryTab");
        MustBeAbsent(download);
        MustBeAbsent(download + ".crdownload");
        Submit(Csv);
        AcceptDownloadReview(tab);
        Wait(() => File.Exists(download) && !File.Exists(download + ".crdownload") && CompletedDownload(),
            "DownloadNotCommitted", 26000);
        Regular(download, false);
        long size = new FileInfo(download).Length;
        Require(size is > 512 and < 1048576, "UnexpectedCsvSize");
        var raw = File.ReadAllBytes(download);
        string[] lines = new UTF8Encoding(false, true).GetString(raw).TrimStart('\ufeff').Replace("\r", "").Split('\n');
        Require(lines.Length >= 50 && lines[0] == "Value,Description,Reference" &&
            new[] { "100,Continue,", "200,OK,", "404,Not Found,", "500,Internal Server Error," }
                .All(prefix => lines.Any(row => row.StartsWith(prefix, StringComparison.Ordinal))),
            "DownloadedContentNotIanaStatusCsv");
        Metric("downloadedBytes", raw.Length);
        completedCsvHash = Convert.ToHexString(SHA256.HashData(raw)).ToLowerInvariant();
        Metric("downloadSha256", completedCsvHash);
    }

    bool CompletedDownload() =>
        CompletedDownload(ReadProfileRows("downloads.jsonl", 128 * 1024));

    static bool CompletedDownload(JsonElement[]? rows)
    {
        if (rows == null || rows.Length == 0) return false;
        Require(rows.Length == 1, "UnexpectedDownloadRecords");
        var row = rows[0];
        return !row.GetProperty("Private").GetBoolean() && row.GetProperty("Title").GetString() == CsvName &&
               row.GetProperty("Url").GetString() == Csv;
    }

    void Switch(bool privacy)
    {
        var combo = Field("Tabs");
        var dropdown = Pattern<ExpandCollapsePattern>(combo, ExpandCollapsePattern.Pattern);
        if (dropdown.Current.ExpandCollapseState == ExpandCollapseState.Collapsed) dropdown.Expand();
        try
        {
            A? item = null;
            Wait(() => (item = Descendants(combo, ControlType.ListItem)
                .LastOrDefault(x => x.Current.ProcessId == app!.Id && Name(x) == (privacy ? "无痕 · 新标签页" : "新标签页"))) != null,
                "TabOptionNotFound", 4000);
            Root();
            Pattern<SelectionItemPattern>(item!, SelectionItemPattern.Pattern).Select();
        }
        finally { if (dropdown.Current.ExpandCollapseState == ExpandCollapseState.Expanded) dropdown.Collapse(); }
        Wait(() => Label("Identity") == (privacy ? "本机无痕（普通网络） · 新标签页" : "普通网络 · 新标签页"),
            "TabSwitchFailed", 4000);
    }

    void PrivateTabs()
    {
        NewBlank();
        Click("NewPrivate");
        Wait(() => Label("Identity") == "本机无痕（普通网络） · 新标签页" && Address() == "", "InPrivateUnavailable", 12000);
        CheckOnionChoice(true);
        var editor = Field("Address");
        var value = Pattern<ValuePattern>(editor, ValuePattern.Pattern);
        Require(GuideControl(editor, ControlType.Edit, "Address", "网址或搜索内容") &&
            !value.Current.IsReadOnly && value.Current.Value == "" && Label("Mode") == LocalPrivateMode &&
            A.Equals(editor, Field("Address")) && ModeWindows().Count == 0 &&
            !expired && watch.ElapsedMilliseconds < phaseEnd && BrowserForeground(), "PrivateDraftNotReady");
        value.SetValue(Draft);
        Wait(() => Address() == Draft, "CouldNotEnterDraft", 2000);
        Switch(false);
        Require(Address() == "", "DraftLeakedToStandard");
        Switch(true);
        Require(Address() == Draft, "DraftLostOnTabSwitch");
        Click("CloseTab");
        Wait(() => Label("Identity") == "普通网络 · 新标签页" && Address() == "", "PrivateTabNotClosed", 5000);
    }

    bool NoOnionActions() => Control("OnionLauncher") is not { Current.IsOffscreen: false } &&
        Control("OnionDismiss") is not { Current.IsOffscreen: false } &&
        Control("OnionNoticeText") is not { Current.IsOffscreen: false };

    void CheckOnionChoice(bool localPrivate)
    {
        // A synthetic shape only. Never click Launch, contact a site or transfer the draft.
        string text = new string('a', 55) + "d.onion";
        string origin = SelectedModeTab();
        string mode = localPrivate ? LocalPrivateMode : OrdinaryMode;
        string field = localPrivate ? "HomeSearch" : "Address";
        string go = localPrivate ? "HomeSearchGo" : "Go";
        string engine = Selected("Engine");
        bool Here(string draft) => SelectedModeTab() == origin && Label("Mode") == mode &&
            Selected("Engine") == engine && Address() == draft &&
            Pattern<ValuePattern>(Field("HomeSearch"), ValuePattern.Pattern).Current.Value == draft &&
            Control("CompanionStatus") is not { Current.IsOffscreen: false };
        void Enter(string draft)
        {
            var targetField = Field(field);
            var edit = Pattern<ValuePattern>(targetField, ValuePattern.Pattern);
            Require(targetField.Current.ControlType == ControlType.Edit && !targetField.Current.IsOffscreen &&
                !edit.Current.IsReadOnly && A.Equals(targetField, Field(field)) && BrowserForeground() &&
                SelectedModeTab() == origin && Label("Mode") == mode && !expired && watch.ElapsedMilliseconds < phaseEnd,
                "OnionEditorNotOwned");
            edit.SetValue(draft);
            Wait(() => Here(draft), "OnionLocalDraftMissing", 2400, 45);
        }
        void Offer()
        {
            Require(NoOnionActions() && Here(text) && BrowserForeground(), "OnionLocalEntryChanged");
            Click(go);
            Wait(() => Control("OnionLauncher") is { } launch && Control("OnionDismiss") is { } cancel &&
                GuideControl(launch, ControlType.Button, "OnionLauncher", "打开 Tor 和 Nym 独立启动器") &&
                GuideControl(cancel, ControlType.Button, "OnionDismiss", "取消并保留输入") &&
                Control("OnionNoticeText") is { Current.IsOffscreen: false } note &&
                Name(note).Contains("手动输入地址", StringComparison.Ordinal) &&
                !Name(note).Contains(text, StringComparison.Ordinal) && Here(text),
                "OnionExplicitChoiceMissing", 3000, 55);
        }
        Require(Here("") && NoOnionActions(), "OnionExpectedEmptyEditor");
        Enter(text);
        Offer();
        Require(BrowserForeground() && Here(text), "OnionChoiceOwnershipLost");
        Click("OnionDismiss");
        Wait(() => NoOnionActions() && Here(text), "OnionDismissChangedDraft", 2400);
        Offer();
        Enter("edited locally");
        Wait(NoOnionActions, "OnionEditedButOfferRemained", 2000);
        Enter(text);
        Require(NoOnionActions(), "OnionOfferRevivedWithoutSubmit");
        Enter("");
        Metric(localPrivate ? "onionPrivateHomeGuard" : "onionOrdinaryAddressGuard", "cancelledAndRetired");
    }

    void OnionBlock()
    {
        Require(Label("Identity") == "普通网络 · 新标签页" && Address() == "", "NoLocalStandardTab");
        CheckOnionChoice(false);
        Submit("qa-check.onion");
        Wait(() => Label("Security").Contains("未发送至搜索引擎", StringComparison.Ordinal),
                "OnionRejectionMissing", 3000);
        Require(Label("Identity") == "普通网络 · 新标签页" && Address() == "qa-check.onion", "UnexpectedOnionNavigation");
        Require(NoOnionActions(), "ShortOnionReceivedLaunchAction");
        Metric("onionMalformedHostRejected", true);
    }

    bool SnapshotHasIana(bool soleTab = false, TimingOrigin? secondary = null)
    {
        var rows = ReadProfileRows("state.json", 512 * 1024);
        if (rows == null || (soleTab && rows.Length != 1)) return false;
        if (secondary != null && (rows.Length != 2 ||
            rows[1].GetProperty("Url").GetString() != secondary.Url ||
            rows[1].GetProperty("Title").GetString() != secondary.Title)) return false;
        return rows.Any(tab => !tab.GetProperty("Private").GetBoolean() && ExactIana(tab.GetProperty("Url").GetString()!));
    }

    void VerifyRecords(bool requireIana, bool requireDownload, TimingOrigin? extra = null)
    {
        // The privacy, count and identity checks must refer to the same bytes
        // from each file, including when the browser is still appending.
        bool hasIana = false, hasDownload = false;
        foreach (string name in new[] { "state.json", "history.jsonl", "downloads.jsonl" })
        {
            bool checkDownload = requireDownload && name == "downloads.jsonl";
            var rows = ReadProfileRows(name, checkDownload ? 128 * 1024 : 512 * 1024);
            if (name == "state.json" && extra != null)
                Require(rows?.Length == 2, "ExpectedOnlyReferenceAndOwnedSecondaryTab");
            if (rows == null) continue;
            for (int index = 0; index < rows.Length; index++)
            {
                var row = rows[index];
                var url = row.GetProperty("Url").GetString()!;
                Require(!row.GetProperty("Private").GetBoolean() && !url.Contains("qa-check.onion", StringComparison.OrdinalIgnoreCase) &&
                        !row.GetRawText().Contains("QA-only private draft", StringComparison.OrdinalIgnoreCase) &&
                        !url.Contains("QA-only private draft", StringComparison.OrdinalIgnoreCase) &&
                        !row.GetProperty("Title").GetString()!.Contains("QA-only private draft", StringComparison.OrdinalIgnoreCase),
                        "UnexpectedPrivateOrBlockedRecord");
                if (name != "state.json") continue;
                if (extra != null && index == 1)
                    Require(url == extra.Url && row.GetProperty("Title").GetString() == extra.Title, "UnownedRecoveryEntry");
                else
                {
                    Require(ExactIana(url), "UnexpectedRecoveryDestination");
                    hasIana = true;
                }
            }
            if (checkDownload) hasDownload = CompletedDownload(rows);
        }
        if (requireIana) Require(hasIana, "IanaNotSaved");
        if (requireDownload) Require(hasDownload && File.Exists(download), "MissingDownloadOnRestart");
    }

    // Independent from IANA/Edge results. Count only requests to our single,
    // non-cacheable loopback URL. Never seed or edit the app's recovery file.
    void OpenSecondary(TimingOrigin origin)
    {
        NewBlank();
        Submit(origin.Url);
        Wait(() => StartLink(false, origin) != null && Selected("Tabs") == origin.Title,
             "ControlledSecondaryTabMissing", 13000);
        Metric("secondaryInitialRequests", origin.ExactRequests);
        Require(origin.Healthy && origin.ExactRequests == 1, "UnexpectedInitialSecondaryRequests");
    }

    static string DeferredTabTitle(string title) => "已保存 · " + title;

    void SelectSecondary(TimingOrigin origin, bool requireDownload)
    {
        Require(ExactIana(Address()) && Label("Identity") == "普通网络 · www.iana.org", "WrongForegroundAfterRestart");
        var combo = Field("Tabs");
        var dropdown = Pattern<ExpandCollapsePattern>(combo, ExpandCollapsePattern.Pattern);
        long began = watch.ElapsedMilliseconds;
        if (dropdown.Current.ExpandCollapseState == ExpandCollapseState.Collapsed) dropdown.Expand();
        long expanded = watch.ElapsedMilliseconds;
        long chosen;
        try
        {
            A? item = null;
            Wait(() => (item = Descendants(combo, ControlType.ListItem)
                .SingleOrDefault(x => x.Current.ProcessId == app!.Id && Name(x) == DeferredTabTitle(origin.Title))) != null,
                 "DeferredTabOptionMissing", 4000);
            Root();
            var action = Pattern<SelectionItemPattern>(item!, SelectionItemPattern.Pattern);
            Metric("secondaryRequestsBeforeSelection", origin.ExactRequests);
            Require(origin.Healthy && origin.ExactRequests == 1, "SecondaryLoadedBeforeSelection");
            chosen = watch.ElapsedMilliseconds;
            action.Select();
        }
        finally { if (dropdown.Current.ExpandCollapseState == ExpandCollapseState.Expanded) dropdown.Collapse(); }
        Wait(() => StartLink(false, origin) != null && Selected("Tabs") == origin.Title,
            "SelectedSecondaryTabNotRendered", 13000);
        long rendered = watch.ElapsedMilliseconds;
        Metric("secondarySelectToRenderedMs", rendered - chosen);
        Metric("secondaryOpenPickerToRenderedMs", rendered - began);
        Metric("secondaryExpandCallMs", expanded - began);
        Metric("secondaryPickerToSelectMs", chosen - began);
        Metric("secondaryRequestsAfterSelection", origin.ExactRequests);
        Require(origin.Healthy && origin.ExactRequests == 2, "MissingOrRepeatedSecondaryNavigation");
        long closeStart = watch.ElapsedMilliseconds;
        Click("CloseTab");
        Wait(() => ExactIana(Address()) && Label("Identity") == "普通网络 · www.iana.org", "ReferenceTabNotRestored", 4000);
        Metric("secondaryCloseToReferenceUiMs", watch.ElapsedMilliseconds - closeStart);
        Wait(() => SnapshotHasIana(soleTab: true), "RemovedSecondaryStillRecoverable", 4000, 50);
        Metric("secondaryCloseToSingleRecordObservedMs", watch.ElapsedMilliseconds - closeStart);
        VerifyRecords(true, requireDownload);
        Require(origin.ExactRequests == 2, "SecondaryReplayedAfterClose");
    }

    void VerifyReopenedSecondary(TimingOrigin origin, bool requireDownload)
    {
        // Only the disposable runner's known loopback GET is ever confirmed.
        // A wrong or missing candidate must fail before another navigation.
        Require(origin.Healthy && origin.ExactRequests == 2 && SnapshotHasIana(soleTab: true) &&
            ExactIana(Address()), "ReopenBaselineUnavailable");
        var menu = Pattern<ExpandCollapsePattern>(Field("MoreMenu"), ExpandCollapsePattern.Pattern);
        bool invoked = false;
        menu.Expand();
        try
        {
            var action = Field("ReopenClosedTab");
            Require(action.Current.ControlType == ControlType.MenuItem && action.Current.IsEnabled &&
                !action.Current.IsOffscreen && action.Current.AcceleratorKey == "Ctrl+Shift+T",
                "ReopenMenuUnavailable");
            Pattern<InvokePattern>(action, InvokePattern.Pattern).Invoke();
            invoked = true;
        }
        finally { if (!invoked && menu.Current.ExpandCollapseState == ExpandCollapseState.Expanded) menu.Collapse(); }
        Wait(() => Label("Identity") == "普通网络 · 待确认网址" && Address() == origin.Url &&
            Field("Address").Current.HasKeyboardFocus &&
            Pattern<ValuePattern>(Field("HomeSearch"), ValuePattern.Pattern).Current.Value == origin.Url &&
            Control("OpenReviewedAddress") is { Current.IsOffscreen: false, Current.IsEnabled: true },
            "ReopenReviewNotFocused", 4500);
        var open = Field("OpenReviewedAddress");
        var bounds = open.Current.BoundingRectangle;
        var editor = Field("HomeSearch").Current.BoundingRectangle;
        Require(!bounds.IsEmpty && !editor.IsEmpty && bounds.Left >= editor.Right - 1 &&
            bounds.Top < editor.Bottom && open.Current.IsKeyboardFocusable &&
            Control("HomeSearchGo") is not { Current.IsOffscreen: false } &&
            Label("WelcomeText").Contains("不会重发原表单", StringComparison.Ordinal),
            "ReopenConfirmationNotUsable");
        Require(origin.Healthy && origin.ExactRequests == 2 && SnapshotHasIana(soleTab: true) &&
            Address() == origin.Url && Label("Identity") == "普通网络 · 待确认网址", "ReopenBeforeConfirmation");
        Metric("reopenRequestsBeforeConfirmation", origin.ExactRequests);
        Click("OpenReviewedAddress");
        Wait(() => Address() == origin.Url && StartLink(false, origin) != null && Selected("Tabs") == origin.Title &&
            SnapshotHasIana(secondary: origin), "ReopenedLoopbackNotRenderedOrSaved", 13000);
        Require(origin.Healthy && origin.ExactRequests == 3, "ReopenedLoopbackNotExactlyOnce");
        Metric("reopenRequestsAfterConfirmation", origin.ExactRequests);
        Click("CloseTab");
        Wait(() => ExactIana(Address()) && Label("Identity") == "普通网络 · www.iana.org" &&
            SnapshotHasIana(soleTab: true), "ReopenReferenceNotRestored", 4500);
        VerifyRecords(true, requireDownload);
        Require(origin.Healthy && origin.ExactRequests == 3, "ReopenedTabReplayedAfterClose");
    }

    int Execute()
    {
        TimingOrigin? secondary = null;
        int exit = 1;
        try
        {
            if (!Step("freshRunnerAndPayload", 30, () =>
            {
                Preflight();
                CheckProfileObserver();
                CheckLibrarySelection();
                CheckBlockedButtonState();
            })) return exit = 2;
            if (!Step("installAndVerifyShortcut", 52, Install)) return 1;
            if (!Step("coldStart", 35, () => Launch(false))) return 1;
            Step("coldNativeEntry", 29, ColdEntry);
            Step("ownedLocalWindowCapture", 6, CaptureLocalTab);
            // Verify both read-only commands on the real shortcut tab before
            // any temporary search editor, tab finder or close-last-tab action.
            Step("nativeVmEntryGuide", 10, VmEntryGuide);
            if (!vmFocusUnresolved)
                Step("nativeVmInstalledCheck", 23, VmInstalledCheck);
            else
                NotTested("nativeVmInstalledCheck", "GuideFocusNotVerified");
            if (vmFocusUnresolved)
            {
                NotTested("nativeModeMenu", "GuideFocusNotVerified");
                NotTested("nativeVmSetupCancel", "GuideFocusNotVerified");
                NotTested("nativeVmArchiveCancel", "InitialPickerExitNotVerified");
                NotTested("nativeVmVerifyCancel", "GuideFocusNotVerified");
                return 1;
            }
            // A failed new-menu assertion stays failed. Continue the existing
            // network flows only from the original, empty ordinary tab.
            bool modeVerified = Step("nativeModeMenu", 42, VerifyModeMenu);
            bool blockedBeforeDraft = !modeVerified && unsentEscape is { Ordinary: null, Private: null };
            if (!modeVerified)
            {
                if (vmFocusUnresolved)
                {
                    NotTested("nativeVmSetupCancel", "MenuFocusNotVerified");
                    NotTested("nativeVmVerifyCancel", "MenuFocusNotVerified");
                    NotTested("nativeVmArchiveCancel", "InitialPickerExitNotVerified");
                    if (unsentEscape == null || !Step("modeMenuFailureIsolation", 5, RetireUnsentModeTabs))
                        return 1;
                    // The mode stage remains FAILED and neither protected
                    // operation is attempted. Only the ordinary tab recovered.
                    independentAfterModeFailure = true;
                }
                else if (!Step("modeMenuFailureIsolation", 5, ConfirmModeIsolation)) return 1;
            }
            bool readOnlyVerified = false;
            if (!independentAfterModeFailure)
            {
                if (!Step("nativeVmSetupCancel", 38, VerifyVmSetupCancel))
                {
                    NotTested("nativeVmArchiveCancel", "InitialPickerExitNotVerified");
                    NotTested("nativeVmVerifyCancel", "InitialPickerExitNotVerified");
                    if (vmFocusUnresolved || !Step("vmSetupFailureIsolation", 5, ConfirmVmSetupIsolation)) return 1;
                }
                else if (!Step("nativeVmArchiveCancel", 48, VerifyVmArchiveCancel))
                {
                    NotTested("nativeVmVerifyCancel", "ArchivePickerExitNotVerified");
                    if (vmFocusUnresolved || !Step("vmArchiveFailureIsolation", 5, ConfirmVmSetupIsolation)) return 1;
                }
                else if (!modeVerified)
                    NotTested("nativeVmVerifyCancel", "MenuFocusNotVerified");
                else
                {
                    readOnlyVerified = Step("nativeVmVerifyCancel", 48, VerifyVmReadOnlyCancel);
                    if (!readOnlyVerified && (vmFocusUnresolved ||
                        !Step("vmVerifyFailureIsolation", 5, ConfirmVmSetupIsolation))) return 1;
                }
            }
            if (!readOnlyVerified) NotTested("nativeOnionReturn", "ReadOnlyPickerExitNotVerified");
            else if (!Step("nativeOnionReturn", 40, VerifyOnionReturn)) return 1;
            // This preview deliberately closes both tabs. Even a successful
            // background isolation check must prove a fresh local tab here
            // before any subsequent website request is allowed.
            if (!Step("ownedNewTabPreview", 16, CaptureNewTab)) return 1;
            if (Step("bingRenderedResult", 36, Bing))
                Step("bingResultToIana", 46, ClickResult);
            Metric("bingChallengeOrRefusal", searchChallenge);
            bool retired = Step("retireSearchTabs", 18, ReturnToLocal);
            bool direct = Step("ianaDirectHttps", 38, Direct);
            bool bookmarked = direct && Step("bookmarkVisibleOnSave", 12, AddOwnedBookmark);
            if (!direct) NotTested("bookmarkVisibleOnSave", "IanaNavigationIncomplete");
            bool downloadOk = Step("newStandardTab", 12, NewBlank) && Step("downloadCsv", 48, Download);
            if (downloadOk) Step("completedDownloadLibrary", 10, CheckDownloadLibrary);
            else NotTested("completedDownloadLibrary", "DownloadIncomplete");
            bool controlsOnly = false;
            if (!BrowserForeground())
            {
                NotTested("privateTabSwitchAndClose", "BrowserKeyboardForegroundUnavailable");
                NotTested("onionAddressBoundary", "PrivateTabSwitchNotVerified");
                controlsOnly = blockedBeforeDraft && independentAfterModeFailure;
            }
            else if (Step("privateTabSwitchAndClose", 43, PrivateTabs))
                Step("onionAddressBoundary", 17, OnionBlock);
            if (direct && retired && Env("YNX_WINDOWS_QA_DEFERRED_RESTORE") == "1")
                Step("saveOwnedSecondaryTab", 20, () =>
                {
                    VerifyRecords(true, downloadOk);
                    secondary = new TimingOrigin();
                    OpenSecondary(secondary);
                });
            if (!Step("exit", 13, Close)) return 1;
            bool clean = Step("closedProfile", 5, () => VerifyRecords(direct, downloadOk, secondary));
            if (clean && retired && direct && Step("restartFromShortcut", 35, () => Launch(true)))
            {
                bool restored = Step("restoredIanaDocument", 38, () => WaitForIana("restored"));
                bool records = Step("restoredRecords", 6, () => VerifyRecords(true, downloadOk, secondary));
                bool secondaryRetired = secondary == null;
                if (secondary != null && restored && records)
                {
                    secondaryRetired = Step("deferredTabActivation", 26, () => SelectSecondary(secondary, downloadOk));
                    if (secondaryRetired && independentAfterModeFailure && !BrowserForeground())
                        NotTested("reopenClosedTabReview", "BrowserKeyboardForegroundUnavailable");
                    else if (secondaryRetired)
                        secondaryRetired = Step("reopenClosedTabReview", 26, () => VerifyReopenedSecondary(secondary, downloadOk));
                }
                if (Env("YNX_WINDOWS_QA_EDGE_COMPARE") == "1" && restored && records)
                {
                    if (secondaryRetired && independentAfterModeFailure && !BrowserForeground())
                    {
                        NotTested("edgePairedIana", "BrowserKeyboardForegroundUnavailable");
                        NotTested("postComparisonRecords", "ForegroundComparisonNotStarted");
                    }
                    else if (secondaryRetired)
                    {
                        Step("edgePairedIana", 105, CompareEdge);
                        Step("postComparisonRecords", 6, () => VerifyRecords(true, downloadOk));
                    }
                    else
                    {
                        NotTested("edgePairedIana", "DeferredTabActivationDidNotComplete");
                        NotTested("postComparisonRecords", "DeferredTabActivationDidNotComplete");
                    }
                }
                // Do not warm the reference page before the benchmark or
                // disturb the deferred tab and its exact request count.
                if (restored && records && secondaryRetired)
                {
                    bool reopened = bookmarked && Step("bookmarkAfterRestart", 42, () => VisitLibraryReference(true));
                    if (!bookmarked) NotTested("bookmarkAfterRestart", "BookmarkNotConfirmed");
                    if (reopened) Step("cancelAndRemoveOwnedBookmark", 14, ClearOwnedBookmark);
                    else NotTested("cancelAndRemoveOwnedBookmark", "BookmarkReopenIncomplete");
                    if (Step("historyToIana", 42, () => VisitLibraryReference(false)) &&
                        Step("refusedNavigationOnLocalOrigin", 28, () => CheckFailedNavigation(false)))
                        Step("stopBeforeHeadersOnLocalOrigin", 28, () => CheckFailedNavigation(true));
                }
                else
                {
                    NotTested("bookmarkAfterRestart", "RestoredReferenceUnavailable");
                    NotTested("cancelAndRemoveOwnedBookmark", "RestoredReferenceUnavailable");
                    NotTested("historyToIana", "RestoredReferenceUnavailable");
                }
                // Leave the established Bing, restore, IANA and comparison
                // observations untouched. Only now may we open another site.
                bool referenceRestored = CheckYnxSearch(restored && records && secondaryRetired);
                if (!referenceRestored)
                    NotTested("nativeNarrowModeAndEngine", "SearchTabRecoveryRequired");
                else if (!modeVerified && !independentAfterModeFailure)
                    NotTested("nativeNarrowModeAndEngine", "MenuFocusNotVerified");
                else if (independentAfterModeFailure || !BrowserForeground())
                    NotTested("nativeNarrowModeAndEngine", "BrowserKeyboardForegroundUnavailable");
                else
                    Step("nativeNarrowModeAndEngine", 38, CheckNarrowModeAndEngine);
                // A separate control-only observation, after all existing
                // workflows. Never replace or retry an unverified keyboard step.
                if (controlsOnly)
                {
                    if (referenceRestored && !vmFocusUnresolved && SameTabBackground())
                        Step("ownedPrivateTabControls", 34, VerifyOwnedPrivateTabControls);
                    else
                        NotTested("ownedPrivateTabControls", "StableTabOwnerUnavailable");
                }
                Step("exitAfterRestart", 13, Close);
            }
            else failed = true;
            return exit = failed ? 1 : 0;
        }
        catch (Exception ex)
        {
            Metric("unexpectedFailure", Reason(ex));
            return 1;
        }
        finally
        {
            RequestOwnedClose();
            secondary?.Dispose();
            lock (gate)
            {
                if (!expired) Write(exit == 0 ? "PASSED" : exit == 2 ? "REFUSED" : "INCOMPLETE");
            }
        }
    }
}
