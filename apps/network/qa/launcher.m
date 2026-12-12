#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <Security/Security.h>
#import <CommonCrypto/CommonDigest.h>
#import <sys/stat.h>
#import <sys/socket.h>
#import <sys/un.h>
#import <fcntl.h>
#import <sys/stdio.h>
#import <unistd.h>
#import <poll.h>
#import <time.h>
#import <libproc.h>
#import <mach-o/loader.h>
#import <sys/proc_info.h>
#import "proof_profile.h"
#import "native_chrome_copy.m"
#import "stop_identity.m"
#import "stop_record.m"
#import "stop_store.m"
#import "stop_host.m"
#import "stop_recovery_bridge.m"

static const NSUInteger QAExportLimit=4<<20;
static BOOL QAExportHash(id value,BOOL prefix) {
  if(![value isKindOfClass:NSString.class])return NO;NSString *text=value;
  if(prefix&&[text hasPrefix:@"0x"])text=[text substringFromIndex:2];
  return text.length==64&&[text rangeOfCharacterFromSet:[[NSCharacterSet characterSetWithCharactersInString:@"0123456789abcdefABCDEF"]invertedSet]].location==NSNotFound;
}
static NSString *QAExportTx(NSString *value){NSString *hash=[value hasPrefix:@"0x"]?[value substringFromIndex:2]:value;return hash.lowercaseString;}
static BOOL QAExportKeys(NSDictionary *value,NSArray *allowed,NSArray *required) {
  if(![value isKindOfClass:NSDictionary.class])return NO;NSSet *keys=[NSSet setWithArray:value.allKeys];
  return [keys isSubsetOfSet:[NSSet setWithArray:allowed]]&&[[NSSet setWithArray:required]isSubsetOfSet:keys];
}
static NSArray *QAPreferenceLocales(void){return QANCChromeLocales();}
static BOOL QAPreferenceLocale(id value){return QANCChromeLocale(value);}
static BOOL QAPreferenceTheme(id value){return QANCChromeTheme(value);}
static NSDictionary *QAPreferenceValues(id body){return QANCPreferenceValues(body);}
static BOOL QAPreferenceDomain(NSString *domain){return QANCPreferenceDomain(domain);}
static NSDictionary *QAPreferenceRead(NSUserDefaults *defaults,NSString *domain){return QANCPreferenceRead(defaults,domain);}
static BOOL QAPreferenceStore(NSUserDefaults *defaults,NSString *domain,id body){return QANCPreferenceStore(defaults,domain,body);}
// Governance source is native-only configuration. A damaged stored value is
// passed as invalid to prevent fallback; configured participation may refuse
// startup, while an unconfigured participation service leaves reads disabled.
static BOOL QAGovernanceURL(id value){
 if(![value isKindOfClass:NSString.class]||[value lengthOfBytesUsingEncoding:NSUTF8StringEncoding]>1950||![value length])return NO;
 NSString *text=value;NSURLComponents *url=[NSURLComponents componentsWithString:text];
 if(!url||![url.scheme isEqual:@"https"]||!url.host.length||url.user||url.password||url.query||url.fragment||[text containsString:@"%"]||[text containsString:@"\\"]||[text containsString:@"?"]||[text containsString:@"#"]||[url.path containsString:@"//"]||[text rangeOfCharacterFromSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].location!=NSNotFound)return NO;
 if(url.port&&(url.port.integerValue<1||url.port.integerValue>65535))return NO;
 for(NSString *component in [url.path componentsSeparatedByString:@"/"])if([component isEqual:@"."]||[component isEqual:@".."])return NO;
 return [url.string isEqual:text];
}
static NSString *QAGovernanceDomain(NSString *bundle){return QAPreferenceDomain(bundle)?[bundle stringByAppendingString:@".governance-source"]:nil;}
static NSString *QAGovernanceRead(NSUserDefaults *defaults,NSString *domain){
 if(!defaults||!QAPreferenceDomain(domain))return nil;
 id raw=[defaults persistentDomainForName:QAGovernanceDomain(domain)][@"source"];
 if(!raw)return nil;
 return QAGovernanceURL(raw)?raw:@"invalid-governance-source";
}
typedef NS_ENUM(NSInteger,QAGovernanceSave){QAGovernanceSaveFailed=0,QAGovernanceSaveOK=1,QAGovernanceSaveUnknown=2};
static QAGovernanceSave QAGovernanceStore(NSUserDefaults *defaults,NSString *domain,NSString *source){
 if(!defaults||!QAPreferenceDomain(domain)||(source&&!QAGovernanceURL(source)))return NO;
 NSString *suite=QAGovernanceDomain(domain);
 NSDictionary *before=[defaults persistentDomainForName:suite]?:@{};
 NSMutableDictionary *next=[before mutableCopy];if(source)next[@"source"]=source;else [next removeObjectForKey:@"source"];
 [defaults setPersistentDomain:next forName:suite];
 if([defaults synchronize])return QAGovernanceSaveOK;
 [defaults setPersistentDomain:before forName:suite];return [defaults synchronize]?QAGovernanceSaveFailed:QAGovernanceSaveUnknown;
}
static NSString *QAPreferenceBootstrap(NSDictionary *values,NSString *origin) {
  NSURL *local=[origin isKindOfClass:NSString.class]?[NSURL URLWithString:origin]:nil;BOOL loopback=[local.scheme isEqual:@"http"]&&[local.host isEqual:@"127.0.0.1"]&&local.port.integerValue>0&&local.port.integerValue<65536&&!local.user&&!local.password;
  NSDictionary *safe=@{@"locale":QAPreferenceLocale(values[@"locale"])?values[@"locale"]:@"zh-Hans",@"theme":QAPreferenceTheme(values[@"theme"])?values[@"theme"]:@"light",@"origin":loopback?origin:@""};
  NSData *json=[NSJSONSerialization dataWithJSONObject:safe options:NSJSONWritingSortedKeys error:nil];NSString *literal=[[NSString alloc]initWithData:json encoding:NSUTF8StringEncoding];
  return [NSString stringWithFormat:@"(function(){const p=%@;if(window.location.origin!==p.origin)return;try{localStorage.setItem('ynxNetworkLocale',p.locale);localStorage.setItem('ynxNetworkTheme',p.theme);}catch(_){}}());",literal];
}
static BOOL QAExportTree(id value,NSUInteger depth,NSUInteger *nodes,NSUInteger *bytes) {
  if(depth>48||++*nodes>100000||*bytes>QAExportLimit)return NO;
  if([value isKindOfClass:NSString.class]){*bytes+=[value lengthOfBytesUsingEncoding:NSUTF8StringEncoding]+2;return *bytes<=QAExportLimit;}
  if(value==NSNull.null||[value isKindOfClass:NSNumber.class]){*bytes+=32;return *bytes<=QAExportLimit;}
  if([value isKindOfClass:NSArray.class]){for(id item in value)if(!QAExportTree(item,depth+1,nodes,bytes))return NO;return YES;}
  if([value isKindOfClass:NSDictionary.class]){for(id key in value){if(![key isKindOfClass:NSString.class]||!QAExportTree(key,depth+1,nodes,bytes)||!QAExportTree(value[key],depth+1,nodes,bytes))return NO;}return YES;}
  return NO;
}
// Only public receipt JSON supplied by the current helper page is serialized.
// No path, command, executable, trust material, account or key is read from it.
static NSData *QAExportData(id body) {
  @try {
    if(!QAExportKeys(body,@[@"version",@"record"],@[@"version",@"record"])||![body[@"version"]isEqual:@"YNX-NETWORK-RECEIPT-EXPORT/v1"])return nil;
    NSDictionary *record=body[@"record"];
    if(!QAExportKeys(record,@[@"receiptId",@"txId",@"observedAt",@"contextPin",@"view",@"report",@"reportText",@"reportCollection",@"reportedBy",@"proofCollection"],@[@"receiptId",@"txId",@"observedAt",@"contextPin",@"view"])||!QAExportHash(record[@"receiptId"],NO)||!QAExportHash(record[@"txId"],YES)||!QAExportHash(record[@"contextPin"],NO))return nil;
    for(NSString *key in @[@"observedAt",@"reportedBy",@"reportText"]){id value=record[key];if(value&&(![value isKindOfClass:NSString.class]||[value lengthOfBytesUsingEncoding:NSUTF8StringEncoding]>QAExportLimit))return nil;}
    if(![record[@"observedAt"]length]||[record[@"observedAt"]length]>64)return nil;
    NSDictionary *view=record[@"view"];
    NSArray *flags=@[@"memberVerified",@"executionVerified",@"abciResultVerified",@"selectedMemberResultVerified",@"fundsVerified",@"nativeGrant"];
    NSArray *strings=@[@"level",@"txId",@"height",@"source",@"reason",@"detail",@"requestedMember",@"requestedEvent",@"executionOutcome",@"abciExecutionCode",@"selectedMemberOutcome",@"stateScope"];
    if(!QAExportKeys(view,[strings arrayByAddingObjectsFromArray:flags],@[@"level",@"txId"])||!QAExportHash(view[@"txId"],YES)||![QAExportTx(view[@"txId"])isEqual:QAExportTx(record[@"txId"]) ]||![@[@"RPC_ONLY",@"HEADER_VERIFIED",@"INCLUSION_VERIFIED",@"STATE_VERIFIED"]containsObject:view[@"level"]])return nil;
    for(NSString *key in strings)if(view[key]&&![view[key]isKindOfClass:NSString.class])return nil;
    for(NSString *key in flags)if(view[key]&&(![view[key]isKindOfClass:NSNumber.class]||CFGetTypeID((__bridge CFTypeRef)view[key])!=CFBooleanGetTypeID()))return nil;
    for(NSString *key in @[@"reportCollection",@"proofCollection"]){NSDictionary *metadata=record[key];if(!metadata)continue;if(!QAExportKeys(metadata,@[@"status",@"code",@"source"],@[@"status",@"source"]))return nil;for(id value in metadata.allValues)if(![value isKindOfClass:NSString.class])return nil;if(![@[@"reported",@"unavailable"]containsObject:metadata[@"status"]])return nil;}
    NSUInteger nodes=0,bytes=0;if(!QAExportTree(body,0,&nodes,&bytes)||![NSJSONSerialization isValidJSONObject:body])return nil;
    NSData *envelope=[NSJSONSerialization dataWithJSONObject:body options:0 error:nil];if(!envelope.length||envelope.length>QAExportLimit)return nil;
    NSDictionary *file=@{@"version":@"YNX-NETWORK-LOCAL-RECEIPT-EXPORT/v1",@"historical":@YES,@"authority":@NO,@"receipt":record};
    NSData *data=[NSJSONSerialization dataWithJSONObject:file options:NSJSONWritingSortedKeys error:nil];return data.length&&data.length<=QAExportLimit?data:nil;
  }@catch(NSException *exception){return nil;}
}
static BOOL QAExportOrigin(NSString *expected,NSString *protocol,NSString *host,NSInteger port,NSURL *current) {
  if(![expected isKindOfClass:NSString.class]||!expected.length)return NO;
  NSURL *local=[NSURL URLWithString:expected];return local&&[local.scheme isEqual:@"http"]&&[local.host isEqual:@"127.0.0.1"]&&local.port.integerValue>0&&local.port.integerValue<65536&&!local.user&&!local.password&&[protocol isEqual:@"http"]&&[host isEqual:@"127.0.0.1"]&&port==local.port.integerValue&&[current.scheme isEqual:local.scheme]&&[current.host isEqual:local.host]&&[current.port isEqual:local.port]&&!current.user&&!current.password;
}
// Publish a fully-written new file atomically. Existing files (including
// symlinks, trust contexts and user data) are never replaced, even in a race.
static NSString *QAExportWrite(NSData *data,NSURL *url) {
  if(!data.length||data.length>QAExportLimit||!url.isFileURL||![url.pathExtension.lowercaseString isEqual:@"json"])return @"EXPORT_DESTINATION_INVALID";
  NSString *name=url.lastPathComponent;if(!name.length||[name isEqual:@"."]||[name isEqual:@".."])return @"EXPORT_DESTINATION_INVALID";
  char *physical=realpath(url.URLByDeletingLastPathComponent.path.fileSystemRepresentation,NULL);if(!physical)return @"EXPORT_DESTINATION_UNAVAILABLE";
  int directory=open(physical,O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);free(physical);if(directory<0)return @"EXPORT_DESTINATION_UNAVAILABLE";
  NSString *temporary=[@".ynx-public-receipt-"stringByAppendingString:NSUUID.UUID.UUIDString];int fd=openat(directory,temporary.fileSystemRepresentation,O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW|O_CLOEXEC,0600);
  if(fd<0){close(directory);return @"EXPORT_WRITE_FAILED";}
  NSUInteger written=0;BOOL ok=YES;while(written<data.length){ssize_t n=write(fd,(const char*)data.bytes+written,data.length-written);if(n<0&&errno==EINTR)continue;if(n<=0){ok=NO;break;}written+=(NSUInteger)n;}
  if(ok)ok=fsync(fd)==0;close(fd);NSString *code=@"EXPORT_WRITE_FAILED";
  if(ok){if(renameatx_np(directory,temporary.fileSystemRepresentation,directory,name.fileSystemRepresentation,RENAME_EXCL)==0)code=fsync(directory)==0?@"EXPORT_SAVED":@"EXPORT_DURABILITY_UNKNOWN";else if(errno==EEXIST)code=@"EXPORT_DESTINATION_EXISTS";}
  unlinkat(directory,temporary.fileSystemRepresentation,0);close(directory);return code;
}
static NSString *QAExportFinish(NSModalResponse response,NSData *data,NSURL *url) {
  if(response==NSModalResponseCancel)return @"EXPORT_CANCELLED";
  if(response!=NSModalResponseOK)return @"EXPORT_PANEL_FAILED";
  BOOL scoped=[url startAccessingSecurityScopedResource];NSString *code=QAExportWrite(data,url);if(scoped)[url stopAccessingSecurityScopedResource];return code;
}

// Filesystem providers and access arbitration may block even after panel approval.
// Keep that work off AppKit's main thread; completion always returns to it.
static void QAExportAsync(NSModalResponse response,NSData *data,NSURL *url,void (^completion)(NSString*)) {
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY,0),^{
    NSString *code=QAExportFinish(response,data,url);
    dispatch_async(dispatch_get_main_queue(),^{completion(code);});
  });
}

static NSString *digest(NSString *file) {
  NSFileHandle *handle=[NSFileHandle fileHandleForReadingAtPath:file];if(!handle)return nil;
  CC_SHA256_CTX ctx;CC_SHA256_Init(&ctx);for(;;){BOOL done=NO;@autoreleasepool{NSData *part=[handle readDataOfLength:65536];if(!part.length)done=YES;else CC_SHA256_Update(&ctx,part.bytes,(CC_LONG)part.length);}if(done)break;}[handle closeFile];unsigned char result[CC_SHA256_DIGEST_LENGTH];CC_SHA256_Final(result,&ctx);NSMutableString *text=[NSMutableString string];for(unsigned i=0;i<sizeof(result);i++)[text appendFormat:@"%02x",result[i]];return text;
}
static BOOL privateDirectory(NSString *dir) {
  struct stat st;if(lstat(dir.fileSystemRepresentation,&st)==0)return S_ISDIR(st.st_mode)&&!S_ISLNK(st.st_mode)&&st.st_uid==geteuid()&&(st.st_mode&077)==0;
  return mkdir(dir.fileSystemRepresentation,0700)==0;
}

// Optional raw failure detail is retained verbatim. The primary message follows
// the App preference; displaying it never changes the original failure outcome.
@interface QAChromeErrorDetails:NSObject
@property NSAlert *alert;@property NSView *container;@property NSScrollView *scroll;@property NSButton *button;@property NSString *locale;
-(void)applyLocale:(NSString*)locale;-(void)toggle:(id)sender;
@end
@implementation QAChromeErrorDetails
-(void)applyLocale:(NSString*)locale {self.locale=locale;self.alert.messageText=[@"YNX Network QA · "stringByAppendingString:QANCChromeText(@"errorTitle",locale,@{})];self.alert.informativeText=QANCChromeText(@"errorMessage",locale,@{});self.alert.buttons.firstObject.title=QANCChromeText(@"ok",locale,@{});self.button.title=QANCChromeText(self.scroll.hidden?@"showDetails":@"hideDetails",locale,@{});}
-(void)toggle:(id)sender {BOOL show=self.scroll.hidden;self.scroll.hidden=!show;CGFloat h=show?180:28;self.container.frame=NSMakeRect(0,0,520,h);self.button.frame=NSMakeRect(0,h-28,520,28);[self applyLocale:self.locale];[self.alert layout];}
@end
static __weak QAChromeErrorDetails *QAActiveChromeError;
static void QAChromeShowError(NSString *original,NSString *locale){
  __attribute__((objc_precise_lifetime)) QAChromeErrorDetails *details=[QAChromeErrorDetails new];NSAlert *alert=[NSAlert new];details.alert=alert;[alert addButtonWithTitle:QANCChromeText(@"ok",locale,@{})];
  details.container=[[NSView alloc]initWithFrame:NSMakeRect(0,0,520,28)];details.button=[NSButton buttonWithTitle:QANCChromeText(@"showDetails",locale,@{}) target:details action:@selector(toggle:)];details.button.frame=NSMakeRect(0,0,520,28);[details.container addSubview:details.button];
  details.scroll=[[NSScrollView alloc]initWithFrame:NSMakeRect(0,0,520,144)];details.scroll.hasVerticalScroller=YES;details.scroll.hidden=YES;NSTextView *raw=[[NSTextView alloc]initWithFrame:details.scroll.bounds];raw.editable=NO;raw.selectable=YES;raw.string=original?:@"";raw.font=[NSFont monospacedSystemFontOfSize:11 weight:NSFontWeightRegular];details.scroll.documentView=raw;[details.container addSubview:details.scroll];alert.accessoryView=details.container;[details applyLocale:locale];QAActiveChromeError=details;[alert runModal];QAActiveChromeError=nil;
}

