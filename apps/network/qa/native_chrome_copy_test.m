// Foundation-only locale and preference contracts. No AppKit, NSApplication,
// Window, web view, helper, consent producer or real user defaults are created.
#import "native_chrome_copy.h"
static NSUInteger cases=0;
static void check(BOOL ok,NSString *name){cases++;if(!ok){fprintf(stderr,"FAIL %s\n",name.UTF8String);exit(1);}}
@interface ChromeTestDefaults:NSObject
@property NSMutableDictionary *values;@property NSUInteger writes;@property NSString *readDomain;
@end
@implementation ChromeTestDefaults
-(instancetype)init{if((self=[super init]))_values=[NSMutableDictionary dictionary];return self;}
-(NSDictionary*)persistentDomainForName:(NSString*)domain{self.readDomain=domain;return self.values;}
-(void)setObject:(id)value forKey:(NSString*)key{self.writes++;self.values[key]=value;}
@end
static NSDictionary *packet(id locale,id theme){return @{@"version":@"YNX-NETWORK-UI-PREFERENCES/v1",@"locale":locale,@"theme":theme};}
int main(int argc,char **argv){@autoreleasepool{
  check(argc==2,@"owned snapshot output path supplied");NSArray *locales=@[@"en",@"zh-Hans",@"zh-Hant",@"ja",@"ko",@"es",@"fr",@"de",@"pt",@"ru",@"ar",@"id"];
  check([QANCChromeLocales()isEqual:locales],@"exact twelve locales");
  NSArray *expectedKeys=@[
    @"applyRestart",@"binaryChanged",@"endpointIdentityChanged",@"cancel",@"closeWindow",@"configureProof",
    @"configuredTip",@"confirmationUpdate",@"contextMessage",@"contextTitle",@"copyPair",
    @"errorMessage",@"errorTitle",@"exportMessage",@"exportNewFileRequired",@"exportPrompt",
    @"exportTitle",@"fileMenu",@"hideDetails",@"launchFailure",@"ok",@"pairConsumed",
    @"pairUnavailable",@"paired",@"pinMessage",@"pinPlaceholder",@"pinTitle",@"profileFailure",
    @"proofConfigured",@"proofUnavailable",@"proofUnconfigured",@"quit",@"saveFailure",
    @"selectPrompt",@"showDetails",@"starting",@"startupUnexpected",@"stopped",@"stopping",
    @"unconfiguredTip",@"windowTitle",
    @"classicBusy",@"classicCheckpoint",@"classicPinMessage",@"classicRejected",@"classicRemove",
    @"classicRemoveMessage",@"classicSource",@"classicStopFailed",
    @"runtimeArtifactHash",@"runtimeBinary",@"runtimeChainID",@"runtimeCheck",@"runtimeChecked",@"runtimeManifest",@"runtimeManifestPin",@"runtimeNetwork",@"runtimeNetworkID",@"runtimeNetworkPin",@"runtimeNotSaved",@"runtimePins",@"runtimeRejected",@"runtimeVersion",
    @"stopRecordsCompleted",@"stopRecordsEmpty",@"stopRecordsHelp",@"stopRecordsQualifiedHelp",@"stopRecordsQuery",@"stopRecordsQueryUnavailable",@"stopRecordsTitle",@"stopRecordsUnavailable",@"stopRecordsUnknown",
    @"governanceSource",@"governanceSourceHelp",@"governanceSourceSave",@"governanceSourceUnavailable",@"governanceSourceSaved",@"governanceSourceUnknown",@"governanceSourceCLI",@"governanceSourceCorrupt",
  ];
  check([QANCChromeKeys()isEqual:[expectedKeys sortedArrayUsingSelector:@selector(compare:)]],
        @"complete native chrome catalog including classic checkpoint");
  NSString *exact=@"2026/11/21 15:20:00 native Network service: native IPC endpoint changed; unknown paths preserved\n";
  check(QANCIsEndpointIdentityFailure([exact dataUsingEncoding:NSUTF8StringEncoding],NO),@"exact original error detected");
  check(!QANCIsEndpointIdentityFailure([@"native Network service: native IPC endpoint changed; unknown paths preserved" dataUsingEncoding:NSUTF8StringEncoding],NO),@"partial line is not accepted");
  check(!QANCIsEndpointIdentityFailure([exact dataUsingEncoding:NSUTF8StringEncoding],YES),@"overflow never classified");
  check(!QANCIsEndpointIdentityFailure([@"2026/11/21 15:20:00 other error\n" dataUsingEncoding:NSUTF8StringEncoding],NO),@"unrelated failure stays generic");
  NSString *code=@"FixtureA0%{path}@{code}",*path=@"/public-fixture/原材料/{code}%@.json",*domain=@"dev.ynx.network.qa.native-chrome-fixture";NSMutableArray *snapshots=[NSMutableArray array];
  for(NSString *locale in locales){
    check(QANCChromeLocale(locale),@"approved locale accepted");
    for(NSString *key in QANCChromeKeys()){
      NSDictionary *p=[key isEqual:@"paired"]?@{@"code":code}:[key isEqual:@"stopped"]?@{@"status":@"17"}:[key isEqual:@"proofConfigured"]?@{@"path":path}:@{};
      NSString *text=QANCChromeText(key,locale,p);check(text.length>0,[NSString stringWithFormat:@"explicit translation %@/%@",locale,key]);
      if([key isEqual:@"paired"])check([text containsString:code],@"pairing code is literal, not recursively interpolated");
      if([key isEqual:@"proofConfigured"])check([text containsString:path],@"path preserved verbatim");
      if(![@[@"zh-Hans",@"zh-Hant",@"ja"]containsObject:locale]&&![key isEqual:@"proofConfigured"]&&![key isEqual:@"paired"]){NSRegularExpression *han=[NSRegularExpression regularExpressionWithPattern:@"[\u3400-\u9fff]" options:0 error:nil];check([han numberOfMatchesInString:text options:0 range:NSMakeRange(0,text.length)]==0,@"non-CJK catalog is translated");}
      check(!QANCChromeText(key,locale,@{@"unexpected":@"never accepted"}),@"unknown display parameter refused");
    }
    NSDictionary *model=QANCChromeModel(locale,@"paired",@{@"code":code},@"configured",path);check(model!=nil,@"paired configured model");check([model[@"status"]containsString:code],@"model keeps raw code");check([model[@"proof"]containsString:path],@"model keeps raw path");check([model[@"windowTitle"]containsString:@"YNX Network QA"],@"QA identity preserved");check(model[@"rtl"]==([locale isEqual:@"ar"]?@YES:@NO),@"Arabic direction is a real boolean");[snapshots addObject:model];
    for(NSString *theme in @[@"light",@"dark",@"system"]){ChromeTestDefaults *defaults=[ChromeTestDefaults new];defaults.values[@"ynxNetworkTicket"]=@"unrelated-fixture";check(QANCPreferenceStore(defaults,domain,packet(locale,theme)),@"typed preferences stored");check(defaults.writes==2,@"only two benign keys written");check([defaults.values[@"ynxNetworkTicket"]isEqual:@"unrelated-fixture"],@"ticket untouched");ChromeTestDefaults *reopened=[ChromeTestDefaults new];reopened.values=[defaults.values mutableCopy];NSDictionary *read=QANCPreferenceRead(reopened,domain);check([read isEqual:@{@"locale":locale,@"theme":theme}],@"fresh defaults reader keeps the original locale/theme");check([reopened.readDomain isEqual:domain],@"read uses supplied App-owned domain");check([QANCChromeModel(read[@"locale"],@"paired",@{@"code":code},@"configured",path)isEqual:model],@"reopened display state follows the stored locale without changing data");}
  }
  for(id invalid in @[@"en-US",@"zh-CN",@"ar-SA",@"__proto__",@YES,@1,@[],@{},NSNull.null]){check(!QANCChromeLocale(invalid),@"unapproved locale type or alias refused");check(!QANCPreferenceValues(packet(invalid,@"light")),@"typed preference locale cannot expand whitelist");}
  for(id invalid in @[@"Light",@"auto",@YES,NSNull.null])check(!QANCPreferenceValues(packet(@"en",invalid)),@"unapproved theme refused");
  ChromeTestDefaults *bad=[ChromeTestDefaults new];for(NSDictionary *value in @[@{},@{@"version":@"wrong",@"locale":@"en",@"theme":@"light"},@{@"version":@"YNX-NETWORK-UI-PREFERENCES/v1",@"locale":@"en",@"theme":@"light",@"ticket":@"no"}])check(!QANCPreferenceStore(bad,domain,value),@"missing, wrong-version or extra preference fields refused");check(!QANCPreferenceStore(bad,@"other.app",packet(@"en",@"light")),@"foreign App domain refused");check(bad.writes==0,@"invalid preferences make no writes");
  check([QANCPreferenceRead(nil,nil)isEqual:@{@"locale":@"zh-Hans",@"theme":@"light"}],@"missing store uses original Chinese light defaults");bad.values[@"ynxNetworkLocale"]=@YES;bad.values[@"ynxNetworkTheme"]=@"unexpected";check([QANCPreferenceRead(bad,domain)isEqual:@{@"locale":@"zh-Hans",@"theme":@"light"}],@"malformed stored data does not become locale authority");
  check(!QANCChromeText(@"paired",@"en",@{}),@"missing parameter refused");check(!QANCChromeText(@"paired",@"en",@{@"code":@YES}),@"boolean is not a display code");check(!QANCChromeText(@"no-key",@"en",@{}),@"unknown catalog key is not English fallback");check(!QANCChromeText(@"starting",@"en-US",@{}),@"unknown locale does not fall back to English");
  check(!QANCChromeModel(@"en",@"STATE_VERIFIED",@{},@"configured",path),@"display model refuses invented verified state");check(!QANCChromeModel(@"en",@"starting",@{},@"verified",path),@"configuration cannot imply proof verification");check(!QANCChromeModel(@"en",@"starting",@{},@"configured",nil),@"configured display requires original path");
  NSDictionary *started=@{@"locale":@"zh-Hans",@"theme":@"light"};check(!QANCConfirmationUpdatePending(started,started),@"same helper presentation hides notice");check(QANCConfirmationUpdatePending(@{@"locale":@"en",@"theme":@"light"},started),@"language-only drift shows reopen notice");check(QANCConfirmationUpdatePending(@{@"locale":@"zh-Hans",@"theme":@"dark"},started),@"theme-only drift shows reopen notice");check(QANCConfirmationUpdatePending(@{@"locale":@"ar",@"theme":@"system"},started),@"both changed show notice");check(!QANCConfirmationUpdatePending(started,started),@"restored original values hide notice");check(!QANCConfirmationUpdatePending(@{@"locale":@"unknown",@"theme":@"dark"},started),@"malformed preference cannot trigger future-state claim");check(!QANCConfirmationUpdatePending(started,nil),@"no started helper has no stale presentation notice");
  NSDictionary *newPair=@{@"locale":@"ja",@"theme":@"dark"};check(!QANCConfirmationUpdatePending(newPair,newPair),@"new normal helper presentation clears notice");
  NSDictionary *off=QANCChromePairingState(nil,nil,NO);check(off[@"code"]==NSNull.null&&off[@"enabled"]==@NO,@"initial absent code disables copy");
  NSDictionary *offered=QANCChromePairingState(off,@"One-use pairing code: ORIGINAL-Ab12",YES);check([offered[@"code"]isEqual:@"ORIGINAL-Ab12"]&&offered[@"enabled"]==@YES,@"owned complete offer preserves original code");
  check([QANCChromePairingState(offered,@"{\"status\":\"paired\"}",YES)isEqual:offered],@"JS status text cannot clear or promote code");check([QANCChromePairingState(offered,@"One-use pairing code consumed extra",YES)isEqual:offered],@"marker prefix is not the complete marker");
  NSDictionary *used=QANCChromePairingState(offered,@"One-use pairing code consumed",YES);check(used[@"code"]==NSNull.null&&used[@"consumed"]==@YES&&used[@"enabled"]==@NO,@"actual consumption clears code and disables copy");check([QANCChromePairingState(used,@"One-use pairing code consumed",YES)isEqual:used],@"consumption is idempotent");check(QANCChromePairingState(used,@"One-use pairing code: ORIGINAL-Ab12",YES)[@"enabled"]==@NO,@"old offer cannot restore consumed code in same generation");check(QANCChromePairingState(offered,nil,NO)[@"code"]==NSNull.null,@"inactive helper drops code");check(QANCChromePairingState(off,@"One-use pairing code: ignored",NO)[@"enabled"]==@NO,@"inactive helper cannot offer code");check(QANCChromePairingState(nil,@"One-use pairing code: NEW-Generation",YES)[@"enabled"]==@YES,@"new normal generation can offer its original new code");
  NSDictionary *exhausted=QANCChromePairingState(offered,@"One-use pairing code unavailable",YES);check(exhausted[@"code"]==NSNull.null&&exhausted[@"enabled"]==@NO&&exhausted[@"unavailable"]==@YES&&exhausted[@"consumed"]==@NO,@"exhausted code is unavailable not consumed");check(QANCChromePairingState(exhausted,@"One-use pairing code: ORIGINAL-Ab12",YES)[@"enabled"]==@NO,@"exhausted generation cannot restore old offer");check([QANCChromePairingState(exhausted,@"One-use pairing code consumed",YES)isEqual:exhausted],@"first terminal reason is stable");
  for(NSString *locale in locales){check(QANCChromeText(@"pairConsumed",locale,@{}).length>0&&QANCChromeModel(locale,@"pairConsumed",@{},@"unconfigured",nil)!=nil,@"consumed presentation follows locale without claiming connection");check(QANCChromeModel(locale,@"pairUnavailable",@{},@"unconfigured",nil)!=nil,@"unavailable presentation follows locale");check(QANCChromeModel(locale,@"connected",@{},@"unconfigured",nil)==nil,@"code consumption cannot invent connection success");}
  NSData *json=[NSJSONSerialization dataWithJSONObject:snapshots options:NSJSONWritingPrettyPrinted|NSJSONWritingSortedKeys error:nil];check([json writeToFile:[[NSString stringWithUTF8String:argv[1]]stringByAppendingPathComponent:@"native-chrome-snapshots.json"] atomically:YES],@"write only owned test snapshots");
  printf("SUMMARY %lu passed; Foundation only; no AppKit, NSApplication, GUI, helper or real user preferences\n",(unsigned long)cases);return 0;
}}
