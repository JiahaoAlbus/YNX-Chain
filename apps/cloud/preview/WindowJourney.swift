// Compiled only into the isolated integration-test application. This code is
// not included or loaded in the distributable preview.
#if CLOUD_WINDOW_TEST
import AppKit
import WebKit
import Darwin

@MainActor final class WindowJourney {
    var root: URL!
    var source: URL { root.appendingPathComponent("本机上传.txt") }
    var saved: URL { root.appendingPathComponent("download.txt") }
    let contents = Data("Cloud PUBLIC native window\n同版预览和下载 ✓\n".utf8)
    private var stage = "startup"

    func prepare() throws -> URL {
        let args = CommandLine.arguments
        guard args.count == 3, args[1] == "--window-test" else { throw PreviewError("test directory required") }
        let parent = URL(fileURLWithPath:args[2],isDirectory:true)
        var info = stat()
        guard parent.path == args[2],
              args[2].range(of:"^/private/tmp/ynx-cloud-window-[A-Za-z0-9]{6}$",options:.regularExpression) != nil,
              lstat(parent.path,&info) == 0, info.st_mode & S_IFMT == S_IFDIR,
              info.st_uid == geteuid(), info.st_mode & 0o077 == 0,
              try FileManager.default.contentsOfDirectory(atPath:parent.path).isEmpty else {
            throw PreviewError("fresh private root required")
        }
        root = parent
        try contents.write(to:source, options:[.withoutOverwriting])
        return parent
    }

    private func wait(_ web: WKWebView,_ name: String,_ expr: String) async throws {
        stage = name
        for _ in 0..<90 {
            let ok = try await web.evaluateJavaScript("Boolean(" + expr + ")")
            if ok as? Bool == true { print("PASS \(name)"); fflush(stdout); return }
            try await Task.sleep(nanoseconds:100_000_000)
        }
        throw PreviewError("Timed out")
    }

    private func shot(_ web: WKWebView,_ name: String) async throws {
        let image = try await web.takeSnapshot(configuration:nil)
        guard let tiff=image.tiffRepresentation, let bitmap=NSBitmapImageRep(data:tiff),
            let png=bitmap.representation(using:.png, properties:[:]) else {throw PreviewError("No image")}
        try png.write(to:root.appendingPathComponent(name+".png"),options:[.withoutOverwriting])
    }

    private func command(_ title: String, index: Int) throws {
        guard let menu=NSApp.mainMenu?.item(withTitle:title)?.submenu,
              let target=menu.item(at:index), let action=target.action,
              NSApp.sendAction(action,to:NSApp.delegate,from:target) else {throw PreviewError("inactive menu")}
    }
    func run(web: WKWebView, window: NSWindow) async {
        do {
            try await wait(web,"native WebKit local workspace","document.querySelector('.local-gate #wallet') && !document.cookie.includes('ynx_cloud_local')")
            try await shot(web,"start")
            _ = try await web.evaluateJavaScript("document.querySelector('#wallet').click()")
            try await wait(web,"session and empty folder",
                "document.querySelector('#wallet').dataset.connected === 'true' && !document.querySelector('#wallet').disabled && !document.querySelector('#empty').hidden && document.querySelector('#quota-used').textContent.includes('B')")
            try command("文件",index:0)
            try await wait(web,"new folder through native menu","document.querySelector('.file-name')?.textContent === 'PUBLIC 本机目录'")
            _ = try await web.evaluateJavaScript("document.querySelector('button.file').click()")
            try await wait(web,"open folder","!document.querySelector('#folder-up').hidden && !document.querySelector('#empty').hidden")
            try command("文件",index:1)
            try await wait(web,"WebKit file input","document.querySelector('.file-name')?.textContent === '本机上传.txt'")
            _ = try await web.evaluateJavaScript("document.querySelector('button.file').click()")
            try await wait(web,"verified preview","document.querySelector('#preview').textContent.includes('同版预览和下载')")
            try await shot(web,"native-details")
            _ = try await web.evaluateJavaScript("document.querySelector('#download').click()")
            stage = "native download"
            for _ in 0..<100 {
                if (try? Data(contentsOf:saved)) == contents { break }
                try await Task.sleep(nanoseconds:100_000_000)
            }
            guard try Data(contentsOf:saved) == contents else {throw PreviewError("Download changed")}
            print("PASS verified native download")
            try command("显示",index:0)
            try await wait(web,"native menu focus","document.activeElement.id==='search'")
            window.setContentSize(NSSize(width:610,height:660))
            window.appearance=NSAppearance(named:.darkAqua)
            try await wait(web,"compact appearance","window.innerWidth <= 620 && getComputedStyle(document.querySelector('#workspace')).display === 'none' && matchMedia('(prefers-color-scheme:dark)').matches")
            try await shot(web,"native-compact-dark")
            _ = try await web.evaluateJavaScript("document.querySelector('#details-close').click()")
            try await wait(web,"restore focus to row","document.activeElement.matches('button.file')")
            try command("显示",index:1)
            try await wait(web,"refresh preserves directory","document.querySelector('.file-name')?.textContent === '本机上传.txt'")
            print("PASS Cloud window journey"); fflush(stdout)
        } catch {
            fputs("FAIL native window at \(stage)\n",stderr)
            try? await shot(web,"failed")
        }
    }
}
#endif