static int qaFailure(NSString *message,BOOL cli){fprintf(stderr,"%s\n",message.UTF8String);if(!cli){[NSApplication sharedApplication];QAChromeShowError(message,QAPreferenceRead(NSUserDefaults.standardUserDefaults,NSBundle.mainBundle.bundleIdentifier)[@"locale"]);}return 2;}
static BOOL packagedFiles(NSString *helper,NSString *proof,NSDictionary *build){
 BOOL matched=[[digest(helper)description]isEqual:build[@"helperSHA256"]]&&[[digest(proof)description]isEqual:build[@"proofSHA256"]];
 id monitorPin=build[@"resourceMonitorSHA256"];
 NSString *monitor=[[helper stringByDeletingLastPathComponent]stringByAppendingPathComponent:@"ynx-network-resource-monitor"];
 matched=matched&&[monitorPin isKindOfClass:NSString.class]&&[monitorPin length]==64&&[[digest(monitor)description]isEqual:monitorPin];
 id pin=build[@"resourceWorkerSHA256"]; // Older QA builds have no task worker.
 if(pin){NSString *worker=[[helper stringByDeletingLastPathComponent]stringByAppendingPathComponent:@"ynx-network-task-worker"];matched=matched&&[pin isKindOfClass:NSString.class]&&[pin length]==64&&[[digest(worker)description]isEqual:pin];}
 id consent=build[@"nativeConsentSHA256"];
 if(build[@"nativeConsentInfoSHA256"]&&!consent)return NO;
 if(consent){id infoPin=build[@"nativeConsentInfoSHA256"];NSString *base=[[helper stringByDeletingLastPathComponent]stringByAppendingPathComponent:@"YNX Network Consent.app/Contents"];NSString *producer=infoPin?[base stringByAppendingPathComponent:@"MacOS/ynx-network-native-consent"]:[[helper stringByDeletingLastPathComponent]stringByAppendingPathComponent:@"ynx-network-native-consent"];matched=matched&&[consent isKindOfClass:NSString.class]&&[consent length]==64&&[[digest(producer)description]isEqual:consent];if(infoPin)matched=matched&&[infoPin isKindOfClass:NSString.class]&&[infoPin length]==64&&[[digest([base stringByAppendingPathComponent:@"Info.plist"])description]isEqual:infoPin];}
 return matched;
}

// Fixed App-to-original-helper transport. This is not permission, a signer or
// an HTTP browser identity adapter. Each business handler keeps its own gates.
static NSString *const QANativeVersion=@"YNX-NETWORK-NATIVE-BRIDGE/v1";
static NSString *const QANativeIPCVersion=@"YNX-NETWORK-LOCAL-IPC/v1";
static const NSUInteger QANativePayloadLimit=12<<10,QANativeOutputLimit=16<<10;
static BOOL QANativeToken(id value,NSUInteger maximum) {
  if(![value isKindOfClass:NSString.class]||![value length]||[value length]>maximum)return NO;
  return [value rangeOfCharacterFromSet:[[NSCharacterSet characterSetWithCharactersInString:@"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-"]invertedSet]].location==NSNotFound;
}
static BOOL QANativeGeneration(id value) {
  if(![value isKindOfClass:NSString.class]||![value length]||[value length]>20||[value hasPrefix:@"0"])return NO;
  return [value rangeOfCharacterFromSet:[[NSCharacterSet decimalDigitCharacterSet]invertedSet]].location==NSNotFound&&[value rangeOfCharacterFromSet:[[NSCharacterSet characterSetWithCharactersInString:@"0123456789"]invertedSet]].location==NSNotFound;
}
static BOOL QANativeRequestReference(id value) {
  if(![value isKindOfClass:NSString.class]||![value length]||[value length]>128)return NO;
  return [value rangeOfCharacterFromSet:[[NSCharacterSet characterSetWithCharactersInString:@"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_.:-"]invertedSet]].location==NSNotFound;
}
static NSArray *QANativeOperations(void) {
  return @[@"status",@"node_prepare",@"node_install",@"node_start",@"node_stop",@"node_stop_recorded_v1",@"node_stop_recover_v1",@"node_restart",@"node_status",@"node_artifact",@"resource_status",@"resource_meter",@"resource_stop",@"resource_review",@"resource_review_cancel",@"participation_prepare",@"participation_review",@"participation_cancel",@"participation_reconcile",@"participation_revoke",@"participation_get",@"participation_submit",@"participation_list",@"participation_resolve",@"resource_list",@"resource_get"];
}
static NSTimeInterval QANativeBudget(NSString *operation) {
  if([operation isEqual:@"node_restart"])return 140;
  if([@[@"node_install",@"node_start",@"node_stop",@"node_stop_original_v2",@"node_stop_recorded_v1"]containsObject:operation])return 70;
  return 12;
}
static BOOL QANativePayload(NSString *operation,id payload) {
  if(![QANativeOperations()containsObject:operation]||![payload isKindOfClass:NSDictionary.class])return NO;
  NSArray *allowed=@[],*required=@[];
  if([operation isEqual:@"resource_get"])allowed=required=@[@"id"];
  else if([@[@"participation_review",@"participation_cancel",@"participation_reconcile",@"participation_get",@"participation_submit"]containsObject:operation])allowed=required=@[@"id"];
  else if([operation isEqual:@"participation_resolve"])allowed=required=@[@"requestId"];
  else if([operation isEqual:@"participation_prepare"]){allowed=@[@"requestId",@"owner",@"action",@"proposal",@"choice",@"validator",@"delegationId",@"unbondingId",@"amountYnxt",@"feeCapYnxt",@"expiresAt"];required=@[@"requestId",@"owner",@"action",@"feeCapYnxt",@"expiresAt"];}
  else if([operation isEqual:@"node_prepare"])allowed=required=@[@"action",@"artifactSHA256"];
  else if([@[@"node_install",@"node_start",@"node_stop",@"node_stop_recorded_v1"]containsObject:operation])allowed=required=@[@"managerId",@"nodeId",@"action",@"artifactSHA256",@"generation"];
  else if([operation isEqual:@"node_stop_recover_v1"])allowed=required=@[@"operationID"];
  else if([@[@"participation_list",@"resource_list"]containsObject:operation])allowed=@[@"cursor",@"limit"];
  if(!QAExportKeys(payload,allowed,required))return NO;
  for(NSString *key in [payload allKeys]){id value=payload[key];if([@[@"participation_list",@"resource_list"]containsObject:operation]&&[key isEqual:@"limit"]){if(![value isKindOfClass:NSNumber.class]||CFGetTypeID((__bridge CFTypeRef)value)==CFBooleanGetTypeID()||![value isEqualToNumber:@([value integerValue])]||[value integerValue]<1||[value integerValue]>50)return NO;}else if(![value isKindOfClass:NSString.class]||[value lengthOfBytesUsingEncoding:NSUTF8StringEncoding]>([key isEqual:@"cursor"]?512:QANativePayloadLimit))return NO;}
  if(payload[@"id"]&&([operation isEqual:@"resource_get"]?!QANativeRequestReference(payload[@"id"]):!QANativeToken(payload[@"id"],80)))return NO;
  if(payload[@"requestId"]&&!QANativeRequestReference(payload[@"requestId"]))return NO;
  if([operation isEqual:@"node_stop_recover_v1"]&&(![payload[@"operationID"]hasPrefix:@"n_"]||[payload[@"operationID"]length]!=34||[[payload[@"operationID"]substringFromIndex:2]rangeOfCharacterFromSet:[[NSCharacterSet characterSetWithCharactersInString:@"0123456789abcdef"]invertedSet]].location!=NSNotFound))return NO;
  if(payload[@"generation"]&&!QANativeGeneration(payload[@"generation"]))return NO;
  if(payload[@"artifactSHA256"]&&[payload[@"artifactSHA256"]length]&&!QAExportHash(payload[@"artifactSHA256"],NO))return NO;
  NSData *raw=[NSJSONSerialization dataWithJSONObject:payload options:0 error:nil];return raw.length&&raw.length<=QANativePayloadLimit;
}
static NSDictionary *QANativeRequest(id body,NSString *session,NSUInteger helper,NSUInteger document) {
  NSArray *keys=@[@"version",@"type",@"id",@"session",@"helperGeneration",@"documentGeneration",@"operation",@"payload"];
  if(!QAExportKeys(body,keys,keys)||![body[@"version"]isEqual:QANativeVersion]||![body[@"type"]isEqual:@"request"]||!QANativeToken(body[@"id"],80)||!QANativeToken(session,80)||![body[@"session"]isEqual:session]||![body[@"helperGeneration"]isEqual:[NSString stringWithFormat:@"%lu",(unsigned long)helper]]||![body[@"documentGeneration"]isEqual:[NSString stringWithFormat:@"%lu",(unsigned long)document]]||!QANativePayload(body[@"operation"],body[@"payload"]))return nil;
  NSMutableDictionary *request=[@{@"version":QANativeIPCVersion,@"id":body[@"id"],@"operation":body[@"operation"]}mutableCopy];
  // Original status protocol forbids even an empty payload, unlike typed ops.
  if(![body[@"operation"]isEqual:@"status"])request[@"payload"]=body[@"payload"];
  NSData *raw=[NSJSONSerialization dataWithJSONObject:request options:0 error:nil];return raw.length<=QANativeOutputLimit?request:nil;
}
// Cancellation is a negative control for the SAME pending node_start only.
// It never enters the helper operation registry or acknowledges a stopped node.
static BOOL QANativeNodeStartCancellation(id body,NSString *session,NSUInteger helper,NSUInteger document,NSString *identifier,NSString *operation) {
  NSArray *keys=@[@"version",@"type",@"id",@"session",@"helperGeneration",@"documentGeneration"];
  return QAExportKeys(body,keys,keys)&&[body[@"version"]isEqual:QANativeVersion]&&[body[@"type"]isEqual:@"cancel-node-start"]&&QANativeToken(session,80)&&QANativeToken(identifier,80)&&[body[@"session"]isEqual:session]&&[body[@"id"]isEqual:identifier]&&[operation isEqual:@"node_start"]&&[body[@"helperGeneration"]isEqual:[NSString stringWithFormat:@"%lu",(unsigned long)helper]]&&[body[@"documentGeneration"]isEqual:[NSString stringWithFormat:@"%lu",(unsigned long)document]];
}
static BOOL QANativeExecutable(NSString *helper,NSString *data,NSDictionary *build) {
  struct stat file,dir;return helper.isAbsolutePath&&data.isAbsolutePath&&lstat(helper.fileSystemRepresentation,&file)==0&&S_ISREG(file.st_mode)&&file.st_uid==geteuid()&&(file.st_mode&0022)==0&&(file.st_mode&S_IXUSR)&&lstat(data.fileSystemRepresentation,&dir)==0&&S_ISDIR(dir.st_mode)&&dir.st_uid==geteuid()&&(dir.st_mode&0777)==0700&&QAExportHash(build[@"helperSHA256"],NO)&&[digest(helper)isEqual:build[@"helperSHA256"]];
}
static NSDictionary *QANativeResponse(NSData *raw,NSString *identifier,NSString *operation) {
  if(!raw.length||raw.length>QANativeOutputLimit)return nil;
  id value=[NSJSONSerialization JSONObjectWithData:raw options:0 error:nil];
  if(!QAExportKeys(value,@[@"version",@"id",@"code",@"peer",@"result"],@[@"version",@"id",@"code",@"peer",@"result"])||![value[@"version"]isEqual:QANativeIPCVersion]||![value[@"id"]isEqual:identifier]||![value[@"code"]isEqual:@"OK"])return nil;
  NSDictionary *peer=value[@"peer"],*result=value[@"result"];
  if(!QAExportKeys(peer,@[@"uid",@"gid",@"pid",@"credentialSource",@"nativeIPCVerified",@"browserIdentityVerified"],@[@"uid",@"gid",@"credentialSource",@"nativeIPCVerified",@"browserIdentityVerified"])||![peer[@"uid"]isKindOfClass:NSNumber.class]||CFGetTypeID((__bridge CFTypeRef)peer[@"uid"])==CFBooleanGetTypeID()||![peer[@"uid"]isEqualToNumber:@(geteuid())]||![peer[@"nativeIPCVerified"]isEqual:@YES]||CFGetTypeID((__bridge CFTypeRef)peer[@"nativeIPCVerified"])!=CFBooleanGetTypeID()||![peer[@"browserIdentityVerified"]isEqual:@NO]||CFGetTypeID((__bridge CFTypeRef)peer[@"browserIdentityVerified"])!=CFBooleanGetTypeID()||![peer[@"credentialSource"]isKindOfClass:NSString.class]||[peer[@"credentialSource"]length]>80)return nil;
  if([operation isEqual:@"status"]){if(!QAExportKeys(result,@[@"status"],@[@"status"])||![result[@"status"]isKindOfClass:NSDictionary.class])return nil;}
  else {if(!QAExportKeys(result,@[@"payload"],@[@"payload"])||![result[@"payload"]isKindOfClass:NSDictionary.class])return nil;NSData *payload=[NSJSONSerialization dataWithJSONObject:result[@"payload"] options:0 error:nil];if(!payload.length||payload.length>QANativePayloadLimit)return nil;}
  return value;
}
// Extract a non-authoritative observation from the direct, bound native status
// invocation, never from Web input. Same-UID IPC does not prove process identity;
// the separate provider and old-version gate remain mandatory.
static NSDictionary *QANativeStopObservation(NSDictionary *response,NSDictionary *intent){
 id p=response[@"result"][@"payload"],node=[p isKindOfClass:NSDictionary.class]?p[@"node"]:nil;
 if(![p[@"code"]isEqual:@"OK"]||![node isKindOfClass:NSDictionary.class]||![intent isKindOfClass:NSDictionary.class])return nil;
 id owned=node[@"processOwned"],run=node[@"runId"];
 if(![owned isKindOfClass:NSNumber.class]||CFGetTypeID((__bridge CFTypeRef)owned)!=CFBooleanGetTypeID()||![owned boolValue]||![node[@"stage"]isEqual:@"running"]||![node[@"nodeId"]isEqual:intent[@"nodeId"]]||![node[@"generation"]isEqual:intent[@"generation"]]||![node[@"artifactSHA256"]isEqual:intent[@"artifactSHA256"]]||![run isKindOfClass:NSString.class]||[run length]!=48||[run rangeOfCharacterFromSet:[[NSCharacterSet characterSetWithCharactersInString:@"0123456789abcdef"]invertedSet]].location!=NSNotFound)return nil;
 return @{@"nodeId":node[@"nodeId"],@"stage":@"running",@"runId":run,@"generation":node[@"generation"],@"artifactSHA256":node[@"artifactSHA256"],@"processOwned":@YES};
}
static NSString *QANativeHelperStart(pid_t pid){struct proc_bsdinfo info={0};if(pid<=0||proc_pidinfo(pid,PROC_PIDTBSDINFO,0,&info,sizeof(info))!=sizeof(info)||info.pbi_pid!=(uint32_t)pid||info.pbi_uid!=geteuid())return nil;return [NSString stringWithFormat:@"darwin:%llu:%llu",(unsigned long long)info.pbi_start_tvsec,(unsigned long long)info.pbi_start_tvusec];}
static double QANativeClock(void){struct timespec t;clock_gettime(CLOCK_MONOTONIC,&t);return (double)t.tv_sec+(double)t.tv_nsec/1e9;}

