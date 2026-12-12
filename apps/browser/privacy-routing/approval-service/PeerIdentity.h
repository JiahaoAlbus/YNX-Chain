#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN
// Returns a kernel-sourced token for the current endpoint's PID, uid, gid and session.
NSData * _Nullable YNXApprovalPeerToken(NSXPCConnection *connection);
NSString * _Nullable YNXApprovalPeerExecutable(NSData *token);
BOOL YNXApprovalInstallPeer(NSXPCConnection *connection, NSString *requirement, NSObject *binding);
NSObject * _Nullable YNXApprovalPeerBinding(NSXPCConnection *connection);
NS_ASSUME_NONNULL_END
