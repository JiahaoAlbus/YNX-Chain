#define main QAOriginalLauncherMain
#import "launcher.m"
#undef main
static unsigned checks;
static void ck(BOOL ok,const char *msg){checks++;if(!ok){fprintf(stderr,"FAIL %s\n",msg);exit(1);}}
static NSString *repeat(NSString *s,NSUInteger n){return [s stringByPaddingToLength:n withString:s startingAtIndex:0];}
static NSDictionary *intent(void){return @{@"managerId":repeat(@"c",48),@"nodeId":@"ordinary-node",@"action":@"stop",@"artifactSHA256":repeat(@"d",64),@"generation":@"19"};}
static NSDictionary *obs(NSString *run){return @{@"nodeId":@"ordinary-node",@"stage":@"running",@"runId":run,@"generation":@"19",@"artifactSHA256":repeat(@"d",64),@"processOwned":@YES};}
static NSDictionary *req(NSString *identifier,NSString *run){NSDictionary *i=intent();return @{@"version":QANativeIPCVersion,@"id":identifier,@"operation":@"node_stop_original_v2",@"payload":@{@"intent":i,@"runId":run,@"bindingSHA256":QANodeStopBindingDigest(identifier,i,run)}};}
static NSString *makeDir(NSString *root,NSString *name){NSString *path=[root stringByAppendingPathComponent:name];ck(!mkdir(path.fileSystemRepresentation,0700),"fixture directory");return path;}
int main(int argc,const char **argv){@autoreleasepool{
 (void)&QAPreferenceLocales;(void)&QAPreferenceValues;if(argc!=2)return 2;NSString *root=@(argv[1]);ck(privateDirectory(root),"private root");
 NSString *id1=[@"n_" stringByAppendingString:repeat(@"1",32)],*id2=[@"n_" stringByAppendingString:repeat(@"2",32)],*r1=repeat(@"a",48),*r2=repeat(@"b",48),*dir=makeDir(root,@"multi");
 QANodeStopStore *store=[[QANodeStopStore alloc]initWithExistingPrivateDirectory:dir];ck(store!=nil,"open multi store");
 NSData *one=QANodeStopHostStage(store,req(id1,r1),obs(r1));ck(one!=nil,"first original durable");
 ck(!QANodeStopHostStage(store,req(id1,r1),obs(r1)),"same ID not replayed");ck(!QANodeStopHostStage(store,req(id2,r1),obs(r1)),"same run different ID fenced");
 NSData *two=QANodeStopHostStage(store,req(id2,r2),obs(r2));ck(two!=nil,"new run retained separately");
 ck([QANodeStopHostRecover(store,id1)[@"state"]isEqual:@"UNKNOWN"]&&[QANodeStopHostRecover(store,id2)[@"state"]isEqual:@"UNKNOWN"],"both original unknowns retained");
 store=nil;store=[[QANodeStopStore alloc]initWithExistingPrivateDirectory:dir];ck([QANodeStopHostRecover(store,id1)[@"state"]isEqual:@"UNKNOWN"]&&[QANodeStopHostRecover(store,id2)[@"state"]isEqual:@"UNKNOWN"],"cold read exact IDs");
 NSString *dir2=makeDir(root,@"legacy");QANodeStopStore *legacy=[[QANodeStopStore alloc]initWithExistingPrivateDirectory:dir2];
 NSDictionary *oldReq=@{@"version":QANativeIPCVersion,@"id":id1,@"operation":@"node_stop",@"payload":intent()};NSData *wire=[NSJSONSerialization dataWithJSONObject:oldReq options:NSJSONWritingSortedKeys error:nil];
 NSDictionary *oldRecord=@{@"version":@"YNX-NETWORK-NODE-STOP-INTENT/v1",@"state":@"PENDING_UNKNOWN",@"request":[wire base64EncodedStringWithOptions:0],@"requestSHA256":sha(wire),@"observation":obs(r1)};NSData *old=[NSJSONSerialization dataWithJSONObject:oldRecord options:NSJSONWritingSortedKeys error:nil];NSString *oldPath=[dir2 stringByAppendingPathComponent:@"node-stop-original.json"];ck([old writeToFile:oldPath options:NSDataWritingWithoutOverwriting error:nil],"legacy fixture created");chmod(oldPath.fileSystemRepresentation,0600);
 ck([QANodeStopHostRecover(legacy,id1)[@"state"]isEqual:@"UNKNOWN"],"legacy original readable");ck(!QANodeStopHostStage(legacy,req(id2,r1),obs(r1)),"legacy same run conflict");ck(QANodeStopHostStage(legacy,req(id2,r2),obs(r2))!=nil,"legacy retained with new run");ck([[NSData dataWithContentsOfFile:oldPath]isEqual:old],"legacy bytes unchanged");NSData *modern=[legacy readOriginalID:id2];ck(modern!=nil, "modern original readable with old history");ck([modern writeToFile:oldPath options:0 error:nil], "duplicate-ID controlled fixture");chmod(oldPath.fileSystemRepresentation,0600);ck([legacy readOriginalID:id2]==nil&&[[NSData dataWithContentsOfFile:oldPath]isEqual:modern],"duplicate legacy ID never shadows or overwrites");
 NSString *dir3=makeDir(root,@"pending");QANodeStopStore *pending=[[QANodeStopStore alloc]initWithExistingPrivateDirectory:dir3];NSString *partial=[dir3 stringByAppendingPathComponent:@".node-stop-original-n_00000000000000000000000000000000.pending"];ck([@"partial" writeToFile:partial atomically:NO encoding:NSUTF8StringEncoding error:nil],"partial fixture created");chmod(partial.fileSystemRepresentation,0600);ck(!QANodeStopHostStage(pending,req(id1,r1),obs(r1)),"partial blocks new stage");ck([[NSString stringWithContentsOfFile:partial encoding:NSUTF8StringEncoding error:nil]isEqual:@"partial"],"partial preserved");
 NSString *dir4=makeDir(root,@"concurrent");QANodeStopStore *s1=[[QANodeStopStore alloc]initWithExistingPrivateDirectory:dir4],*s2=[[QANodeStopStore alloc]initWithExistingPrivateDirectory:dir4];NSMutableArray *wins=[NSMutableArray array];dispatch_apply(2,dispatch_get_global_queue(QOS_CLASS_UTILITY,0),^(size_t i){QANodeStopStore *s=i?s2:s1;NSData *w=QANodeStopHostStage(s,req(i?id2:id1,r1),obs(r1));if(w)@synchronized(wins){[wins addObject:w];}});ck(wins.count==1,"concurrent same run admits exactly one stage");
 ck(!QANodeStopHostMayDispatch(),"production gate remains closed");printf("%u multi-original fixture checks passed; no node operation\n",checks);return 0;
}}