// One held NSTask, one launch and one Wait. I/O is nonblocking and capped; a
// timeout or document retirement stops only this exact owned client. It never
// retries a possibly entered original operation or discovers/signals a PID.
@interface QANativeInvocation:NSObject
@property NSTask *task;@property BOOL cancelled;@property NSString *identifier;@property NSString *operation;@property NSString *cancelReason;@property pid_t expectedHelperPID;@property NSString *expectedHelperStart;@property NSString *expectedHelperPath;@property NSString *expectedHelperSHA;
-(void)cancel;
-(void)requestNodeStartCancellation;
-(void)startHelper:(NSString*)helper data:(NSString*)data build:(NSDictionary*)build request:(NSDictionary*)request completion:(void(^)(NSDictionary*,NSString*,NSString*))completion;
-(void)startHelper:(NSString*)helper data:(NSString*)data build:(NSDictionary*)build originalWire:(NSData*)originalWire completion:(void(^)(NSDictionary*,NSString*,NSString*))completion;
@end
@implementation QANativeInvocation
-(void)cancel{@synchronized(self){if(!self.cancelled){self.cancelled=YES;self.cancelReason=@"NATIVE_DOCUMENT_CHANGED";}}}
-(void)requestNodeStartCancellation{@synchronized(self){if(!self.cancelled){self.cancelled=YES;self.cancelReason=@"NATIVE_REQUEST_CANCELLED";}}}
-(void)startHelper:(NSString*)helper data:(NSString*)data build:(NSDictionary*)build request:(NSDictionary*)request completion:(void(^)(NSDictionary*,NSString*,NSString*))completion {
  // Encode once before the child is launched. This immutable exact byte
  // sequence is the only candidate for future durable pre-dispatch storage.
  NSData *wire=[NSJSONSerialization isValidJSONObject:request]?[NSJSONSerialization dataWithJSONObject:request options:NSJSONWritingSortedKeys error:nil]:nil;
  [self startHelper:helper data:data build:build originalWire:wire completion:completion];
}
-(void)startHelper:(NSString*)helper data:(NSString*)data build:(NSDictionary*)build originalWire:(NSData*)originalWire completion:(void(^)(NSDictionary*,NSString*,NSString*))completion {
  NSData *wire=[originalWire isKindOfClass:NSData.class]?[originalWire copy]:nil;
  id snapshot=wire?[NSJSONSerialization JSONObjectWithData:wire options:0 error:nil]:nil;
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY,0),^{@autoreleasepool{
    NSString *code=nil,*outcome=@"NOT_SENT";NSDictionary *response=nil;
    if(!wire.length||wire.length>QANativeOutputLimit||![snapshot isKindOfClass:NSDictionary.class])code=@"NATIVE_INVALID_REQUEST";
    if(self.expectedHelperPID>0&&(!self.expectedHelperStart.length||!self.expectedHelperPath.isAbsolutePath||!QAExportHash(self.expectedHelperSHA,NO)))code=@"NATIVE_HELPER_CHANGED";
    if(!QANativeExecutable(helper,data,build))code=@"NATIVE_HELPER_CHANGED";
    @synchronized(self){if(self.cancelled)code=self.cancelReason?:@"NATIVE_DOCUMENT_CHANGED";}
    if(!code){
      NSTask *task=[NSTask new];self.task=task;task.executableURL=[NSURL fileURLWithPath:helper];task.arguments=self.expectedHelperPID>0?@[@"--native-call",@"--data-dir",data,@"--native-bound-helper-pid",[NSString stringWithFormat:@"%d",self.expectedHelperPID],@"--native-bound-helper-start",self.expectedHelperStart,@"--native-bound-helper-path",self.expectedHelperPath,@"--native-bound-helper-sha256",self.expectedHelperSHA]:@[@"--native-call",@"--data-dir",data];task.currentDirectoryURL=[NSURL fileURLWithPath:data];task.environment=@{@"LANG":@"C",@"LC_ALL":@"C"};
      NSPipe *input=[NSPipe pipe],*output=[NSPipe pipe],*errors=[NSPipe pipe];task.standardInput=input;task.standardOutput=output;task.standardError=errors;
      NSError *error=nil;
      if(![task launchAndReturnError:&error])code=@"NATIVE_LAUNCH_FAILED";
      else {
        outcome=@"UNKNOWN";NSData *bytes=wire;NSMutableData *captured=[NSMutableData data],*stderrBytes=[NSMutableData data];
        int inFD=input.fileHandleForWriting.fileDescriptor,outFD=output.fileHandleForReading.fileDescriptor,errFD=errors.fileHandleForReading.fileDescriptor;
        BOOL inputClosed=NO,outputEOF=NO,errorEOF=NO,waited=NO,killed=NO;NSUInteger written=0;double deadline=QANativeClock()+QANativeBudget(snapshot[@"operation"]),stopped=0,exited=0;
        fcntl(inFD,F_SETNOSIGPIPE,1);fcntl(inFD,F_SETFL,fcntl(inFD,F_GETFL)|O_NONBLOCK);fcntl(outFD,F_SETFL,fcntl(outFD,F_GETFL)|O_NONBLOCK);fcntl(errFD,F_SETFL,fcntl(errFD,F_GETFL)|O_NONBLOCK);
        while(!waited||!outputEOF||!errorEOF){
          double now=QANativeClock();BOOL cancelled;NSString *cancelReason;@synchronized(self){cancelled=self.cancelled;cancelReason=self.cancelReason;}
          if(!code&&(cancelled||now>=deadline))code=cancelled?(cancelReason?:@"NATIVE_DOCUMENT_CHANGED"):@"NATIVE_TIMEOUT";
          if(code&&!stopped){stopped=now;if(task.running)[task terminate];}
          if(stopped&&!killed&&now-stopped>=2&&task.running){kill(task.processIdentifier,SIGKILL);killed=YES;}
          if(!task.running&&!waited){[task waitUntilExit];waited=YES;exited=now;if(!inputClosed){[input.fileHandleForWriting closeFile];inputClosed=YES;}}
          if(waited&&now-exited>=2&&(!outputEOF||!errorEOF)){if(!code)code=@"NATIVE_OUTPUT_INCOMPLETE";break;}
          struct pollfd descriptors[3]={{outputEOF?-1:outFD,POLLIN,0},{errorEOF?-1:errFD,POLLIN,0},{inputClosed?-1:inFD,POLLOUT,0}};
          int n=poll(descriptors,3,50);if(n<0&&errno!=EINTR){if(!code)code=@"NATIVE_IO_FAILED";continue;}
          for(int i=0;i<2;i++)if(descriptors[i].revents&(POLLIN|POLLHUP|POLLERR)){
            unsigned char buffer[4096];ssize_t count=read(i?errFD:outFD,buffer,sizeof(buffer));
            if(count==0){if(i)errorEOF=YES;else outputEOF=YES;}
            else if(count>0){NSMutableData *destination=i?stderrBytes:captured;NSUInteger limit=i?4096:QANativeOutputLimit;if(destination.length+(NSUInteger)count>limit){if(!code)code=@"NATIVE_OUTPUT_LIMIT";}else [destination appendBytes:buffer length:(NSUInteger)count];}
            else if(errno!=EAGAIN&&errno!=EINTR){if(!code)code=@"NATIVE_IO_FAILED";if(i)errorEOF=YES;else outputEOF=YES;}
          }
          if(!inputClosed&&(descriptors[2].revents&(POLLOUT|POLLHUP|POLLERR))){ssize_t count=write(inFD,(const char*)bytes.bytes+written,bytes.length-written);if(count>0)written+=(NSUInteger)count;else if(count<0&&errno!=EAGAIN&&errno!=EINTR){if(!code)code=@"NATIVE_IO_FAILED";}if(written==bytes.length||code){[input.fileHandleForWriting closeFile];inputClosed=YES;}}
        }
        if(!waited)[task waitUntilExit];
        if(!code&&(task.terminationReason!=NSTaskTerminationReasonExit||task.terminationStatus!=0||stderrBytes.length))code=@"NATIVE_HELPER_FAILED";
        if(!code){response=QANativeResponse(captured,snapshot[@"id"],snapshot[@"operation"]);if(!response)code=@"NATIVE_RESPONSE_INVALID";}
      }
      for(NSFileHandle *handle in @[input.fileHandleForReading,input.fileHandleForWriting,output.fileHandleForReading,output.fileHandleForWriting,errors.fileHandleForReading,errors.fileHandleForWriting])@try{[handle closeFile];}@catch(NSException *exception){}
    }
    dispatch_async(dispatch_get_main_queue(),^{completion(response,code,outcome);});
  }});
}
@end
// The native host owns this socket and authenticates the actual peer PID. No
// short-lived executable can manufacture an apparently bound response.
// Extract the SHA-256 CodeDirectory from the SAME bounded byte snapshot that
// matches the build pin. Separate path hash and signing reads permit ABA swaps.
static NSData *QARuntimePinnedCodeHash(NSString *path,NSString *pin){
  int fd=open(path.fileSystemRepresentation,O_RDONLY|O_NOFOLLOW|O_CLOEXEC);if(fd<0)return nil;
  struct stat before,after;NSData *answer=nil;NSMutableData *bytes=nil;
  if(fstat(fd,&before)||!S_ISREG(before.st_mode)||before.st_uid!=geteuid()||(before.st_mode&0022)||before.st_size<=0||before.st_size>(128LL<<20))goto done;
  bytes=[NSMutableData dataWithLength:(NSUInteger)before.st_size];if(!bytes)goto done;NSUInteger offset=0;
  while(offset<bytes.length){ssize_t n=read(fd,(unsigned char*)bytes.mutableBytes+offset,bytes.length-offset);if(n<0&&errno==EINTR)continue;if(n<=0)goto done;offset+=(NSUInteger)n;}
  if(fstat(fd,&after)||before.st_dev!=after.st_dev||before.st_ino!=after.st_ino||before.st_size!=after.st_size||before.st_mtimespec.tv_sec!=after.st_mtimespec.tv_sec||before.st_mtimespec.tv_nsec!=after.st_mtimespec.tv_nsec)goto done;
  {unsigned char sha[CC_SHA256_DIGEST_LENGTH];CC_SHA256(bytes.bytes,(CC_LONG)bytes.length,sha);NSMutableString *hex=[NSMutableString stringWithCapacity:64];for(NSUInteger i=0;i<sizeof(sha);i++)[hex appendFormat:@"%02x",sha[i]];if(![hex isEqual:pin])goto done;}
  if(bytes.length<sizeof(struct mach_header_64))goto done;
  {const unsigned char *raw=bytes.bytes;struct mach_header_64 hdr;memcpy(&hdr,raw,sizeof(hdr));if(hdr.magic!=MH_MAGIC_64||hdr.ncmds>4096||hdr.sizeofcmds>bytes.length-sizeof(hdr))goto done;
    size_t cursor=sizeof(hdr),limit=cursor+hdr.sizeofcmds;uint32_t blobOffset=0,blobSize=0;BOOL found=NO;
    for(uint32_t i=0;i<hdr.ncmds;i++){if(cursor>limit||limit-cursor<sizeof(struct load_command))goto done;struct load_command cmd;memcpy(&cmd,raw+cursor,sizeof(cmd));if(cmd.cmdsize<sizeof(cmd)||cmd.cmdsize>limit-cursor)goto done;if(cmd.cmd==LC_CODE_SIGNATURE){if(found||cmd.cmdsize<sizeof(struct linkedit_data_command))goto done;struct linkedit_data_command sig;memcpy(&sig,raw+cursor,sizeof(sig));blobOffset=sig.dataoff;blobSize=sig.datasize;found=YES;}cursor+=cmd.cmdsize;}
    if(!found||cursor!=limit||blobOffset>bytes.length||blobSize>bytes.length-blobOffset||blobSize<12)goto done;
    const unsigned char *blob=raw+blobOffset;uint32_t magic,length,count;memcpy(&magic,blob,4);memcpy(&length,blob+4,4);memcpy(&count,blob+8,4);magic=CFSwapInt32BigToHost(magic);length=CFSwapInt32BigToHost(length);count=CFSwapInt32BigToHost(count);if(magic!=0xfade0cc0||length>blobSize||length<12||count>64||count>(length-12)/8)goto done;
    for(uint32_t i=0;i<count;i++){uint32_t type,pos;memcpy(&type,blob+12+i*8,4);memcpy(&pos,blob+16+i*8,4);type=CFSwapInt32BigToHost(type);pos=CFSwapInt32BigToHost(pos);if(type!=0)continue;if(pos>length||length-pos<40)goto done;uint32_t cm,cl;memcpy(&cm,blob+pos,4);memcpy(&cl,blob+pos+4,4);cm=CFSwapInt32BigToHost(cm);cl=CFSwapInt32BigToHost(cl);if(cm!=0xfade0c02||cl<40||cl>length-pos||blob[pos+37]!=2)goto done;unsigned char cd[CC_SHA256_DIGEST_LENGTH];CC_SHA256(blob+pos,cl,cd);answer=[NSData dataWithBytes:cd length:20];break;}
  }
 done: close(fd);return answer;
}
// The kernel-attested running CodeDirectory must match the one extracted from
// the exact build-pinned bytes; this check does not authenticate a publisher.
static BOOL QARuntimeSameCode(pid_t pid,NSString *path,NSString *pin){
 @autoreleasepool {
  NSData *expected=QARuntimePinnedCodeHash(path,pin);if(expected.length!=20)return NO;
  SecCodeRef running=NULL;CFDictionaryRef dynamicInfo=NULL;BOOL same=NO;NSDictionary *attributes=@{(__bridge id)kSecGuestAttributePid:@(pid)};
  if(SecCodeCopyGuestWithAttributes(NULL,(__bridge CFDictionaryRef)attributes,kSecCSDefaultFlags,&running)!=errSecSuccess||!running)goto done;
  if(SecCodeCheckValidity(running,kSecCSDefaultFlags,NULL)!=errSecSuccess||SecCodeCopySigningInformation(running,kSecCSSigningInformation,&dynamicInfo)!=errSecSuccess)goto done;
  {id actual=(__bridge NSDictionary*)dynamicInfo;id value=actual[(__bridge id)kSecCodeInfoUnique];same=[value isKindOfClass:NSData.class]&&[value isEqual:expected];}
 done: if(dynamicInfo)CFRelease(dynamicInfo);if(running)CFRelease(running);return same;
 }
}
static BOOL QARuntimeProcessMatches(pid_t pid,NSString *start,NSString *helper,NSString *pin){
  char path[PROC_PIDPATHINFO_MAXSIZE]={0};
  return [QANativeHelperStart(pid)isEqual:start]&&proc_pidpath(pid,path,sizeof(path))>0&&[helper isEqual:[NSString stringWithUTF8String:path]]&&[digest(helper)isEqual:pin]&&QARuntimeSameCode(pid,helper,pin)&&[QANativeHelperStart(pid)isEqual:start];
}
static BOOL QARuntimeCancelled(QANativeInvocation *call){@synchronized(call){return call.cancelled;}}
static BOOL QARuntimePoll(int fd,short events,double until,QANativeInvocation *call){
  while(QANativeClock()<until&&!QARuntimeCancelled(call)){struct pollfd p={fd,events,0};int r=poll(&p,1,50);if(r>0)return (p.revents&(events|POLLHUP))!=0&&!(p.revents&(POLLERR|POLLNVAL));if(r<0&&errno!=EINTR)return NO;}return NO;
}
// Setup must succeed before connect/write: otherwise a blocking descriptor or
// SIGPIPE could escape the cancellation and original-operation boundary.
typedef struct {int(*noSigpipe)(int);int(*getStatus)(int);int(*setStatus)(int,int);int(*setDescriptor)(int,int);} QARuntimeSocketOps;
static int QARuntimeNoSigpipe(int fd){int one=1;return setsockopt(fd,SOL_SOCKET,SO_NOSIGPIPE,&one,sizeof(one));}
static int QARuntimeGetStatus(int fd){return fcntl(fd,F_GETFL);}
static int QARuntimeSetStatus(int fd,int flags){return fcntl(fd,F_SETFL,flags);}
static int QARuntimeSetDescriptor(int fd,int flags){return fcntl(fd,F_SETFD,flags);}
static BOOL QARuntimeConfigureSocket(int fd,QARuntimeSocketOps ops){
 if(ops.noSigpipe(fd)||ops.setDescriptor(fd,FD_CLOEXEC))return NO;
 int flags=ops.getStatus(fd);return flags>=0&&ops.setStatus(fd,flags|O_NONBLOCK)==0;
}
static BOOL QARuntimeSameStat(struct stat a,struct stat b){return a.st_dev==b.st_dev&&a.st_ino==b.st_ino&&a.st_uid==b.st_uid&&a.st_mode==b.st_mode;}
// Sends the exact supplied bytes. Once any byte enters the socket, a missing
// response is UNKNOWN; no retry or replacement operation is generated.
static NSDictionary *QARuntimeDirectWireWithOps(NSData *originalWire,NSDictionary *provider,QANativeInvocation *call,NSString **outcome,QARuntimeSocketOps ops){
  if(outcome)*outcome=@"NOT_SENT";NSData *json=[originalWire isKindOfClass:NSData.class]?[originalWire copy]:nil;
  id request=json?[NSJSONSerialization JSONObjectWithData:json options:0 error:nil]:nil;
  if(!json.length||json.length>QANativePayloadLimit||![request isKindOfClass:NSDictionary.class]||!QANativeToken(request[@"id"],80)||![request[@"version"]isEqual:QANativeIPCVersion]||![@[@"node_public_runtime_check",@"node_status",@"node_stop_original_v2",@"node_stop_original_get_v2",@"node_stop_original_bound_get_v3"]containsObject:request[@"operation"]])return nil;
  NSString *data=provider[@"data"],*helper=provider[@"helper"],*start=provider[@"start"],*pin=provider[@"pin"];
  pid_t pid=[provider[@"pid"]intValue];if(!data.isAbsolutePath||!helper.isAbsolutePath||pid<=0||!start.length||!QAExportHash(pin,NO))return nil;
  NSString *dir=[data stringByAppendingPathComponent:@"ipc"],*path=[dir stringByAppendingPathComponent:@"network-helper.sock"];
  struct stat rootBefore,dirBefore,socketBefore,rootAfter,dirAfter,socketAfter;
  if(lstat(data.fileSystemRepresentation,&rootBefore)||!S_ISDIR(rootBefore.st_mode)||rootBefore.st_uid!=geteuid()||(rootBefore.st_mode&0777)!=0700||lstat(dir.fileSystemRepresentation,&dirBefore)||!S_ISDIR(dirBefore.st_mode)||dirBefore.st_uid!=geteuid()||(dirBefore.st_mode&0777)!=0700||lstat(path.fileSystemRepresentation,&socketBefore)||!S_ISSOCK(socketBefore.st_mode)||socketBefore.st_uid!=geteuid()||(socketBefore.st_mode&0777)!=0600)return nil;
  if(!QARuntimeProcessMatches(pid,start,helper,pin))return nil;
  struct sockaddr_un address={0};address.sun_family=AF_UNIX;const char *name=path.fileSystemRepresentation;size_t pathLength=strlen(name);if(pathLength==0||pathLength>=sizeof(address.sun_path))return nil;memcpy(address.sun_path,name,pathLength+1);address.sun_len=(uint8_t)(offsetof(struct sockaddr_un,sun_path)+pathLength+1);
  int fd=socket(AF_UNIX,SOCK_STREAM,0);if(fd<0)return nil;
  if(!QARuntimeConfigureSocket(fd,ops)){close(fd);return nil;}
  NSDictionary *answer=nil;double deadline=QANativeClock()+QANativeBudget(request[@"operation"]);
  int connected=connect(fd,(struct sockaddr*)&address,sizeof(address));if(connected<0&&errno==EINPROGRESS){if(!QARuntimePoll(fd,POLLOUT,deadline,call))goto done;int err=0;socklen_t n=sizeof(err);if(getsockopt(fd,SOL_SOCKET,SO_ERROR,&err,&n)||err)goto done;}else if(connected<0)goto done;
  {uid_t uid=0;gid_t gid=0;int peer=0;socklen_t n=sizeof(peer);if(getpeereid(fd,&uid,&gid)||uid!=geteuid()||getsockopt(fd,SOL_LOCAL,LOCAL_PEERPID,&peer,&n)||n!=sizeof(peer)||peer!=pid)goto done;}
  if(lstat(data.fileSystemRepresentation,&rootAfter)||lstat(dir.fileSystemRepresentation,&dirAfter)||lstat(path.fileSystemRepresentation,&socketAfter)||!QARuntimeSameStat(rootBefore,rootAfter)||!QARuntimeSameStat(dirBefore,dirAfter)||!QARuntimeSameStat(socketBefore,socketAfter)||!QARuntimeProcessMatches(pid,start,helper,pin))goto done;
  {
    NSString *header=[NSString stringWithFormat:@"POST /v1/call HTTP/1.0\r\nHost: localipc\r\nContent-Type: application/json\r\nContent-Length: %lu\r\n\r\n",(unsigned long)json.length];NSMutableData *wire=[[header dataUsingEncoding:NSASCIIStringEncoding]mutableCopy];[wire appendData:json];NSUInteger offset=0;
    while(offset<wire.length){if(!QARuntimePoll(fd,POLLOUT,deadline,call))goto done;ssize_t n=write(fd,(const char*)wire.bytes+offset,wire.length-offset);if(n>0){offset+=(NSUInteger)n;if(outcome)*outcome=@"UNKNOWN";}else if(n<0&&(errno==EINTR||errno==EAGAIN))continue;else goto done;}
    NSMutableData *received=[NSMutableData data];BOOL eof=NO;while(!eof){if(!QARuntimePoll(fd,POLLIN,deadline,call))goto done;unsigned char buf[4096];ssize_t n=read(fd,buf,sizeof(buf));if(n==0){eof=YES;break;}if(n<0){if(errno==EINTR||errno==EAGAIN)continue;goto done;}if(received.length+(NSUInteger)n>QANativeOutputLimit+4096)goto done;[received appendBytes:buf length:(NSUInteger)n];}
    NSData *separator=[@"\r\n\r\n" dataUsingEncoding:NSASCIIStringEncoding];NSRange split=[received rangeOfData:separator options:0 range:NSMakeRange(0,received.length)];if(split.location==NSNotFound||split.location>4096)goto done;
    NSString *head=[[NSString alloc]initWithData:[received subdataWithRange:NSMakeRange(0,split.location)] encoding:NSASCIIStringEncoding];if(![head hasPrefix:@"HTTP/1.0 200 "]||[[head lowercaseString]containsString:@"transfer-encoding:"])goto done;
    NSUInteger bodyOffset=split.location+separator.length;if(bodyOffset>=received.length||received.length-bodyOffset>QANativeOutputLimit)goto done;
    NSData *body=[received subdataWithRange:NSMakeRange(bodyOffset,received.length-bodyOffset)];answer=QANativeResponse(body,request[@"id"],request[@"operation"]);
    if(![answer[@"peer"][@"pid"]isEqual:@(getpid())]||!QARuntimeProcessMatches(pid,start,helper,pin)||QARuntimeCancelled(call))answer=nil;
  }
done: close(fd);return answer;
}
static NSDictionary *QARuntimeDirectWire(NSData *originalWire,NSDictionary *provider,QANativeInvocation *call,NSString **outcome){
 QARuntimeSocketOps ops={QARuntimeNoSigpipe,QARuntimeGetStatus,QARuntimeSetStatus,QARuntimeSetDescriptor};
 return QARuntimeDirectWireWithOps(originalWire,provider,call,outcome,ops);
}
static NSDictionary *QARuntimeDirectCall(NSDictionary *request,NSDictionary *provider,QANativeInvocation *call){
 NSData *wire=[NSJSONSerialization isValidJSONObject:request]?[NSJSONSerialization dataWithJSONObject:request options:NSJSONWritingSortedKeys error:nil]:nil;
 return QARuntimeDirectWire(wire,provider,call,NULL);
}
static void QANativeDirectInvoke(QANativeInvocation *call,NSData *wire,NSDictionary *provider,void(^completion)(NSDictionary*,NSString*,NSString*)){
 NSData *original=[wire copy];dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY,0),^{@autoreleasepool{
  NSString *outcome=@"NOT_SENT";NSDictionary *reply=QARuntimeDirectWire(original,provider,call,&outcome);NSString *code=reply?nil:@"NATIVE_DIRECT_FAILED";
  dispatch_async(dispatch_get_main_queue(),^{completion(reply,code,outcome);});
 }});
}
static NSData *QANativeDirectEncode(NSDictionary *request){return [NSJSONSerialization isValidJSONObject:request]?[NSJSONSerialization dataWithJSONObject:request options:NSJSONWritingSortedKeys error:nil]:nil;}
static void installApplicationMenu(NSApplication *app) {
  NSString *locale=QAPreferenceRead(NSUserDefaults.standardUserDefaults,NSBundle.mainBundle.bundleIdentifier)[@"locale"];NSMenu *bar=[NSMenu new];
  NSMenuItem *applicationItem=[[NSMenuItem alloc]initWithTitle:@"YNX Network QA" action:nil keyEquivalent:@""];
  NSMenu *application=[[NSMenu alloc]initWithTitle:@"YNX Network QA"];
  NSMenuItem *quit=[[NSMenuItem alloc]initWithTitle:QANCChromeText(@"quit",locale,@{}) action:@selector(terminate:) keyEquivalent:@"q"];
  quit.target=app;[application addItem:quit];applicationItem.submenu=application;[bar addItem:applicationItem];
  NSMenuItem *fileItem=[[NSMenuItem alloc]initWithTitle:QANCChromeText(@"fileMenu",locale,@{}) action:nil keyEquivalent:@""];
  NSMenu *file=[[NSMenu alloc]initWithTitle:QANCChromeText(@"fileMenu",locale,@{})];
  [file addItem:[[NSMenuItem alloc]initWithTitle:QANCChromeText(@"closeWindow",locale,@{}) action:@selector(performClose:) keyEquivalent:@"w"]];
  [file addItem:[[NSMenuItem alloc]initWithTitle:QANCChromeText(@"runtimeCheck",locale,@{}) action:@selector(checkPublicRuntime:) keyEquivalent:@""]];
  [file addItem:[[NSMenuItem alloc]initWithTitle:QANCChromeText(@"stopRecordsTitle",locale,@{}) action:@selector(showStopOriginals:) keyEquivalent:@""]];
  [file addItem:[[NSMenuItem alloc]initWithTitle:QANCChromeText(@"governanceSource",locale,@{}) action:@selector(configureGovernanceSource:) keyEquivalent:@""]];
  fileItem.submenu=file;[bar addItem:fileItem];app.mainMenu=bar;
}
static NSArray<NSString*> *helperArguments(NSString *data,NSString *rpc,NSString *governanceRPC,NSString *proof,NSDictionary *build,NSDictionary *profile,NSDictionary *classic) {
  NSMutableArray *args=[NSMutableArray arrayWithArray:@[@"--data-dir",data,@"--rpc",rpc]];
  if(governanceRPC)[args addObjectsFromArray:@[@"--governance-rpc",governanceRPC]];
  NSDictionary *preferences=QAPreferenceRead(NSUserDefaults.standardUserDefaults,NSBundle.mainBundle.bundleIdentifier);
  [args addObjectsFromArray:@[@"--native-ui-locale",preferences[@"locale"],@"--native-ui-theme",preferences[@"theme"]]];
  if(profile)[args addObjectsFromArray:@[@"--pq-verifier",proof,@"--pq-verifier-sha256",build[@"proofSHA256"],@"--pq-context",profile[@"contextPath"],@"--pq-context-sha256",profile[@"contextSHA256"]]];
  if(classic)[args addObjectsFromArray:@[@"--anchor",classic[@"anchorPath"],@"--anchor-pin",classic[@"anchorSHA256"],@"--anchor-source",classic[@"anchorSource"]]];
  return args;
}

