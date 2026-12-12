#import <Foundation/Foundation.h>
#import <React/RCTBridgeModule.h>
#import <React/RCTUtils.h>
#import <UIKit/UIKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>

// Read-only candidate. NSURLSession data is counted before storing or bridging.
@interface YNXBoundedRead : NSObject <NSURLSessionDataDelegate, NSURLSessionTaskDelegate>
@property(nonatomic,strong) NSMutableData *data;
@property(nonatomic,strong) NSURLSession *session;
@property(nonatomic,copy) RCTPromiseResolveBlock resolve;
@property(nonatomic,copy) RCTPromiseRejectBlock reject;
@property(nonatomic,copy) void (^finished)(void);
@property(nonatomic) NSInteger status;
@property(nonatomic) BOOL valid;
@property(nonatomic) BOOL content;
@property(nonatomic) BOOL sessionRead;
@property(nonatomic) BOOL listRead;
@property(nonatomic) BOOL operationRead;
@property(nonatomic) BOOL quotaRead;
@property(nonatomic,strong) NSDictionary *headers;
@end

// Open in place: never create, move, or delete the selected URL. A provider or
// the OS may still materialize its own copy; its lifecycle is not ours.
@interface YNXCloudReceiptPicker : NSObject <RCTBridgeModule, UIDocumentPickerDelegate>
@property(nonatomic,strong) UIDocumentPickerViewController *picker;
@property(nonatomic,copy) RCTPromiseResolveBlock resolve;
@property(nonatomic,copy) RCTPromiseRejectBlock reject;
@property(nonatomic,assign) BOOL reading;
@property(nonatomic,assign) BOOL invalidated;
@end
@implementation YNXCloudReceiptPicker
RCT_EXPORT_MODULE(YNXCloudReceiptPicker)
+ (BOOL)requiresMainQueueSetup { return YES; }
- (void)finish:(UIDocumentPickerViewController *)picker value:(NSString *)value {
  NSAssert(NSThread.isMainThread, @"main queue required");
  if (picker != self.picker) return;
  RCTPromiseResolveBlock resolve = self.resolve; RCTPromiseRejectBlock reject = self.reject;
  self.picker = nil; self.resolve = nil; self.reject = nil;
  if (value) resolve(value); else reject(@"E_RECEIPT", @"Receipt unavailable", nil);
}
RCT_EXPORT_METHOD(pick:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  dispatch_async(dispatch_get_main_queue(), ^{
    if (self.invalidated || self.picker || self.reading) { reject(@"E_RECEIPT", @"Receipt unavailable", nil); return; }
    if (@available(iOS 14.0, *)) {
      UIViewController *presenter = RCTPresentedViewController();
      if (!presenter) { reject(@"E_RECEIPT", @"Receipt unavailable", nil); return; }
      UIDocumentPickerViewController *picker = [[UIDocumentPickerViewController alloc] initForOpeningContentTypes:@[UTTypeData] asCopy:NO];
      picker.allowsMultipleSelection = NO; picker.delegate = self; self.picker = picker; self.resolve = resolve; self.reject = reject;
      [presenter presentViewController:picker animated:YES completion:nil];
    } else { reject(@"E_RECEIPT", @"Receipt unavailable", nil); }
  });
}
RCT_EXPORT_METHOD(cancel) { dispatch_async(dispatch_get_main_queue(), ^{ UIDocumentPickerViewController *picker = self.picker; if (!picker) return; [picker dismissViewControllerAnimated:YES completion:nil]; [self finish:picker value:nil]; }); }
- (void)invalidate { dispatch_async(dispatch_get_main_queue(), ^{ self.invalidated = YES; UIDocumentPickerViewController *picker = self.picker; if (!picker) return; [picker dismissViewControllerAnimated:YES completion:nil]; [self finish:picker value:nil]; }); }
- (void)documentPickerWasCancelled:(UIDocumentPickerViewController *)controller { [self finish:controller value:nil]; }
- (void)documentPicker:(UIDocumentPickerViewController *)controller didPickDocumentsAtURLs:(NSArray<NSURL *> *)urls {
  if (controller != self.picker || self.reading) return;
  if (urls.count != 1) { [self finish:controller value:nil]; return; }
  NSURL *url = urls.firstObject;
  self.reading = YES;
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    __block NSString *value = nil;
    if ([url startAccessingSecurityScopedResource]) {
      @try {
        NSFileCoordinator *coordinator = [[NSFileCoordinator alloc] initWithFilePresenter:nil]; NSError *coordinationError = nil;
        [coordinator coordinateReadingItemAtURL:url options:NSFileCoordinatorReadingWithoutChanges error:&coordinationError byAccessor:^(NSURL *readURL) {
          NSInputStream *stream = [NSInputStream inputStreamWithURL:readURL]; if (!stream) return;
          [stream open]; NSMutableData *data = [NSMutableData data]; uint8_t chunk[1024]; BOOL valid = YES;
          @try { for (;;) { NSInteger count = [stream read:chunk maxLength:MIN(sizeof(chunk), 8193 - data.length)]; if (count < 0) { valid = NO; break; } if (count == 0) break; if ((NSUInteger)count > 8192 - data.length) { valid = NO; break; } [data appendBytes:chunk length:(NSUInteger)count]; } } @finally { [stream close]; }
          if (valid && data.length > 0) value = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
        }];
        if (coordinationError) value = nil;
      } @catch (NSException *exception) { (void)exception; value = nil; } @finally { [url stopAccessingSecurityScopedResource]; }
    }
    dispatch_async(dispatch_get_main_queue(), ^{ self.reading = NO; [self finish:controller value:value]; });
  });
}
@end
@implementation YNXBoundedRead
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task willPerformHTTPRedirection:(NSHTTPURLResponse *)response newRequest:(NSURLRequest *)request completionHandler:(void (^)(NSURLRequest *))completionHandler { completionHandler(nil); }
- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task didReceiveResponse:(NSURLResponse *)response completionHandler:(void (^)(NSURLSessionResponseDisposition))completionHandler {
  if (![response isKindOfClass:NSHTTPURLResponse.class]) { completionHandler(NSURLSessionResponseCancel); return; }
  NSHTTPURLResponse *http = (NSHTTPURLResponse *)response; NSString *type = [http valueForHTTPHeaderField:@"Content-Type"];
  self.status = http.statusCode; self.valid = (self.status == 200 || (!self.content && self.status == 503) || (self.listRead && self.status == 409) || (self.quotaRead && (self.status == 401 || self.status == 403))) && ![http valueForHTTPHeaderField:@"Content-Range"] && (self.content || [[[[type componentsSeparatedByString:@";"] firstObject] stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceCharacterSet].lowercaseString isEqualToString:@"application/json"]);
  if (self.content) { NSMutableDictionary *headers = [NSMutableDictionary new]; for (NSString *name in @[@"Content-Length", @"X-Object-Version", @"X-Object-Bytes", @"X-Content-Sha256", @"X-Content-Sha512", @"X-Content-Sha3-512"]) { NSString *value = [http valueForHTTPHeaderField:name]; if (value) headers[name.lowercaseString] = value; } self.headers = headers; }
  if (self.sessionRead) { NSString *protocols = [http valueForHTTPHeaderField:@"X-Cloud-Object-Protocols"]; if (protocols.length > 4096) self.valid = NO; else if (protocols) self.headers = @{@"x-cloud-object-protocols": protocols}; }
  completionHandler(self.valid ? NSURLSessionResponseAllow : NSURLSessionResponseCancel);
}
- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task didReceiveData:(NSData *)data {
  if (!self.valid || data.length > (self.content ? 8388608 : (self.sessionRead || self.operationRead || self.quotaRead) ? 32768 : 1048576) - self.data.length) { self.valid = NO; [task cancel]; return; }
  [self.data appendData:data];
}
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task didCompleteWithError:(NSError *)error {
  NSString *body = !error && self.valid ? (self.content ? [self.data base64EncodedStringWithOptions:0] : [[NSString alloc] initWithData:self.data encoding:NSUTF8StringEncoding]) : nil;
  if (body) self.resolve(@{@"status": @(self.status), @"body": body, @"encoding": self.content ? @"base64" : @"utf8", @"headers": self.headers ?: @{}}); else self.reject(@"E_SHARING_READ", @"Sharing response unavailable", nil);
  if (self.finished) self.finished(); [session finishTasksAndInvalidate];
}
@end

