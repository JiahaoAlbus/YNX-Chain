#define main QAOriginalLauncherMain
#import "launcher.m"
#undef main
#import "stop_host.h"
#import "stop_store.h"
#import "stop_record.h"
static unsigned checks;
static void ck(BOOL ok,const char *msg){checks++;if(!ok){fprintf(stderr,"FAIL %s\n",msg);exit(1);}}
static BOOL pump(BOOL(^done)(void)){NSDate *end=[NSDate dateWithTimeIntervalSinceNow:8];while(!done()&&end.timeIntervalSinceNow>0)[NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.005]];return done();}
static int child(NSString *dir){
 QANodeStopStore *store=[[QANodeStopStore alloc]initWithExistingPrivateDirectory:dir];NSData *record=[store readOriginalID:@"n_00000000000000000000000000000001"];NSDictionary *row=QANodeStopReadPending(record,QANodeStopRecordDigest(record));
 NSData *wire=[NSFileHandle.fileHandleWithStandardInput readDataToEndOfFile];if(!row||![wire isEqual:row[@"wire"]])return 3;
 NSString *path=[dir stringByAppendingPathComponent:@"child-saw-durable-original"];int fd=open(path.fileSystemRepresentation,O_WRONLY|O_CREAT|O_EXCL,0600);if(fd<0)return 4;ssize_t n=write(fd,wire.bytes,wire.length);close(fd);if(n!=(ssize_t)wire.length)return 5;
 NSDictionary *req=row[@"request"];NSDictionary *reply=@{@"version":@"YNX-NETWORK-LOCAL-IPC/v1",@"id":req[@"id"],@"code":@"OK",@"peer":@{@"uid":@(geteuid()),@"gid":@(getegid()),@"credentialSource":@"PUBLIC-fixture",@"nativeIPCVerified":@YES,@"browserIdentityVerified":@NO},@"result":@{@"payload":@{@"code":@"UNKNOWN"}}};NSData *out=[NSJSONSerialization dataWithJSONObject:reply options:0 error:nil];return write(STDOUT_FILENO,out.bytes,out.length)==(ssize_t)out.length?0:6;
}
int main(int argc,const char **argv){@autoreleasepool{
 (void)&QAPreferenceLocales;(void)&QAPreferenceValues;
 if(argc==4&&!strcmp(argv[1],"--native-call")&&!strcmp(argv[2],"--data-dir"))return child(@(argv[3]));
 if(argc!=2)return 2;NSString *dir=@(argv[1]),*helper=@(argv[0]);ck(privateDirectory(dir),"private fixture");
 NSString *m=[@"a" stringByPaddingToLength:48 withString:@"a" startingAtIndex:0],*h=[@"b" stringByPaddingToLength:64 withString:@"b" startingAtIndex:0],*run=[@"c" stringByPaddingToLength:48 withString:@"c" startingAtIndex:0];
 NSString *identifier=@"n_00000000000000000000000000000001";NSDictionary *intent=@{@"managerId":m,@"nodeId":@"ordinary-node",@"action":@"stop",@"artifactSHA256":h,@"generation":@"19"};NSString *binding=QANodeStopBindingDigest(identifier,intent,run);NSDictionary *req=@{@"version":QANativeIPCVersion,@"id":identifier,@"operation":@"node_stop_original_v2",@"payload":@{@"intent":intent,@"runId":run,@"bindingSHA256":binding}},*obs=@{@"nodeId":@"ordinary-node",@"stage":@"running",@"runId":run,@"generation":@"19",@"artifactSHA256":h,@"processOwned":@YES};
 QANodeStopStore *store=[[QANodeStopStore alloc]initWithExistingPrivateDirectory:dir];ck(store!=nil,"open private store");__block int sends=0;ck(!QANodeStopHostMayDispatch()&&!QANodeStopHostDispatch(store,req,obs,^(NSData *w){(void)w;sends++;})&&sends==0&&[store readOriginalID:@"n_00000000000000000000000000000001"]==nil,"release gate denies before staging and dispatch");
 NSData *wire=QANodeStopHostStage(store,req,obs);ck(wire!=nil,"stage original in test fixture only");NSDictionary *row=QANodeStopReadPending([store readOriginalID:@"n_00000000000000000000000000000001"],QANodeStopRecordDigest([store readOriginalID:@"n_00000000000000000000000000000001"]));ck([wire isEqual:row[@"wire"]],"record preserves exact wire");
 __block BOOL done=NO;__block NSString *failure=nil;__block NSDictionary *reply=nil;QANativeInvocation *call=[QANativeInvocation new];NSMutableData *mutable=[wire mutableCopy];[call startHelper:helper data:dir build:@{@"helperSHA256":digest(helper)} originalWire:mutable completion:^(NSDictionary *r,NSString *e,NSString *o){(void)o;reply=r;failure=e;done=YES;}];[mutable resetBytesInRange:NSMakeRange(0,mutable.length)];
 ck(pump(^BOOL{return done;}),"real fixture NSTask completed");ck(!failure&&[reply[@"id"] isEqual:req[@"id"]],"reply bound to recorded ID");ck([[NSData dataWithContentsOfFile:[dir stringByAppendingPathComponent:@"child-saw-durable-original"]]isEqual:wire],"child observed existing record before reading exact wire");ck(!QANodeStopHostStage(store,req,obs),"unknown never overwritten or replayed");ck([QANodeStopHostRecover(store,req[@"id"])[@"state"]isEqual:@"UNKNOWN"],"read only recovery remains unknown");
 printf("%u staged original fixture checks passed; production dispatch remains disabled\n",checks);return 0;
}}