// Uses the held normal packaged executable, with no listener or profile effects.
static BOOL QACheckClassicCandidate(NSString *helper,NSString *proof,NSDictionary *build,NSDictionary *candidate) {
  if(!candidate||!packagedFiles(helper,proof,build))return NO;
  NSTask *check=[NSTask new];check.executableURL=[NSURL fileURLWithPath:helper];
  check.arguments=@[@"--check-anchor",@"--anchor",candidate[@"anchorPath"],@"--anchor-pin",candidate[@"anchorSHA256"],@"--anchor-source",candidate[@"anchorSource"]];
  check.environment=@{@"LANG":@"C",@"LC_ALL":@"C"};
  check.standardInput=[NSFileHandle fileHandleWithNullDevice];
  check.standardOutput=[NSFileHandle fileHandleWithNullDevice];
  check.standardError=[NSFileHandle fileHandleWithNullDevice];
  dispatch_semaphore_t done=dispatch_semaphore_create(0);
  check.terminationHandler=^(NSTask *finished){dispatch_semaphore_signal(done);};
  if(![check launchAndReturnError:NULL])return NO;
  if(dispatch_semaphore_wait(done,dispatch_time(DISPATCH_TIME_NOW,5*NSEC_PER_SEC))){
    if(check.running)[check terminate];
    if(dispatch_semaphore_wait(done,dispatch_time(DISPATCH_TIME_NOW,NSEC_PER_SEC))){
      if(check.running)kill(check.processIdentifier,SIGKILL);
      dispatch_semaphore_wait(done,DISPATCH_TIME_FOREVER);
    }
    return NO;
  }
  return check.terminationReason==NSTaskTerminationReasonExit&&check.terminationStatus==0;
}
typedef NS_ENUM(NSUInteger, QAOwnedHelperState) {
  QAOwnedHelperAbsent,
  QAOwnedHelperAwaitingExit,
  QAOwnedHelperExitedClean,
  QAOwnedHelperExitedUnclean,
};
typedef void (^QAOwnedHelperExitAction)(BOOL clean);

@interface QAApp:NSObject<NSApplicationDelegate,NSWindowDelegate,WKNavigationDelegate,WKScriptMessageHandler,NSOpenSavePanelDelegate>
@property NSTask *task;@property NSWindow *window;@property WKWebView *web;@property NSTextField *label;@property NSTextField *proofLabel;@property NSButton *configureButton;@property NSString *origin;@property NSString *code;@property NSMutableString *pending;
@property NSString *helper;@property NSString *proof;@property NSString *data;@property NSString *rpc;@property NSString *governanceRPC;@property NSDictionary *build;@property QAProofProfile *profiles;@property QAClassicAnchorProfile *classicProfiles;@property NSUInteger generation;@property BOOL changing;@property BOOL quitting;
@property BOOL terminationPending;@property BOOL exportWriting;@property NSSavePanel *exportPanel;@property NSString *exportToken;@property NSUInteger documentGeneration;@property BOOL documentReady;
-(NSApplicationTerminateReply)finishTermination;
-(void)completeExport:(NSString*)code token:(NSString*)token helper:(NSUInteger)helper document:(NSUInteger)document origin:(NSString*)origin;
-(void)finishDeferredTerminationIfNeeded;
@property NSUserDefaults *preferences;@property NSString *preferenceDomain;@property WKUserScript *preferenceScript;
@property NSDictionary *pairingPresentation;
@property NSButton *pairingButton;@property NSTextField *preferenceNotice;@property NSString *chromeStatus;@property NSDictionary *chromeParameters;@property NSString *proofDisplayState;@property NSString *proofDisplayPath;@property NSDictionary *helperChromePreferences;
@property NSOpenPanel *proofOpenPanel;@property NSAlert *proofInputAlert;@property NSTextField *proofPinField;@property NSAlert *stopCatalogAlert;
-(void)invalidatePairingCode;-(void)beginPairingCodeGeneration;
-(void)refreshNativeChrome;-(void)layoutNativeChrome;-(void)setChromeStatus:(NSString*)key parameters:(NSDictionary*)parameters;
@property NSString *nativeSession;@property QANativeInvocation *nativeCall;
@property(copy) void(^nativeDrainCompletion)(void);
@property BOOL nativeDrainStopping;
@property QAOwnedHelperState ownedHelperState;
@property BOOL ownedHelperStopRequested;
@property(copy) QAOwnedHelperExitAction ownedHelperExitAction;
-(void)watchOwnedHelper:(NSTask*)task generation:(NSUInteger)generation errors:(NSPipe*)errors bytes:(NSMutableData*)bytes overflow:(NSMutableArray*)overflow;
-(void)awaitOwnedHelperExit:(NSTask*)task completion:(QAOwnedHelperExitAction)completion;
-(BOOL)requestOwnedHelperStop:(NSTask*)task;
-(void)stopOwnedThen:(void(^)(void))completion;
-(void)finishNativeDrain;
-(void)checkPublicRuntime:(id)sender;
-(void)showStopOriginals:(id)sender;
-(void)queryStopOriginal:(NSString*)operationID;
-(void)configurePQProof;
-(void)configureClassic:(BOOL)remove;
-(void)finishClassicChange:(NSDictionary*)candidate;
@end
// Host-owned capture only: Web data cannot supply the store, process or pin.
// This does not by itself qualify old versions or authorize a stop.
static NSDictionary *QANativeStopProvider(QAApp *app){
 NSTask *held=app.task;if(!held||!held.running||app.ownedHelperState!=QAOwnedHelperAwaitingExit||app.changing||app.quitting||!app.documentReady||!QANativeToken(app.nativeSession,80)||!app.origin.length)return nil;
 pid_t pid=held.processIdentifier;NSString *start=QANativeHelperStart(pid),*helper=[app.helper copy],*data=[app.data copy],*pin=[app.build[@"helperSHA256"]copy];
 if(pid<=0||!start||!QANativeExecutable(helper,data,@{@"helperSHA256":pin?:@""}))return nil;
 QANodeStopStore *store=[[QANodeStopStore alloc]initWithExistingPrivateDirectory:data];if(!store)return nil;
 if(app.task!=held||!held.running||held.processIdentifier!=pid||![QANativeHelperStart(pid)isEqual:start])return nil;
 return @{@"store":store,@"task":held,@"pid":@(pid),@"start":start,@"helper":helper,@"data":data,@"pin":pin,@"generation":@(app.generation),@"document":@(app.documentGeneration),@"session":[app.nativeSession copy],@"origin":[app.origin copy]};
}
static BOOL QANativeStopProviderCurrent(QAApp *app,NSDictionary *provider){
 NSTask *held=provider[@"task"];pid_t pid=[provider[@"pid"]intValue];
 return app&&held&&pid>0&&app.task==held&&held.running&&app.ownedHelperState==QAOwnedHelperAwaitingExit&&!app.changing&&!app.quitting&&app.documentReady&&[provider[@"generation"]isEqual:@(app.generation)]&&[provider[@"document"]isEqual:@(app.documentGeneration)]&&[provider[@"session"]isEqual:app.nativeSession]&&[provider[@"origin"]isEqual:app.origin]&&held.processIdentifier==pid&&[QANativeHelperStart(pid)isEqual:provider[@"start"]]&&[app.helper isEqual:provider[@"helper"]]&&[app.data isEqual:provider[@"data"]]&&[app.build[@"helperSHA256"]isEqual:provider[@"pin"]]&&QANativeExecutable(app.helper,app.data,app.build);
}

// Modal selection and asynchronous replies belong to the same native document.
static BOOL QANativeStopSelectionCurrent(QAApp *app,NSUInteger generation,NSUInteger document,NSString *data,NSString *session,NSString *origin){
 return app&&!app.quitting&&!app.changing&&app.documentReady&&app.generation==generation&&app.documentGeneration==document&&[app.data isEqual:data]&&[app.nativeSession isEqual:session]&&[app.origin isEqual:origin];
}
static BOOL QANativeStopQueryMayPresent(QANativeInvocation *call){return call&&!QARuntimeCancelled(call);}
// An identity failure is visible only to the same still-live native document;
// it never lets a stale or cancelled call publish a result.
static BOOL QANativeStopQueryDocumentCurrent(QAApp *app,QANativeInvocation *call,NSDictionary *provider){
 return app&&app.nativeCall==call&&QANativeStopQueryMayPresent(call)&&!app.terminationPending&&QANativeStopSelectionCurrent(app,[provider[@"generation"]unsignedIntegerValue],[provider[@"document"]unsignedIntegerValue],provider[@"data"],provider[@"session"],provider[@"origin"]);
}
static NSString *QANativeStopQueryStatus(BOOL providerCurrent,NSString *failure,NSString *state){
 if(!providerCurrent||failure)return @"stopRecordsQueryUnavailable";
 return [state isEqual:@"COMPLETED"]?@"stopRecordsCompleted":[state isEqual:@"UNKNOWN"]?@"stopRecordsUnknown":@"stopRecordsQueryUnavailable";
}
// A reply proves only the status of this exact semantically bound original.
// Malformed, unbound or absent response is never treated as completion.
static NSString *QANativeBoundStopState(id reply,id original){
 if(![reply isKindOfClass:NSDictionary.class]||!QAExportKeys(original,@[@"operationID",@"bindingSHA256"],@[@"operationID",@"bindingSHA256"]))return nil;
 id envelope=reply[@"result"],result=[envelope isKindOfClass:NSDictionary.class]?envelope[@"payload"]:nil;if(![result isKindOfClass:NSDictionary.class])return nil;
 id record=result[@"node"],grant=result[@"productionGrant"],state=result[@"code"];
 if(!QAExportKeys(record,@[@"operationID",@"bindingSHA256",@"state"],@[@"operationID",@"bindingSHA256",@"state"])||![state isKindOfClass:NSString.class]||![@[@"UNKNOWN",@"COMPLETED"]containsObject:state]||![record[@"operationID"]isEqual:original[@"operationID"]]||![record[@"bindingSHA256"]isEqual:original[@"bindingSHA256"]]||![record[@"state"]isEqual:state]||![grant isKindOfClass:NSNumber.class]||CFGetTypeID((__bridge CFTypeRef)grant)!=CFBooleanGetTypeID()||[grant boolValue])return nil;
 return state;
}
static NSString *QANativeStopStoredOutcome(BOOL reply,BOOL original,NSString *effect){return reply&&original?effect:@"UNKNOWN";}
@implementation QAApp

-(void)invalidatePairingCode {self.pairingPresentation=QANCChromePairingState(self.pairingPresentation,nil,NO);self.code=nil;self.pairingButton.enabled=NO;if([self.chromeStatus isEqual:@"paired"]){self.chromeStatus=@"pairUnavailable";self.chromeParameters=@{};}[self refreshNativeChrome];}
-(void)beginPairingCodeGeneration {[self invalidatePairingCode];self.pairingPresentation=nil;}
-(NSString*)chromeLocale{return QAPreferenceRead(self.preferences,self.preferenceDomain)[@"locale"];}
-(NSString*)chromeText:(NSString*)key{return QANCChromeText(key,[self chromeLocale],@{});}
-(void)setChromeStatus:(NSString*)key parameters:(NSDictionary*)parameters {self.chromeStatus=key;self.chromeParameters=parameters;[self refreshNativeChrome];}
-(void)layoutNativeChrome {
  if(!self.window)return;NSRect bounds=self.window.contentView.bounds;CGFloat width=NSWidth(bounds),height=NSHeight(bounds);BOOL rtl=[[self chromeLocale]isEqual:@"ar"];
  CGFloat copyWidth=MIN(260,MAX(142,self.pairingButton.fittingSize.width+12)),proofWidth=MIN(380,MAX(240,self.configureButton.fittingSize.width+12));
  self.pairingButton.frame=NSMakeRect(rtl?12:width-copyWidth-12,height-40,copyWidth,30);self.label.frame=NSMakeRect(rtl?copyWidth+24:12,height-36,MAX(0,width-copyWidth-36),24);
  self.configureButton.frame=NSMakeRect(rtl?12:width-proofWidth-12,height-76,proofWidth,32);self.proofLabel.frame=NSMakeRect(rtl?proofWidth+24:12,height-72,MAX(0,width-proofWidth-36),26);
  self.label.alignment=rtl?NSTextAlignmentRight:NSTextAlignmentLeft;self.proofLabel.alignment=self.label.alignment;self.preferenceNotice.alignment=self.label.alignment;
  NSDictionary *current=QAPreferenceRead(self.preferences,self.preferenceDomain);BOOL pending=self.task.running&&QANCConfirmationUpdatePending(current,self.helperChromePreferences);self.preferenceNotice.hidden=!pending;self.preferenceNotice.stringValue=pending?[self chromeText:@"confirmationUpdate"]:@"";self.preferenceNotice.toolTip=self.preferenceNotice.stringValue;self.preferenceNotice.frame=NSMakeRect(12,height-116,MAX(0,width-24),30);
  self.web.frame=NSMakeRect(0,0,width,MAX(0,height-(pending?118:82)));
}
-(void)windowDidResize:(NSNotification*)notification{[self layoutNativeChrome];}
-(void)refreshNativeChrome {
  NSString *locale=[self chromeLocale];NSDictionary *model=QANCChromeModel(locale,self.chromeStatus?:@"starting",self.chromeParameters?:@{},self.proofDisplayState?:@"unconfigured",self.proofDisplayPath);if(!model||!self.window)return;
  self.window.title=model[@"windowTitle"];self.pairingButton.title=model[@"copyPair"];self.pairingButton.enabled=[self.pairingPresentation[@"enabled"]boolValue]&&self.task.running&&!self.changing&&!self.quitting;self.configureButton.title=model[@"configureProof"];self.label.stringValue=model[@"status"];self.label.toolTip=model[@"status"];self.proofLabel.stringValue=model[@"proof"];self.proofLabel.toolTip=[model[@"proofTip"]stringByAppendingFormat:@"\n%@",self.proofDisplayPath?:@""];
  [self.proofOpenPanel setTitle:[self chromeText:@"contextTitle"]];[self.proofOpenPanel setMessage:[self chromeText:@"contextMessage"]];self.proofOpenPanel.prompt=[self chromeText:@"selectPrompt"];
  self.proofInputAlert.messageText=[self chromeText:@"pinTitle"];self.proofInputAlert.informativeText=[self chromeText:@"pinMessage"];if(self.proofInputAlert.buttons.count==2){self.proofInputAlert.buttons[0].title=[self chromeText:@"applyRestart"];self.proofInputAlert.buttons[1].title=[self chromeText:@"cancel"];}self.proofPinField.placeholderString=[self chromeText:@"pinPlaceholder"];
  self.exportPanel.title=[self chromeText:@"exportTitle"];self.exportPanel.message=[self chromeText:@"exportMessage"];self.exportPanel.prompt=[self chromeText:@"exportPrompt"];[QAActiveChromeError applyLocale:locale];if(NSApp)installApplicationMenu(NSApp);[self layoutNativeChrome];
}

