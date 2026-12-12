#define main QAOriginalLauncherMain
#import "launcher.m"
#undef main
static NSUInteger checks=0;
static void ck(BOOL ok,NSString *message){checks++;if(!ok){fprintf(stderr,"FAIL %s\n",message.UTF8String);exit(1);}}
static BOOL pump(BOOL(^done)(void),NSTimeInterval timeout){NSDate *end=[NSDate dateWithTimeIntervalSinceNow:timeout];while(!done()&&end.timeIntervalSinceNow>0)[NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.005]];return done();}
static int child(NSString *data){
 NSData *wire=[NSFileHandle.fileHandleWithStandardInput readDataToEndOfFile];if(!wire.length||wire.length>16384)return 2;
 NSString *path=[data stringByAppendingPathComponent:@"wire-fixture"];int fd=open(path.fileSystemRepresentation,O_WRONLY|O_CREAT|O_EXCL,0600);if(fd<0)return 3;
 ssize_t n=write(fd,wire.bytes,wire.length);close(fd);if(n!=(ssize_t)wire.length)return 4;
 id req=[NSJSONSerialization JSONObjectWithData:wire options:0 error:nil];if(![req isKindOfClass:NSDictionary.class])return 5;
 NSDictionary *reply=@{@"version":@"YNX-NETWORK-LOCAL-IPC/v1",@"id":req[@"id"],@"code":@"OK",@"peer":@{@"uid":@(geteuid()),@"gid":@(getegid()),@"credentialSource":@"PUBLIC-fixture",@"nativeIPCVerified":@YES,@"browserIdentityVerified":@NO},@"result":@{@"payload":@{@"code":@"UNKNOWN"}}};
 NSData *out=[NSJSONSerialization dataWithJSONObject:reply options:0 error:nil];return write(STDOUT_FILENO,out.bytes,out.length)==(ssize_t)out.length?0:6;
}
int main(int argc,const char **argv){@autoreleasepool{
 (void)&QAPreferenceLocales;(void)&QAPreferenceValues;
 if(argc==4&&!strcmp(argv[1],"--native-call")&&!strcmp(argv[2],"--data-dir"))return child(@(argv[3]));
 if(argc!=2)return 2;NSString *dir=@(argv[1]),*helper=@(argv[0]);ck(privateDirectory(dir),@"own private fixture");
 NSMutableDictionary *payload=[@{@"nodeId":@"ordinary-node",@"action":@"stop",@"artifactSHA256":@"",@"generation":@"1",@"managerId":@"original"} mutableCopy];
 NSMutableDictionary *request=[@{@"version":QANativeIPCVersion,@"id":@"n_original",@"operation":@"node_stop",@"payload":payload} mutableCopy];
 NSData *expected=[NSJSONSerialization dataWithJSONObject:request options:NSJSONWritingSortedKeys error:nil];
 __block BOOL done=NO;__block NSString *failure=nil;__block NSDictionary *reply=nil;QANativeInvocation *call=[QANativeInvocation new];
 [call startHelper:helper data:dir build:@{@"helperSHA256":digest(helper)} request:request completion:^(NSDictionary *r,NSString *e,NSString *o){(void)o;reply=r;failure=e;done=YES;}];
 payload[@"managerId"]=@"mutated-after-call";request[@"id"]=@"n_changed";
 ck(pump(^BOOL{return done;},8),@"actual task completes");ck(failure==nil&&[reply[@"id"] isEqual:@"n_original"],@"response bound to original snapshot");
 NSData *got=[NSData dataWithContentsOfFile:[dir stringByAppendingPathComponent:@"wire-fixture"]];ck([got isEqual:expected],@"same single encoded bytes received by real child");
 done=NO;failure=nil;QANativeInvocation *bad=[QANativeInvocation new];NSDictionary *invalid=@{@"illegal":[NSSet setWithObject:@"x"]};
 [bad startHelper:helper data:dir build:@{@"helperSHA256":digest(helper)} request:invalid completion:^(NSDictionary *r,NSString *e,NSString *o){(void)r;(void)o;failure=e;done=YES;}];
 ck(pump(^BOOL{return done;},8),@"invalid completed");ck([failure isEqual:@"NATIVE_INVALID_REQUEST"]&&bad.task==nil,@"invalid encoding never launches");
 printf("%lu prelaunch immutable wire checks passed; no node stop dispatched\n",(unsigned long)checks);return 0;
}}
