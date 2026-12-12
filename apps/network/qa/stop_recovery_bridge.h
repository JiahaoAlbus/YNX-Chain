#import <Foundation/Foundation.h>
@class QANodeStopStore;
// Detached candidate, never registered as a Web or IPC handler. The host
// store is not an authority, receipt, or evidence of helper acceptance.
NSDictionary *QANodeStopRecoveryReadOnly(QANodeStopStore *store,id request);

// Local data only. An empty observation is never evidence of NOT_SENT.
NSDictionary *QANodeStopRecoveryCatalog(QANodeStopStore *store);