-(BOOL)nativeCurrent:(NSString*)session helper:(NSUInteger)helper document:(NSUInteger)document origin:(NSString*)origin {
  NSURL *local=[NSURL URLWithString:origin];return session&&[session isEqual:self.nativeSession]&&self.generation==helper&&self.documentGeneration==document&&self.documentReady&&!self.changing&&!self.quitting&&self.task.running&&[self.origin isEqual:origin]&&QAExportOrigin(origin,local.scheme,local.host,local.port.integerValue,self.web.URL);
}
-(void)nativeSessionState:(BOOL)ready code:(NSString*)code {
  if(![self.origin isKindOfClass:NSString.class]||!self.origin.length)return;
  NSURL *local=[NSURL URLWithString:self.origin];if(!self.web||!QAExportOrigin(self.origin,local.scheme,local.host,local.port.integerValue,self.web.URL))return;
  NSDictionary *value=@{@"version":QANativeVersion,@"session":self.nativeSession?:@"",@"helperGeneration":[NSString stringWithFormat:@"%lu",(unsigned long)self.generation],@"documentGeneration":[NSString stringWithFormat:@"%lu",(unsigned long)self.documentGeneration],@"origin":self.origin,@"ready":@(ready),@"canOpenPublicRuntimeCheck":@YES,@"canOpenStopOriginals":@YES,@"code":code};
  [self.web callAsyncJavaScript:@"if(window.location.origin===expectedOrigin)window.dispatchEvent(new CustomEvent('network:native-session',{detail:value}));" arguments:@{@"expectedOrigin":self.origin,@"value":value} inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:nil];
}
-(void)invalidateNativeBridge {
  [self nativeSessionState:NO code:@"NATIVE_DOCUMENT_CHANGED"];self.nativeSession=nil;[self.nativeCall cancel];
  if(self.stopCatalogAlert&&NSApp.modalWindow==self.stopCatalogAlert.window)[NSApp abortModal];
}
-(void)finishNativeDrain {
  if(self.nativeCall)return;
  void(^completion)(void)=self.nativeDrainCompletion;self.nativeDrainCompletion=nil;
  if(completion){self.nativeDrainStopping=YES;__weak QAApp *weak=self;[self stopOwnedThen:^{weak.nativeDrainStopping=NO;completion();[weak finishDeferredTerminationIfNeeded];}];return;}
  [self finishDeferredTerminationIfNeeded];
}
-(void)announceNativeBridge {
  if(!self.documentReady||self.changing||self.quitting||!self.task.running)return;
  if(!self.nativeSession)self.nativeSession=NSUUID.UUID.UUIDString;
  [self nativeSessionState:YES code:@"NATIVE_READY"];
}
-(void)nativeResult:(NSDictionary*)response code:(NSString*)code outcome:(NSString*)outcome identifier:(NSString*)identifier session:(NSString*)session helper:(NSUInteger)helper document:(NSUInteger)document origin:(NSString*)origin {
  if(![self nativeCurrent:session helper:helper document:document origin:origin])return;
  NSMutableDictionary *value=[@{@"version":QANativeVersion,@"id":identifier,@"session":session,@"helperGeneration":[NSString stringWithFormat:@"%lu",(unsigned long)helper],@"documentGeneration":[NSString stringWithFormat:@"%lu",(unsigned long)document],@"ok":response?@YES:@NO}mutableCopy];
  if(response)value[@"response"]=response;else {value[@"code"]=code?:@"NATIVE_RESPONSE_INVALID";value[@"outcome"]=outcome?:@"UNKNOWN";}
  [self.web callAsyncJavaScript:@"if(window.location.origin===expectedOrigin)window.dispatchEvent(new CustomEvent('network:native-result',{detail:value}));" arguments:@{@"expectedOrigin":origin,@"value":value} inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:nil];
}
-(void)receiveNative:(id)body {
  if(QAExportKeys(body,@[@"version",@"type"],@[@"version",@"type"])&&[body[@"version"]isEqual:QANativeVersion]&&[body[@"type"]isEqual:@"hello"]){[self announceNativeBridge];return;}
  if([body isKindOfClass:NSDictionary.class]&&[body[@"type"]isEqual:@"open-node-stop-originals"]){
    NSArray *keys=@[@"version",@"type",@"session",@"helperGeneration",@"documentGeneration"];
    if(QAExportKeys(body,keys,keys)&&[body[@"version"]isEqual:QANativeVersion]&&[body[@"session"]isEqual:self.nativeSession]&&[body[@"helperGeneration"]isEqual:[NSString stringWithFormat:@"%lu",(unsigned long)self.generation]]&&[body[@"documentGeneration"]isEqual:[NSString stringWithFormat:@"%lu",(unsigned long)self.documentGeneration]]&&[self nativeCurrent:self.nativeSession helper:self.generation document:self.documentGeneration origin:self.origin]) [self showStopOriginals:nil];
    return;
  }
  if([body isKindOfClass:NSDictionary.class]&&[body[@"type"]isEqual:@"open-public-runtime-check"]){
    NSArray *keys=@[@"version",@"type",@"session",@"helperGeneration",@"documentGeneration"];
    if(QAExportKeys(body,keys,keys)&&[body[@"version"]isEqual:QANativeVersion]&&[body[@"session"]isEqual:self.nativeSession]&&[body[@"helperGeneration"]isEqual:[NSString stringWithFormat:@"%lu",(unsigned long)self.generation]]&&[body[@"documentGeneration"]isEqual:[NSString stringWithFormat:@"%lu",(unsigned long)self.documentGeneration]]&&[self nativeCurrent:self.nativeSession helper:self.generation document:self.documentGeneration origin:self.origin]) [self checkPublicRuntime:nil];
    return;
  }
  if([body isKindOfClass:NSDictionary.class]&&[body[@"type"]isEqual:@"cancel-node-start"]){
    QANativeInvocation *original=self.nativeCall;
    if(original&&[self nativeCurrent:self.nativeSession helper:self.generation document:self.documentGeneration origin:self.origin]&&QANativeNodeStartCancellation(body,self.nativeSession,self.generation,self.documentGeneration,original.identifier,original.operation)) [original requestNodeStartCancellation];
    return; // Original task/Wait and completion remain owned, no success reply.
  }
  NSDictionary *request=QANativeRequest(body,self.nativeSession,self.generation,self.documentGeneration);
  // A malformed or stale envelope has no trusted request ID to acknowledge.
  if(!request)return;
  NSString *identifier=request[@"id"],*session=self.nativeSession,*origin=self.origin;NSUInteger helper=self.generation,document=self.documentGeneration;
  if(self.nativeCall){[self nativeResult:nil code:@"NATIVE_BUSY" outcome:@"NOT_SENT" identifier:identifier session:session helper:helper document:document origin:origin];return;}
  if([@[@"node_stop_recorded_v1",@"node_stop_recover_v1"]containsObject:request[@"operation"]]){
    // Hard deny before reading host storage in an unqualified release.
    if(!QANodeStopHostMayDispatch()){[self nativeResult:nil code:@"NATIVE_STOP_RECOVERY_UNAVAILABLE" outcome:@"NOT_SENT" identifier:identifier session:session helper:helper document:document origin:origin];return;}
    NSDictionary *provider=QANativeStopProvider(self);
    if(!provider){[self nativeResult:nil code:@"NATIVE_STOP_RECOVERY_UNAVAILABLE" outcome:@"NOT_SENT" identifier:identifier session:session helper:helper document:document origin:origin];return;}
    // The existing status protocol proves same-UID IPC, not original server
    // process identity. The hard gate above therefore remains closed until a
    // provider can bind this response to the exact owned helper and old locks.
    pid_t helperPID=[provider[@"pid"]intValue];NSString *helperStart=provider[@"start"];
    if(helperPID<=0||!helperStart){[self nativeResult:nil code:@"NATIVE_STOP_RECOVERY_UNAVAILABLE" outcome:@"NOT_SENT" identifier:identifier session:session helper:helper document:document origin:origin];return;}
    QANativeInvocation *observationCall=[QANativeInvocation new];observationCall.expectedHelperPID=helperPID;observationCall.expectedHelperStart=helperStart;observationCall.expectedHelperPath=self.helper;observationCall.expectedHelperSHA=self.build[@"helperSHA256"];observationCall.identifier=identifier;observationCall.operation=@"node_stop_recorded_v1";self.nativeCall=observationCall;__weak QAApp *weak=self;
    if([request[@"operation"]isEqual:@"node_stop_recover_v1"]){
      NSDictionary *original=QANodeStopHostOriginalQuery(provider[@"store"],request[@"payload"][@"operationID"]);
      if(![original[@"operationID"]isEqual:request[@"payload"][@"operationID"]]){self.nativeCall=nil;[self nativeResult:nil code:@"NATIVE_STOP_RECOVERY_UNAVAILABLE" outcome:@"NOT_SENT" identifier:identifier session:session helper:helper document:document origin:origin];return;}
      NSDictionary *query=@{@"version":QANativeIPCVersion,@"id":identifier,@"operation":@"node_stop_original_bound_get_v3",@"payload":original};
      QANativeDirectInvoke(observationCall,QANativeDirectEncode(query),provider,^(NSDictionary *reply,NSString *code,NSString *outcome){QAApp *app=weak;if(!app)return;BOOL current=app.nativeCall==observationCall&&QANativeStopQueryMayPresent(observationCall)&&QANativeStopProviderCurrent(app,provider)&&[QANodeStopHostOriginalQuery(provider[@"store"],original[@"operationID"])isEqual:original];
        BOOL bound=QANativeBoundStopState(reply,original)!=nil;
        if(app.nativeCall==observationCall)app.nativeCall=nil;[app nativeResult:current&&bound?reply:nil code:current&&bound?code:@"NATIVE_STOP_RECOVERY_UNAVAILABLE" outcome:current&&bound?outcome:@"UNKNOWN" identifier:identifier session:session helper:helper document:document origin:origin];[app finishNativeDrain];});
      return;
    }
    NSString *readID=[@"n_" stringByAppendingString:[[NSUUID.UUID.UUIDString stringByReplacingOccurrencesOfString:@"-" withString:@""]lowercaseString]];
    NSDictionary *read=@{@"version":QANativeIPCVersion,@"id":readID,@"operation":@"node_status",@"payload":@{}};
    QANativeDirectInvoke(observationCall,QANativeDirectEncode(read),provider,^(NSDictionary *response,NSString *code,NSString *outcome){
      (void)outcome;QAApp *app=weak;if(!app)return;
      BOOL current=app.nativeCall==observationCall&&QANativeStopProviderCurrent(app,provider)&&[app nativeCurrent:session helper:helper document:document origin:origin];
      BOOL cancelled;@synchronized(observationCall){cancelled=observationCall.cancelled;}
      NSDictionary *observation=current&&!cancelled&&!code?QANativeStopObservation(response,request[@"payload"]):nil;
      NSData *wire=nil;
      if(observation){NSString *binding=QANodeStopBindingDigest(identifier,request[@"payload"],observation[@"runId"]);if(binding){NSDictionary *envelope=@{@"intent":request[@"payload"],@"runId":observation[@"runId"],@"bindingSHA256":binding};NSDictionary *original=@{@"version":QANativeIPCVersion,@"id":identifier,@"operation":@"node_stop_original_v2",@"payload":envelope};wire=QANodeStopHostStage(provider[@"store"],original,observation);}}
      if(!wire){if(app.nativeCall==observationCall)app.nativeCall=nil;[app nativeResult:nil code:@"NATIVE_STOP_RECORD_UNAVAILABLE" outcome:@"NOT_SENT" identifier:identifier session:session helper:helper document:document origin:origin];[app finishNativeDrain];return;}
      if(!QANativeStopProviderCurrent(app,provider)){if(app.nativeCall==observationCall)app.nativeCall=nil;[app nativeResult:nil code:@"NATIVE_HELPER_CHANGED" outcome:@"UNKNOWN" identifier:identifier session:session helper:helper document:document origin:origin];[app finishNativeDrain];return;}
      QANativeDirectInvoke(observationCall,wire,provider,^(NSDictionary *reply,NSString *error,NSString *effect){QAApp *owner=weak;if(!owner)return;BOOL original=owner.nativeCall==observationCall&&QANativeStopProviderCurrent(owner,provider);if(owner.nativeCall==observationCall)owner.nativeCall=nil;[owner nativeResult:original?reply:nil code:original?error:@"NATIVE_HELPER_CHANGED" outcome:QANativeStopStoredOutcome(reply!=nil,original,effect) identifier:identifier session:session helper:helper document:document origin:origin];[owner finishNativeDrain];});
    });
    return;
  }
  QANativeInvocation *call=[QANativeInvocation new];call.identifier=identifier;call.operation=request[@"operation"];self.nativeCall=call;__weak QAApp *weak=self;
  void(^completion)(NSDictionary*,NSString*,NSString*)=^(NSDictionary *response,NSString *code,NSString *outcome){
    QAApp *app=weak;if(!app)return;if(app.nativeCall==call)app.nativeCall=nil;
    [app nativeResult:response code:code outcome:outcome identifier:identifier session:session helper:helper document:document origin:origin];[app finishNativeDrain];
  };
  [call startHelper:self.helper data:self.data build:self.build request:request completion:completion];
}
-(BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication*)app{return YES;}
-(void)copyCode:(id)sender{if(self.code.length&&self.pairingButton.enabled&&self.task.running&&!self.changing&&!self.quitting){[[NSPasteboard generalPasteboard]clearContents];[[NSPasteboard generalPasteboard]setString:self.code forType:NSPasteboardTypeString];}}
-(void)showError:(NSString*)message{QAChromeShowError(message,[self chromeLocale]);}
-(void)refreshPreferenceScript {
  if(!self.web)return;WKUserContentController *controller=self.web.configuration.userContentController;NSArray *existing=controller.userScripts;[controller removeAllUserScripts];
  for(WKUserScript *script in existing)if(script!=self.preferenceScript)[controller addUserScript:script];
  NSString *source=QAPreferenceBootstrap(QAPreferenceRead(self.preferences,self.preferenceDomain),self.origin);
  self.preferenceScript=[[WKUserScript alloc]initWithSource:source injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES];[controller addUserScript:self.preferenceScript];
}
-(void)applyPreferenceAppearance:(NSString*)theme {
  if(!self.window)return;self.window.appearance=[theme isEqual:@"dark"]?[NSAppearance appearanceNamed:NSAppearanceNameDarkAqua]:[theme isEqual:@"light"]?[NSAppearance appearanceNamed:NSAppearanceNameAqua]:nil;
}
-(BOOL)exportCurrent:(NSString*)token helper:(NSUInteger)helper document:(NSUInteger)document origin:(NSString*)origin {
  NSURL *current=self.web.URL,*local=[NSURL URLWithString:origin];return token&&[self.exportToken isEqual:token]&&self.generation==helper&&self.documentGeneration==document&&self.documentReady&&!self.changing&&!self.quitting&&self.task.running&&[self.origin isEqual:origin]&&QAExportOrigin(origin,local.scheme,local.host,local.port.integerValue,current);
}
-(void)exportResult:(NSString*)status code:(NSString*)code helper:(NSUInteger)helper document:(NSUInteger)document origin:(NSString*)origin {
  if(self.generation!=helper||self.documentGeneration!=document||!self.documentReady||self.changing||self.quitting||!self.task.running||![self.origin isEqual:origin])return;
  NSURL *local=[NSURL URLWithString:origin];if(!QAExportOrigin(origin,local.scheme,local.host,local.port.integerValue,self.web.URL))return;
  // Static function body and structured arguments only: receipt strings,
  // source text and error messages are never interpolated into JavaScript.
  [self.web callAsyncJavaScript:@"if (window.location.origin === expectedOrigin) window.dispatchEvent(new CustomEvent('network:export-result', {detail: result}));" arguments:@{@"expectedOrigin":origin,@"result":@{@"status":status,@"code":code}} inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:nil];
}
-(void)completeExport:(NSString*)code token:(NSString*)token helper:(NSUInteger)helper document:(NSUInteger)document origin:(NSString*)origin {
  self.exportWriting=NO;BOOL current=[self exportCurrent:token helper:helper document:document origin:origin];
  if([self.exportToken isEqual:token])self.exportToken=nil;
  if(current){
    NSString *status=[code isEqual:@"EXPORT_CANCELLED"]?@"cancelled":[code isEqual:@"EXPORT_SAVED"]?@"saved":[code isEqual:@"EXPORT_DURABILITY_UNKNOWN"]?@"unknown":@"failed";
    [self exportResult:status code:code helper:helper document:document origin:origin];
  }else{
    // A new document may have encountered the old write's busy guard. Clear
    // only activity; never attach the old receipt's outcome to its new view.
    [self exportResult:@"idle" code:@"EXPORT_PRIOR_FINISHED" helper:self.generation document:self.documentGeneration origin:self.origin];
  }
  [self finishDeferredTerminationIfNeeded];
}
-(void)invalidateExport {
  self.exportToken=nil;NSSavePanel *panel=self.exportPanel;if(panel)[panel cancel:nil];
}
-(BOOL)panel:(id)sender validateURL:(NSURL*)url error:(NSError**)error {
  if(sender!=self.exportPanel)return YES;struct stat st;
  BOOL allowed=url.isFileURL&&[url.pathExtension.lowercaseString isEqual:@"json"]&&lstat(url.path.fileSystemRepresentation,&st)!=0&&errno==ENOENT;
  if(!allowed&&error)*error=[NSError errorWithDomain:@"YNXNetworkPublicExport" code:2 userInfo:@{NSLocalizedDescriptionKey:[self chromeText:@"exportNewFileRequired"]}];return allowed;
}
-(void)userContentController:(WKUserContentController*)controller didReceiveScriptMessage:(WKScriptMessage*)message {
  WKSecurityOrigin *sender=message.frameInfo.securityOrigin;
  if(![@[@"networkExport",@"networkPreferences",@"networkNative"]containsObject:message.name]||message.webView!=self.web||!message.frameInfo.isMainFrame||!self.documentReady||self.changing||self.quitting||!self.task.running||!QAExportOrigin(self.origin,sender.protocol,sender.host,sender.port,self.web.URL))return;
  if([message.name isEqual:@"networkNative"]){[self receiveNative:message.body];return;}
  if([message.name isEqual:@"networkPreferences"]){if(QAPreferenceStore(self.preferences,self.preferenceDomain,message.body)){[self refreshPreferenceScript];[self applyPreferenceAppearance:message.body[@"theme"]];[self refreshNativeChrome];}return;}
  NSUInteger helper=self.generation,document=self.documentGeneration;NSString *origin=self.origin;
  if(self.exportPanel||self.exportWriting){[self exportResult:@"failed" code:@"EXPORT_BUSY" helper:helper document:document origin:origin];return;}
  NSData *data=QAExportData(message.body);if(!data){[self exportResult:@"failed" code:@"EXPORT_INVALID_RECEIPT" helper:helper document:document origin:origin];return;}
  NSSavePanel *panel=[NSSavePanel savePanel];panel.title=[self chromeText:@"exportTitle"];panel.message=[self chromeText:@"exportMessage"];panel.prompt=[self chromeText:@"exportPrompt"];panel.allowedFileTypes=@[@"json"];panel.allowsOtherFileTypes=NO;panel.canSelectHiddenExtension=NO;panel.extensionHidden=NO;panel.nameFieldStringValue=[NSString stringWithFormat:@"ynx-receipt-%@.json",message.body[@"record"][@"receiptId"]];panel.delegate=self;
  self.exportPanel=panel;NSString *token=NSUUID.UUID.UUIDString;self.exportToken=token;__weak QAApp *weak=self;
  [panel beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse response){
    QAApp *app=weak;if(!app)return;BOOL current=[app exportCurrent:token helper:helper document:document origin:origin];if(app.exportPanel==panel)app.exportPanel=nil;
    if(!current)return;
    // One explicit panel approval starts one write, never an automatic retry.
    app.exportWriting=YES;
    if(response==NSModalResponseOK)[app exportResult:@"writing" code:@"EXPORT_WRITING" helper:helper document:document origin:origin];
    QAExportAsync(response,data,panel.URL,^(NSString *code){
      QAApp *owner=weak;if(owner)[owner completeExport:code token:token helper:helper document:document origin:origin];
    });
  }];
}
-(void)applicationDidFinishLaunching:(NSNotification*)notification{
  NSString *identifier=NSBundle.mainBundle.bundleIdentifier;if(QAPreferenceDomain(identifier)){self.preferenceDomain=identifier;self.preferences=NSUserDefaults.standardUserDefaults;}
  self.window=[[NSWindow alloc]initWithContentRect:NSMakeRect(0,0,1440,900) styleMask:NSWindowStyleMaskTitled|NSWindowStyleMaskClosable|NSWindowStyleMaskMiniaturizable|NSWindowStyleMaskResizable backing:NSBackingStoreBuffered defer:NO];self.window.delegate=self;self.window.minSize=NSMakeSize(840,620);[self.window center];
  NSView *content=self.window.contentView;self.label=[NSTextField labelWithString:@""];self.label.frame=NSMakeRect(12,864,1260,24);self.label.autoresizingMask=NSViewWidthSizable|NSViewMinYMargin;[content addSubview:self.label];self.pairingButton=[NSButton buttonWithTitle:@"" target:self action:@selector(copyCode:)];self.pairingButton.enabled=NO;[content addSubview:self.pairingButton];
  self.proofLabel=[NSTextField labelWithString:@""];self.proofLabel.frame=NSMakeRect(12,828,1148,26);self.proofLabel.autoresizingMask=NSViewWidthSizable|NSViewMinYMargin;self.proofLabel.lineBreakMode=NSLineBreakByTruncatingMiddle;[content addSubview:self.proofLabel];self.configureButton=[NSButton buttonWithTitle:@"" target:self action:@selector(configureProof:)];self.configureButton.frame=NSMakeRect(1160,824,268,32);self.configureButton.autoresizingMask=NSViewMinXMargin|NSViewMinYMargin;[content addSubview:self.configureButton];
  self.preferenceNotice=[NSTextField wrappingLabelWithString:@""];self.preferenceNotice.font=[NSFont systemFontOfSize:11];self.preferenceNotice.textColor=NSColor.secondaryLabelColor;self.preferenceNotice.maximumNumberOfLines=2;self.preferenceNotice.hidden=YES;[content addSubview:self.preferenceNotice];
  WKWebViewConfiguration *config=[WKWebViewConfiguration new];config.websiteDataStore=[WKWebsiteDataStore nonPersistentDataStore];config.preferences.javaScriptCanOpenWindowsAutomatically=NO;[config.userContentController addScriptMessageHandler:self name:@"networkExport"];[config.userContentController addScriptMessageHandler:self name:@"networkPreferences"];[config.userContentController addScriptMessageHandler:self name:@"networkNative"];
  self.web=[[WKWebView alloc]initWithFrame:NSMakeRect(0,0,1440,818) configuration:config];[self refreshPreferenceScript];[self applyPreferenceAppearance:QAPreferenceRead(self.preferences,self.preferenceDomain)[@"theme"]];self.web.autoresizingMask=NSViewWidthSizable|NSViewHeightSizable;self.web.navigationDelegate=self;[content addSubview:self.web];[self refreshNativeChrome];[self.window makeKeyAndOrderFront:nil];[NSApp activateIgnoringOtherApps:YES];[self startHelper];
}
// The task owns this pipe; the reader never blocks the UI or retains unbounded bytes.
static void QAHelperErrorCapture(NSPipe *errors,NSMutableData *errorBytes,NSMutableArray *overflow) {
  int errfd=errors.fileHandleForReading.fileDescriptor;fcntl(errfd,F_SETFL,fcntl(errfd,F_GETFL)|O_NONBLOCK);
  errors.fileHandleForReading.readabilityHandler=^(NSFileHandle *file){@synchronized(errorBytes){if([overflow[1] boolValue])return;char b[4096];ssize_t n=-1;NSUInteger budget=65536;while(budget&&(n=read(file.fileDescriptor,b,MIN(sizeof(b),budget)))>0){budget-=(NSUInteger)n;if(errorBytes.length+(NSUInteger)n<=16384)[errorBytes appendBytes:b length:(NSUInteger)n];else overflow[0]=@YES;}if(n==0)file.readabilityHandler=nil;}};
}
// Install an observer once, before launch. All owned lifecycle state is
// changed on the main queue and belongs to this exact task.
-(void)watchOwnedHelper:(NSTask*)task generation:(NSUInteger)generation errors:(NSPipe*)errors bytes:(NSMutableData*)bytes overflow:(NSMutableArray*)overflow {
  self.task=task;self.ownedHelperState=QAOwnedHelperAwaitingExit;
  self.ownedHelperStopRequested=NO;self.ownedHelperExitAction=nil;
  __weak QAApp *weak=self;
  task.terminationHandler=^(NSTask *ended){dispatch_async(dispatch_get_main_queue(),^{
    QAApp *app=weak;
    errors.fileHandleForReading.readabilityHandler=nil;
    @synchronized(bytes){if(![overflow[1] boolValue]){char b[4096];ssize_t n;NSUInteger budget=65536;int fd=errors.fileHandleForReading.fileDescriptor;while(budget&&(n=read(fd,b,MIN(sizeof(b),budget)))>0){budget-=(NSUInteger)n;if(bytes.length+(NSUInteger)n<=16384)[bytes appendBytes:b length:(NSUInteger)n];else overflow[0]=@YES;}overflow[1]=@YES;[errors.fileHandleForReading closeFile];[errors.fileHandleForWriting closeFile];}}
    if(!app||app.task!=ended||app.ownedHelperState!=QAOwnedHelperAwaitingExit)return;
    int status=ended.terminationStatus;
    BOOL clean=ended.terminationReason==NSTaskTerminationReasonExit&&status==0;
    app.ownedHelperState=clean?QAOwnedHelperExitedClean:QAOwnedHelperExitedUnclean;
    QAOwnedHelperExitAction action=app.ownedHelperExitAction;
    app.ownedHelperExitAction=nil;
    if(app.generation==generation&&!app.quitting){
      [app invalidateExport];[app invalidateNativeBridge];app.documentReady=NO;
      [app invalidatePairingCode];BOOL identity=NO;@synchronized(bytes){identity=status==1&&QANCIsEndpointIdentityFailure(bytes,[overflow[0] boolValue]);}
      if(identity)[app setChromeStatus:@"endpointIdentityChanged" parameters:@{}];else [app setChromeStatus:@"stopped" parameters:@{@"status":[NSString stringWithFormat:@"%d",status]}];
    }
    if(action)action(clean);
  });};
}
-(void)awaitOwnedHelperExit:(NSTask*)task completion:(QAOwnedHelperExitAction)completion {
  if(task!=self.task){completion(NO);return;}
  if(self.ownedHelperState!=QAOwnedHelperAwaitingExit){
    completion(self.ownedHelperState==QAOwnedHelperAbsent||self.ownedHelperState==QAOwnedHelperExitedClean);
    return;
  }
  QAOwnedHelperExitAction prior=self.ownedHelperExitAction;
  self.ownedHelperExitAction=^(BOOL clean){if(prior)prior(clean);completion(clean);};
}
-(BOOL)requestOwnedHelperStop:(NSTask*)task {
  if(task!=self.task||self.ownedHelperState!=QAOwnedHelperAwaitingExit||self.ownedHelperStopRequested||!task.running)return NO;
  self.ownedHelperStopRequested=YES;
  @try{[task terminate];}
  @catch(NSException *exception){if(![exception.name isEqual:NSInvalidArgumentException])@throw;}
  return YES;
}
-(void)startHelper{
  // A retired client and the previous helper must both finish before a successor IPC endpoint exists.
  if(self.nativeCall||self.ownedHelperState==QAOwnedHelperAwaitingExit)return;
  [self beginPairingCodeGeneration];
  [self invalidateExport];[self invalidateNativeBridge];self.documentReady=NO;
  [self setChromeStatus:@"starting" parameters:@{}];NSError *error=nil;NSDictionary *profile=[self.profiles load:&error];if(error){self.proofDisplayState=@"unavailable";self.proofDisplayPath=nil;[self setChromeStatus:@"profileFailure" parameters:@{}];[self showError:error.localizedDescription];return;}
  if(!packagedFiles(self.helper,self.proof,self.build)){[self setChromeStatus:@"binaryChanged" parameters:@{}];return;}
  NSDictionary *classic=[self.classicProfiles load:&error];if(error){self.proofDisplayState=@"unavailable";self.proofDisplayPath=nil;[self setChromeStatus:@"profileFailure" parameters:@{}];[self showError:error.localizedDescription];return;}
  self.proofDisplayState=profile||classic?@"configured":@"unconfigured";self.proofDisplayPath=profile&&classic?[NSString stringWithFormat:@"PQ: %@ · CometBFT: %@",profile[@"contextPath"],classic[@"anchorPath"]]:profile[@"contextPath"]?:classic[@"anchorPath"];[self refreshNativeChrome];
  self.origin=nil;self.code=nil;self.pending=[NSMutableString string];self.generation++;NSUInteger generation=self.generation;
  NSTask *task=[NSTask new];task.executableURL=[NSURL fileURLWithPath:self.helper];task.arguments=helperArguments(self.data,self.rpc,self.governanceRPC,self.proof,self.build,profile,classic);NSUInteger localeIndex=[task.arguments indexOfObject:@"--native-ui-locale"],themeIndex=[task.arguments indexOfObject:@"--native-ui-theme"];self.helperChromePreferences=localeIndex!=NSNotFound&&themeIndex!=NSNotFound&&localeIndex+1<task.arguments.count&&themeIndex+1<task.arguments.count?@{@"locale":task.arguments[localeIndex+1],@"theme":task.arguments[themeIndex+1]}:nil;NSPipe *pipe=[NSPipe pipe];task.standardOutput=pipe;NSPipe *errors=[NSPipe pipe];NSMutableData *errorBytes=[NSMutableData data];NSMutableArray *overflow=[NSMutableArray arrayWithObjects:@NO,@NO,nil];task.standardError=errors;[self watchOwnedHelper:task generation:generation errors:errors bytes:errorBytes overflow:overflow];QAHelperErrorCapture(errors,errorBytes,overflow);__weak QAApp *weak=self;
  pipe.fileHandleForReading.readabilityHandler=^(NSFileHandle *file){NSData *data=file.availableData;if(!data.length){file.readabilityHandler=nil;return;}NSString *text=[[NSString alloc]initWithData:data encoding:NSUTF8StringEncoding];dispatch_async(dispatch_get_main_queue(),^{QAApp *app=weak;if(app.generation==generation&&app.ownedHelperState==QAOwnedHelperAwaitingExit&&app.task.running)[app consume:text?:@""];});};
  if(![task launchAndReturnError:&error]){
    self.ownedHelperState=QAOwnedHelperAbsent;
    pipe.fileHandleForReading.readabilityHandler=nil;errors.fileHandleForReading.readabilityHandler=nil;@synchronized(errorBytes){overflow[1]=@YES;[errors.fileHandleForReading closeFile];[errors.fileHandleForWriting closeFile];}
    [self setChromeStatus:@"launchFailure" parameters:@{}];[self showError:error.localizedDescription];
  }else [self refreshNativeChrome];
}
-(void)stopOwnedThen:(void(^)(void))completion{
  [self invalidatePairingCode];[self invalidateNativeBridge];
  if(self.nativeCall){void(^prior)(void)=self.nativeDrainCompletion;self.nativeDrainCompletion=^{if(prior)prior();completion();};return;}
  NSTask *owned=self.task;
  [self awaitOwnedHelperExit:owned completion:^(BOOL clean){(void)clean;completion();}];
  if([self requestOwnedHelperStop:owned]){
    // Keep the existing quit/PQ deadline. Only the held task can be signaled.
    __weak QAApp *weak=self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW,8*NSEC_PER_SEC),dispatch_get_main_queue(),^{
      if(weak.task==owned&&weak.ownedHelperState==QAOwnedHelperAwaitingExit&&owned.running)kill(owned.processIdentifier,SIGKILL);
    });
  }
}
static NSDictionary *QARuntimeSelectedIdentity(NSString *path){
  struct stat st;if(!path.isAbsolutePath||lstat(path.fileSystemRepresentation,&st)||!S_ISREG(st.st_mode))return nil;
  __int128 n=(__int128)st.st_mtimespec.tv_sec*1000000000+st.st_mtimespec.tv_nsec;if(n<LLONG_MIN||n>LLONG_MAX)return nil;long long ns=(long long)n;
  return @{@"dev":[NSString stringWithFormat:@"%lld",(long long)st.st_dev],@"ino":[NSString stringWithFormat:@"%llu",(unsigned long long)st.st_ino],@"size":[NSString stringWithFormat:@"%lld",(long long)st.st_size],@"mtime":[NSString stringWithFormat:@"%lld",ns]};
}
// Return only bounded public values bound to the original native selection.
static NSString *QARuntimeSummaryText(id node,id selection,NSString *locale){
 if(!QAExportKeys(node,@[@"selection",@"summary"],@[@"selection",@"summary"])||![node[@"selection"]isEqual:selection])return nil;
 id v=node[@"summary"];NSArray *keys=@[@"manifestSHA256",@"releaseVersion",@"artifactSHA256",@"networkId32",@"nativeChainId",@"cometChainId"];if(!QAExportKeys(v,keys,keys))return nil;
 for(NSString *key in keys)if(![v[key]isKindOfClass:NSString.class])return nil;
 if(![v[@"manifestSHA256"]isEqual:selection[@"manifestSHA256"]]||!QAExportHash(v[@"manifestSHA256"],NO)||!QAExportHash(v[@"artifactSHA256"],NO)||!QAExportHash(v[@"networkId32"],NO))return nil;
 for(NSString *key in @[@"manifestSHA256",@"artifactSHA256",@"networkId32"])if(![v[key]isEqual:[v[key]lowercaseString]])return nil;
 NSString *version=v[@"releaseVersion"],*chain=v[@"nativeChainId"],*comet=v[@"cometChainId"];
 NSCharacterSet *versionBad=[[NSCharacterSet characterSetWithCharactersInString:@"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789.+-"]invertedSet];
 NSCharacterSet *digitBad=[[NSCharacterSet characterSetWithCharactersInString:@"0123456789"]invertedSet];
 if(!version.length||version.length>64||[version rangeOfCharacterFromSet:versionBad].location!=NSNotFound||!chain.length||chain.length>20||[chain hasPrefix:@"0"]||[chain rangeOfCharacterFromSet:digitBad].location!=NSNotFound||!comet.length||comet.length>128)return nil;
 for(NSUInteger i=0;i<comet.length;i++){unichar c=[comet characterAtIndex:i];if(c<33||c>126)return nil;}
 return [NSString stringWithFormat:@"%@: %@\n%@: %@\n%@: %@ / %@\n%@: %@",QANCChromeText(@"runtimeVersion",locale,@{}),version,QANCChromeText(@"runtimeNetworkID",locale,@{}),v[@"networkId32"],QANCChromeText(@"runtimeChainID",locale,@{}),chain,comet,QANCChromeText(@"runtimeArtifactHash",locale,@{}),v[@"artifactSHA256"]];
}
-(void)checkPublicRuntime:(id)sender {
  if(self.proofOpenPanel||self.proofInputAlert||self.stopCatalogAlert)return;
  if(self.changing||self.quitting||self.nativeCall||self.exportWriting){[self showError:[self chromeText:@"runtimeRejected"]];return;}
  NSMutableArray *paths=[NSMutableArray array],*identities=[NSMutableArray array];
  for(NSString *key in @[@"runtimeManifest",@"runtimeBinary",@"runtimeNetwork"]){
    NSOpenPanel *panel=[NSOpenPanel openPanel];panel.title=[self chromeText:key];panel.canChooseFiles=YES;panel.canChooseDirectories=NO;panel.allowsMultipleSelection=NO;
    self.proofOpenPanel=panel;NSModalResponse selected=[panel runModal];self.proofOpenPanel=nil;
    if(selected!=NSModalResponseOK||self.quitting||self.changing)return;
    if(!panel.URL.isFileURL||!panel.URL.path.isAbsolutePath){[self showError:[self chromeText:@"runtimeRejected"]];return;}
    NSDictionary *identity=QARuntimeSelectedIdentity(panel.URL.path);if(!identity){[self showError:[self chromeText:@"runtimeRejected"]];return;}
    [paths addObject:panel.URL.path];[identities addObject:identity];
  }
  NSAlert *pins=[NSAlert new];pins.messageText=[self chromeText:@"runtimeCheck"];pins.informativeText=[self chromeText:@"runtimePins"];
  [pins addButtonWithTitle:[self chromeText:@"ok"]];[pins addButtonWithTitle:[self chromeText:@"cancel"]];pins.buttons.lastObject.keyEquivalent=@"\r";pins.buttons.firstObject.keyEquivalent=@"";
  NSTextField *manifest=[[NSTextField alloc]initWithFrame:NSMakeRect(0,32,500,25)];manifest.placeholderString=[self chromeText:@"runtimeManifestPin"];
  NSTextField *network=[[NSTextField alloc]initWithFrame:NSMakeRect(0,0,500,25)];network.placeholderString=[self chromeText:@"runtimeNetworkPin"];
  NSView *fields=[[NSView alloc]initWithFrame:NSMakeRect(0,0,500,60)];[fields addSubview:manifest];[fields addSubview:network];pins.accessoryView=fields;
  self.proofInputAlert=pins;NSModalResponse selected=[pins runModal];self.proofInputAlert=nil;
  if(selected!=NSAlertFirstButtonReturn||self.quitting||self.changing)return;
  NSString *manifestPin=manifest.stringValue.lowercaseString,*networkPin=network.stringValue.lowercaseString;
  if(!QAExportHash(manifestPin,NO)||!QAExportHash(networkPin,NO)||self.nativeCall||self.exportWriting){[self showError:[self chromeText:@"runtimeRejected"]];return;}
  NSDictionary *provider=QANativeStopProvider(self);if(!provider){[self showError:[self chromeText:@"runtimeRejected"]];return;}
  NSString *identifier=[@"n_" stringByAppendingString:[[[NSUUID UUID].UUIDString lowercaseString]stringByReplacingOccurrencesOfString:@"-" withString:@""]];
  NSDictionary *payload=@{@"manifest":paths[0],@"manifestSHA256":manifestPin,@"executable":paths[1],@"network":paths[2],@"networkSHA256":networkPin,@"manifestIdentity":identities[0],@"executableIdentity":identities[1],@"networkIdentity":identities[2]};
  NSDictionary *request=@{@"version":QANativeIPCVersion,@"id":identifier,@"operation":@"node_public_runtime_check",@"payload":payload};
  QANativeInvocation *call=[QANativeInvocation new];call.expectedHelperPID=[provider[@"pid"]intValue];call.expectedHelperStart=provider[@"start"];call.expectedHelperPath=provider[@"helper"];call.expectedHelperSHA=provider[@"pin"];self.nativeCall=call;
  __weak QAApp *weak=self;
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY,0), ^{ @autoreleasepool {
    NSDictionary *reply=QARuntimeDirectCall(request,provider,call);
    dispatch_async(dispatch_get_main_queue(), ^{
      QAApp *app=weak;if(!app)return;BOOL current=app.nativeCall==call&&QANativeStopProviderCurrent(app,provider);if(app.nativeCall==call)app.nativeCall=nil;
      NSDictionary *result=reply[@"result"][@"payload"];id grant=result[@"productionGrant"];
      NSString *details=QARuntimeSummaryText(result[@"node"],payload,[app chromeLocale]);
      BOOL checked=current&&reply&&details&&[result[@"code"]isEqual:@"PUBLIC_BYTES_CHECKED_NO_AUTHORITY"]&&[grant isKindOfClass:NSNumber.class]&&CFGetTypeID((__bridge CFTypeRef)grant)==CFBooleanGetTypeID()&&![grant boolValue];
      if(!app.quitting){NSAlert *notice=[NSAlert new];notice.messageText=[app chromeText:@"runtimeCheck"];notice.informativeText=checked?[NSString stringWithFormat:@"%@\n\n%@\n\n%@",[app chromeText:@"runtimeChecked"],details,[app chromeText:@"runtimeNotSaved"]]:[app chromeText:@"runtimeRejected"];[notice addButtonWithTitle:[app chromeText:@"ok"]];[notice runModal];}
      [app finishNativeDrain];
    });
  }});
}
// This is a local observation, not a receipt, approval, or proof of no send.
-(void)showStopOriginals:(id)sender {
 if(self.proofOpenPanel||self.proofInputAlert||self.stopCatalogAlert)return;
 if(self.changing||self.quitting||self.nativeCall||self.exportWriting){[self showError:[self chromeText:@"stopRecordsUnavailable"]];return;}
 QANodeStopStore *store=[[QANodeStopStore alloc]initWithExistingPrivateDirectory:self.data];if(!store){[self showError:[self chromeText:@"stopRecordsUnavailable"]];return;}
 NSUInteger generation=self.generation,document=self.documentGeneration;NSString *data=[self.data copy],*session=[self.nativeSession copy],*origin=[self.origin copy];QANativeInvocation *call=[QANativeInvocation new];self.nativeCall=call;__weak QAApp *weak=self;
 dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY,0),^{@autoreleasepool{
  NSDictionary *catalog=QANodeStopRecoveryCatalog(store);
  dispatch_async(dispatch_get_main_queue(),^{
   QAApp *app=weak;if(!app)return;BOOL cancelled;@synchronized(call){cancelled=call.cancelled;}
   BOOL current=app.nativeCall==call&&!cancelled&&!app.quitting&&!app.changing&&app.generation==generation&&app.documentGeneration==document&&[app.data isEqual:data];
   if(app.nativeCall==call)app.nativeCall=nil;[app finishNativeDrain];if(!current||app.quitting||app.terminationPending)return;
   NSArray *ids=catalog[@"operationIDs"];id authority=catalog[@"authority"];
   BOOL valid=QAExportKeys(catalog,@[@"version",@"state",@"operationIDs",@"authority"],@[@"version",@"state",@"operationIDs",@"authority"])&&[catalog[@"version"]isEqual:@"YNX-NETWORK-STOP-RECOVERY/v1"]&&[catalog[@"state"]isEqual:@"OBSERVED"]&&[authority isKindOfClass:NSNumber.class]&&CFGetTypeID((__bridge CFTypeRef)authority)==CFBooleanGetTypeID()&&![authority boolValue]&&[ids isKindOfClass:NSArray.class]&&ids.count<=64;
   if(valid)for(id ident in ids)if(![ident isKindOfClass:NSString.class]||[ident length]!=34||![ident hasPrefix:@"n_"]||[[ident substringFromIndex:2]rangeOfCharacterFromSet:[[NSCharacterSet characterSetWithCharactersInString:@"0123456789abcdef"]invertedSet]].location!=NSNotFound)valid=NO;
   if(!valid){[app showError:[app chromeText:@"stopRecordsUnavailable"]];return;}
   BOOL qualified=QANodeStopHostMayDispatch();NSAlert *notice=[NSAlert new];notice.messageText=[app chromeText:@"stopRecordsTitle"];notice.informativeText=[app chromeText:qualified?@"stopRecordsQualifiedHelp":@"stopRecordsHelp"];[notice addButtonWithTitle:[app chromeText:@"ok"]];[notice addButtonWithTitle:[app chromeText:@"stopRecordsQuery"]];notice.buttons[0].keyEquivalent=@"\r";notice.buttons[1].keyEquivalent=@"";notice.buttons[1].enabled=qualified&&ids.count>0;
   NSView *content=[[NSView alloc]initWithFrame:NSMakeRect(0,0,520,245)];NSPopUpButton *choice=[[NSPopUpButton alloc]initWithFrame:NSMakeRect(0,213,520,26) pullsDown:NO];[choice addItemsWithTitles:ids];choice.enabled=ids.count>0;[content addSubview:choice];
   NSScrollView *scroll=[[NSScrollView alloc]initWithFrame:NSMakeRect(0,0,520,200)];scroll.hasVerticalScroller=YES;
   NSTextView *view=[[NSTextView alloc]initWithFrame:scroll.bounds];view.editable=NO;view.selectable=YES;view.font=[NSFont monospacedSystemFontOfSize:11 weight:NSFontWeightRegular];view.string=ids.count?[ids componentsJoinedByString:@"\n"]:[app chromeText:@"stopRecordsEmpty"];scroll.documentView=view;[content addSubview:scroll];notice.accessoryView=content;
   app.stopCatalogAlert=notice;NSModalResponse action=[notice runModal];NSString *selected=[choice.titleOfSelectedItem copy];app.stopCatalogAlert=nil;
   if(action==NSAlertSecondButtonReturn&&qualified&&[ids containsObject:selected]&&QANativeStopSelectionCurrent(app,generation,document,data,session,origin))[app queryStopOriginal:selected];
  });
 }});
}
// A read-only query is made only for a selected retained original and only
// after the same source/legacy qualification that gates original recovery.
-(void)queryStopOriginal:(NSString*)operationID {
 if(!QANodeStopHostMayDispatch()||self.quitting||self.changing||self.nativeCall||self.exportWriting){[self showError:[self chromeText:@"stopRecordsQueryUnavailable"]];return;}
 NSDictionary *provider=QANativeStopProvider(self);NSDictionary *original=provider?QANodeStopHostOriginalQuery(provider[@"store"],operationID):nil;
 if(![original[@"operationID"]isEqual:operationID]){[self showError:[self chromeText:@"stopRecordsQueryUnavailable"]];return;}
 NSString *identifier=[@"n_" stringByAppendingString:[[[NSUUID UUID].UUIDString lowercaseString]stringByReplacingOccurrencesOfString:@"-" withString:@""]];
 NSDictionary *query=@{@"version":QANativeIPCVersion,@"id":identifier,@"operation":@"node_stop_original_bound_get_v3",@"payload":original};QANativeInvocation *call=[QANativeInvocation new];self.nativeCall=call;__weak QAApp *weak=self;
 QANativeDirectInvoke(call,QANativeDirectEncode(query),provider,^(NSDictionary *reply,NSString *failure,NSString *outcome){(void)outcome;QAApp *app=weak;if(!app)return;
  BOOL documentCurrent=QANativeStopQueryDocumentCurrent(app,call,provider);
  BOOL providerCurrent=documentCurrent&&QANativeStopProviderCurrent(app,provider)&&[QANodeStopHostOriginalQuery(provider[@"store"],operationID)isEqual:original];
  NSString *state=providerCurrent&&!failure?QANativeBoundStopState(reply,original):nil;
  if(app.nativeCall==call)app.nativeCall=nil;[app finishNativeDrain];if(!documentCurrent||app.quitting||app.terminationPending)return;
  NSString *key=QANativeStopQueryStatus(providerCurrent,failure,state);
  NSAlert *notice=[NSAlert new];notice.messageText=[app chromeText:@"stopRecordsTitle"];notice.informativeText=[NSString stringWithFormat:@"%@\n%@",operationID,[app chromeText:key]];[notice addButtonWithTitle:[app chromeText:@"ok"]];[notice runModal];
 });
}
-(void)configureGovernanceSource:(id)sender{
 if(self.changing||self.quitting||self.stopCatalogAlert||self.proofInputAlert||self.proofOpenPanel)return;
 if(!self.preferences||!QAGovernanceDomain(self.preferenceDomain)){[self showError:[self chromeText:@"governanceSourceUnavailable"]];return;}
 NSAlert *alert=[NSAlert new];alert.messageText=[self chromeText:@"governanceSource"];
 NSString *stored=QAGovernanceRead(self.preferences,self.preferenceDomain);BOOL damaged=stored&&!QAGovernanceURL(stored);
 alert.informativeText=damaged?[[self chromeText:@"governanceSourceHelp"]stringByAppendingFormat:@"\n\n%@",[self chromeText:@"governanceSourceCorrupt"]]:[self chromeText:@"governanceSourceHelp"];
 [alert addButtonWithTitle:[self chromeText:@"cancel"]];[alert addButtonWithTitle:[self chromeText:@"governanceSourceSave"]];alert.buttons.firstObject.keyEquivalent=@"\r";alert.buttons.lastObject.keyEquivalent=@"";
 NSTextField *field=[[NSTextField alloc]initWithFrame:NSMakeRect(0,0,500,25)];field.stringValue=QAGovernanceURL(stored)?stored:@"";field.placeholderString=@"https://…";alert.accessoryView=field;
 self.proofInputAlert=alert;NSModalResponse result=[alert runModal];self.proofInputAlert=nil;
 if(result!=NSAlertSecondButtonReturn||self.changing||self.quitting)return;
 NSString *source=field.stringValue.length?field.stringValue:nil;
 QAGovernanceSave outcome=QAGovernanceStore(self.preferences,self.preferenceDomain,source);
 if(outcome!=QAGovernanceSaveOK){[self showError:[self chromeText:outcome==QAGovernanceSaveUnknown?@"governanceSourceUnknown":@"governanceSourceUnavailable"]];return;}
 NSAlert *saved=[NSAlert new];saved.messageText=[self chromeText:@"governanceSource"];saved.informativeText=[[self chromeText:@"governanceSourceSaved"]stringByAppendingFormat:@"\n%@",[self chromeText:@"governanceSourceCLI"]];[saved addButtonWithTitle:[self chromeText:@"ok"]];[saved runModal];
}
-(void)configureProof:(id)sender{
  if(self.changing||self.quitting||self.stopCatalogAlert)return;
  NSAlert *kind=[NSAlert new];kind.messageText=[self chromeText:@"configureProof"];
  [kind addButtonWithTitle:[self chromeText:@"cancel"]];
  [kind addButtonWithTitle:@"PQ · CORE"];
  [kind addButtonWithTitle:[self chromeText:@"classicCheckpoint"]];
  [kind addButtonWithTitle:[self chromeText:@"classicRemove"]];
  kind.buttons.firstObject.keyEquivalent=@"\r";
  NSModalResponse choice=[kind runModal];
  if(choice==NSAlertSecondButtonReturn)[self configurePQProof];
  else if(choice==NSAlertThirdButtonReturn)[self configureClassic:NO];
  else if(choice==NSAlertThirdButtonReturn+1)[self configureClassic:YES];
}
-(void)configurePQProof {
  if(self.changing||self.quitting)return;
  NSOpenPanel *panel=[NSOpenPanel openPanel];panel.title=[self chromeText:@"contextTitle"];panel.message=[self chromeText:@"contextMessage"];panel.prompt=[self chromeText:@"selectPrompt"];panel.canChooseDirectories=NO;panel.allowsMultipleSelection=NO;
  self.proofOpenPanel=panel;NSModalResponse selection=[panel runModal];self.proofOpenPanel=nil;if(selection!=NSModalResponseOK)return;NSString *path=panel.URL.path;
  NSAlert *alert=[NSAlert new];alert.messageText=[self chromeText:@"pinTitle"];alert.informativeText=[self chromeText:@"pinMessage"];[alert addButtonWithTitle:[self chromeText:@"applyRestart"]];[alert addButtonWithTitle:[self chromeText:@"cancel"]];
  NSTextField *field=[[NSTextField alloc]initWithFrame:NSMakeRect(0,0,520,26)];field.placeholderString=[self chromeText:@"pinPlaceholder"];alert.accessoryView=field;self.proofInputAlert=alert;self.proofPinField=field;
  NSModalResponse approval=[alert runModal];self.proofInputAlert=nil;self.proofPinField=nil;if(approval!=NSAlertFirstButtonReturn)return;
  NSError *error=nil;NSDictionary *candidate=[self.profiles candidateForPath:path independentSHA256:field.stringValue error:&error];if(!candidate){[self showError:error.localizedDescription];return;}
  // Detect damaged/replaced prior configuration before interrupting the session.
  if(![self.profiles checkStoredRecord:&error]){[self showError:error.localizedDescription];return;}
  self.changing=YES;[self invalidateExport];self.documentReady=NO;self.configureButton.enabled=NO;[self setChromeStatus:@"stopping" parameters:@{}];self.generation++;self.code=nil;self.origin=nil;[self.web loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:@"about:blank"]]];
  __weak QAApp *weak=self;[self stopOwnedThen:^{NSError *saveError=nil;BOOL saved=[weak.profiles save:candidate error:&saveError];weak.changing=NO;weak.configureButton.enabled=YES;[weak finishDeferredTerminationIfNeeded];if(!saved){[weak setChromeStatus:@"saveFailure" parameters:@{}];[weak showError:saveError.localizedDescription];return;}if(!weak.quitting)[weak startHelper];}];
}
-(void)configureClassic:(BOOL)remove {
  if(self.changing||self.quitting)return;
  if(self.exportWriting||self.nativeCall){[self showError:[self chromeText:@"classicBusy"]];return;}
  NSString *chosenPath=nil;
  if(!remove){
    NSOpenPanel *panel=[NSOpenPanel openPanel];panel.canChooseDirectories=NO;panel.allowsMultipleSelection=NO;
    panel.title=[self chromeText:@"classicCheckpoint"];
    if([panel runModal]!=NSModalResponseOK)return;
    chosenPath=panel.URL.path;
  }
  NSAlert *confirm=[NSAlert new];
  confirm.messageText=[self chromeText:remove?@"classicRemove":@"classicCheckpoint"];
  confirm.informativeText=[self chromeText:remove?@"classicRemoveMessage":@"classicPinMessage"];
  [confirm addButtonWithTitle:[self chromeText:@"cancel"]];
  [confirm addButtonWithTitle:[self chromeText:@"applyRestart"]];
  confirm.buttons.firstObject.keyEquivalent=@"\r";
  confirm.buttons.lastObject.keyEquivalent=@"";
  NSTextField *pin=nil,*source=nil;
  if(!remove){
    pin=[[NSTextField alloc]initWithFrame:NSMakeRect(0,32,500,25)];pin.placeholderString=[self chromeText:@"pinPlaceholder"];
    source=[[NSTextField alloc]initWithFrame:NSMakeRect(0,0,500,25)];source.placeholderString=[self chromeText:@"classicSource"];
    NSView *fields=[[NSView alloc]initWithFrame:NSMakeRect(0,0,500,60)];[fields addSubview:pin];[fields addSubview:source];confirm.accessoryView=fields;
  }
  if([confirm runModal]!=NSAlertSecondButtonReturn||self.changing||self.quitting)return;
  if(self.exportWriting||self.nativeCall){[self showError:[self chromeText:@"classicBusy"]];return;}
  NSError *error=nil;if(![self.classicProfiles checkStoredRecord:&error]){[self showError:error.localizedDescription];return;}
  NSDictionary *candidate=remove?nil:[self.classicProfiles candidateForPath:chosenPath independentSHA256:pin.stringValue source:source.stringValue error:&error];
  if(!remove&&!candidate){[self showError:error.localizedDescription];return;}
  if(remove&&![self.classicProfiles hasStoredAnchor:&error]){if(error)[self showError:error.localizedDescription];return;}
  self.changing=YES;self.configureButton.enabled=NO;
  __weak QAApp *weak=self;
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED,0),^{
    QAApp *owner=weak;
    BOOL valid=remove||QACheckClassicCandidate(owner.helper,owner.proof,owner.build,candidate);
    dispatch_async(dispatch_get_main_queue(),^{
      QAApp *app=weak;if(!app||app.quitting)return;
      if(!valid||app.nativeCall||app.exportWriting){
        app.changing=NO;app.configureButton.enabled=YES;[app finishDeferredTerminationIfNeeded];
        if(!app.quitting)[app showError:[app chromeText:valid?@"classicBusy":@"classicRejected"]];return;
      }
      if(app.terminationPending){app.changing=NO;[app finishDeferredTerminationIfNeeded];return;}
      [app finishClassicChange:candidate];
    });
  });
}
-(void)finishClassicChange:(NSDictionary*)candidate {
  [self invalidatePairingCode];[self invalidateExport];[self invalidateNativeBridge];
  self.documentReady=NO;self.generation++;self.code=nil;self.origin=nil;
  [self setChromeStatus:@"stopping" parameters:@{}];
  [self.web loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:@"about:blank"]]];
  NSTask *owned=self.task;
  __weak QAApp *weak=self;
  // The recorded result of the owned task gates save and removal, even if
  // the process exited before the check-only command returned.
  [self awaitOwnedHelperExit:owned completion:^(BOOL clean){
    QAApp *app=weak;if(!app)return;
    if(app.quitting||app.terminationPending){app.changing=NO;[app finishDeferredTerminationIfNeeded];return;}
    if(!clean){
      app.changing=NO;app.configureButton.enabled=YES;
      [app setChromeStatus:@"saveFailure" parameters:@{}];
      [app showError:[app chromeText:@"classicStopFailed"]];
      return;
    }
    NSError *error=nil;BOOL saved=candidate?[app.classicProfiles save:candidate error:&error]:[app.classicProfiles clear:&error];
    app.changing=NO;app.configureButton.enabled=YES;[app finishDeferredTerminationIfNeeded];
    if(!saved){[app setChromeStatus:@"saveFailure" parameters:@{}];[app showError:error.localizedDescription];return;}
    if(!app.quitting)[app startHelper];
  }];
  // Classic changes wait for the original graceful shutdown without force.
  [self requestOwnedHelperStop:owned];
}
-(void)consume:(NSString*)text{
  [self.pending appendString:text];if(self.pending.length>8192){[self invalidatePairingCode];[self setChromeStatus:@"startupUnexpected" parameters:@{}];[self.task terminate];return;}NSRange newline;while((newline=[self.pending rangeOfString:@"\n"]).location!=NSNotFound){NSString *line=[self.pending substringToIndex:newline.location];[self.pending deleteCharactersInRange:NSMakeRange(0,newline.location+1)];if([line hasPrefix:@"Open: "]){NSString *origin=[line substringFromIndex:6];NSURL *url=[NSURL URLWithString:origin];if([url.scheme isEqual:@"http"]&&[url.host isEqual:@"127.0.0.1"]&&url.port.integerValue>0&&url.port.integerValue<65536&&!url.user&&!url.password){self.origin=origin;[self refreshPreferenceScript];[self.web loadRequest:[NSURLRequest requestWithURL:url]];}}BOOL active=self.task.running&&!self.changing&&!self.quitting;NSDictionary *next=QANCChromePairingState(self.pairingPresentation,line,active);BOOL changed=![next isEqual:self.pairingPresentation];self.pairingPresentation=next;self.code=[next[@"code"]isKindOfClass:NSString.class]?next[@"code"]:nil;self.pairingButton.enabled=[next[@"enabled"]boolValue];if(changed&&active){if([next[@"unavailable"]boolValue])[self setChromeStatus:@"pairUnavailable" parameters:@{}];else if([next[@"consumed"]boolValue])[self setChromeStatus:@"pairConsumed" parameters:@{}];else if(self.code)[self setChromeStatus:@"paired" parameters:@{@"code":self.code}];}}
}
-(void)webView:(WKWebView*)web decidePolicyForNavigationAction:(WKNavigationAction*)action decisionHandler:(void(^)(WKNavigationActionPolicy))decision{
  NSURL *url=action.request.URL,*local=[NSURL URLWithString:self.origin];BOOL allow=[url.absoluteString isEqual:@"about:blank"]||(local&&[url.scheme isEqual:local.scheme]&&[url.host isEqual:local.host]&&[url.port isEqual:local.port]&&!url.user&&!url.password);decision(allow?WKNavigationActionPolicyAllow:WKNavigationActionPolicyCancel);
}
-(void)webView:(WKWebView*)web didStartProvisionalNavigation:(WKNavigation*)navigation {
  if(web==self.web){[self invalidateNativeBridge];self.documentReady=NO;self.documentGeneration++;[self invalidateExport];}
}
-(void)webView:(WKWebView*)web didFinishNavigation:(WKNavigation*)navigation {
  NSURL *local=[NSURL URLWithString:self.origin];if(web==self.web){self.documentReady=!self.changing&&!self.quitting&&self.task.running&&QAExportOrigin(self.origin,local.scheme,local.host,local.port.integerValue,web.URL);[self announceNativeBridge];}
}
-(void)webViewWebContentProcessDidTerminate:(WKWebView*)web {
  if(web==self.web){[self invalidateNativeBridge];self.documentReady=NO;self.documentGeneration++;[self invalidateExport];}
}
-(void)finishDeferredTerminationIfNeeded {
  if(!self.terminationPending||self.changing||self.exportWriting||self.nativeCall||self.nativeDrainStopping)return;self.terminationPending=NO;
  if([self finishTermination]==NSTerminateNow)[NSApp replyToApplicationShouldTerminate:YES];
}
-(NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication*)app{
  if(self.changing||self.exportWriting){self.terminationPending=YES;return NSTerminateLater;}
  return [self finishTermination];
}
-(NSApplicationTerminateReply)finishTermination{
  self.quitting=YES;[self invalidatePairingCode];[self invalidateExport];[self invalidateNativeBridge];if(self.nativeCall||self.nativeDrainStopping){self.terminationPending=YES;return NSTerminateLater;}[self.web.configuration.userContentController removeScriptMessageHandlerForName:@"networkExport"];[self.web.configuration.userContentController removeScriptMessageHandlerForName:@"networkPreferences"];[self.web.configuration.userContentController removeScriptMessageHandlerForName:@"networkNative"];if(self.ownedHelperState!=QAOwnedHelperAwaitingExit)return NSTerminateNow;[self stopOwnedThen:^{[NSApp replyToApplicationShouldTerminate:YES];}];return NSTerminateLater;
}
@end

