#import "stop_host.h"
#import "stop_record.h"
#import "stop_store.h"
#import "stop_identity.h"
NSData *QANodeStopHostStage(QANodeStopStore *store,NSDictionary *request,NSDictionary *nativeObservation){
 if(![store isKindOfClass:QANodeStopStore.class])return nil;
 NSData *record=QANodeStopBuildPending(request,nativeObservation);if(!record)return nil;
 // This is syntax consistency only. Native caller must independently bind the
 // observation to the original authenticated helper; it is not a permission.
 NSDictionary *row=QANodeStopReadPending(record,QANodeStopRecordDigest(record));
 if(!row||![store createOriginal:record])return nil;
 // Exact canonical bytes must be the bytes of a future single original send.
 // The caller MUST NOT send unless QANodeStopHostMayDispatch() is true.
 return row[@"wire"];
}
NSDictionary *QANodeStopHostRecover(QANodeStopStore *store,NSString *operationID){
 if(![store isKindOfClass:QANodeStopStore.class])return nil;
 NSData *record=[store readOriginalID:operationID];if(!record)return nil;
 // Self-hash prevents neither an owner nor a replaced file forging both values.
 // It checks syntax only; this projection never grants authority or completion.
 NSDictionary *row=QANodeStopReadPending(record,QANodeStopRecordDigest(record));
 if(!row)return nil;
 return @{@"state":@"UNKNOWN",@"operationID":row[@"operationID"],@"observation":row[@"observation"],@"authority":@NO};
}
NSDictionary *QANodeStopHostOriginalQuery(QANodeStopStore *store,NSString *operationID){
 if(![store isKindOfClass:QANodeStopStore.class])return nil;NSData *record=[store readOriginalID:operationID];NSDictionary *row=QANodeStopReadPending(record,QANodeStopRecordDigest(record));
 if(![row[@"operationID"]isEqual:operationID])return nil;NSDictionary *request=row[@"request"],*payload=request[@"payload"],*intent=[request[@"operation"]isEqual:@"node_stop_original_v2"]?payload[@"intent"]:payload;
 NSString *binding=QANodeStopBindingDigest(operationID,intent,row[@"observation"][@"runId"]);if(!binding)return nil;
 if([request[@"operation"]isEqual:@"node_stop_original_v2"]&&![payload[@"bindingSHA256"]isEqual:binding])return nil;
 return @{@"operationID":operationID,@"bindingSHA256":binding};
}
BOOL QANodeStopHostMayDispatch(void){return NO;}

BOOL QANodeStopHostDispatch(QANodeStopStore *store,NSDictionary *request,NSDictionary *nativeObservation,void (^sendOriginal)(NSData *)){
 if(!QANodeStopHostMayDispatch()||!sendOriginal)return NO;
 NSData *wire=QANodeStopHostStage(store,request,nativeObservation);if(!wire)return NO;
 sendOriginal(wire);return YES;
}
