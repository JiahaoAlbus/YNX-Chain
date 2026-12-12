#define main QAActualLauncherMain
#import "launcher.m"
#undef main
int main(void) {@autoreleasepool {
 (void)QAPreferenceLocales();(void)QAPreferenceValues(@{});
 if(QANativePayload(@"node_public_runtime_check", @{@"manifest":@"/secret"})) return 1;
 if(QANativeStopProviderCurrent(nil,nil)) return 2;
 NSString *absent=[NSTemporaryDirectory() stringByAppendingPathComponent:NSUUID.UUID.UUIDString];if(QARuntimeSelectedIdentity(absent))return 4;
 NSString *target=[NSTemporaryDirectory() stringByAppendingPathComponent:NSUUID.UUID.UUIDString];[@"public" writeToFile:target atomically:YES encoding:NSUTF8StringEncoding error:nil];NSDictionary *identity=QARuntimeSelectedIdentity(target);if(!identity||identity.count!=4)return 5;[[NSFileManager defaultManager]removeItemAtPath:target error:nil];if(QARuntimeSelectedIdentity(target))return 6;
 NSString *hash=[@"a" stringByPaddingToLength:64 withString:@"a" startingAtIndex:0];NSDictionary *selection=@{@"manifestSHA256":hash};
 NSDictionary *summary=@{@"manifestSHA256":hash,@"releaseVersion":@"v1.2",@"artifactSHA256":hash,@"networkId32":hash,@"nativeChainId":@"6423",@"cometChainId":@"ynx_6423-1"};
 NSDictionary *node=@{@"selection":selection,@"summary":summary};NSString *description=QARuntimeSummaryText(node,selection,@"en");if(![description containsString:@"v1.2"]||![description containsString:@"6423 / ynx_6423-1"])return 7;
 NSMutableDictionary *bad=[summary mutableCopy];bad[@"releaseVersion"]=@"bad\nline";if(QARuntimeSummaryText(@{@"selection":selection,@"summary":bad},selection,@"en"))return 8;
 if(QARuntimeSummaryText(node,@{@"manifestSHA256":[@"b" stringByPaddingToLength:64 withString:@"b" startingAtIndex:0]},@"en"))return 9;
 NSArray *locales=@[@"en",@"zh-Hans",@"zh-Hant",@"ja",@"ko",@"es",@"fr",@"de",@"pt",@"ru",@"ar",@"id"];
 for(NSString *locale in locales) for(NSString *key in @[@"runtimeCheck",@"runtimeManifest",@"runtimeBinary",@"runtimeNetwork",@"runtimePins",@"runtimeManifestPin",@"runtimeNetworkPin",@"runtimeChecked",@"runtimeNotSaved",@"runtimeRejected",@"runtimeVersion",@"runtimeNetworkID",@"runtimeChainID",@"runtimeArtifactHash"]) if(!QANCChromeText(key,locale,@{}).length) return 3;
 puts("PASS web path denied, missing provider denied, twelve locale texts present");return 0;
}}
