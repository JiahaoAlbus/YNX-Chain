import AppKit

@MainActor final class BrowserHomeView: NSView {
    private let search: BrowserChromeSearchField
    private let title = BrowserChromeTheme.label("New Tab", size: 28, weight: .semibold)
    private let detail = NSTextField(wrappingLabelWithString: "")
    private let privateNote = BrowserChromeTheme.label("Private browsing · Direct connection", size: 12, color: BrowserChromeTheme.secondary)
    private let progress = NSProgressIndicator()
    private let retryButton: BrowserChromeTextButton
    private let backButton: BrowserChromeTextButton
    private let recoveryActions = NSStackView()
    private var hasFeedback = false
    private var isPrivate = false

    init(navigate: @escaping (String) -> Void, retry: @escaping () -> Void, back: @escaping () -> Void) {
        search = BrowserChromeSearchField(onSubmit: navigate)
        retryButton = BrowserChromeTextButton("Try Again", symbol: "arrow.clockwise", action: retry)
        backButton = BrowserChromeTextButton("Go Back", symbol: "arrow.left", action: back)
        super.init(frame: .zero)
        BrowserChromeTheme.paint(self, background: BrowserChromeTheme.background)
        title.alignment = .center
        detail.font = .systemFont(ofSize: 13)
        detail.textColor = BrowserChromeTheme.secondary
        detail.alignment = .center
        detail.maximumNumberOfLines = 4
        privateNote.alignment = .center
        progress.style = .spinning
        progress.controlSize = .small
        progress.isDisplayedWhenStopped = false
        let heading = NSStackView(views: [progress, title])
        heading.orientation = .horizontal
        heading.alignment = .centerY
        heading.spacing = 8
        recoveryActions.orientation = .horizontal
        recoveryActions.spacing = 16
        recoveryActions.addArrangedSubview(retryButton)
        recoveryActions.addArrangedSubview(backButton)
        let column = NSStackView(views: [heading, detail, recoveryActions, search, privateNote])
        column.orientation = .vertical
        column.alignment = .centerX
        column.spacing = 14
        column.translatesAutoresizingMaskIntoConstraints = false
        addSubview(column)
        let preferredWidth = column.widthAnchor.constraint(equalToConstant: 560)
        preferredWidth.priority = .defaultHigh
        NSLayoutConstraint.activate([
            column.centerXAnchor.constraint(equalTo: centerXAnchor), column.centerYAnchor.constraint(equalTo: centerYAnchor),
            column.widthAnchor.constraint(lessThanOrEqualTo: widthAnchor, constant: -48), preferredWidth,
            search.widthAnchor.constraint(equalTo: column.widthAnchor), detail.widthAnchor.constraint(equalTo: column.widthAnchor),
            heading.widthAnchor.constraint(lessThanOrEqualTo: column.widthAnchor)
        ])
        updatePrivateMode(false)
        updateRecoveryActions(canRetry: false, canGoBack: false)
        clearNavigationFeedback()
    }
    required init?(coder: NSCoder) { nil }

    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        BrowserChromeTheme.refreshAll()
    }

    func updateSearchProvider(name: String, host: String) {
        search.updateProvider(name)
        search.toolTip = host
    }

    func focusSearch() { search.focusInput() }
    var editingSearchDraft: String? { search.editingDraft }

    func updatePrivateMode(_ value: Bool) {
        isPrivate = value
        privateNote.isHidden = !value
        if !hasFeedback { title.stringValue = value ? "Private Tab" : "New Tab" }
    }

    func updateRecoveryActions(canRetry: Bool, canGoBack: Bool) {
        retryButton.isHidden = !canRetry
        backButton.isHidden = !canGoBack
        recoveryActions.isHidden = !hasFeedback || (!canRetry && !canGoBack)
    }

    func updateNavigationFeedback(title: String, detail: String, isLoading: Bool) {
        hasFeedback = true
        self.title.stringValue = title
        self.detail.stringValue = detail
        self.detail.isHidden = detail.isEmpty
        progress.isHidden = !isLoading
        if isLoading { progress.startAnimation(nil) } else { progress.stopAnimation(nil) }
        recoveryActions.isHidden = isLoading || (retryButton.isHidden && backButton.isHidden)
    }

    func clearNavigationFeedback() {
        hasFeedback = false
        title.stringValue = isPrivate ? "Private Tab" : "New Tab"
        detail.stringValue = ""
        detail.isHidden = true
        progress.stopAnimation(nil)
        progress.isHidden = true
        recoveryActions.isHidden = true
    }
}