int main(int argc,const char **argv){@autoreleasepool{
  NSString *executable=[[NSString stringWithUTF8String:argv[0]]stringByStandardizingPath];if(!executable.isAbsolutePath)executable=[[[NSFileManager defaultManager]currentDirectoryPath]stringByAppendingPathComponent:executable];NSString *contents=[[executable stringByDeletingLastPathComponent]stringByDeletingLastPathComponent];NSString *resources=[contents stringByAppendingPathComponent:@"Resources"];NSData *raw=[NSData dataWithContentsOfFile:[resources stringByAppendingPathComponent:@"qa-build.json"]];NSDictionary *build=raw?[NSJSONSerialization JSONObjectWithData:raw options:0 error:nil]:nil;if(![build[@"version"]isEqual:@"YNX-NETWORK-LOCAL-QA/v1"]){fprintf(stderr,"QA build identity missing\n");return 2;}
  NSString *helper=[contents stringByAppendingPathComponent:@"Helpers/ynx-network-helper"],*proof=[contents stringByAppendingPathComponent:@"Helpers/ynx-consensus-proof-verify"];if(!packagedFiles(helper,proof,build)){fprintf(stderr,"Packaged executable digest mismatch\n");return 2;}
  BOOL headless=NO,native=NO,version=NO,showProfile=NO,clearClassic=NO;NSString *rpc=build[@"defaultRPC"],*governanceRPC=nil,*context=nil,*pin=nil,*anchor=nil,*anchorPin=nil,*anchorSource=nil;
  NSMutableSet *seen=[NSMutableSet set];for(int i=1;i<argc;i++){NSString *arg=[NSString stringWithUTF8String:argv[i]];if([seen containsObject:arg])return qaFailure(@"Duplicate QA option",YES);[seen addObject:arg];if([arg isEqual:@"--headless"])headless=YES;else if([arg isEqual:@"--native-status"])native=YES;else if([arg isEqual:@"--version"])version=YES;else if([arg isEqual:@"--proof-profile"])showProfile=YES;else if([arg isEqual:@"--clear-classic-anchor"])clearClassic=YES;else if([arg isEqual:@"--configure-classic-anchor"]&&i+1<argc)anchor=[NSString stringWithUTF8String:argv[++i]];else if([arg isEqual:@"--anchor-sha256"]&&i+1<argc)anchorPin=[NSString stringWithUTF8String:argv[++i]];else if([arg isEqual:@"--anchor-source"]&&i+1<argc)anchorSource=[NSString stringWithUTF8String:argv[++i]];else if([arg isEqual:@"--rpc"]&&i+1<argc)rpc=[NSString stringWithUTF8String:argv[++i]];else if([arg isEqual:@"--governance-rpc"]&&i+1<argc)governanceRPC=[NSString stringWithUTF8String:argv[++i]];else if([arg isEqual:@"--configure-proof-context"]&&i+1<argc)context=[NSString stringWithUTF8String:argv[++i]];else if([arg isEqual:@"--context-sha256"]&&i+1<argc)pin=[NSString stringWithUTF8String:argv[++i]];else return qaFailure(@"Supported QA options: --headless --native-status --version --rpc URL --governance-rpc URL --proof-profile --configure-proof-context FILE --context-sha256 INDEPENDENT_64HEX --configure-classic-anchor FILE --anchor-sha256 INDEPENDENT_64HEX --anchor-source LABEL --clear-classic-anchor",YES);}
  if(governanceRPC&&!governanceRPC.length)return qaFailure(@"Governance source must not be empty",YES);
  BOOL classicChange=clearClassic||anchor||anchorPin||anchorSource;
  if(governanceRPC&&(native||showProfile||context||pin||classicChange))return qaFailure(@"Governance source applies only when starting the app or helper",YES);
  if(classicChange&&((clearClassic&&(anchor||anchorPin||anchorSource))||(!clearClassic&&(!anchor||!anchorPin||!anchorSource))||headless||native||showProfile||context||pin||[seen containsObject:@"--rpc"]))return qaFailure(@"Conflicting or incomplete classic checkpoint options",YES);
  BOOL cli=headless||native||showProfile||context||pin||classicChange;if((context&&!pin)||(!context&&pin)||(native&&(context||showProfile||headless))||(showProfile&&(context||headless))||(version&&argc!=2))return qaFailure(@"Conflicting or incomplete QA options",YES);
  if(version){fwrite(raw.bytes,1,raw.length,stdout);fputc('\n',stdout);return 0;}
  // An explicit task-specific QA root never changes HOME or Foundation's user
  // directory. Only an already existing, current-owner 0700 directory is valid.
  NSString *base=nil;const char *qaRoot=getenv("YNX_NETWORK_QA_DIRECTORY");
  if(qaRoot){NSString *chosen=[NSString stringWithUTF8String:qaRoot];if(!chosen.isAbsolutePath||[chosen lengthOfBytesUsingEncoding:NSUTF8StringEncoding]>4096)return qaFailure(@"YNX_NETWORK_QA_DIRECTORY must name an existing absolute private QA directory",cli);char *physical=realpath(qaRoot,NULL);if(!physical)return qaFailure(@"The explicit QA directory does not exist",cli);base=[NSString stringWithUTF8String:physical];free(physical);struct stat st;if(lstat(base.fileSystemRepresentation,&st)||!S_ISDIR(st.st_mode)||st.st_uid!=geteuid()||(st.st_mode&0777)!=0700)return qaFailure(@"The explicit QA directory must belong to this user with exact 0700 permissions",cli);}
  else{char *physicalHome=realpath(NSHomeDirectory().fileSystemRepresentation,NULL);if(!physicalHome)return qaFailure(@"QA home directory is unavailable",cli);NSString *home=[NSString stringWithUTF8String:physicalHome];free(physicalHome);base=[home stringByAppendingPathComponent:@".ynx-network-qa"];}
  NSString *identifier=build[@"buildID"];if(![identifier isKindOfClass:NSString.class]||![identifier hasPrefix:@"qa-"]||identifier.length!=19||[identifier rangeOfCharacterFromSet:[[NSCharacterSet characterSetWithCharactersInString:@"qa-0123456789abcdef"]invertedSet]].location!=NSNotFound||!privateDirectory(base))return qaFailure(@"Private QA namespace unavailable",cli);NSString *data=[base stringByAppendingPathComponent:identifier];if([[data stringByAppendingPathComponent:@"ipc/network-helper.sock"]lengthOfBytesUsingEncoding:NSUTF8StringEncoding]>103)return qaFailure(@"The private QA path exceeds the macOS IPC socket limit. No helper or user data was changed.",cli);if(!privateDirectory(data))return qaFailure(@"Private version-specific QA directory unavailable",cli);
  if(native){NSArray *args=@[helper,@"--data-dir",data,@"--native-status"];char **values=calloc(args.count+1,sizeof(char*));for(NSUInteger i=0;i<args.count;i++)values[i]=strdup([args[i]UTF8String]);execv(helper.fileSystemRepresentation,values);perror("QA native status");return 2;}
  NSError *error=nil;int session=QAAcquireSession(data,&error);if(session<0)return qaFailure(error.localizedDescription,cli);
  QAProofProfile *profiles=[[QAProofProfile alloc]initWithDirectory:data build:build];
  QAClassicAnchorProfile *classicProfiles=[[QAClassicAnchorProfile alloc]initWithDirectory:data build:build];
  if(classicChange){
    if(clearClassic){if(![classicProfiles clear:&error])return qaFailure(error.localizedDescription,YES);}
    else {
      NSDictionary *candidate=[classicProfiles candidateForPath:anchor independentSHA256:anchorPin source:anchorSource error:&error];
      if(!candidate||![classicProfiles checkStoredRecord:&error])return qaFailure(error.localizedDescription,YES);
      if(!QACheckClassicCandidate(helper,proof,build,candidate))return qaFailure(@"Classic checkpoint could not be authenticated or has expired. The previous configuration was preserved.",YES);
      if(![classicProfiles save:candidate error:&error])return qaFailure(error.localizedDescription,YES);
    }
    puts(clearClassic?"Classic checkpoint cleared. PQ profile and history preserved.":"Independent classic checkpoint saved. Each proof still requires verification.");
    close(session);return 0;
  }
  if(context){NSDictionary *candidate=[profiles candidateForPath:context independentSHA256:pin error:&error];if(!candidate||![profiles save:candidate error:&error])return qaFailure(error.localizedDescription,YES);puts("Independent public context profile saved. This is configuration only; CORE must verify each proof. No Wallet or node authority granted.");close(session);return 0;}
  NSDictionary *profile=[profiles load:&error];if(error&&cli)return qaFailure(error.localizedDescription,YES);
  NSDictionary *classic=[classicProfiles load:&error];if(error&&cli)return qaFailure(error.localizedDescription,YES);
  if(showProfile){
    NSMutableDictionary *status=[@{@"configured":profile||classic?@YES:@NO,@"authority":@NO}mutableCopy];
    if(profile)status[@"profile"]=profile;
    if(classic)status[@"classicAnchor"]=classic;
    NSData *out=[NSJSONSerialization dataWithJSONObject:status options:NSJSONWritingSortedKeys error:nil];
    if(!out)return qaFailure(@"Proof profile status could not be encoded",YES);
    fwrite(out.bytes,1,out.length,stdout);fputc('\n',stdout);close(session);return 0;
  }
  // Explicit process argument wins; the menu setting applies on next launch.
  if(!governanceRPC)governanceRPC=QAGovernanceRead(NSUserDefaults.standardUserDefaults,NSBundle.mainBundle.bundleIdentifier);
  NSArray<NSString*> *arguments=helperArguments(data,rpc,governanceRPC,proof,build,profile,classic);
  if(headless){char **args=calloc(arguments.count+2,sizeof(char*));args[0]=strdup(helper.fileSystemRepresentation);for(NSUInteger i=0;i<arguments.count;i++)args[i+1]=strdup(arguments[i].UTF8String);execv(helper.fileSystemRepresentation,args);perror("QA helper exec");return 2;}
  NSApplication *app=[NSApplication sharedApplication];[app setActivationPolicy:NSApplicationActivationPolicyRegular];installApplicationMenu(app);QAApp *delegate=[QAApp new];delegate.helper=helper;delegate.proof=proof;delegate.data=data;delegate.rpc=rpc;delegate.governanceRPC=governanceRPC;delegate.build=build;delegate.profiles=profiles;delegate.classicProfiles=classicProfiles;app.delegate=delegate;[app run];close(session);return 0;
}}
