#define main QAOriginalLauncherMain
#import "launcher.m"
#undef main
static unsigned checks;
static void ck(BOOL ok,const char *msg){checks++;if(!ok){fprintf(stderr,"FAIL %s\n",msg);exit(1);}}
int main(int argc,const char **argv){@autoreleasepool{
 (void)&QAPreferenceLocales;(void)&QAPreferenceValues;
 if(argc==2&&!strcmp(argv[1],"--held-child")){char b;while(read(STDIN_FILENO,&b,1)>0){}return 0;}
 if(argc!=2)return 2;NSString *dir=@(argv[1]),*helper=@(argv[0]);ck(privateDirectory(dir),"private fixture");
 NSTask *child=[NSTask new];child.executableURL=[NSURL fileURLWithPath:helper];child.arguments=@[@"--held-child"];NSPipe *pipe=[NSPipe pipe];child.standardInput=pipe;child.standardOutput=[NSFileHandle fileHandleWithNullDevice];child.standardError=[NSFileHandle fileHandleWithNullDevice];NSError *error=nil;ck([child launchAndReturnError:&error],"held task launched");
 QAApp *app=[QAApp new];app.task=child;app.ownedHelperState=QAOwnedHelperAwaitingExit;app.documentReady=YES;app.nativeSession=@"fixture-session";app.origin=@"http://127.0.0.1:15432";app.generation=7;app.documentGeneration=3;app.helper=helper;app.data=dir;app.build=@{@"helperSHA256":digest(helper)};
 NSDictionary *provider=QANativeStopProvider(app);ck(provider!=nil&&QANativeStopProviderCurrent(app,provider),"capture original task");
 app.generation++;ck(!QANativeStopProviderCurrent(app,provider),"helper generation changed");app.generation--;
 app.documentGeneration++;ck(!QANativeStopProviderCurrent(app,provider),"document generation changed");app.documentGeneration--;
 app.nativeSession=@"different";ck(!QANativeStopProviderCurrent(app,provider),"session changed");app.nativeSession=@"fixture-session";
 app.task=[NSTask new];ck(!QANativeStopProviderCurrent(app,provider),"held handle replaced");app.task=child;
 app.build=@{@"helperSHA256":[@"0" stringByPaddingToLength:64 withString:@"0" startingAtIndex:0]};ck(!QANativeStopProviderCurrent(app,provider),"helper pin changed");app.build=@{@"helperSHA256":digest(helper)};
 NSString *m=[@"c" stringByPaddingToLength:48 withString:@"c" startingAtIndex:0],*h=[@"d" stringByPaddingToLength:64 withString:@"d" startingAtIndex:0],*run=[@"b" stringByPaddingToLength:48 withString:@"b" startingAtIndex:0],*oid=[@"n_" stringByAppendingString:[@"a" stringByPaddingToLength:32 withString:@"a" startingAtIndex:0]];
 NSDictionary *intent=@{@"managerId":m,@"nodeId":@"ordinary-node",@"action":@"stop",@"artifactSHA256":h,@"generation":@"19"};NSString *binding=QANodeStopBindingDigest(oid,intent,run);
 NSDictionary *req=@{@"version":QANativeIPCVersion,@"id":oid,@"operation":@"node_stop_original_v2",@"payload":@{@"intent":intent,@"runId":run,@"bindingSHA256":binding}},*obs=@{@"nodeId":@"ordinary-node",@"stage":@"running",@"runId":run,@"generation":@"19",@"artifactSHA256":h,@"processOwned":@YES};
 NSData *staged=QANodeStopHostStage(provider[@"store"],req,obs);ck(staged!=nil,"fixture original staged before simulated retirement");
 app.documentGeneration++;ck(!QANativeStopProviderCurrent(app,provider)&&[QANativeStopStoredOutcome(NO,NO,@"NOT_SENT")isEqual:@"UNKNOWN"]&&[QANodeStopHostRecover(provider[@"store"],oid)[@"state"]isEqual:@"UNKNOWN"],"retired after durable stage remains original unknown");app.documentGeneration--;
 ck([QANativeStopStoredOutcome(NO,YES,@"NOT_SENT")isEqual:@"UNKNOWN"]&&[QANativeStopStoredOutcome(YES,NO,@"ACK")isEqual:@"UNKNOWN"],"stored operation never downgraded after lost reply");
 [pipe.fileHandleForWriting closeFile];[child waitUntilExit];ck(!QANativeStopProviderCurrent(app,provider),"held task exit rejected");
 ck(!QANodeStopHostMayDispatch(),"release gate remains closed");
 printf("%u owned provider lifecycle checks passed; no node operation\n",checks);return 0;
}}
