#import <Foundation/Foundation.h>
// Data only: no source identity, authorization, replay permission or receipt.
@interface QANodeStopStore : NSObject
-(instancetype)initWithExistingPrivateDirectory:(NSString *)path;
// New per-original write, fails closed on unknown/conflicting retained data.
-(BOOL)createOriginal:(NSData *)record;
// Read only exact ID, including a matching retained v1 singleton. nil is never
// proof of NOT_SENT and never authorizes a repeat.
-(NSData *)readOriginalID:(NSString *)operationID;
// Bounded observation of original UNKNOWN records only. Nil means unavailable;
// an empty observation never proves NOT_SENT or authorizes another operation.
-(NSArray<NSString *> *)observedPendingIDs;

@end
