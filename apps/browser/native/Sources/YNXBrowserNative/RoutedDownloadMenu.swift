import AppKit

/// Lists only transfers that have a destination in this routed window.
@MainActor final class RoutedDownloadMenu: NSPopUpButton {
    var onCancel: ((ObjectIdentifier, RoutedDownloadFileLease) -> Void)?
    private var itemsByDownload: [ObjectIdentifier: NSMenuItem] = [:]

    init() {
        super.init(frame: .zero, pullsDown: true)
        addItem(withTitle: "取消下载")
        menu?.autoenablesItems = false
        setAccessibilityLabel("选择要取消的下载")
        isHidden = true
    }

    required init?(coder: NSCoder) { nil }

    func update(_ files: [ObjectIdentifier: RoutedDownloadFileLease]) {
        guard let menu else { return }
        for (id, item) in itemsByDownload {
            if let file = files[id], item.representedObject as? RoutedDownloadFileLease === file { continue }
            item.target = nil
            item.representedObject = nil
            item.toolTip = nil
            item.title = ""
            menu.removeItem(item)
            itemsByDownload.removeValue(forKey: id)
        }
        for (id, file) in files where itemsByDownload[id] == nil {
            let item = NSMenuItem(title: file.destination.lastPathComponent, action: #selector(cancelSelectedDownload(_:)), keyEquivalent: "")
            item.toolTip = file.destination.path
            item.representedObject = file
            item.target = self
            menu.addItem(item)
            itemsByDownload[id] = item
        }
        isHidden = itemsByDownload.isEmpty
    }

    @objc private func cancelSelectedDownload(_ item: NSMenuItem) {
        guard let file = item.representedObject as? RoutedDownloadFileLease, file.state == .pending,
              let id = itemsByDownload.first(where: { $0.value === item })?.key else { return }
        onCancel?(id, file)
    }
}
