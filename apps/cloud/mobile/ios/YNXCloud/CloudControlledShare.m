#import <Foundation/Foundation.h>
#import <UIKit/UIKit.h>
#import <React/RCTBridgeModule.h>
#import <React/RCTUtils.h>
#import <CommonCrypto/CommonDigest.h>
#import <time.h>

// Candidate only: immutable process-local data, no cache path or durable authority.
@interface CloudControlledShare : NSObject <RCTBridgeModule>
@end
@interface CloudShareOnce : NSObject { NSLock *_lock; BOOL _settled; }
- (BOOL)take;
@end
@implementation CloudShareOnce
- (instancetype)init { if ((self = [super init])) { _lock = [NSLock new]; _settled = NO; } return self; }
- (BOOL)take { [_lock lock]; BOOL won = !_settled; _settled = YES; [_lock unlock]; return won; }
@end
static uint64_t shareSequence = 0, activeShare = 0; // Protected by the class monitor.
static uint64_t CloudReserveShare(void) {
  @synchronized (CloudControlledShare.class) { if (activeShare || shareSequence == UINT64_MAX) return 0; activeShare = ++shareSequence; return activeShare; }
}
static void CloudReleaseShare(uint64_t token) {
  @synchronized (CloudControlledShare.class) { if (activeShare == token) activeShare = 0; }
}
// CLOCK_MONOTONIC_RAW includes device sleep and does not follow wall-clock edits.
static BOOL CloudShareWithinDeadline(uint64_t started) {
  uint64_t now = clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW);
  return started != 0 && now >= started && now - started < 60ULL * NSEC_PER_SEC;
}
@implementation CloudControlledShare
RCT_EXPORT_MODULE(YNXCloudControlledShare)
+ (BOOL)requiresMainQueueSetup { return YES; }
RCT_REMAP_METHOD(share, shareEncoded:(NSString *)encoded sha512:(NSString *)expected name:(NSString *)name resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
{
  if (![encoded isKindOfClass:NSString.class] || ![expected isKindOfClass:NSString.class] || ![name isKindOfClass:NSString.class] || encoded.length > ((8 * 1024 * 1024 + 2) / 3) * 4 || expected.length != 128 || name.length < 1 || name.length > 96) { reject(@"SHARE_UNAVAILABLE", @"Share unavailable", nil); return; }
  NSCharacterSet *allowed = [NSCharacterSet characterSetWithCharactersInString:@"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._-"];
  if ([name rangeOfCharacterFromSet:allowed.invertedSet].location != NSNotFound) { reject(@"SHARE_UNAVAILABLE", @"Share unavailable", nil); return; }
  uint64_t token = CloudReserveShare();
  if (!token) { reject(@"SHARE_UNAVAILABLE", @"Share unavailable", nil); return; }
  NSData *data = [[NSData alloc] initWithBase64EncodedString:encoded options:0];
  if (!data || data.length > 8 * 1024 * 1024 || ![[data base64EncodedStringWithOptions:0] isEqualToString:encoded]) { CloudReleaseShare(token); reject(@"SHARE_UNAVAILABLE", @"Share unavailable", nil); return; }
  unsigned char digest[CC_SHA512_DIGEST_LENGTH]; CC_SHA512(data.bytes, (CC_LONG)data.length, digest);
  NSMutableString *hex = [NSMutableString stringWithCapacity:128]; for (NSUInteger i = 0; i < sizeof(digest); i++) [hex appendFormat:@"%02x", digest[i]];
  if (![hex isEqualToString:expected]) { CloudReleaseShare(token); reject(@"SHARE_UNAVAILABLE", @"Share unavailable", nil); return; }
  uint64_t started = clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW);
  if (!started) { CloudReleaseShare(token); reject(@"SHARE_UNAVAILABLE", @"Share unavailable", nil); return; }
  __block NSData *snapshot = [data copy]; NSLock *snapshotLock = [NSLock new];
  CloudShareOnce *promiseOnce = [CloudShareOnce new];
  void (^rejectOnce)(NSString *) = ^(NSString *code) { if ([promiseOnce take]) reject(code, @"Share presentation outcome unavailable", nil); };
  void (^presentationCompleted)(void) = ^{ if (!CloudShareWithinDeadline(started)) { rejectOnce(@"SHARE_OUTCOME_UNKNOWN"); return; } if ([promiseOnce take]) resolve(nil); };
  // The receiver may request its data after the chooser is dismissed. Keep one
  // immutable snapshot until the original deadline; expiry also releases the slot.
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 60 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ [snapshotLock lock]; snapshot = nil; [snapshotLock unlock]; CloudReleaseShare(token); rejectOnce(@"SHARE_OUTCOME_UNKNOWN"); });
  dispatch_async(dispatch_get_main_queue(), ^{
    UIViewController *presenter = RCTPresentedViewController();
    if (!presenter || !CloudShareWithinDeadline(started)) { [snapshotLock lock]; snapshot = nil; [snapshotLock unlock]; CloudReleaseShare(token); rejectOnce(@"SHARE_UNAVAILABLE"); return; }
    NSItemProvider *provider = [NSItemProvider new]; provider.suggestedName = name;
    [provider registerDataRepresentationForTypeIdentifier:@"public.data" visibility:NSItemProviderRepresentationVisibilityAll loadHandler:^NSProgress *(void (^completion)(NSData *, NSError *)) {
      [snapshotLock lock]; NSData *copy = CloudShareWithinDeadline(started) ? snapshot : nil; [snapshotLock unlock];
      if (!copy) completion(nil, [NSError errorWithDomain:@"YNXCloudShare" code:1 userInfo:nil]); else completion(copy, nil);
      return nil;
    }];
    UIActivityViewController *controller = [[UIActivityViewController alloc] initWithActivityItems:@[provider] applicationActivities:nil];
    if (controller.popoverPresentationController) { controller.popoverPresentationController.sourceView = presenter.view; controller.popoverPresentationController.sourceRect = presenter.view.bounds; }
    controller.completionWithItemsHandler = ^(UIActivityType type, BOOL completed, NSArray *items, NSError *error) { (void)type; (void)completed; (void)items; (void)error; };
    [presenter presentViewController:controller animated:YES completion:presentationCompleted];
  });
}
@end
