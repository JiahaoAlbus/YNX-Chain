#define main QAOriginalLauncherMain
#import "launcher.m"
#undef main
@interface GateProbe:QAApp
@property NSDictionary *last;
@end
@implementation GateProbe
-(void)nativeResult:(NSDictionary*)response code:(NSString*)code outcome:(NSString*)outcome identifier:(NSString*)identifier session:(NSString*)session helper:(NSUInteger)helper document:(NSUInteger)document origin:(NSString*)origin{(void)response;(void)session;(void)helper;(void)document;(void)origin;self.last=@{@"code":code?:@"",@"outcome":outcome?:@"",@"id":identifier?:@""};}
@end
static unsigned checks;
static void ck(BOOL v,const char *m){checks++;if(!v){fprintf(stderr,"FAIL %s\n",m);exit(1);}}
static NSDictionary *body(NSString *op,NSDictionary *payload){return @{@"version":QANativeVersion,@"type":@"request",@"id":@"n_packet",@"session":@"s",@"helperGeneration":@"7",@"documentGeneration":@"3",@"operation":op,@"payload":payload};}
int main(void){@autoreleasepool{
 (void)&QAPreferenceLocales;(void)&QAPreferenceValues;
 ck([QANativeHelperStart(getpid())hasPrefix:@"darwin:"],"native current process incarnation");ck(QANativeHelperStart(0)==nil,"zero pid rejected");
 ck(QANativeBudget(@"node_status")==12,"status observation bounded");ck(QANativeBudget(@"node_stop_original_v2")==70,"original native review budget");ck(QANativeBudget(@"node_stop_recorded_v1")==70,"outer recorded stop budget");
 GateProbe *app=[GateProbe new];app.nativeSession=@"s";app.origin=@"http://127.0.0.1:15432";app.generation=7;app.documentGeneration=3;
 NSDictionary *intent=@{@"managerId":@"test",@"nodeId":@"ordinary-node",@"action":@"stop",@"artifactSHA256":@"",@"generation":@"1"},*get=@{@"operationID":@"n_00000000000000000000000000000001"};
 for(NSDictionary *r in @[body(@"node_stop_recorded_v1",intent),body(@"node_stop_recover_v1",get)]){app.last=nil;[app receiveNative:r];ck([app.last[@"code"]isEqual:@"NATIVE_STOP_RECOVERY_UNAVAILABLE"]&&[app.last[@"outcome"]isEqual:@"NOT_SENT"]&&!app.nativeCall,"closed before launch");}
 ck(!QANativePayload(@"node_stop_recover_v1",@{@"operationID":@"n_x"}),"invalid ID rejected");ck(!QANativePayload(@"node_stop_recover_v1",@{@"operationID":get[@"operationID"],@"path":@"foreign"}),"extra selector rejected");
 NSMutableDictionary *stale=[body(@"node_stop_recover_v1",get)mutableCopy];stale[@"session"]=@"old";app.last=nil;[app receiveNative:stale];ck(!app.last&&!app.nativeCall,"stale session ignored");
 app.nativeCall=[QANativeInvocation new];app.last=nil;[app receiveNative:body(@"node_stop_recorded_v1",intent)];ck([app.last[@"code"]isEqual:@"NATIVE_BUSY"]&&[app.last[@"outcome"]isEqual:@"NOT_SENT"],"held original remains busy");
 printf("%u versioned stop gate checks passed; no helper launched or data touched\n",checks);return 0;
}}
