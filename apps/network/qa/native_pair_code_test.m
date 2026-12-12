// Actual launcher consume methods with inert NSObject controls and task. No
// NSApplication, Window, web view, helper process or system clipboard is used.
#define main QAActualLauncherMain
#import "launcher.m"
#undef main
static NSUInteger pairCases=0;
static void pairCheck(BOOL yes,NSString *name){pairCases++;if(!yes){fprintf(stderr,"FAIL %s\n",name.UTF8String);exit(1);}}
@interface PairTestButton:NSObject
@property(getter=isEnabled) BOOL enabled;
@end
@implementation PairTestButton
@end
@interface PairTestTask:NSObject
@property(getter=isRunning) BOOL running;
@end
@implementation PairTestTask
@end
int main(void){@autoreleasepool{
  QAApp *app=[QAApp new];PairTestButton *button=[PairTestButton new];PairTestTask *task=[PairTestTask new];app.pairingButton=(NSButton*)button;app.task=(NSTask*)task;app.pending=[NSMutableString string];
  [app beginPairingCodeGeneration];pairCheck(!app.code&&!button.enabled,@"no startup code cannot be copied");task.running=YES;
  [app consume:@"One-use pairing code: Fixture-ORIGINAL"];pairCheck(!app.code&&!button.enabled,@"partial offer stays buffered");[app consume:@"\n"];pairCheck([app.code isEqual:@"Fixture-ORIGINAL"]&&button.enabled,@"normal owned stdout enables exact original code");
  [app consume:@"{\"paired\":true}\nOne-use pairing code consumed extra\n"];pairCheck([app.code isEqual:@"Fixture-ORIGINAL"]&&button.enabled,@"JSON or prefix cannot consume code");
  [app consume:@"One-use pairing code con"];pairCheck(button.enabled,@"partial marker is not acted on");[app consume:@"sumed\n"];pairCheck(!app.code&&!button.enabled&&[app.chromeStatus isEqual:@"pairConsumed"],@"complete marker clears original code and shows consumed only");pairCheck(app.chromeParameters.count==0,@"consumed render retains no code parameter");
  [app consume:@"One-use pairing code: Fixture-ORIGINAL\n"];pairCheck(!app.code&&!button.enabled,@"old offer cannot reopen consumed generation");[app copyCode:nil];pairCheck(!app.code,@"copy action with absent code has no clipboard operation");
  [app beginPairingCodeGeneration];[app consume:@"One-use pairing code: New-Generation\n"];pairCheck([app.code isEqual:@"New-Generation"]&&button.enabled,@"explicit new helper generation accepts a new original offer");
  [app consume:@"One-use pairing code unavail"];pairCheck(button.enabled,@"partial exhausted marker stays buffered");[app consume:@"able\n"];pairCheck(!app.code&&!button.enabled&&[app.chromeStatus isEqual:@"pairUnavailable"],@"exhaustion clears copy without claiming consumed or connected");[app consume:@"One-use pairing code: New-Generation\n"];pairCheck(!app.code&&!button.enabled,@"exhausted generation cannot restore old offer");
  [app beginPairingCodeGeneration];[app consume:@"One-use pairing code: Stop-Fixture\n"];task.running=NO;[app invalidatePairingCode];pairCheck(!app.code&&!button.enabled&&[app.chromeStatus isEqual:@"pairUnavailable"],@"helper exit clears copy and display code");[app consume:@"One-use pairing code: late\n"];pairCheck(!app.code&&!button.enabled,@"late stdout cannot enable an inactive helper");
  [app beginPairingCodeGeneration];task.running=YES;[app consume:@"One-use pairing code: Quit-Fixture\n"];task.running=NO;pairCheck([app finishTermination]==NSTerminateNow&&!app.code&&!button.enabled,@"normal quit clears code before returning, no task is signaled");
  printf("SUMMARY %lu pairing-controller cases passed; no GUI, helper or clipboard\n",(unsigned long)pairCases);return 0;
}}
