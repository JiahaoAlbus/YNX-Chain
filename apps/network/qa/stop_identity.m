#import "stop_identity.h"
#include <limits.h>
#import <CommonCrypto/CommonDigest.h>
static BOOL QASIHx(id v,NSUInteger n){return [v isKindOfClass:NSString.class]&&[v length]==n&&[v rangeOfCharacterFromSet:[[NSCharacterSet characterSetWithCharactersInString:@"0123456789abcdef"]invertedSet]].location==NSNotFound;}
NSString *QANodeStopBindingDigest(NSString *operationID,NSDictionary *intent,NSString *runID){
 if(![operationID isKindOfClass:NSString.class]||[operationID length]!=34||![operationID hasPrefix:@"n_"]||!QASIHx([operationID substringFromIndex:2],32)||![intent isKindOfClass:NSDictionary.class]||intent.count!=5||!QASIHx(intent[@"managerId"],48)||![intent[@"nodeId"]isEqual:@"ordinary-node"]||![intent[@"action"]isEqual:@"stop"]||!QASIHx(intent[@"artifactSHA256"],64)||!QASIHx(runID,48))return nil;
 id g=intent[@"generation"];if(![g isKindOfClass:NSString.class]||[g length]<1||[g length]>20||[g hasPrefix:@"0"]||[g rangeOfCharacterFromSet:[[NSCharacterSet characterSetWithCharactersInString:@"0123456789"]invertedSet]].location!=NSNotFound)return nil;
 unsigned long long value=0;for(NSUInteger i=0;i<[g length];i++){unsigned digit=[g characterAtIndex:i]-'0';if(value>(ULLONG_MAX-digit)/10)return nil;value=value*10+digit;}
 const unsigned char domain[]="YNX-NETWORK-STOP-BINDING/v2";NSMutableData *bytes=[NSMutableData dataWithBytes:domain length:sizeof(domain)];
 for(NSString *field in @[operationID,intent[@"managerId"],intent[@"nodeId"],intent[@"action"],intent[@"artifactSHA256"],g,runID]){NSData *utf8=[field dataUsingEncoding:NSUTF8StringEncoding];if(!utf8||utf8.length>128)return nil;uint32_t size=CFSwapInt32HostToBig((uint32_t)utf8.length);[bytes appendBytes:&size length:sizeof(size)];[bytes appendData:utf8];}
 unsigned char digest[CC_SHA256_DIGEST_LENGTH];CC_SHA256(bytes.bytes,(CC_LONG)bytes.length,digest);NSMutableString *out=[NSMutableString stringWithCapacity:64];for(NSUInteger i=0;i<sizeof(digest);i++)[out appendFormat:@"%02x",digest[i]];return out;
}
