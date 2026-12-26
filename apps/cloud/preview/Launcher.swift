// Local development launcher. The backend remains the standard ynx-cloudd.
// No Wallet, production directory, credentials or external service configuration.
import AppKit
import WebKit
import Darwin

struct PreviewError: LocalizedError {
    var errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

final class LocalService {
    private let process = Process()
    private let readiness = Pipe()
    private let lifetime = Pipe()
    private(set) var cookie: HTTPCookie?
    private let manager = FileManager.default
    private(set) var entry: URL?
    var isRunning: Bool { process.isRunning }
    var ended: ((Int32) -> Void)?

    private func ownedDirectory(_ path: URL) throws -> Bool {
        if mkdir(path.path, 0o700) == 0 { return true }
        guard errno == EEXIST else { throw PreviewError("无法创建本机开发版的数据目录。") }
        var info = stat()
        guard lstat(path.path, &info) == 0, info.st_mode & S_IFMT == S_IFDIR,
              info.st_uid == geteuid(), info.st_mode & 0o077 == 0 else {
            throw PreviewError("目录不是当前用户的私有目录，已保留原文件。")
        }
        return false
    }

    func start(parent: URL, qaInput: Data? = nil) throws {
        // The parent writes a fresh value to a private anonymous pipe. Its
        // write end is deliberately held until this instance exits.
        let binding = qaInput ?? Data((0..<32).map { _ in UInt8.random(in: .min ... .max) })
        guard binding.count == 32, binding.contains(where: { $0 != 0 }) else {
            throw PreviewError("缺少本次启动信息。")
        }
        umask(0o077)
        guard let resources = Bundle.main.resourceURL else { throw PreviewError("应用资源不完整。") }
        let root = parent.appendingPathComponent("YNX Cloud Local Preview-v1", isDirectory: true)
        let fresh = try ownedDirectory(root)
        let tag = root.appendingPathComponent("LOCAL-PREVIEW")
        let marker = Data("YNX Cloud PUBLIC development workspace v1\n".utf8)
        if fresh {
            try marker.write(to: tag, options: [.withoutOverwriting])
        } else {
            var info = stat()
            guard lstat(tag.path, &info) == 0, info.st_mode & S_IFMT == S_IFREG,
                  info.st_uid == geteuid(), info.st_size == marker.count,
                  try Data(contentsOf: tag) == marker else {
                throw PreviewError("该目录没有开发版标记，未读取或改写原状态。")
            }
        }
        let store = root.appendingPathComponent("files", isDirectory: true)
        if fresh { guard try ownedDirectory(store) else { throw PreviewError("检测到未知数据，未继续。") } }
        else {
            var info = stat()
            guard lstat(store.path, &info) == 0, info.st_mode & S_IFMT == S_IFDIR,
                  info.st_uid == geteuid(), info.st_mode & 0o077 == 0 else {
                throw PreviewError("原测试目录不可用，未新建替代状态。")
            }
        }
        let log = root.appendingPathComponent("service-" + UUID().uuidString + ".log")
        let fd = Darwin.open(log.path, O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW, 0o600)
        guard fd >= 0 else { throw PreviewError("无法创建本次运行日志。") }
        let logFile = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        process.executableURL = resources.appendingPathComponent("ynx-cloudd")
        process.arguments = ["-addr","127.0.0.1:0","-dev-wallet","-local-preview-pipe","-data",store.path,
            "-cloud-ui",resources.appendingPathComponent("web").path,
            "-docs-ui",resources.appendingPathComponent("no-docs").path] +
            (fresh ? [] : ["-state-file","state.json"])
        process.environment = ["PATH":"/usr/bin:/bin", "TMPDIR":root.path]
        process.currentDirectoryURL = root
        process.standardInput = lifetime
        process.standardError = logFile
        process.standardOutput = readiness
        process.terminationHandler = { [weak self] p in
            let status = p.terminationStatus
            RunLoop.main.perform(inModes:[.default,.modalPanel,.common]) { self?.ended?(status) }
        }
        try lifetime.fileHandleForWriting.write(contentsOf:binding)
        try process.run()
        let response = readiness.fileHandleForReading.availableData
        guard response.count < 32, let raw = String(data:response, encoding:.utf8),
              raw.hasPrefix("127.0.0.1:"), raw.hasSuffix("\n"),
              let port = UInt16(raw.dropFirst("127.0.0.1:".count).dropLast()), port > 0,
              process.isRunning,
              let url = URL(string:"http://127.0.0.1:\(port)/cloud/?locale=zh-CN") else {
            stop()
            throw PreviewError("本机服务未启动。请保留原数据并查看日志 \(log.lastPathComponent)。")
        }
        let value = binding.map { String(format:"%02x", $0) }.joined()
        cookie = HTTPCookie(properties:[
            .originURL:url, .domain:"127.0.0.1", .path:"/cloud/", .name:"ynx_cloud_local", .value:value,
            .discard:"TRUE", HTTPCookiePropertyKey("HttpOnly"):"TRUE", HTTPCookiePropertyKey("SameSite"):"Strict"
        ])
        guard cookie?.isHTTPOnly == true else {
            stop()
            throw PreviewError("无法绑定本次本机会话。")
        }
        entry = url
    }

