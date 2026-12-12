#import <Foundation/Foundation.h>
#import <Security/Security.h>
#import <CommonCrypto/CommonDigest.h>
#import <mach/mach.h>
#import <bsm/libbsm.h>
#import <sys/stat.h>
#import <fcntl.h>
#import <unistd.h>

// Reports only THIS owned launch's public task audit token, then execs the exact hash-pinned
// backend. A ticket is not post-exec proof: Provider must verify live token/path/SecCode/hash.
int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc < 12 || strcmp(argv[1], "--target") || strcmp(argv[3], "--sha256") || strcmp(argv[5], "--ticket") || strcmp(argv[7], "--run-id") || strcmp(argv[9], "--epoch") || strcmp(argv[11], "--")) return 64;
        NSString *target = @(argv[2]), *expected = @(argv[4]), *ticket = @(argv[6]), *runID = @(argv[8]), *epoch = @(argv[10]);
        NSRegularExpression *runPattern = [NSRegularExpression regularExpressionWithPattern:@"^[a-z0-9-]{1,40}$" options:0 error:nil];
        NSRegularExpression *hashPattern = [NSRegularExpression regularExpressionWithPattern:@"^[a-f0-9]{64}$" options:0 error:nil];
        if (![target hasPrefix:@"/"] || ![ticket hasPrefix:@"/"] || ![target.stringByResolvingSymlinksInPath isEqual:target] || ![runPattern numberOfMatchesInString:runID options:0 range:NSMakeRange(0,runID.length)] || ![hashPattern numberOfMatchesInString:expected options:0 range:NSMakeRange(0,expected.length)] || ![[NSUUID alloc] initWithUUIDString:epoch]) return 78;
        NSString *parent = ticket.stringByDeletingLastPathComponent; struct stat directory;
        if (lstat(parent.fileSystemRepresentation, &directory) || !S_ISDIR(directory.st_mode) || directory.st_uid != getuid() || (directory.st_mode & 0022) || ![parent.stringByResolvingSymlinksInPath isEqual:parent]) return 78;
        NSData *binary = [NSData dataWithContentsOfFile:target options:NSDataReadingMappedIfSafe error:nil]; if (!binary || binary.length > 256*1024*1024) return 78;
        unsigned char digest[32]; CC_SHA256(binary.bytes, (CC_LONG)binary.length, digest); NSMutableString *actual = [NSMutableString string]; for (int i=0;i<32;i++) [actual appendFormat:@"%02x",digest[i]];
        if (![actual isEqual:expected]) return 78;
        SecStaticCodeRef code = NULL; OSStatus status = SecStaticCodeCreateWithPath((__bridge CFURLRef)[NSURL fileURLWithPath:target], kSecCSDefaultFlags, &code);
        if (status || SecStaticCodeCheckValidity(code, kSecCSStrictValidate, NULL)) { if (code) CFRelease(code); return 78; } CFRelease(code);
        audit_token_t token; mach_msg_type_number_t count = TASK_AUDIT_TOKEN_COUNT;
        if (task_info(mach_task_self(), TASK_AUDIT_TOKEN, (task_info_t)&token, &count) != KERN_SUCCESS) return 78;
        NSMutableString *hex = [NSMutableString string]; const unsigned char *bytes = (const unsigned char *)&token; for (int i=0;i<sizeof(token);i++) [hex appendFormat:@"%02x",bytes[i]];
        NSDictionary *value = @{@"schema":@"P05_OWNED_BACKEND_EXEC_TICKET_V1", @"runID":runID, @"epoch":epoch, @"pid":@(getpid()), @"pidVersion":@(audit_token_to_pidversion(token)), @"auditTokenHex":hex, @"targetPath":target, @"targetSHA256":expected, @"beforeExec":@YES, @"sourceAppResponsibilityClaimed":@NO};
        NSData *json = [NSJSONSerialization dataWithJSONObject:value options:NSJSONWritingSortedKeys error:nil];
        int fd = open(ticket.fileSystemRepresentation, O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW|O_CLOEXEC, 0600); if (fd < 0) return 78;
        ssize_t written = write(fd, json.bytes, json.length); int synced = fsync(fd); close(fd); if (written != json.length || synced) return 78;
        char **arguments = calloc((size_t)argc-10, sizeof(char *)); if (!arguments) return 78; arguments[0] = (char *)argv[2]; for (int i=12;i<argc;i++) arguments[i-11] = (char *)argv[i];
        execv(target.fileSystemRepresentation, arguments); // No shell, profile inspection or environment dump.
        fprintf(stderr,"Pinned backend exec failed: %d\n",errno); free(arguments); return 78;
    }
}
