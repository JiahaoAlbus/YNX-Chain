#define main QAOriginalLauncherMain
#import "launcher.m"
#undef main
static unsigned checks;
static void ck(BOOL ok,const char *msg){checks++;if(!ok){fprintf(stderr,"FAIL %s\n",msg);exit(1);}}
static BOOL pump(BOOL(^done)(void)){NSDate *end=[NSDate dateWithTimeIntervalSinceNow:8];while(!done()&&end.timeIntervalSinceNow>0)[NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.005]];return done();}
static NSString *hash(void){return [@"b" stringByPaddingToLength:64 withString:@"b" startingAtIndex:0];}
static NSDictionary *intent(void){return @{@"nodeId":@"ordinary-node",@"generation":@"19",@"artifactSHA256":hash()};}
static NSMutableDictionary *node(void){return [@{@"nodeId":@"ordinary-node",@"stage":@"running",@"runId":[@"c" stringByPaddingToLength:48 withString:@"c" startingAtIndex:0],@"generation":@"19",@"artifactSHA256":hash(),@"processOwned":@YES} mutableCopy];}
static NSDictionary *wrap(id n){return @{@"result":@{@"payload":@{@"code":@"OK",@"node":n}}};}
static int child(void){NSData *raw=[NSFileHandle.fileHandleWithStandardInput readDataToEndOfFile];id req=[NSJSONSerialization JSONObjectWithData:raw options:0 error:nil];if(![req[@"operation"]isEqual:@"node_status"])return 2;NSDictionary *out=@{@"version":QANativeIPCVersion,@"id":req[@"id"],@"code":@"OK",@"peer":@{@"uid":@(geteuid()),@"gid":@(getegid()),@"credentialSource":@"PUBLIC-fixture",@"nativeIPCVerified":@YES,@"browserIdentityVerified":@NO},@"result":wrap(node())[@"result"]};NSData *bytes=[NSJSONSerialization dataWithJSONObject:out options:0 error:nil];return write(STDOUT_FILENO,bytes.bytes,bytes.length)==(ssize_t)bytes.length?0:3;}
int main(int argc,const char **argv){@autoreleasepool{
 (void)&QAPreferenceLocales;(void)&QAPreferenceValues;if(argc==4&&!strcmp(argv[1],"--native-call"))return child();if(argc!=2)return 2;NSString *dir=@(argv[1]),*helper=@(argv[0]);ck(privateDirectory(dir),"private fixture");
 NSDictionary *r=@{@"version":QANativeIPCVersion,@"id":@"n_status_fixture",@"operation":@"node_status",@"payload":@{}};__block BOOL done=NO;__block NSDictionary *response=nil;__block NSString *error=nil;QANativeInvocation *call=[QANativeInvocation new];[call startHelper:helper data:dir build:@{@"helperSHA256":digest(helper)} request:r completion:^(NSDictionary *reply,NSString *code,NSString *outcome){(void)outcome;response=reply;error=code;done=YES;}];ck(pump(^BOOL{return done;}),"actual subprocess completes");ck(!error&&response!=nil,@"actual correlated status response".UTF8String);NSDictionary *observed=QANativeStopObservation(response,intent());ck([observed[@"runId"]isEqual:node()[@"runId"]]&&observed.count==6,"running original observation extracted");
 for(NSString *key in @[@"runId",@"generation",@"nodeId",@"artifactSHA256",@"stage",@"processOwned"]){NSMutableDictionary *n=node();n[key]=[key isEqual:@"processOwned"]?@NO:@"foreign";ck(QANativeStopObservation(wrap(n),intent())==nil,"mismatch denied");}
 NSMutableDictionary *n=node();n[@"processOwned"]=@1;ck(QANativeStopObservation(wrap(n),intent())==nil,"numeric owned rejected");ck(QANativeStopObservation(@{@"result":@{@"payload":@{@"code":@"UNAVAILABLE",@"node":node()}}},intent())==nil,"unavailable rejected");
 printf("%u direct native observation fixture checks passed; UID is not process identity\n",checks);return 0;
}}
