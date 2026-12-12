import AppKit

@main @MainActor private final class AddressFieldEditingProbe: NSObject {
    private var submissions: [String] = []
    private let tab = UUID()

    @objc private func submit(_ field: BrowserAddressField) {
        submissions.append(field.stringValue)
        field.displayLocation("https://search.example/?q=typed", for: tab, replacingDraft: true)
    }

    static func main() {
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.prohibited)
        let probe = AddressFieldEditingProbe()
        withExtendedLifetime(probe) { probe.run() }
    }

    private func run() {
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 500, height: 80),
                              styleMask: [.borderless], backing: .buffered, defer: false)
        let field = BrowserAddressField(frame: NSRect(x: 12, y: 12, width: 460, height: 28))
        field.target = self
        field.action = #selector(submit(_:))
        window.contentView!.addSubview(field)
        func edit(_ draft: String) -> NSTextView {
            precondition(window.makeFirstResponder(field))
            guard let editor = field.currentEditor() as? NSTextView else { preconditionFailure("Missing field editor") }
            editor.selectAll(nil)
            editor.insertText(draft, replacementRange: editor.selectedRange())
            return editor
        }

        field.displayLocation("https://one.example/", for: tab)
        precondition(window.makeFirstResponder(field))
        guard let focused = field.currentEditor() as? NSTextView else { preconditionFailure("Missing field editor") }
        focused.selectAll(nil)
        let redirect = "https://two.example/landing"
        field.displayLocation(redirect, for: tab)
        precondition(focused.string == redirect && field.stringValue == redirect)
        precondition(focused.selectedRange() == NSRange(location: 0, length: redirect.utf16.count))
        precondition(submissions.isEmpty)

        let draft = "https://typed.example/query"
        let editor = edit(draft)
        let selection = NSRange(location: 3, length: 2)
        editor.setSelectedRange(selection)
        field.displayLocation("https://one.example/", for: tab)
        field.displayLocation("https://one.example/redirect", for: tab)
        precondition(editor.string == draft && editor.selectedRange() == selection)
        // A committed URL temporarily matching the draft does not submit it.
        field.displayLocation(draft, for: tab)
        field.displayLocation("https://one.example/redirect", for: tab)
        precondition(editor.string == draft && editor.selectedRange() == selection)
        editor.setMarkedText("拼音", selectedRange: NSRange(location: 2, length: 0),
                             replacementRange: NSRange(location: 0, length: editor.string.utf16.count))
        field.displayLocation("https://one.example/redirect", for: tab)
        precondition(editor.hasMarkedText() && editor.string == "拼音")
        editor.unmarkText()
        precondition(window.makeFirstResponder(nil))
        precondition(submissions.isEmpty && field.stringValue == "https://one.example/redirect")

        let submitting = edit("typed")
        submitting.doCommand(by: #selector(NSResponder.insertNewline(_:)))
        precondition(submissions == ["typed"] && field.stringValue == "https://search.example/?q=typed")

        _ = edit("draft for first tab")
        field.displayLocation("https://two.example/", for: UUID())
        precondition(field.stringValue == "https://two.example/" && submissions == ["typed"])
        print("PASS: focused redirect, selection, draft and composition, redirect on blur, Return, tab switch")
    }
}
