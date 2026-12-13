import AppKit

/// A result surface belongs to a Home tab. Queries never become history URLs
/// and opening a link is always an explicit, separate Standard navigation.
@MainActor final class BrowserLocalSearchPanel: NSView {
    let query: String
    private let isolated: Bool
    private let openHit: (URL) -> Void
    private let edit: () -> Void
    private let choose: () -> Void
    private let list = NSStackView()
    private let heading = BrowserChromeTheme.label("",size:22,weight:.semibold)
    private let summary = NSTextField(wrappingLabelWithString:"")
    private let scroll = NSScrollView()
    private let zh = Locale.preferredLanguages.first?.hasPrefix("zh") == true
    private var task: Task<Void,Never>?
    private var revision: UInt64 = 0
    private var generation: UInt64 = 0
    private let accent = NSColor(name:nil) { appearance in
        appearance.bestMatch(from:[.darkAqua,.aqua]) == .darkAqua
            ? BrowserChromeTheme.color(0x9BB8FF) : BrowserChromeTheme.color(0x002FA7)
    }

    init(query: String, isolated: Bool, openHit: @escaping (URL) -> Void,
         edit: @escaping () -> Void, choose: @escaping () -> Void) {
        self.query = query
        self.isolated = isolated
        self.openHit = openHit
        self.edit = edit
        self.choose = choose
        super.init(frame:.zero)
        BrowserChromeTheme.paint(self,background:BrowserChromeTheme.background)
        let title = BrowserChromeTheme.label("YNX Search",size:14,weight:.semibold,color:accent)
        title.setAccessibilityLabel("YNX Search")
        heading.stringValue = query
        heading.isSelectable = true
        summary.font = .systemFont(ofSize:13)
        summary.textColor = BrowserChromeTheme.secondary
        let revise = BrowserChromeTextButton(zh ? "修改搜索词":"Edit search",symbol:"pencil",action:edit)
        let other = BrowserChromeTextButton(zh ? "选择其他引擎…":"Choose another engine…",symbol:"magnifyingglass",action:choose)
        let refresh = BrowserChromeTextButton(zh ? "刷新索引":"Refresh index",symbol:"arrow.clockwise") { [weak self] in self?.refresh() }
        let actions = NSStackView(views:[revise,other,refresh])
        actions.orientation = .horizontal
        actions.spacing = 22
        for button in [revise,other,refresh] { button.contentTintColor = accent }
        let header = NSStackView(views:[title,heading,summary,actions])
        header.orientation = .vertical
        header.alignment = .leading
        header.spacing = 12
        let separator = NSBox()
        separator.boxType = .separator
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        let doc = LibraryDocumentView(frame:.zero)
        doc.translatesAutoresizingMaskIntoConstraints = false
        scroll.documentView = doc
        list.translatesAutoresizingMaskIntoConstraints = false
        list.orientation = .vertical
        list.alignment = .leading
        list.spacing = 19
        doc.addSubview(list)
        for item in [header,separator,scroll] as [NSView] {
            item.translatesAutoresizingMaskIntoConstraints = false
            addSubview(item)
        }
        let minHeight = doc.heightAnchor.constraint(equalTo:scroll.contentView.heightAnchor)
        minHeight.priority = .defaultLow
        let preferred = header.widthAnchor.constraint(equalToConstant:820)
        preferred.priority = .defaultHigh
        NSLayoutConstraint.activate([
            header.centerXAnchor.constraint(equalTo:centerXAnchor),
            preferred,header.widthAnchor.constraint(lessThanOrEqualTo:widthAnchor,constant:-64),
            header.topAnchor.constraint(equalTo:topAnchor,constant:38),
            heading.widthAnchor.constraint(equalTo:header.widthAnchor),
            summary.widthAnchor.constraint(equalTo:header.widthAnchor),
            separator.topAnchor.constraint(equalTo:header.bottomAnchor,constant:22),
            separator.widthAnchor.constraint(equalTo:header.widthAnchor),
            separator.leadingAnchor.constraint(equalTo:header.leadingAnchor),
            scroll.topAnchor.constraint(equalTo:separator.bottomAnchor,constant:18),
            scroll.bottomAnchor.constraint(equalTo:bottomAnchor,constant:-14),
            scroll.leadingAnchor.constraint(equalTo:header.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo:header.trailingAnchor),
            doc.leadingAnchor.constraint(equalTo:scroll.contentView.leadingAnchor),
            doc.topAnchor.constraint(equalTo:scroll.contentView.topAnchor),
            doc.widthAnchor.constraint(equalTo:scroll.contentView.widthAnchor),
            doc.heightAnchor.constraint(greaterThanOrEqualTo:scroll.contentView.heightAnchor),minHeight,
            list.leadingAnchor.constraint(equalTo:doc.leadingAnchor),
            list.topAnchor.constraint(equalTo:doc.topAnchor),
            list.trailingAnchor.constraint(equalTo:doc.trailingAnchor,constant:-12),
            list.bottomAnchor.constraint(lessThanOrEqualTo:doc.bottomAnchor,constant:-12)
        ])
        summary.stringValue = zh ? "正在查询本机索引…" : "Searching the local index…"
    }
    required init?(coder: NSCoder) { nil }

    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        BrowserChromeTheme.refresh(self)
    }
    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if window == nil { invalidate() } else { refresh() }
    }
    func invalidate() {
        generation &+= 1
        task?.cancel()
        task = nil
    }
    func refresh(opening selected: BrowserDocHit? = nil) {
        invalidate()
        let current = generation
        // Re-evaluate removals on activation, reload and click. Never use an old
        // or now-disabled row just because it is still visible in the window.
        task = Task { [weak self,query,isolated] in
            let response = await BrowserEmbeddedSearch.shared.lookup(query,isolated:isolated)
            guard !Task.isCancelled, let self, self.generation == current, self.window != nil else { return }
            self.present(response)
            if let hit = selected, response.state == .ok, response.results.contains(hit),
               self.window?.isKeyWindow == true, let url = URL(string:hit.url) {
                self.openHit(url)
            }
        }
    }
    private func present(_ page:BrowserDocResults) {
        revision &+= 1
        let expected = revision
        for child in list.arrangedSubviews {
            list.removeArrangedSubview(child)
            child.removeFromSuperview()
        }
        switch page.state {
        case .unavailable:
            summary.stringValue = zh
                ? "当前没有可用的本机索引。请刷新或选择其他搜索引擎。搜索词未发送到网络。"
                : "The local index is unavailable. Refresh it or choose another engine. Your query stayed on this Mac."
        case .invalid:
            summary.stringValue = zh ? "请输入 1 至 256 个字符。" : "Enter between 1 and 256 characters."
        case .ok:
            let date = String((page.updatedAt ?? "").prefix(10))
            let count = page.results.count
            let match = zh ? (count == 0 ? "本机未找到匹配结果" : "找到 \(count) 条结果") :
                (count == 0 ? "No local matches" : "\(count) local " + (count == 1 ? "match":"matches"))
            let scope = zh ? "Python 标准库文档 · \(page.count) 篇 · 更新于 \(date)" :
                "Python standard library · \(page.count) documents · Updated \(date)"
            let tip = zh ? "仅搜索本机标题。点击结果会在新的 Standard 标签页访问网站。" :
                "Titles on this Mac only. Links open online in a new Standard tab."
            summary.stringValue = match + "   ·   " + scope + "\n" + tip
            if let instant = page.updatedAt {
                let format = ISO8601DateFormatter()
                format.formatOptions = [.withInternetDateTime,.withFractionalSeconds]
                if let stamp = format.date(from:instant), Date().timeIntervalSince(stamp) > 96*3600 {
                    summary.stringValue += zh ? "  索引可能已过时。" : "  The index may be out of date."
                }
            }
            for hit in page.results {
                let link = BrowserChromeTextButton(hit.title) { [weak self] in
                    guard let self, self.revision == expected else { return }
                    self.refresh(opening:hit)
                }
                link.toolTip = hit.url
                link.font = .systemFont(ofSize:16,weight:.medium)
                link.contentTintColor = accent
                link.lineBreakMode = .byTruncatingTail
                link.setContentCompressionResistancePriority(.defaultLow,for:.horizontal)
                let site = BrowserChromeTheme.label(hit.url,size:12,color:BrowserChromeTheme.secondary)
                site.isSelectable = true
                let row = NSStackView(views:[link,site])
                row.orientation = .vertical
                row.alignment = .leading
                row.spacing = 4
                list.addArrangedSubview(row)
                row.widthAnchor.constraint(equalTo:list.widthAnchor).isActive = true
                link.widthAnchor.constraint(equalTo:row.widthAnchor).isActive = true
                site.widthAnchor.constraint(equalTo:row.widthAnchor).isActive = true
            }
            if count == 0 {
                let tip = zh ? "试试“数据库”、“时区”或“压缩文件”。" : "Try “sqlite3”, “time zone” or “zip file”."
                list.addArrangedSubview(BrowserChromeTheme.label(tip,size:14,color:BrowserChromeTheme.secondary))
            }
        }
        scroll.documentView?.scroll(.zero)
    }
}
