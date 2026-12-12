#import <Foundation/Foundation.h>
#import "stop_identity.h"
static void ck(BOOL x,const char *msg){if(!x){fprintf(stderr,"FAIL %s\n",msg);exit(1);}}
int main(void){@autoreleasepool{
 NSString *oid=[@"n_" stringByAppendingString:[@"a" stringByPaddingToLength:32 withString:@"a" startingAtIndex:0]],*run=[@"b" stringByPaddingToLength:48 withString:@"b" startingAtIndex:0];
 NSMutableDictionary *intent=[@{@"managerId":[@"c" stringByPaddingToLength:48 withString:@"c" startingAtIndex:0],@"nodeId":@"ordinary-node",@"action":@"stop",@"artifactSHA256":[@"d" stringByPaddingToLength:64 withString:@"d" startingAtIndex:0],@"generation":@"19"} mutableCopy];
 NSString *digest=QANodeStopBindingDigest(oid,intent,run);ck([digest isEqual:@"da7adef29c5d1cdd30b048d90c0596c5ed961ccbafc190d65fd68ed051a7dfca"],"independent length-prefixed vector");
 for(NSString *k in @[@"managerId",@"nodeId",@"action",@"artifactSHA256",@"generation"]){id old=intent[k];intent[k]=@"bad";ck(!QANodeStopBindingDigest(oid,intent,run),"reject modified identity");intent[k]=old;}
 intent[@"generation"]=@"18446744073709551616";ck(!QANodeStopBindingDigest(oid,intent,run),"reject overflow");intent[@"generation"]=@"01";ck(!QANodeStopBindingDigest(oid,intent,run),"reject alias");ck(!QANodeStopBindingDigest(@"n_bad",intent,run),"reject bad id");
 puts("9 shared semantic binding checks passed; checksum grants no authority");return 0;
}}
