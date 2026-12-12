#!/usr/bin/env python3
"""Actual destination delegate with controlled lease and inert save-panel callees.

No WebKit/backend/socket/filesystem download or production qualification is made.
The callback ordering is injected, not a claim about actual installed UI timing.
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
enum FixtureFailure: Error { case expired }
enum ModalResponse { case OK, cancel }
@MainActor final class WKDownload: NSObject {}
@MainActor final class Window {}
@MainActor final class Session { var endpoint: Int? = 49152 }
@MainActor final class Decision {
    var isPending = true
    private let completion: @MainActor (URL?) -> Void
    init(_ completion: @escaping @MainActor (URL?) -> Void) { self.completion=completion }
    func cancel() { resolve(nil) }
    func resolve(_ destination: URL?) {
        guard isPending else { return }; isPending=false; completion(destination)
    }
}
@MainActor final class Ledger {
    var last: Decision?
    func begin(downloadID: ObjectIdentifier, completion: @escaping @MainActor (URL?) -> Void) -> Decision {
        let decision=Decision(completion);last=decision;return decision
    }
}
@MainActor final class NSSavePanel {
    static var created=0
    static var presentations=0
    static var latest: NSSavePanel?
    var preventsApplicationTerminationWhenModal=true
    var nameFieldStringValue=""
    var url: URL?=URL(fileURLWithPath:"/inert-fixture/no-file-created")
    private var reply: (@MainActor (ModalResponse)->Void)?
    init() { Self.created += 1; Self.latest=self }
    func beginSheetModal(for window: Window, completionHandler: @escaping @MainActor (ModalResponse)->Void) {
        Self.presentations += 1;reply=completionHandler
    }
    func complete(_ value: ModalResponse) { let original=reply;reply=nil;original?(value) }
}
enum BrowserDownloadFile { static func safeFilename(_ value: String)->String { value } }
@MainActor final class RoutedDownloadFileLease {
    static var created=0
    let staging=URL(fileURLWithPath:"/inert-fixture/staging-not-created")
    init(destination: URL) throws { Self.created += 1 }
    func revoke() {}
}
@MainActor final class ActualPage {
    @MainActor final class Status { var stringValue = "" }
    let status = Status()
    var blocked=false
    var allowed=true
    var authorizations=0
    var onAuthorize: (@MainActor ()->Void)?
    let session=Session()
    let window: Window?=Window()
    let destinationDecisions=Ledger()
    var tickets: [ObjectIdentifier:UInt64]=[:]
    var downloads: [ObjectIdentifier:WKDownload]=[:]
    var destinationTickets: [ObjectIdentifier:Decision]=[:]
    var panels: [ObjectIdentifier:NSSavePanel]=[:]
    var files: [ObjectIdentifier:RoutedDownloadFileLease]=[:]
    var cancellations=0
    func authorizeProtection() throws {
        authorizations += 1
        guard allowed else { throw FixtureFailure.expired }
        onAuthorize?()
    }
    func cancelDownload(_ download: WKDownload) {
        cancellations += 1
        let id=ObjectIdentifier(download)
        tickets.removeValue(forKey:id);downloads.removeValue(forKey:id)
        destinationTickets.removeValue(forKey:id)?.cancel()
    }
    func block(_ reason: String) { blocked=true }
    func own(_ download: WKDownload) {
        downloads[ObjectIdentifier(download)]=download;tickets[ObjectIdentifier(download)]=1
    }
__METHOD__
}
@main struct Probe {
    @MainActor static func main() async {
        let response=URLResponse(url:URL(string:"https://public-fixture.invalid/download")!,mimeType:"application/octet-stream",expectedContentLength:0,textEncodingName:nil)
        var checks: [String:Bool]=[:]
        func request(_ page: ActualPage,_ download: WKDownload,_ replies: Counter) {
            page.download(download,decideDestinationUsing:response,suggestedFilename:"fixture.txt") { value in
                replies.count += 1;replies.destination=value
            }
        }
        let expired=ActualPage(),a=WKDownload(),ea=Counter();expired.own(a);expired.allowed=false
        let before=NSSavePanel.created;request(expired,a,ea)
        checks["expiredLeaseNoSheetOrFileAndExactlyOneNilReply"] = expired.blocked && expired.authorizations==1 && expired.cancellations==1 && ea.count==1 && ea.destination==nil && NSSavePanel.created==before && RoutedDownloadFileLease.created==0
        let detached=ActualPage(),b=WKDownload(),eb=Counter();detached.own(b);detached.session.endpoint=nil
        let beforeDetached=NSSavePanel.created;request(detached,b,eb)
        checks["lostSessionEndpointRefusesBeforeNewNativeEffect"] = eb.count==1 && eb.destination==nil && detached.cancellations==1 && NSSavePanel.created==beforeDetached
        let unknown=ActualPage(),c=WKDownload(),ec=Counter();unknown.tickets[ObjectIdentifier(c)]=1
        let beforeUnknown=NSSavePanel.created;request(unknown,c,ec)
        checks["ticketWithoutExactOwnedDownloadCannotPresent"] = ec.count==1 && unknown.cancellations==1 && NSSavePanel.created==beforeUnknown
        let reentrant=ActualPage(),d=WKDownload(),ed=Counter();reentrant.own(d)
        reentrant.onAuthorize={reentrant.session.endpoint=nil}
        let beforeReentry=NSSavePanel.created;request(reentrant,d,ed)
        checks["synchronousBindingWithdrawalDuringAdmissionRefuses"] = reentrant.authorizations==1 && ed.count==1 && NSSavePanel.created==beforeReentry
        let live=ActualPage(),e=WKDownload(),ee=Counter();live.own(e)
        let beforeLive=NSSavePanel.presentations;request(live,e,ee)
        checks["liveOriginalDownloadShowsOneSheetAfterAdmission"] = live.authorizations==1 && !live.blocked && NSSavePanel.presentations==beforeLive+1 && ee.count==0
        NSSavePanel.latest?.complete(.cancel)
        checks["explicitCancelStillCompletesNilOnceWithoutStaging"] = ee.count==1 && ee.destination==nil && live.cancellations==1 && RoutedDownloadFileLease.created==0
        let late=ActualPage(),f=WKDownload(),ef=Counter();late.own(f);request(late,f,ef)
        late.blocked=true;late.tickets.removeAll();NSSavePanel.latest?.complete(.OK)
        checks["lateOKAfterWithdrawalCannotCreateDestination"] = ef.count==1 && ef.destination==nil && RoutedDownloadFileLease.created==0
        let queued=ActualPage(),g=WKDownload(),eg=Counter();queued.own(g);request(queued,g,eg)
        NSSavePanel.latest?.complete(.OK)
        queued.blocked=true;queued.tickets.removeAll()
        try? await Task.sleep(for:.milliseconds(20))
        checks["queuedDestinationReplyRechecksWithdrawal"] = eg.count==1 && eg.destination==nil
        for key in checks.keys.sorted() { print("\(key)=\(checks[key]!)") }
        exit(checks.values.allSatisfy{$0} ? 0 : 1)
    }
}
@MainActor final class Counter { var count=0;var destination: URL? }
'''

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output',type=Path)
    parser.add_argument('--baseline-page',type=Path)
    args=parser.parse_args();out=args.output.resolve();out.mkdir(parents=True,mode=0o700,exist_ok=False)
    page=args.baseline_page or Path(__file__).resolve().parents[3]/'native/Sources/YNXBrowserNative/RoutedBrowserPage.swift'
    raw=page.read_bytes();method=segment(raw.decode(),'func download(_ download: WKDownload, decideDestinationUsing response:')
    swift=out/'ActualDestinationDelegate.swift';swift.write_text(FIXTURE.replace('__METHOD__',method))
    binary=out/'destination-admission'
    stages={'compile':run(['/usr/bin/xcrun','swiftc','-swift-version','6','-parse-as-library','-j','1','-target',platform.machine()+'-apple-macosx14.0','-module-cache-path',str(out/'module-cache'),str(swift),'-o',str(binary)],out,'compile',30)}
    if stages['compile']['originalWait']==0:stages['probe']=run([str(binary)],out,'probe',5)
    drift=page.read_bytes()!=raw
    passed=not drift and 'probe' in stages and all(s['originalWait']==0 and s['reaped'] for s in stages.values())
    result=dict(passed=passed,sourceSHA256=hashlib.sha256(raw).hexdigest(),actualMethodSHA256=hashlib.sha256(method.encode()).hexdigest(),stages=stages,sourceDrift=drift,
        boundary='Actual destination callback; injected inert panel/route/file callees',realWebKitOrPanel='NOT_RUN',backendNetwork='NOT_RUN',qualification='NOT_GRANTED',baseline=bool(args.baseline_page))
    (out/'RESULT.json').write_text(json.dumps(result,indent=2)+'\n');return 0 if passed else 1

if __name__=='__main__':raise SystemExit(main())