@interface YNXCloudBoundedSharing : NSObject <RCTBridgeModule>
@property(nonatomic,strong) NSMutableDictionary<NSString *, YNXBoundedRead *> *active;
@end
@implementation YNXCloudBoundedSharing
RCT_EXPORT_MODULE(YNXCloudBoundedSharing)
- (instancetype)init { if ((self = [super init])) _active = [NSMutableDictionary new]; return self; }
RCT_EXPORT_METHOD(get:(NSString *)requestID address:(NSString *)address token:(NSString *)token resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  NSURLComponents *parts = [NSURLComponents componentsWithString:address];
  NSRegularExpression *path = [NSRegularExpression regularExpressionWithPattern:@".*/api/v1/objects/[A-Za-z0-9_-]{1,160}(/(grants|links|versions|access-requests))?$" options:0 error:nil];
  NSRegularExpression *contentPath = [NSRegularExpression regularExpressionWithPattern:@".*/api/v1/objects/[A-Za-z0-9_-]{1,160}/content$" options:0 error:nil];
  NSRegularExpression *version = [NSRegularExpression regularExpressionWithPattern:@"^version=[1-9][0-9]{0,15}$" options:0 error:nil];
  BOOL content = parts.query && [contentPath numberOfMatchesInString:parts.path ?: @"" options:0 range:NSMakeRange(0, parts.path.length)] == 1 && [version numberOfMatchesInString:parts.query options:0 range:NSMakeRange(0, parts.query.length)] == 1;
  BOOL sessionRead = !parts.query && [parts.path hasSuffix:@"/api/v1/session"];
  BOOL quotaRead = !parts.query && [parts.path hasSuffix:@"/api/v1/quota"];
  NSRegularExpression *operationPath = [NSRegularExpression regularExpressionWithPattern:@".*/api/v1/((object|multipart|multipart-part|share-request|access-decision|grant-revoke)-operations/[A-Za-z0-9_-]{16,128}|multipart/upload_[0-9a-f]{24}/completion)$" options:0 error:nil];
  BOOL operationRead = !parts.query && [operationPath numberOfMatchesInString:parts.path ?: @"" options:0 range:NSMakeRange(0, parts.path.length)] == 1;
  NSString *rawQuery = parts.percentEncodedQuery;
  NSRegularExpression *allowedQuery = [NSRegularExpression regularExpressionWithPattern:@"^[A-Za-z0-9_%=&+.*-]+$" options:0 error:nil];
  NSRegularExpression *badEscape = [NSRegularExpression regularExpressionWithPattern:@"%(?![0-9A-Fa-f]{2})" options:0 error:nil];
  BOOL listRead = [parts.path hasSuffix:@"/api/v1/objects"] && rawQuery.length > 0 && rawQuery.length <= 4096 && [allowedQuery numberOfMatchesInString:rawQuery options:0 range:NSMakeRange(0, rawQuery.length)] == 1 && [badEscape numberOfMatchesInString:rawQuery options:0 range:NSMakeRange(0, rawQuery.length)] == 0;
  if (listRead) { NSMutableSet *seen = [NSMutableSet new]; NSSet *allowed = [NSSet setWithArray:@[@"limit", @"view", @"cursor", @"parentId", @"q", @"snapshot"]]; for (NSString *pair in [rawQuery componentsSeparatedByString:@"&"]) { NSArray *kv = [pair componentsSeparatedByString:@"="]; if (kv.count != 2 || ![allowed containsObject:kv[0]] || [seen containsObject:kv[0]] || ([kv[0] isEqualToString:@"limit"] && ![kv[1] isEqualToString:@"200"])) { listRead = NO; break; } [seen addObject:kv[0]]; } if (![seen containsObject:@"limit"]) listRead = NO; }
  NSRegularExpression *rid = [NSRegularExpression regularExpressionWithPattern:@"^[A-Za-z0-9_-]{1,80}$" options:0 error:nil];
  if (![requestID isKindOfClass:NSString.class] || [rid numberOfMatchesInString:requestID options:0 range:NSMakeRange(0, requestID.length)] != 1 || ![token isKindOfClass:NSString.class] || !token.length || [token rangeOfCharacterFromSet:NSCharacterSet.newlineCharacterSet].location != NSNotFound || !parts.URL || ![@[@"http",@"https"] containsObject:parts.scheme.lowercaseString] || parts.user || parts.password || parts.fragment || (!content && !sessionRead && !quotaRead && !operationRead && !listRead && (parts.query || [path numberOfMatchesInString:parts.path ?: @"" options:0 range:NSMakeRange(0, parts.path.length)] != 1))) { reject(@"E_INPUT", @"Invalid sharing request", nil); return; }
  YNXBoundedRead *read = [YNXBoundedRead new]; read.content = content; read.sessionRead = sessionRead; read.quotaRead = quotaRead; read.operationRead = operationRead; read.listRead = listRead; read.data = [NSMutableData data]; read.resolve = resolve; read.reject = reject;
  @synchronized(self) { if (self.active.count >= 2 || self.active[requestID]) { reject(@"E_INPUT", @"Read capacity unavailable", nil); return; } self.active[requestID] = read; }
  __weak YNXCloudBoundedSharing *weakSelf = self; read.finished = ^{ YNXCloudBoundedSharing *strongSelf = weakSelf; @synchronized(strongSelf) { [strongSelf.active removeObjectForKey:requestID]; } };
  NSURLSessionConfiguration *config = NSURLSessionConfiguration.ephemeralSessionConfiguration; config.HTTPCookieStorage = nil; config.HTTPCookieAcceptPolicy = NSHTTPCookieAcceptPolicyNever; config.HTTPShouldSetCookies = NO; config.URLCredentialStorage = nil; config.URLCache = nil; config.timeoutIntervalForRequest = 15;
  NSOperationQueue *queue = [NSOperationQueue new]; queue.maxConcurrentOperationCount = 1; read.session = [NSURLSession sessionWithConfiguration:config delegate:read delegateQueue:queue];
  NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:parts.URL]; request.HTTPMethod = @"GET"; [request setValue:[@"Bearer " stringByAppendingString:token] forHTTPHeaderField:@"Authorization"]; [request setValue:@"application/json" forHTTPHeaderField:@"Accept"]; [[read.session dataTaskWithRequest:request] resume];
}
RCT_EXPORT_METHOD(cancel:(NSString *)requestID) { @synchronized(self) { [self.active[requestID].session invalidateAndCancel]; } }
@end
