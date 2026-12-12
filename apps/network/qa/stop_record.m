#import "stop_record.h"
#import "stop_identity.h"
#import <CommonCrypto/CommonDigest.h>
#import <errno.h>
#import <stdlib.h>
static BOOL keys(id v,NSArray *expected){return [v isKindOfClass:NSDictionary.class]&&[(NSDictionary*)v count]==expected.count&&[[NSSet setWithArray:[v allKeys]]isEqual:[NSSet setWithArray:expected]];}
static BOOL hx(id v,NSUInteger n){return [v isKindOfClass:NSString.class]&&[v length]==n&&[v rangeOfCharacterFromSet:[[NSCharacterSet characterSetWithCharactersInString:@"0123456789abcdef"] invertedSet]].location==NSNotFound;}
static BOOL generation(id v){if(![v isKindOfClass:NSString.class]||![v length]||[v length]>20||([v length]>1&&[v hasPrefix:@"0"])||[v rangeOfCharacterFromSet:NSCharacterSet.decimalDigitCharacterSet.invertedSet].location!=NSNotFound)return NO;const char *p=[v UTF8String];for(const char *q=p;*q;q++)if(*q<'0'||*q>'9')return NO;errno=0;char *end=NULL;strtoull(p,&end,10);return errno!=ERANGE&&end&&*end=='\0';}
static BOOL isTrue(id v){return [v isKindOfClass:NSNumber.class]&&CFGetTypeID((__bridge CFTypeRef)v)==CFBooleanGetTypeID()&&[v boolValue];}
static NSData *sorted(id value){if(![NSJSONSerialization isValidJSONObject:value])return nil;return [NSJSONSerialization dataWithJSONObject:value options:NSJSONWritingSortedKeys error:nil];}
static NSString *sha(NSData *data){unsigned char out[CC_SHA256_DIGEST_LENGTH];CC_SHA256(data.bytes,(CC_LONG)data.length,out);NSMutableString *s=[NSMutableString string];for(size_t i=0;i<sizeof(out);i++)[s appendFormat:@"%02x",out[i]];return s;}
static NSDictionary *stopIntent(id req){if(![req isKindOfClass:NSDictionary.class])return nil;id p=req[@"payload"];if([req[@"operation"]isEqual:@"node_stop_original_v2"])return [p isKindOfClass:NSDictionary.class]?p[@"intent"]:nil;return p;}
static BOOL inputs(id req,id obs){
 if(![obs isKindOfClass:NSDictionary.class])return NO;
 if(!keys(req,@[@"version",@"id",@"operation",@"payload"])||![req[@"version"] isEqual:@"YNX-NETWORK-LOCAL-IPC/v1"]||![@[@"node_stop",@"node_stop_original_v2"]containsObject:req[@"operation"]]||![req[@"id"] isKindOfClass:NSString.class]||![req[@"id"] hasPrefix:@"n_"]||!hx([req[@"id"] substringFromIndex:2],32))return NO;
 NSDictionary *p=stopIntent(req);if(!keys(p,@[@"managerId",@"nodeId",@"action",@"artifactSHA256",@"generation"])||!hx(p[@"managerId"],48)||![p[@"nodeId"] isEqual:@"ordinary-node"]||![p[@"action"] isEqual:@"stop"]||!hx(p[@"artifactSHA256"],64)||!generation(p[@"generation"]))return NO;
 if([req[@"operation"]isEqual:@"node_stop_original_v2"]&&(!keys(req[@"payload"],@[@"intent",@"runId",@"bindingSHA256"])||![req[@"payload"][@"runId"]isEqual:obs[@"runId"]]||![req[@"payload"][@"bindingSHA256"]isEqual:QANodeStopBindingDigest(req[@"id"],p,obs[@"runId"])]))return NO;
 if(!keys(obs,@[@"nodeId",@"stage",@"runId",@"generation",@"artifactSHA256",@"processOwned"])||![obs[@"nodeId"] isEqual:p[@"nodeId"]]||![obs[@"stage"] isEqual:@"running"]||!hx(obs[@"runId"],48)||![obs[@"generation"] isEqual:p[@"generation"]]||![obs[@"artifactSHA256"] isEqual:p[@"artifactSHA256"]]||!isTrue(obs[@"processOwned"]))return NO;
 return YES;
}
NSData *QANodeStopBuildPending(NSDictionary *request,NSDictionary *observation){
 if(!inputs(request,observation))return nil;NSData *wire=sorted(request);if(!wire.length||wire.length>12288)return nil;
 NSString *binding=QANodeStopBindingDigest(request[@"id"],stopIntent(request),observation[@"runId"]);if(!binding)return nil;
 NSDictionary *record=@{@"version":@"YNX-NETWORK-NODE-STOP-INTENT/v2",@"state":@"PENDING_UNKNOWN",@"request": [wire base64EncodedStringWithOptions:0],@"requestSHA256":sha(wire),@"bindingSHA256":binding,@"observation":observation};NSData *raw=sorted(record);return raw.length&&raw.length<=16384?raw:nil;
}
NSString *QANodeStopRecordDigest(NSData *record){return [record isKindOfClass:NSData.class]&&record.length&&record.length<=16384?sha(record):nil;}
NSDictionary *QANodeStopReadPending(NSData *record,NSString *independentSHA256){
 if(![record isKindOfClass:NSData.class]||!record.length||record.length>16384||!hx(independentSHA256,64)||![sha(record) isEqual:independentSHA256])return nil;id v=[NSJSONSerialization JSONObjectWithData:record options:0 error:nil];
 if(![v isKindOfClass:NSDictionary.class])return nil;BOOL v1=[v[@"version"] isEqual:@"YNX-NETWORK-NODE-STOP-INTENT/v1"],v2=[v[@"version"] isEqual:@"YNX-NETWORK-NODE-STOP-INTENT/v2"];if(!(v1?keys(v,@[@"version",@"state",@"request",@"requestSHA256",@"observation"]):v2&&keys(v,@[@"version",@"state",@"request",@"requestSHA256",@"bindingSHA256",@"observation"]))||![v[@"state"] isEqual:@"PENDING_UNKNOWN"]||![v[@"request"] isKindOfClass:NSString.class]||!hx(v[@"requestSHA256"],64))return nil;
 NSData *wire=[[NSData alloc]initWithBase64EncodedString:v[@"request"] options:0];if(!wire.length||wire.length>12288||![sha(wire) isEqual:v[@"requestSHA256"]])return nil;
 id req=[NSJSONSerialization JSONObjectWithData:wire options:0 error:nil];if(!inputs(req,v[@"observation"])||![wire isEqual:sorted(req)]||![record isEqual:sorted(v)])return nil;
 if(v2&&![v[@"bindingSHA256"]isEqual:QANodeStopBindingDigest(req[@"id"],stopIntent(req),v[@"observation"][@"runId"])])return nil;
 return @{@"operationID":req[@"id"],@"request":req,@"observation":v[@"observation"],@"wire":wire,@"state":@"PENDING_UNKNOWN",@"authority":@NO};
}
