#define main QAActualLauncherMain
#import "launcher.m"
#undef main
@interface GovernanceFailDefaults:NSObject
@property NSDictionary *value;@property NSUInteger syncCalls;@property BOOL failAlways;
@end
@implementation GovernanceFailDefaults
-(NSDictionary*)persistentDomainForName:(NSString*)domain{(void)domain;return self.value;}
-(void)setPersistentDomain:(NSDictionary*)value forName:(NSString*)domain{(void)domain;self.value=value;}
-(BOOL)synchronize{self.syncCalls++;return !self.failAlways&&self.syncCalls!=1;}
@end
int main(int argc,const char **argv) { @autoreleasepool {
 if(argc==3 && !strcmp(argv[1],"--child")){ NSString *domain=[NSString stringWithUTF8String:argv[2]]; NSString *stored=QAGovernanceRead(NSUserDefaults.standardUserDefaults,domain); NSArray *args=helperArguments(@"/tmp/controlled",@"https://rpc.example",stored,@"/tmp/proof",@{},nil,nil); NSUInteger i=[args indexOfObject:@"--governance-rpc"]; return i==NSNotFound||i+1>=args.count||![args[i+1]isEqual:@"https://governance.example/fixed"]?4:0;}
 (void)QAPreferenceLocales(); (void)QAPreferenceValues(@{});
 NSDictionary *build=@{};
 NSArray *defaults=helperArguments(@"/tmp/controlled",@"https://rpc.example",nil,@"/tmp/proof",build,nil,nil);
 if([defaults containsObject:@"--governance-rpc"]) return 1;
 NSArray *configured=helperArguments(@"/tmp/controlled",@"https://rpc.example",@"https://governance.example/fixed",@"/tmp/proof",build,nil,nil);
 NSUInteger index=[configured indexOfObject:@"--governance-rpc"];
 if(index==NSNotFound || index+1>=configured.count || ![configured[index+1] isEqual:@"https://governance.example/fixed"]) return 2;
 if(![configured containsObject:@"https://rpc.example"]) return 3;
 GovernanceFailDefaults *failure=[GovernanceFailDefaults new];failure.value=@{@"source":@"https://old.example",@"preserved":@"original"};
 if(QAGovernanceStore((NSUserDefaults*)failure,@"dev.ynx.network.qa.failure",@"https://new.example")!=QAGovernanceSaveFailed||![failure.value[@"source"]isEqual:@"https://old.example"]||![failure.value[@"preserved"]isEqual:@"original"])return 10;
 failure.value=@{@"source":@"not a URL"};if(![QAGovernanceRead((NSUserDefaults*)failure,@"dev.ynx.network.qa.failure")isEqual:@"invalid-governance-source"])return 12;
 failure.failAlways=NO;failure.syncCalls=1;if(QAGovernanceStore((NSUserDefaults*)failure,@"dev.ynx.network.qa.failure",nil)!=QAGovernanceSaveOK||QAGovernanceRead((NSUserDefaults*)failure,@"dev.ynx.network.qa.failure")!=nil)return 13;
 failure.failAlways=YES;failure.syncCalls=0;if(QAGovernanceStore((NSUserDefaults*)failure,@"dev.ynx.network.qa.failure",@"https://new.example")!=QAGovernanceSaveUnknown)return 11;
 NSString *domain=[@"dev.ynx.network.qa." stringByAppendingString:NSUUID.UUID.UUIDString];NSUserDefaults *prefs=NSUserDefaults.standardUserDefaults;
 if(!QAGovernanceStore(prefs,domain,@"https://governance.example/fixed"))return 5;
 if(QAGovernanceStore(prefs,domain,@"https://user:pass@example.test")||![QAGovernanceRead(prefs,domain)isEqual:@"https://governance.example/fixed"])return 6;
 for(NSString *bad in @[@"http://bad.example",@"https://x/a/../b",@"https://x/?a=1",@"https://x/%2f"])if(QAGovernanceURL(bad))return 7;
 NSTask *child=[NSTask new];child.executableURL=[NSURL fileURLWithPath:[NSString stringWithUTF8String:argv[0]]];child.arguments=@[@"--child",domain];NSError *error=nil;
 if(![child launchAndReturnError:&error])return 8;[child waitUntilExit];int result=child.terminationStatus;
 [prefs removePersistentDomainForName:QAGovernanceDomain(domain)];[prefs synchronize];if(result)return 9;
 puts("governance source: default and explicit forwarding passed"); return 0;
} }
