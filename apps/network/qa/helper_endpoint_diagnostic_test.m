#define main QAOriginalLauncherMain
#import "launcher.m"
#undef main
static int checks=0;
static void ck(BOOL yes,NSString *msg){checks++;if(!yes){fprintf(stderr,"FAIL %s\n",msg.UTF8String);exit(1);}}
@interface DiagnosticApp:QAApp
@property NSString *seen;
@end
@implementation DiagnosticApp
-(void)invalidateExport{}
-(void)invalidateNativeBridge{}
-(void)invalidatePairingCode{}
-(void)setChromeStatus:(NSString*)key parameters:(NSDictionary*)p{self.seen=key;}
@end
static void writeAll(const char *p,size_t n){while(n){ssize_t w=write(2,p,n);if(w<=0)_exit(3);p+=w;n-=(size_t)w;}}
int main(int argc,const char **argv){@autoreleasepool{
 if(argc==3){
  const char *line="2026/11/21 15:20:00 native Network service: native IPC endpoint changed; unknown paths preserved\n";
  if(!strcmp(argv[2],"short")){writeAll(line,strlen(line));_exit(1);}
  if(!strcmp(argv[2],"split")){writeAll(line,20);usleep(20000);writeAll(line+20,strlen(line)-20);_exit(1);}
  if(!strcmp(argv[2],"eof")){writeAll(line,strlen(line));close(2);usleep(100000);_exit(1);}
  if(!strcmp(argv[2],"success")){writeAll(line,strlen(line));_exit(0);}
  if(!strcmp(argv[2],"partial")){writeAll(line,strlen(line)-1);_exit(1);}
  if(!strcmp(argv[2],"generic")){writeAll("unrelated\n",10);_exit(1);}
  if(!strcmp(argv[2],"flood")){char b[4096];memset(b,'X',sizeof(b));for(int i=0;i<256;i++)writeAll(b,sizeof(b));writeAll(line,strlen(line));_exit(1);}
  if(!strcmp(argv[2],"delayed")){usleep(150000);writeAll(line,strlen(line));_exit(1);}
  _exit(2);
 }
 NSString *exe=[NSString stringWithUTF8String:argv[0]];
 for(NSString *mode in @[@"short",@"short",@"short",@"split",@"eof",@"success",@"partial",@"generic",@"flood",@"delayed"]){
  DiagnosticApp *app=[DiagnosticApp new];app.generation=7;app.seen=@"initial";
  NSTask *task=[NSTask new];task.executableURL=[NSURL fileURLWithPath:exe];task.arguments=@[@"--child",mode];task.standardOutput=[NSFileHandle fileHandleWithNullDevice];
  NSPipe *errors=[NSPipe pipe];NSMutableData *bytes=[NSMutableData data];NSMutableArray *flags=[NSMutableArray arrayWithObjects:@NO,@NO,nil];task.standardError=errors;
  [app watchOwnedHelper:task generation:7 errors:errors bytes:bytes overflow:flags];QAHelperErrorCapture(errors,bytes,flags);
  NSError *err=nil;ck([task launchAndReturnError:&err],@"real task launch");if([mode isEqual:@"delayed"])app.generation=8;
  NSDate *deadline=[NSDate dateWithTimeIntervalSinceNow:8];while(app.ownedHelperState==QAOwnedHelperAwaitingExit&&[deadline timeIntervalSinceNow]>0)[[NSRunLoop currentRunLoop]runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
  ck(app.ownedHelperState==([mode isEqual:@"success"]?QAOwnedHelperExitedClean:QAOwnedHelperExitedUnclean),@"actual child exited before deadline");
  NSString *expected=[@[@"short",@"split",@"eof"] containsObject:mode]?@"endpointIdentityChanged":[mode isEqual:@"delayed"]?@"initial":@"stopped";
  ck([app.seen isEqual:expected],@"correct generation-bound non-sensitive status");
  ck(bytes.length<=16384,@"stderr bounded");ck([flags[1] boolValue],@"pipe closed");
  if([mode isEqual:@"flood"])ck([flags[0] boolValue],@"overflow generic and child not blocked");
 }
 printf("SUMMARY %d real NSTask checks passed\n",checks);return 0;
}}
