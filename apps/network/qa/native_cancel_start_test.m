// Isolated actual launcher include. No NSApplication/WebKit instance, normal
// helper, Node, Wallet, Source or funds. Fake view/service objects test only the
// caller gates; the invocation's pinned PUBLIC child is a REAL owned NSTask.
#define main QAActualLauncherMain
#import "launcher.m"
#undef main
#import <objc/runtime.h>
#include <stdatomic.h>
#include <signal.h>

static NSUInteger ncChecks=0;
static NSMutableArray<QANativeInvocation*> *ncCalls;
static NSTask *ncObservedTask;
static Method ncWaitMethod;
static IMP ncOriginalWait;
static _Atomic(unsigned) ncWaitCount;
static volatile sig_atomic_t ncTerminated;
static void ncCheck(BOOL value,NSString *name){ncChecks++;if(!value){fprintf(stderr,"FAIL %s\n",name.UTF8String);exit(1);}printf("PASS %s\n",name.UTF8String);}
static void ncWait(id task,SEL selector){if(task==ncObservedTask)atomic_fetch_add_explicit(&ncWaitCount,1,memory_order_relaxed);((void(*)(id,SEL))ncOriginalWait)(task,selector);}
static void ncInstallWait(NSTask *task){
  ncObservedTask=task;atomic_store(&ncWaitCount,0);Class cls=object_getClass(task);Method original=class_getInstanceMethod(cls,@selector(waitUntilExit));ncOriginalWait=method_getImplementation(original);
  class_addMethod(cls,@selector(waitUntilExit),(IMP)ncWait,method_getTypeEncoding(original));ncWaitMethod=class_getInstanceMethod(cls,@selector(waitUntilExit));method_setImplementation(ncWaitMethod,(IMP)ncWait);
}
static void ncRestoreWait(void){if(ncWaitMethod){method_setImplementation(ncWaitMethod,ncOriginalWait);ncWaitMethod=NULL;}ncObservedTask=nil;}
static void ncCleanup(void){
  for(QANativeInvocation *call in ncCalls){NSTask *task=call.task;if(!task)continue;
    if(task.running){[task terminate];double end=QANativeClock()+2;while(task.running&&QANativeClock()<end)usleep(10000);if(task.running)kill(task.processIdentifier,SIGKILL);[task waitUntilExit];}
  }ncRestoreWait();
}
static BOOL ncPump(BOOL(^done)(void),NSTimeInterval seconds){NSDate *end=[NSDate dateWithTimeIntervalSinceNow:seconds];while(!done()&&end.timeIntervalSinceNow>0)[NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.005]];return done();}
static NSDictionary *ncCancel(NSString *identifier){return @{@"version":QANativeVersion,@"type":@"cancel-node-start",@"id":identifier,@"session":@"PUBLIC-session",@"helperGeneration":@"7",@"documentGeneration":@"3"};}
static NSDictionary *ncBody(NSString *identifier,NSString *operation){
  NSDictionary *payload=[operation isEqual:@"node_start"]?@{@"managerId":@"PUBLIC-manager",@"nodeId":@"PUBLIC-node",@"action":@"start",@"artifactSHA256":@"",@"generation":@"1"}:[operation isEqual:@"participation_review"]?@{@"id":@"PUBLIC-entry"}:@{};
  return @{@"version":QANativeVersion,@"type":@"request",@"id":identifier,@"session":@"PUBLIC-session",@"helperGeneration":@"7",@"documentGeneration":@"3",@"operation":operation,@"payload":payload};
}
@interface NCService:NSObject
@property(getter=isRunning) BOOL running;@property NSUInteger terminations;
@end
@implementation NCService
-(void)terminate{self.terminations++;self.running=NO;}
@end
@interface NCWeb:NSObject
@property NSURL *URL;@property NSMutableArray *calls;
@end
@implementation NCWeb
-(instancetype)init{if((self=[super init]))_calls=[NSMutableArray array];return self;}
-(void)callAsyncJavaScript:(NSString*)script arguments:(NSDictionary*)arguments inFrame:(id)frame inContentWorld:(id)world completionHandler:(id)handler{[self.calls addObject:arguments[@"value"]?:@{}];}
@end
@interface NCOrigin:NSObject
@property NSString *protocol;@property NSString *host;@property NSInteger port;
@end
@implementation NCOrigin
@end
@interface NCFrame:NSObject
@property BOOL isMainFrame;@property NCOrigin *securityOrigin;
@end
@implementation NCFrame
@end
@interface NCMessage:NSObject
@property NSString *name;@property NCWeb *webView;@property NCFrame *frameInfo;@property id body;
@end
@implementation NCMessage
@end
static QAApp *ncApp(NSString *helper,NSString *data,NCWeb **view,NCService **service){
  NCWeb *web=[NCWeb new];web.URL=[NSURL URLWithString:@"http://127.0.0.1:15432/index.html"];
  NCService *task=[NCService new];task.running=YES;
  QAApp *app=[QAApp new];app.web=(WKWebView*)web;app.task=(NSTask*)task;app.origin=@"http://127.0.0.1:15432";app.nativeSession=@"PUBLIC-session";app.generation=7;app.documentGeneration=3;app.documentReady=YES;app.helper=helper;app.data=data;app.build=@{@"helperSHA256":digest(helper)};
  *view=web;*service=task;return app;
}
static void ncGrammar(void){
  NSDictionary *valid=ncCancel(@"n_original");
  ncCheck(QANativeNodeStartCancellation(valid,@"PUBLIC-session",7,3,@"n_original",@"node_start"),@"exact six-key same original node_start cancellation accepted");
  for(NSString *key in valid){NSMutableDictionary *bad=[valid mutableCopy];[bad removeObjectForKey:key];ncCheck(!QANativeNodeStartCancellation(bad,@"PUBLIC-session",7,3,@"n_original",@"node_start"),[@"required cancellation key: "stringByAppendingString:key]);}
  for(NSString *key in @[@"operation",@"payload",@"allow",@"path",@"uid",@"RawE5"]){NSMutableDictionary *bad=[valid mutableCopy];bad[key]=@"forbidden";ncCheck(!QANativeNodeStartCancellation(bad,@"PUBLIC-session",7,3,@"n_original",@"node_start"),[@"closed cancellation shape rejects: "stringByAppendingString:key]);}
  for(NSString *key in valid)for(id value in @[NSNull.null,@YES,@7,@[],@{}]){NSMutableDictionary *bad=[valid mutableCopy];bad[key]=value;ncCheck(!QANativeNodeStartCancellation(bad,@"PUBLIC-session",7,3,@"n_original",@"node_start"),[@"non-string cancellation field denied: "stringByAppendingString:key]);}
  for(id invalid in @[NSNull.null,@[],@YES,@"cancel-node-start"])ncCheck(!QANativeNodeStartCancellation(invalid,@"PUBLIC-session",7,3,@"n_original",@"node_start"),@"non-object cancellation denied");
  ncCheck(!QANativeNodeStartCancellation(valid,@"other-session",7,3,@"n_original",@"node_start")&&!QANativeNodeStartCancellation(valid,@"PUBLIC-session",8,3,@"n_original",@"node_start")&&!QANativeNodeStartCancellation(valid,@"PUBLIC-session",7,4,@"n_original",@"node_start"),@"session and both generations must match original");
  ncCheck(!QANativeNodeStartCancellation(valid,@"PUBLIC-session",7,3,@"n_foreign",@"node_start")&&!QANativeNodeStartCancellation(valid,@"PUBLIC-session",7,3,nil,@"node_start"),@"foreign or absent original ID denied");
  for(NSString *operation in @[@"node_stop",@"node_restart",@"participation_review",@"participation_submit",@"resource_stop"])ncCheck(!QANativeNodeStartCancellation(valid,@"PUBLIC-session",7,3,@"n_original",operation),@"no Wallet resource or other-node operation is cancelled");
}
static void ncCallerGates(NSString *helper,NSString *data){
  NCWeb *web;NCService *service;QAApp *app=ncApp(helper,data,&web,&service);
  QANativeInvocation *held=[QANativeInvocation new];held.identifier=@"n_original";held.operation=@"node_start";app.nativeCall=held;
  for(NSString *field in @[@"session",@"helperGeneration",@"documentGeneration",@"id"]){NSMutableDictionary *bad=[ncCancel(held.identifier)mutableCopy];bad[field]=@"foreign";[app receiveNative:bad];ncCheck(app.nativeCall==held&&!held.cancelled&&web.calls.count==0,@"foreign envelope cannot replace or cancel held task");}
  NSURL *originalURL=web.URL;web.URL=[NSURL URLWithString:@"https://foreign.invalid/"];[app receiveNative:ncCancel(held.identifier)];ncCheck(!held.cancelled&&app.nativeCall==held,@"actual nativeCurrent rejects wrong document origin");web.URL=originalURL;
  for(NSString *flag in @[@"documentReady",@"changing",@"quitting"]){BOOL old=[[app valueForKey:flag]boolValue];[app setValue:@(![flag isEqual:@"documentReady"])forKey:flag];[app receiveNative:ncCancel(held.identifier)];ncCheck(!held.cancelled&&app.nativeCall==held,@"retired or changing current document cannot cancel");[app setValue:@(old)forKey:flag];}
  service.running=NO;[app receiveNative:ncCancel(held.identifier)];ncCheck(!held.cancelled,@"absent original helper lifecycle denies cancellation");service.running=YES;
  NCOrigin *origin=[NCOrigin new];origin.protocol=@"http";origin.host=@"127.0.0.1";origin.port=15432;NCFrame *frame=[NCFrame new];frame.securityOrigin=origin;NCMessage *message=[NCMessage new];message.name=@"networkNative";message.webView=web;message.frameInfo=frame;message.body=ncCancel(held.identifier);
  frame.isMainFrame=NO;[app userContentController:(WKUserContentController*)message didReceiveScriptMessage:(WKScriptMessage*)message];ncCheck(!held.cancelled,@"iframe cannot invoke the original cancellation control");frame.isMainFrame=YES;origin.port=15433;[app userContentController:(WKUserContentController*)message didReceiveScriptMessage:(WKScriptMessage*)message];ncCheck(!held.cancelled,@"foreign frame origin cannot invoke cancellation");origin.port=15432;
  message.webView=[NCWeb new];[app userContentController:(WKUserContentController*)message didReceiveScriptMessage:(WKScriptMessage*)message];ncCheck(!held.cancelled,@"foreign WebKit surface denied");message.webView=web;
  [app userContentController:(WKUserContentController*)message didReceiveScriptMessage:(WKScriptMessage*)message];ncCheck(held.cancelled&&[held.cancelReason isEqual:@"NATIVE_REQUEST_CANCELLED"]&&app.nativeCall==held&&web.calls.count==0,@"current caller marks original cancellation without replacement or success reply");
  [held cancel];ncCheck([held.cancelReason isEqual:@"NATIVE_REQUEST_CANCELLED"],@"first explicit cancellation reason survives later document retirement");
  QANativeInvocation *retired=[QANativeInvocation new];[retired cancel];[retired requestNodeStartCancellation];ncCheck([retired.cancelReason isEqual:@"NATIVE_DOCUMENT_CHANGED"],@"first document retirement is not rewritten as node cancellation");
  ncCheck(service.running&&service.terminations==0,@"negative control does not terminate the original helper service");
}
static void ncPrelaunch(NSString *helper,NSString *data){
  QANativeInvocation *call=[QANativeInvocation new];[ncCalls addObject:call];[call requestNodeStartCancellation];
  __block NSUInteger completions=0;__block NSString *code,*outcome;
  [call startHelper:helper data:data build:@{@"helperSHA256":digest(helper)} request:@{@"version":QANativeIPCVersion,@"id":@"n_prelaunch",@"operation":@"node_start",@"payload":@{}} completion:^(NSDictionary *reply,NSString *failure,NSString *observed){completions++;code=failure;outcome=observed;ncCheck(NSThread.isMainThread&&!reply,@"prelaunch cancellation completes once on original main callback");}];
  ncCheck(ncPump(^BOOL{return completions>0;},5),@"prelaunch cancelled operation completes without launch");
  ncCheck(completions==1&&!call.task&&[code isEqual:@"NATIVE_REQUEST_CANCELLED"]&&[outcome isEqual:@"NOT_SENT"],@"prelaunch explicit cancellation is NOT_SENT with no task or replay");
}
static void ncRunning(NSString *helper,NSString *data,BOOL wallet){
  NCWeb *web;NCService *service;QAApp *app=ncApp(helper,data,&web,&service);NSString *identifier=wallet?@"n_wallet":@"n_started",*operation=wallet?@"participation_review":@"node_start";
  [app receiveNative:ncBody(identifier,operation)];QANativeInvocation *original=app.nativeCall;ncCheck(original&&[original.identifier isEqual:identifier]&&[original.operation isEqual:operation],@"actual original invocation keeps its exact ID and operation");[ncCalls addObject:original];
  NSString *entered=[data stringByAppendingPathComponent:[@"entered-"stringByAppendingString:identifier]];
  ncCheck(ncPump(^BOOL{return [NSFileManager.defaultManager fileExistsAtPath:entered]&&original.task.running;},5),@"pinned actual owned child entered before cancellation");
  NSTask *task=original.task;ncInstallWait(task);NSUInteger before=web.calls.count;
  [app receiveNative:ncCancel(identifier)];
  if(wallet){
    ncCheck(!original.cancelled&&!original.cancelReason&&app.nativeCall==original&&original.task==task&&task.running&&web.calls.count==before,@"node-start cancellation leaves actual Wallet invocation untouched");
    [original cancel]; // explicit harness cleanup, not node-start cancellation
  }else{
    [app receiveNative:ncCancel(identifier)];
    ncCheck(original.cancelled&&[original.cancelReason isEqual:@"NATIVE_REQUEST_CANCELLED"]&&app.nativeCall==original&&original.task==task&&task.running&&web.calls.count==before,@"same original task stays busy after idempotent cancellation and sends no stop success");
    [app receiveNative:ncBody(@"n_busy",@"resource_status")];
    ncCheck(app.nativeCall==original&&original.task==task&&[web.calls.lastObject[@"code"]isEqual:@"NATIVE_BUSY"]&&[web.calls.lastObject[@"outcome"]isEqual:@"NOT_SENT"],@"cancellation cannot clear inflight admission before original Wait");
  }
  ncCheck(ncPump(^BOOL{return app.nativeCall==nil;},6),@"only actual original task Wait completion clears inflight admission");
  ncCheck(!task.running&&original.task==task&&atomic_load(&ncWaitCount)==1,@"same real NSTask has exactly one explicit waitUntilExit and no replacement");
  printf("OWNED_NSTASK id=%s pid=%d running=%d explicitWait=%u exit=%d reason=%ld\n",identifier.UTF8String,task.processIdentifier,task.running,atomic_load(&ncWaitCount),task.terminationStatus,(long)task.terminationReason);
  ncRestoreWait();
  NSArray *results=[web.calls filteredArrayUsingPredicate:[NSPredicate predicateWithBlock:^BOOL(NSDictionary *value,NSDictionary *bindings){return [value[@"id"]isEqual:identifier];}]];
  NSDictionary *result=results.lastObject;
  ncCheck(results.count==1&&CFGetTypeID((__bridge CFTypeRef)result[@"ok"])==CFBooleanGetTypeID()&&[result[@"ok"]isEqual:@NO]&&[result[@"code"]isEqual:wallet?@"NATIVE_DOCUMENT_CHANGED":@"NATIVE_REQUEST_CANCELLED"]&&[result[@"outcome"]isEqual:@"UNKNOWN"]&&!result[@"response"],@"one original failed UNKNOWN result preserves cancellation cause without approval or stop result");
  before=web.calls.count;[app receiveNative:ncCancel(identifier)];ncCheck(!app.nativeCall&&web.calls.count==before,@"completed cancellation cannot relaunch or emit another success");
  ncCheck(service.running&&service.terminations==0&&[app.nativeSession isEqual:@"PUBLIC-session"]&&app.documentReady,@"actual client cancellation leaves original service session and Wallet lane unchanged");
}
static void ncSignal(int signal){(void)signal;ncTerminated=1;}
static int ncChild(NSString *data){
  if(getenv("HOME")||getenv("PATH")||strcmp(getenv("LANG")?:"","C"))return 20;
  NSData *raw=[NSFileHandle.fileHandleWithStandardInput readDataToEndOfFile];if(!raw.length||raw.length>16384)return 21;
  NSDictionary *request=[NSJSONSerialization JSONObjectWithData:raw options:0 error:nil];NSString *identifier=request[@"id"];
  if(!QANativeToken(identifier,80)||![@[@"node_start",@"participation_review"]containsObject:request[@"operation"]])return 22;
  signal(SIGTERM,ncSignal);NSString *marker=[data stringByAppendingPathComponent:[@"entered-"stringByAppendingString:identifier]];int fd=open(marker.fileSystemRepresentation,O_CREAT|O_EXCL|O_WRONLY,0600);if(fd<0)return 23;write(fd,"PUBLIC child entered once; no Source or node effect",50);close(fd);
  double end=QANativeClock()+8;while(!ncTerminated&&QANativeClock()<end)usleep(10000);
  if(!ncTerminated)return 24;usleep(200000);return 17;
}
int main(int argc,const char **argv){@autoreleasepool{
  // Retain benign static preference helpers from the complete unmodified
  // launcher include; this cancellation-only target does not exercise them.
  (void)&QAPreferenceLocales;(void)&QAPreferenceValues;
  if(argc==4&&!strcmp(argv[1],"--native-call")&&!strcmp(argv[2],"--data-dir"))return ncChild(@(argv[3]));
  if(argc!=2)return 2;ncCalls=[NSMutableArray array];atexit(ncCleanup);NSString *directory=@(argv[1]),*helper=@(argv[0]);
  ncCheck(NSApp==nil&&privateDirectory(directory),@"isolated private test directory with no NSApplication");
  ncCheck(QANativeExecutable(helper,directory,@{@"helperSHA256":digest(helper)}),@"actual fixed helper pin and private directory verified");
  ncGrammar();ncCallerGates(helper,directory);ncPrelaunch(helper,directory);ncRunning(helper,directory,NO);ncRunning(helper,directory,YES);
  ncCheck(NSApp==nil,@"no NSApplication GUI WebKit process Source or Wallet effects created");
  printf("SUMMARY NATIVE CANCEL START %lu passed; exact6key originaltask soleWait UNKNOWN or NOT_SENT; PUBLIC caller fixtures not OS Source authority; no GUI\n",(unsigned long)ncChecks);return 0;
}}