    func stop() { if process.isRunning { process.terminate() } }
    func join() { process.waitUntilExit() }
}

final class PreviewApp: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    let service = LocalService()
    private var window: NSWindow!
    private var web: WKWebView!
    private var stopping = false
    #if CLOUD_WINDOW_TEST
    private let probe = WindowJourney()
    #endif
    private var downloads: [ObjectIdentifier:WKDownload] = [:]

    func applicationDidFinishLaunching(_ notification: Notification) {
        let main = NSMenu()
        let appMenu = NSMenu()
        appMenu.addItem(withTitle:"退出本机开发版", action:#selector(NSApplication.terminate(_:)), keyEquivalent:"q")
        main.addItem(withTitle:"YNX Cloud", action:nil, keyEquivalent:"").submenu = appMenu
        let files = NSMenu(title:"文件")
        files.addItem(withTitle:"新建文件夹", action:#selector(newFolder), keyEquivalent:"n")
        files.addItem(withTitle:"选择文件上传…", action:#selector(pickFile), keyEquivalent:"o")
        files.addItem(.separator())
        files.addItem(withTitle:"关闭窗口", action:#selector(NSWindow.performClose(_:)), keyEquivalent:"w")
        main.addItem(withTitle:"文件",action:nil,keyEquivalent:"").submenu = files
        let edit = NSMenu(title:"编辑")
        for (title,key,action) in [("剪切","x","cut:"),("复制","c","copy:"),("粘贴","v","paste:"),("全选","a","selectAll:")] {
            edit.addItem(withTitle:title, action:NSSelectorFromString(action), keyEquivalent:key)
        }
        main.addItem(withTitle:"编辑", action:nil, keyEquivalent:"").submenu = edit
        let view = NSMenu(title:"显示")
        view.addItem(withTitle:"搜索文件", action:#selector(findFile), keyEquivalent:"f")
        view.addItem(withTitle:"刷新列表", action:#selector(refresh), keyEquivalent:"r")
        main.addItem(withTitle:"显示", action:nil, keyEquivalent:"").submenu = view
        NSApp.mainMenu = main
        do {
            #if CLOUD_WINDOW_TEST
            let parent = try probe.prepare()
            #else
            let parent = try FileManager.default.url(for:.applicationSupportDirectory, in:.userDomainMask, appropriateFor:nil, create:true)
            #endif
            try service.start(parent:parent)
        } catch {
            #if CLOUD_WINDOW_TEST
            fputs("FAIL QA start \(error.localizedDescription)\n",stderr)
            exit(1)
            #else
            NSAlert(error:error).runModal()
            NSApp.terminate(nil)
            return
            #endif
        }
        service.ended = { [weak self] status in
            guard let self else { return }
            if self.stopping { NSApp.reply(toApplicationShouldTerminate:true) }
            else {
                self.web?.stopLoading()
                NSAlert(error:PreviewError("本机服务已退出（\(status)）。原文件和日志已保留。")).runModal()
                NSApp.terminate(nil)
            }
        }
        window = NSWindow(contentRect:NSRect(x:0,y:0,width:1180,height:760),
            styleMask:[.titled,.closable,.miniaturizable,.resizable],backing:.buffered,defer:false)
        window.title = "YNX Cloud · 本机开发版"
        window.minSize = NSSize(width:520,height:480)
        window.isReleasedWhenClosed = false
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        web = WKWebView(frame:window.contentView!.bounds, configuration:configuration)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.autoresizingMask = [.width,.height]
        window.contentView = web
        window.center()
        #if CLOUD_WINDOW_TEST
        window.orderBack(nil)
        #else
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps:true)
        #endif
        configuration.websiteDataStore.httpCookieStore.setCookie(service.cookie!) { [weak self] in
            guard let self, self.service.isRunning, !self.stopping else { return }
            self.web.load(URLRequest(url:self.service.entry!))
            #if CLOUD_WINDOW_TEST
            Task { @MainActor in
                await self.probe.run(web:self.web, window:self.window)
                NSApp.terminate(nil)
            }
            #endif
        }
    }

    private func performUI(_ action: String) {
        guard !stopping, window.attachedSheet == nil, web.url?.host == service.entry?.host,
              web.url?.port == service.entry?.port, web.url == service.entry else { return }
        let script = """
        (() => {
          if (document.querySelector('dialog[open]') || document.querySelector('.shell').inert) return;
          const el = document.getElementById('\(action)');
          if (!el || el.disabled || !el.getClientRects().length) return;
          if (el.id === 'search') { el.focus(); el.select() } else { el.click() }
        })()
        """
        web.evaluateJavaScript(script, completionHandler:nil)
    }
    @objc private func newFolder() { performUI("new-folder") }
    @objc private func pickFile() { performUI("upload") }
    @objc private func findFile() { performUI("search") }
    @objc private func refresh() { performUI("refresh") }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender:NSApplication)->Bool { true }
    func applicationShouldTerminate(_ sender:NSApplication)->NSApplication.TerminateReply {
        guard service.isRunning else { return .terminateNow }
        stopping = true
        service.stop()
        return .terminateLater
    }
    func webView(_ webView:WKWebView, decidePolicyFor action:WKNavigationAction, decisionHandler:@escaping (WKNavigationActionPolicy)->Void) {
        if let url = action.request.url, let entry = service.entry {
            if action.shouldPerformDownload && url.scheme == "blob" && url.absoluteString.hasPrefix("blob:http://127.0.0.1:\(entry.port!)/") {
                decisionHandler(.download)
                return
            }
            // Foundation's URL.path drops the slash on /cloud/. Bind the
            // top-level document to the exact URL emitted by this launcher.
            if action.targetFrame?.isMainFrame == true && url == entry {
                decisionHandler(.allow)
                return
            }
        }
        decisionHandler(.cancel)
    }
    func webView(_ webView:WKWebView, runOpenPanelWith parameters:WKOpenPanelParameters, initiatedByFrame frame:WKFrameInfo, completionHandler:@escaping ([URL]?)->Void) {
        #if CLOUD_WINDOW_TEST
        completionHandler([probe.source])
        return
        #else
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = false
        panel.beginSheetModal(for:window) { result in completionHandler(result == .OK ? panel.urls : nil) }
        #endif
    }
    func webView(_ webView:WKWebView, runJavaScriptTextInputPanelWithPrompt prompt:String, defaultText:String?, initiatedByFrame frame:WKFrameInfo, completionHandler:@escaping (String?)->Void) {
        #if CLOUD_WINDOW_TEST
        completionHandler("PUBLIC 本机目录")
        #else
        let alert = NSAlert()
        alert.messageText = prompt == "Folder name" ? "文件夹名称" : prompt
        let field = NSTextField(frame:NSRect(x:0,y:0,width:300,height:26))
        field.stringValue = defaultText ?? ""
        alert.accessoryView = field
        alert.addButton(withTitle:"确定")
        alert.addButton(withTitle:"取消")
        alert.window.initialFirstResponder = field
        alert.beginSheetModal(for:window) { result in completionHandler(result == .alertFirstButtonReturn ? field.stringValue : nil) }
        #endif
    }
    func webView(_ webView:WKWebView, runJavaScriptConfirmPanelWithMessage message:String, initiatedByFrame frame:WKFrameInfo, completionHandler:@escaping (Bool)->Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle:"取消")
        alert.addButton(withTitle:"确认")
        alert.beginSheetModal(for:window) { result in completionHandler(result == .alertSecondButtonReturn) }
    }
    func webView(_ webView:WKWebView, navigationAction:WKNavigationAction, didBecome download:WKDownload) {
        downloads[ObjectIdentifier(download)] = download
        download.delegate = self
    }
    func download(_ download:WKDownload, decideDestinationUsing response:URLResponse, suggestedFilename:String, completionHandler:@escaping (URL?)->Void) {
        #if CLOUD_WINDOW_TEST
        completionHandler(probe.saved)
        #else
        let save = NSSavePanel()
        save.nameFieldStringValue = (suggestedFilename as NSString).lastPathComponent
        save.beginSheetModal(for:window) { result in
            guard result == .OK, let url = save.url, !FileManager.default.fileExists(atPath:url.path) else {
                completionHandler(nil)
                return
            }
            completionHandler(url)
        }
        #endif
    }
    func downloadDidFinish(_ download:WKDownload) { downloads.removeValue(forKey:ObjectIdentifier(download)) }
    func download(_ download:WKDownload, didFailWithError error:Error, resumeData:Data?) {
        downloads.removeValue(forKey:ObjectIdentifier(download))
        #if CLOUD_WINDOW_TEST
        fputs("FAIL QA download\n",stderr)
        #else
        if (error as NSError).code != NSURLErrorCancelled { NSAlert(error:error).runModal() }
        #endif
    }
}

if CommandLine.arguments.count == 3 && CommandLine.arguments[1] == "--local-qa" {
    // The disposable user root must already exist and be a private caller-owned directory.
    let parent = URL(fileURLWithPath:CommandLine.arguments[2], isDirectory:true)
    var info = stat()
    guard lstat(parent.path,&info) == 0, info.st_mode & S_IFMT == S_IFDIR,
        info.st_uid == geteuid(), info.st_mode & 0o077 == 0 else { exit(2) }
    let service = LocalService()
    do {
        guard let binding = try FileHandle.standardInput.read(upToCount:32), binding.count == 32 else { exit(2) }
        try service.start(parent:parent, qaInput:binding)
        print(service.entry!.absoluteString)
        fflush(stdout)
        _ = readLine()
        service.stop()
        service.join()
    } catch {
        fputs(error.localizedDescription + "\n", stderr)
        exit(1)
    }
} else {
    let app = NSApplication.shared
    let delegate = PreviewApp()
    app.delegate = delegate
    #if CLOUD_WINDOW_TEST
    app.setActivationPolicy(.accessory)
    #else
    app.setActivationPolicy(.regular)
    #endif
    app.run()
}
