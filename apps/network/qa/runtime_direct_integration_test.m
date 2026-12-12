// Controlled native IPC integration. The helper is a real local process; the
// public files and fake peer are fixtures, never a publisher or real node.
#define main QAActualLauncherMain
#import "launcher.m"
#undef main
static void ck(BOOL ok,const char *what){if(!ok){fprintf(stderr,"FAIL %s\n",what);exit(1);}printf("PASS %s\n",what);}
int main(int argc,const char **argv){@autoreleasepool{
 if(argc!=6)return 2;(void)QAPreferenceLocales();(void)QAPreferenceValues(@{});
 NSString *helper=@(argv[1]),*data=@(argv[2]),*fake=@(argv[3]),*fixture=@(argv[4]);pid_t pid=atoi(argv[5]);
 NSData *raw=[NSData dataWithContentsOfFile:fixture];NSDictionary *f=[NSJSONSerialization JSONObjectWithData:raw options:0 error:nil];
 NSString *start=QANativeHelperStart(pid),*pin=digest(helper);ck(start.length&&pin.length==64,"held actual helper process identity");
 ck(QARuntimeSameCode(pid,helper,pin),"kernel code identity matches actual helper file");
 NSString *swap=[data stringByAppendingPathComponent:@"aba-client"],*old=[swap stringByAppendingString:@".executed"];
 ck([[NSFileManager defaultManager]copyItemAtPath:@"/bin/sleep" toPath:swap error:nil],"copied isolated alternate executable");
 NSTask *alternate=[NSTask new];alternate.executableURL=[NSURL fileURLWithPath:swap];alternate.arguments=@[@"30"];ck([alternate launchAndReturnError:nil],"launched isolated alternate image");
 ck([[NSFileManager defaultManager]moveItemAtPath:swap toPath:old error:nil]&&[[NSFileManager defaultManager]copyItemAtPath:helper toPath:swap error:nil],"restored expected file at original path");
 BOOL rejects=!QARuntimeSameCode(alternate.processIdentifier,swap,pin);if(alternate.running)[alternate terminate];[alternate waitUntilExit];ck(rejects,"exec replacement and path restore rejected by kernel code identity");
 NSDictionary *provider=@{@"data":data,@"helper":helper,@"start":start,@"pin":pin,@"pid":@(pid)};
 NSString *manifest=f[@"manifest"],*runtime=f[@"runtime"],*network=f[@"network"];
 NSDictionary *payload=@{@"manifest":manifest,@"manifestSHA256":f[@"manifestSHA256"],@"executable":runtime,@"network":network,@"networkSHA256":f[@"networkSHA256"],@"manifestIdentity":QARuntimeSelectedIdentity(manifest),@"executableIdentity":QARuntimeSelectedIdentity(runtime),@"networkIdentity":QARuntimeSelectedIdentity(network)};
 NSDictionary *request=@{@"version":QANativeIPCVersion,@"id":@"n_real_direct_test",@"operation":@"node_public_runtime_check",@"payload":payload};
 NSDictionary *reply=QARuntimeDirectCall(request,provider,[QANativeInvocation new]);NSDictionary *result=reply[@"result"][@"payload"];
 ck([result[@"code"]isEqual:@"PUBLIC_BYTES_CHECKED_NO_AUTHORITY"]&&[result[@"node"][@"selection"]isEqual:payload]&&[result[@"node"][@"summary"][@"releaseVersion"]isEqual:@"PUBLIC-fixture.1"]&&[result[@"node"][@"summary"][@"networkId32"]isEqual:[@"4" stringByPaddingToLength:64 withString:@"4" startingAtIndex:0]]&&QARuntimeSummaryText(result[@"node"],payload,@"en")!=nil&&[result[@"productionGrant"]isEqual:@NO]&&[reply[@"peer"][@"pid"]isEqual:@(getpid())],"real helper bound socket returned exact public check");
 NSMutableDictionary *bad=[payload mutableCopy];bad[@"networkSHA256"]=[@"0" stringByPaddingToLength:64 withString:@"0" startingAtIndex:0];NSMutableDictionary *badReq=[request mutableCopy];badReq[@"payload"]=bad;
 reply=QARuntimeDirectCall(badReq,provider,[QANativeInvocation new]);ck([reply[@"result"][@"payload"][@"code"]isEqual:@"PUBLIC_CHECK_REJECTED"],"actual helper rejects independent bad pin");
 NSString *stopID=@"n_0123456789abcdef0123456789abcdef";
 NSDictionary *query=@{@"version":QANativeIPCVersion,@"id":@"n_original_query",@"operation":@"node_stop_original_get_v2",@"payload":@{@"operationID":stopID}};
 NSData *stopWire=QANativeDirectEncode(query);NSString *outcome=nil;
 NSDictionary *stopReply=QARuntimeDirectWire(stopWire,provider,[QANativeInvocation new],&outcome);
 if(![stopReply[@"result"][@"payload"][@"code"]isEqual:@"UNSUPPORTED"])fprintf(stderr,"stop reply=%s outcome=%s gate=%d\n",stopReply.description.UTF8String?:"(nil)",outcome.UTF8String?:"(nil)",QANodeStopHostMayDispatch());
 ck([stopReply[@"result"][@"payload"][@"code"]isEqual:@"UNSUPPORTED"]&&[outcome isEqual:@"UNKNOWN"]&&!QANodeStopHostMayDispatch(),"actual original stop recovery remains closed with original direct request");
 NSDictionary *boundQuery=@{@"version":QANativeIPCVersion,@"id":@"n_bound_query",@"operation":@"node_stop_original_bound_get_v3",@"payload":@{@"operationID":stopID,@"bindingSHA256":[@"a" stringByPaddingToLength:64 withString:@"a" startingAtIndex:0]}};
 outcome=nil;NSDictionary *boundReply=QARuntimeDirectWire(QANativeDirectEncode(boundQuery),provider,[QANativeInvocation new],&outcome);
 ck([boundReply[@"result"][@"payload"][@"code"]isEqual:@"UNSUPPORTED"]&&[outcome isEqual:@"UNKNOWN"]&&!QANodeStopHostMayDispatch(),"bound original query stays unsupported while gate is closed");
 QANativeInvocation *notSent=[QANativeInvocation new];[notSent cancel];outcome=nil;
 ck(!QARuntimeDirectWire(stopWire,provider,notSent,&outcome)&&[outcome isEqual:@"NOT_SENT"],"pre-send cancellation remains NOT_SENT");
 QANativeInvocation *cancel=[QANativeInvocation new];[cancel cancel];ck(!QARuntimeDirectCall(request,provider,cancel),"cancelled call produces no result");
 NSMutableDictionary *impostor=[provider mutableCopy];impostor[@"data"]=fake;ck(!QARuntimeDirectCall(request,impostor,[QANativeInvocation new]),"wrong socket peer PID rejected before request");
 puts("PASS direct OS peer and same held helper; no publisher, node, or installation authority");return 0;
}}
