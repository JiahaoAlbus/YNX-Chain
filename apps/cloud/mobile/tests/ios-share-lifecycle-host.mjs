// PUBLIC host control: extracts the actual iOS helpers and provider load block.
// This uses macOS Foundation, a fake clock and no UIKit; it is not a device test.
import {readFileSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const source=readFileSync(process.argv[2]??new URL('../ios/YNXCloud/CloudControlledShare.m',import.meta.url),'utf8');
const onceClass=source.match(/@interface CloudShareOnce[\s\S]*?@implementation CloudShareOnce[\s\S]*?@end/)?.[0];
const helpers=source.match(/static uint64_t shareSequence[\s\S]*?static BOOL CloudShareWithinDeadline\(uint64_t started\) \{[\s\S]*?\n\}/)?.[0];
const registration=source.match(/\[provider registerDataRepresentationForTypeIdentifier:[\s\S]*?\n    \}\];/)?.[0];
const completion=source.match(/controller\.completionWithItemsHandler = \^\(UIActivityType[^\n]+;/)?.[0];
const expiry=source.match(/dispatch_after\([^\n]+\^\{([^\n]+)\}\);/)?.[1];
const presentation=source.match(/void \(\^presentationCompleted\)\(void\) = \^[^\n]+;/)?.[0];
const validation=source.match(/  if \(!\[encoded isKindOfClass:NSString\.class\][\s\S]*?(?=  uint64_t started = clock_gettime_nsec_np)/)?.[0];
if(!onceClass||!helpers||!registration||!completion||!expiry||!presentation||!validation)throw Error('Original helper or provider block not found');
const harness=`#import <Foundation/Foundation.h>
#import <dispatch/dispatch.h>
#import <CommonCrypto/CommonDigest.h>
#include <assert.h>
@interface CloudControlledShare:NSObject @end
@implementation CloudControlledShare @end
${onceClass}
typedef NSString *UIActivityType;
@interface HostController:NSObject
@property(nonatomic,copy) void (^completionWithItemsHandler)(UIActivityType,BOOL,NSArray *,NSError *);
@end
@implementation HostController @end
static uint64_t fakeNow;
#define clock_gettime_nsec_np(x) (fakeNow)
${helpers}
static BOOL validate(NSString *encoded,NSString *expected,NSString *name) {
  __block BOOL rejected=NO;
  void (^reject)(NSString *,NSString *,NSError *)=^(NSString *code,NSString *message,NSError *error){(void)code;(void)message;(void)error;rejected=YES;};
  void (^run)(void)=^{
    ${validation}
    CloudReleaseShare(token);
  };
  run();return !rejected;
}
static NSData *load(NSItemProvider *provider, NSError **failure) {
  dispatch_semaphore_t done=dispatch_semaphore_create(0); __block NSData *result=nil; __block NSError *error=nil;
  [provider loadDataRepresentationForTypeIdentifier:@"public.data" completionHandler:^(NSData *data,NSError *err){result=data;error=err;dispatch_semaphore_signal(done);}];
  assert(dispatch_semaphore_wait(done,dispatch_time(DISPATCH_TIME_NOW,5*NSEC_PER_SEC))==0); *failure=error; return result;
}
int main(void) {@autoreleasepool {
  unsigned char hash[CC_SHA512_DIGEST_LENGTH]; CC_SHA512("A",1,hash);NSMutableString *valid=[NSMutableString string];for(NSUInteger i=0;i<sizeof(hash);i++)[valid appendFormat:@"%02x",hash[i]];
  assert(validate(@"QQ==",valid,@"public.txt"));assert(!validate(@"Qg==",valid,@"public.txt"));assert(!validate(@"Q?==",valid,@"public.txt"));assert(!validate(@"QQ==",valid,@"../bad"));
  CC_SHA512("",0,hash);NSMutableString *empty=[NSMutableString string];for(NSUInteger i=0;i<sizeof(hash);i++)[empty appendFormat:@"%02x",hash[i]];assert(validate(@"",empty,@"empty.txt"));
  NSString *oversized=[@"A" stringByPaddingToLength:((8 * 1024 * 1024 + 2) / 3) * 4 + 4 withString:@"A" startingAtIndex:0];assert(!validate(oversized,valid,@"public.txt"));assert(validate(@"QQ==",valid,@"public.txt"));
  uint64_t first=CloudReserveShare();assert(first);assert(!CloudReserveShare());CloudReleaseShare(first);uint64_t token=CloudReserveShare();assert(token && token!=first);CloudReleaseShare(first);assert(!CloudReserveShare());
  CloudShareOnce *concurrent=[CloudShareOnce new];__block unsigned winners=0;dispatch_apply(32,dispatch_get_global_queue(QOS_CLASS_DEFAULT,0),^(size_t i){(void)i;if([concurrent take]){@synchronized(concurrent){winners++;}}});assert(winners==1);
  CloudShareOnce *presented=[CloudShareOnce new];assert([presented take]);assert(![presented take]);
  fakeNow=100;uint64_t started=fakeNow;NSMutableData *original=[NSMutableData dataWithBytes:"A" length:1];__block NSData *snapshot=[original copy];NSLock *snapshotLock=[NSLock new];NSItemProvider *provider=[NSItemProvider new];
  CloudShareOnce *promiseOnce=[CloudShareOnce new];__block unsigned rejects=0,resolves=0;__block NSString *rejectionCode=nil;void (^rejectOnce)(NSString *)=^(NSString *code){if([promiseOnce take]){rejects++;rejectionCode=code;}};void (^resolve)(id)=^(id value){(void)value;resolves++;};
  ${presentation}
  ${registration}
  HostController *controller=[HostController new];${completion}
  void (^expire)(void)=^{${expiry}};
  controller.completionWithItemsHandler(nil,NO,nil,nil);assert(!CloudReserveShare());
  [original replaceBytesInRange:NSMakeRange(0,1) withBytes:"B"];NSError *error=nil;NSData *received=load(provider,&error);assert(!error && received.length==1 && ((const char *)received.bytes)[0]=='A');
  fakeNow=started+59ULL*NSEC_PER_SEC;error=nil;received=load(provider,&error);assert(!error && received.length==1 && ((const char *)received.bytes)[0]=='A');
  fakeNow=started+60ULL*NSEC_PER_SEC;error=nil;received=load(provider,&error);assert(error && !received);presentationCompleted();assert(resolves==0 && rejects==1 && [rejectionCode isEqualToString:@"SHARE_OUTCOME_UNKNOWN"]);expire();assert(rejects==1 && ![promiseOnce take]);uint64_t next=CloudReserveShare();assert(next);controller.completionWithItemsHandler(nil,NO,nil,nil);expire();assert(rejects==1 && !CloudReserveShare());CloudReleaseShare(next);
  for (int early=0;early<2;early++) {
    fakeNow=100;uint64_t started=fakeNow,token=CloudReserveShare();assert(token);__block NSData *snapshot=[NSData data];NSLock *snapshotLock=[NSLock new];CloudShareOnce *promiseOnce=[CloudShareOnce new];__block unsigned rejects=0,resolves=0;void (^rejectOnce)(NSString *)=^(NSString *code){assert([code isEqualToString:@"SHARE_OUTCOME_UNKNOWN"]);if([promiseOnce take])rejects++;};void (^resolve)(id)=^(id value){(void)value;resolves++;};
    ${presentation}
    void (^expire)(void)=^{${expiry}};
    if(early)presentationCompleted();fakeNow=started+60ULL*NSEC_PER_SEC;expire();presentationCompleted();assert(resolves==(unsigned)early && rejects==(unsigned)!early);assert(CloudReserveShare());CloudReleaseShare(shareSequence);
  }
}return 0;}
`;
const dir=mkdtempSync(join(tmpdir(),'cloud-ios-provider-'));
try{const input=join(dir,'control.m'),output=join(dir,'control');writeFileSync(input,harness);let r=spawnSync('/usr/bin/xcrun',['clang','-fobjc-arc','-fblocks','-Wall','-Werror','-framework','Foundation',input,'-o',output],{encoding:'utf8'});if(r.status!==0)throw Error(r.stderr||'host compilation failed');r=spawnSync(output,[],{encoding:'utf8',timeout:15000});if(r.status!==0)throw Error(r.stderr||'host execution failed');console.log('PUBLIC macOS NSItemProvider: input validation, immutable bytes, delayed read, expiry and stale release PASS');}finally{rmSync(dir,{recursive:true,force:true})}
