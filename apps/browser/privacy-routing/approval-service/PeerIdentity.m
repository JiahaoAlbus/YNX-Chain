#import "PeerIdentity.h"
#import <bsm/libbsm.h>
#import <libproc.h>
#import <mach/mach.h>
#import <objc/runtime.h>
#import <unistd.h>

static char bindingKey;

NSData *YNXApprovalPeerToken(NSXPCConnection *connection) {
    pid_t pid = connection.processIdentifier;
    uid_t uid = connection.effectiveUserIdentifier;
    if (pid <= 1 || uid == 0 || uid == (uid_t)-1) return nil;
    mach_port_t name = MACH_PORT_NULL;
    if (task_name_for_pid(mach_task_self(), pid, &name) != KERN_SUCCESS) return nil;
    audit_token_t token;
    mach_msg_type_number_t count = TASK_AUDIT_TOKEN_COUNT;
    kern_return_t status = task_info(name, TASK_AUDIT_TOKEN, (task_info_t)&token, &count);
    mach_port_deallocate(mach_task_self(), name);
    if (status != KERN_SUCCESS || count != TASK_AUDIT_TOKEN_COUNT ||
        audit_token_to_pid(token) != pid || audit_token_to_pidversion(token) <= 0 ||
        audit_token_to_euid(token) != uid || audit_token_to_ruid(token) != uid ||
        audit_token_to_egid(token) != connection.effectiveGroupIdentifier ||
        audit_token_to_asid(token) != connection.auditSessionIdentifier) return nil;
    return [NSData dataWithBytes:&token length:sizeof(token)];
}

NSString *YNXApprovalPeerExecutable(NSData *bytes) {
    if (bytes.length != sizeof(audit_token_t)) return nil;
    audit_token_t token;
    [bytes getBytes:&token length:sizeof(token)];
    char path[PROC_PIDPATHINFO_MAXSIZE] = {0};
    if (proc_pidpath_audittoken(&token, path, sizeof(path)) <= 0) return nil;
    return [[NSFileManager defaultManager] stringWithFileSystemRepresentation:path length:strlen(path)];
}

BOOL YNXApprovalInstallPeer(NSXPCConnection *connection, NSString *requirement, NSObject *binding) {
    @synchronized (connection) {
        if (objc_getAssociatedObject(connection, &bindingKey) != nil) return NO;
        // The caller compiled this requirement. Foundation permits setting it once.
        [connection setCodeSigningRequirement:requirement];
        objc_setAssociatedObject(connection, &bindingKey, binding, OBJC_ASSOCIATION_RETAIN);
        return YES;
    }
}

NSObject *YNXApprovalPeerBinding(NSXPCConnection *connection) {
    return objc_getAssociatedObject(connection, &bindingKey);
}
