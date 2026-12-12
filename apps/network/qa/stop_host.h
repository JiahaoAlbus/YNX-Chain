#import <Foundation/Foundation.h>
@class QANodeStopStore;
// INTERNAL DATA ONLY. No production consumer, process launch, peer identity,
// approval, or authority exists in this detached candidate.
NSData *QANodeStopHostStage(QANodeStopStore *store,NSDictionary *request,NSDictionary *nativeObservation);
NSDictionary *QANodeStopHostRecover(QANodeStopStore *store,NSString *operationID);
// Exact retained original ID and semantic binding, data only.
NSDictionary *QANodeStopHostOriginalQuery(QANodeStopStore *store,NSString *operationID);
// Hard fail-closed until original helper dedup, original Wait receipts and
// old-version exclusion have been independently supplied and integrated.
BOOL QANodeStopHostMayDispatch(void);

// One preflight gate, one encoding, one durable store and the same NSData to
// the sender. In this candidate the gate always denies before staging.
BOOL QANodeStopHostDispatch(QANodeStopStore *store,NSDictionary *request,NSDictionary *nativeObservation,void (^sendOriginal)(NSData *));
