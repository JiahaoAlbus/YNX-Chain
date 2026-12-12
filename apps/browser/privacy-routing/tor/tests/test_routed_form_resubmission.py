#!/usr/bin/env python3
"""Actual routed navigation policy/confirmation with an inert modal event loop.

The current modal decision and binding changes are controlled DATA. This does
not run a real WK view, submit a form, acquire a route or qualify an installation.
"""
import argparse
import hashlib
import json
from pathlib import Path
import platform
from test_r2_path_sample import run
from test_worker_ownership import segment

FIXTURE=r'''
import Foundation
import Darwin
enum Failure: Error { case blocked }
enum PrivacyRouteError: Error { case unsafeTarget }
enum Mode { case tor }
@MainActor final class Window { var isKeyWindow=true }
@MainActor final class FixtureApp { var modalWindow: Window? }
@MainActor let NSApp=FixtureApp()
enum ModalResponse { case alertFirstButtonReturn, alertSecondButtonReturn }
@MainActor final class Button { var keyEquivalent="" }
@MainActor final class NSAlert {
    static var count=0
    static var choice=ModalResponse.alertFirstButtonReturn
    static var whileModal: (@MainActor ()->Void)?
    static var returnCancels=false
    var messageText="",informativeText=""
    var buttons: [Button]=[]
    init() { Self.count += 1 }
    func addButton(withTitle title: String) { buttons.append(Button()) }
    func runModal()->ModalResponse {
        Self.returnCancels=buttons.first?.keyEquivalent=="\r" && buttons.last?.keyEquivalent==""
        Self.whileModal?();return Self.choice
    }
}
@MainActor final class Session { var endpoint: Int?=50123 }
@MainActor final class Label { var stringValue="previous-site-result" }
final class Navigation {}
enum WKNavigationType { case other,formSubmitted,formResubmitted,reload,backForward }
enum WKNavigationActionPolicy: Equatable { case allow,download,cancel }
struct Frame { var isMainFrame=true }
struct WKNavigationAction {
    var request: URLRequest
    var navigationType: WKNavigationType
    var targetFrame: Frame?=Frame()
    var sourceFrame=Frame()
    var shouldPerformDownload=false
}
enum BrowserOmnibox {
    static func isSameOriginBlobDownload(_ url: URL, documentURL: URL?, allowTorOnion: Bool)->Bool { false }
}
@MainActor final class WKWebView {
    var window: Window?
    var url=URL(string:"https://public-fixture.invalid/search")
    init(_ window: Window) { self.window=window }
}
@MainActor final class Page {
    // The actual retry controller is covered separately; this probe isolates form approval.
    struct RetryFixture { func clear() {}; func mainAction(_ action: WKNavigationAction) {} }
    let addressGETRetry=RetryFixture()
    var window: Window?
    var web: WKWebView?
    var session=Session()
    var mode=Mode.tor
    var blocked=false
    var allowed=true
    var searchGeneration=UUID()
    var activeNavigation: ObjectIdentifier?=ObjectIdentifier(Navigation())
    var downloadNavigation: ObjectIdentifier?
    var requestedURL: URL?
    var contextUpdates=0,invalidations=0,authorizations=0,blocks=0
    var afterAuthorization: (@MainActor ()->Void)?
    let status=Label()
    init() { let window=Window();self.window=window;self.web=WKWebView(window) }
    func authorize(_ request: URLRequest) throws {
        authorizations += 1
        guard allowed,session.endpoint != nil,!blocked else { throw Failure.blocked }
        afterAuthorization?()
    }
    func authorize(_ url: URL) throws { try authorize(URLRequest(url:url)) }
    func block(_ reason: String) { blocked=true;blocks += 1;web=nil }
    func updateSearchNavigationContext(_ action: WKNavigationAction) { contextUpdates += 1 }
    func invalidateSearchObservation() { invalidations += 1;searchGeneration=UUID() }
__CONFIRM__
__POLICY__
}
@main struct Probe {
    @MainActor static func main() {
        func action(_ type: WKNavigationType,method: String="POST")->WKNavigationAction {
            var request=URLRequest(url:URL(string:"https://public-fixture.invalid/search")!)
            request.httpMethod=method
            if method=="POST" { request.httpBody=Data("q=public-fixture".utf8) }
            return WKNavigationAction(request:request,navigationType:type)
        }
        func decide(_ page: Page,_ a: WKNavigationAction)->WKNavigationActionPolicy? {
            var outcome: WKNavigationActionPolicy?
            guard let web=page.web else { return nil }
            page.webView(web,decidePolicyFor:a) { outcome=$0 };return outcome
        }
        func reset() { NSAlert.choice = .alertFirstButtonReturn;NSAlert.whileModal=nil;NSApp.modalWindow=nil }
        var checks: [String:Bool]=[:]
        for (name,type) in [("formResubmitted",WKNavigationType.formResubmitted),("reload",.reload),("history",.backForward)] {
            reset();let page=Page();let before=NSAlert.count,document=page.searchGeneration
            checks[name+"DefaultCancelPreservesDocument"] = decide(page,action(type)) == .cancel && NSAlert.count==before+1 && page.contextUpdates==0 && page.invalidations==0 && page.searchGeneration==document && !page.blocked
        }
        checks["ReturnDefaultsToCancel"] = NSAlert.returnCancels
        reset();let first=Page();let count=NSAlert.count
        checks["initialFormAndManualCaptchaSubmitNotChallenged"] = decide(first,action(.formSubmitted)) == .allow && NSAlert.count==count
        reset();let get=Page();let getCount=NSAlert.count
        checks["safeGETReloadNotChallenged"] = decide(get,action(.reload,method:"GET")) == .allow && NSAlert.count==getCount
        reset();NSAlert.choice = .alertSecondButtonReturn;let agreed=Page();let post=action(.formResubmitted);let body=post.request.httpBody
        checks["explicitAgreeReauthorizesSameRequestOnce"] = decide(agreed,post) == .allow && agreed.authorizations==2 && agreed.contextUpdates==1 && post.request.httpBody==body
        reset();NSAlert.choice = .alertSecondButtonReturn;let lost=Page();NSAlert.whileModal={lost.session.endpoint=nil}
        checks["lostEndpointWhileModalCancelsAndBlocks"] = decide(lost,action(.formResubmitted)) == .cancel && lost.blocked && lost.contextUpdates==0
        reset();NSAlert.choice = .alertSecondButtonReturn;let expired=Page();NSAlert.whileModal={expired.allowed=false}
        checks["expiredProtectionBeforeAllowCancelsAndBlocks"] = decide(expired,action(.reload)) == .cancel && expired.blocked && expired.authorizations==2 && expired.contextUpdates==0
        reset();NSAlert.choice = .alertSecondButtonReturn;let reconnected=Page();NSAlert.whileModal={reconnected.block("reconnect")}
        checks["reconnectDuringModalNeverGrantsReplay"] = decide(reconnected,action(.formResubmitted)) == .cancel && reconnected.contextUpdates==0
        reset();NSAlert.choice = .alertSecondButtonReturn;let replaced=Page();NSAlert.whileModal={replaced.web=WKWebView(replaced.window!)}
        checks["replacementWebCannotUseOldApproval"] = decide(replaced,action(.formResubmitted)) == .cancel && replaced.contextUpdates==0
        reset();NSAlert.choice = .alertSecondButtonReturn;let newDocument=Page();NSAlert.whileModal={newDocument.searchGeneration=UUID()}
        checks["newDocumentCannotUseOldApproval"] = decide(newDocument,action(.backForward)) == .cancel && newDocument.contextUpdates==0
        reset();NSAlert.choice = .alertSecondButtonReturn;let newSession=Page();NSAlert.whileModal={newSession.session=Session()}
        checks["replacementSessionCannotUseOldApproval"] = decide(newSession,action(.reload)) == .cancel && newSession.contextUpdates==0
        reset();let background=Page();background.window?.isKeyWindow=false;let backgroundCount=NSAlert.count
        checks["backgroundWindowDefaultsToCancelWithoutPrompt"] = decide(background,action(.formResubmitted)) == .cancel && NSAlert.count==backgroundCount
        reset();NSApp.modalWindow=Window();let nested=Page();let nestedCount=NSAlert.count
        checks["nestedModalDefaultsToCancelWithoutPrompt"] = decide(nested,action(.reload)) == .cancel && NSAlert.count==nestedCount
        for key in checks.keys.sorted() { print("\(key)=\(checks[key]!)") }
        exit(checks.values.allSatisfy{$0} ? 0 : 1)
    }
}
'''

