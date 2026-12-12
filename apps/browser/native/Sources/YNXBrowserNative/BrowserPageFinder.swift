import AppKit
import WebKit

/// Keep the app's find field and feedback scoped to the page that opened them.
@MainActor final class BrowserPageFinder: NSObject, NSTextFieldDelegate {
    private weak var page: WKWebView?
    private var bar: NSVisualEffectView?
    private weak var field: NSTextField?
    private weak var feedback: NSTextField?
    private weak var previousButton: NSButton?
    private weak var nextButton: NSButton?
    private var pending: Task<Void, Never>?
    private var request = UUID()

    func show(in page: WKWebView, anchoredTo anchor: NSView) {
        guard page.isDescendant(of: anchor), let parent = anchor.superview, let window = page.window else {
            dismiss()
            return
        }
        if self.page !== page || bar?.superview !== parent {
            dismiss()
            self.page = page
            let bar = makeBar()
            self.bar = bar
            parent.addSubview(bar, positioned: .above, relativeTo: anchor)
            NSLayoutConstraint.activate([
                bar.trailingAnchor.constraint(equalTo: anchor.trailingAnchor, constant: -8),
                bar.topAnchor.constraint(equalTo: anchor.topAnchor, constant: 6)
            ])
        }
        if let field {
            window.makeFirstResponder(field)
            field.selectText(nil)
        }
    }

    func move(in page: WKWebView, anchoredTo anchor: NSView, backwards: Bool) {
        guard self.page === page, bar?.window === page.window, page.isDescendant(of: anchor),
              let field, !field.stringValue.isEmpty else {
            show(in: page, anchoredTo: anchor)
            return
        }
        search(backwards: backwards)
    }

    func dismissUnlessSearching(in visiblePage: WKWebView?) {
        if bar != nil && (visiblePage == nil || page !== visiblePage) { dismiss() }
    }

    func dismissIfSearching(in leavingPage: WKWebView) {
        if page === leavingPage { dismiss() }
    }

    func dismiss() {
        pending?.cancel()
        pending = nil
        request = UUID()
        page = nil
        bar?.removeFromSuperview()
        bar = nil
    }

    private func makeBar() -> NSVisualEffectView {
        let bar = NSVisualEffectView()
        bar.material = .popover
        bar.blendingMode = .withinWindow
        bar.wantsLayer = true
        bar.layer?.cornerRadius = 6
        bar.translatesAutoresizingMaskIntoConstraints = false
        let input = NSTextField()
        input.placeholderString = "Find on Page"
        input.setAccessibilityLabel("Find on Page")
        input.delegate = self
        input.widthAnchor.constraint(equalToConstant: 155).isActive = true
        let feedback = NSTextField(labelWithString: "")
        feedback.font = .systemFont(ofSize: NSFont.smallSystemFontSize)
        feedback.textColor = .secondaryLabelColor
        let previous = arrow("chevron.up", "Previous Match", #selector(previousMatch))
        let next = arrow("chevron.down", "Next Match", #selector(nextMatch))
        let close = NSButton(title: "Done", target: self, action: #selector(closeBar))
        let stack = NSStackView(views: [input, feedback, previous, next, close])
        stack.spacing = 4
        stack.translatesAutoresizingMaskIntoConstraints = false
        bar.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: bar.leadingAnchor, constant: 8),
            stack.trailingAnchor.constraint(equalTo: bar.trailingAnchor, constant: -8),
            stack.topAnchor.constraint(equalTo: bar.topAnchor, constant: 5),
            stack.bottomAnchor.constraint(equalTo: bar.bottomAnchor, constant: -5)
        ])
        self.field = input
        self.feedback = feedback
        previousButton = previous
        nextButton = next
        return bar
    }

    private func arrow(_ symbol: String, _ label: String, _ action: Selector) -> NSButton {
        let button = NSButton(title: label, target: self, action: action)
        if let image = NSImage(systemSymbolName: symbol, accessibilityDescription: label) {
            button.image = image
            button.imagePosition = .imageOnly
        }
        button.toolTip = label
        button.setAccessibilityLabel(label)
        button.isEnabled = false
        return button
    }

    @objc private func closeBar() {
        let previousPage = page
        dismiss()
        if let previousPage { previousPage.window?.makeFirstResponder(previousPage) }
    }

    @objc private func previousMatch() { search(backwards: true) }
    @objc private func nextMatch() { search(backwards: false) }

    func control(_ control: NSControl, textView: NSTextView, doCommandBy command: Selector) -> Bool {
        guard control === field, !textView.hasMarkedText() else { return false }
        switch command {
        case #selector(NSResponder.cancelOperation(_:)):
            closeBar()
        case #selector(NSResponder.insertNewline(_:)), #selector(NSResponder.insertLineBreak(_:)):
            search(backwards: NSApp.currentEvent?.modifierFlags.contains(.shift) == true)
        default:
            return false
        }
        return true
    }

    func controlTextDidChange(_ notification: Notification) {
        guard page != nil, let field, notification.object as? NSTextField === field else { return }
        pending?.cancel()
        request = UUID()
        feedback?.stringValue = ""
        let marked = (field.currentEditor() as? NSTextView)?.hasMarkedText() == true
        let canSearch = !field.stringValue.isEmpty && !marked
        previousButton?.isEnabled = canSearch
        nextButton?.isEnabled = canSearch
        guard canSearch else { return }
        pending = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(150)) } catch { return }
            self?.search(backwards: false)
        }
    }

    private func search(backwards: Bool) {
        pending?.cancel()
        pending = nil
        guard let page, let field, !field.stringValue.isEmpty,
              (field.currentEditor() as? NSTextView)?.hasMarkedText() != true else { return }
        let current = UUID()
        request = current
        let options = WKFindConfiguration()
        options.backwards = backwards
        options.wraps = true
        page.find(field.stringValue, configuration: options) { [weak self, weak page] result in
            guard let self, page != nil, self.page === page, self.request == current else { return }
            self.feedback?.stringValue = result.matchFound ? "Match found" : "No matches"
        }
    }
}
