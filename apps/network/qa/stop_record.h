#import <Foundation/Foundation.h>
// Detached local data validation only. No persistence, peer identity, native
// consent, process authority, dispatch or success is established here.
NSData *QANodeStopBuildPending(NSDictionary *request, NSDictionary *observation);
NSString *QANodeStopRecordDigest(NSData *record);
NSDictionary *QANodeStopReadPending(NSData *record, NSString *independentSHA256);
