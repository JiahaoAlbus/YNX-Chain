#import "stop_recovery_bridge.h"
#import "stop_host.h"
#import "stop_store.h"
static NSString *const version=@"YNX-NETWORK-STOP-RECOVERY/v1";
static BOOL originalID(id v){
 if(![v isKindOfClass:NSString.class]||[v length]!=34||![v hasPrefix:@"n_"])return NO;
 return [[v substringFromIndex:2]rangeOfCharacterFromSet:[[NSCharacterSet characterSetWithCharactersInString:@"0123456789abcdef"] invertedSet]].location==NSNotFound;
}
NSDictionary *QANodeStopRecoveryReadOnly(QANodeStopStore *store,id request){
 // Never project an arbitrary filename or record. All errors deliberately
 // have the same non-authoritative result and never mean NOT_SENT.
 NSDictionary *unavailable=@{@"version":version,@"state":@"UNAVAILABLE",@"authority":@NO};
 if(![request isKindOfClass:NSDictionary.class]||[request count]!=3||![request[@"version"]isEqual:version]||![request[@"type"]isEqual:@"get-original"]||!originalID(request[@"operationID"]))return unavailable;
 NSDictionary *row=QANodeStopHostRecover(store,request[@"operationID"]);
 if(![row[@"state"]isEqual:@"UNKNOWN"]||![row[@"operationID"]isEqual:request[@"operationID"]])return unavailable;
 return @{@"version":version,@"state":@"UNKNOWN",@"operationID":row[@"operationID"],@"authority":@NO};
}

NSDictionary *QANodeStopRecoveryCatalog(QANodeStopStore *store){
 NSDictionary *unavailable=@{@"version":version,@"state":@"UNAVAILABLE",@"authority":@NO};
 if(![store isKindOfClass:QANodeStopStore.class])return unavailable;
 NSArray *ids=[store observedPendingIDs];if(!ids)return unavailable;
 return @{@"version":version,@"state":@"OBSERVED",@"operationIDs":ids,@"authority":@NO};
}