def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('output',type=Path);parser.add_argument('--baseline-page',type=Path)
    args=parser.parse_args();out=args.output.resolve();out.mkdir(mode=0o700,parents=True,exist_ok=False)
    page=args.baseline_page or Path(__file__).resolve().parents[3]/'native/Sources/YNXBrowserNative/RoutedBrowserPage.swift'
    raw=page.read_bytes();text=raw.decode();marker='private func confirmFormResubmission('
    confirm=segment(text,marker) if marker in text else ''
    policy=segment(text,'func webView(_ webView: WKWebView, decidePolicyFor action:')
    swift=out/'ActualRoutedResubmission.swift';swift.write_text(FIXTURE.replace('__CONFIRM__',confirm).replace('__POLICY__',policy))
    binary=out/'resubmission'
    stages={'compile':run(['/usr/bin/xcrun','swiftc','-swift-version','6','-parse-as-library','-j','1','-target',platform.machine()+'-apple-macosx14.0','-module-cache-path',str(out/'module-cache'),str(swift),'-o',str(binary)],out,'compile',30)}
    if stages['compile']['originalWait']==0:stages['probe']=run([str(binary)],out,'probe',5)
    drift=page.read_bytes()!=raw;passed=not drift and 'probe' in stages and all(s['originalWait']==0 and s['reaped'] for s in stages.values())
    (out/'RESULT.json').write_text(json.dumps(dict(passed=passed,stages=stages,sourceSHA256=hashlib.sha256(raw).hexdigest(),sourceDrift=drift,
        scope='Actual policy+confirmation; inert modal event loop and injected binding changes',realWebKit='NOT_RUN',network='NOT_RUN',qualification='NOT_GRANTED',baseline=bool(args.baseline_page)),indent=2)+'\n')
    return 0 if passed else 1

if __name__=='__main__':raise SystemExit(main())
