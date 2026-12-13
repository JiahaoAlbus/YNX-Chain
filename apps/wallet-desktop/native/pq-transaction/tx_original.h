#ifndef YNX_TRANSACTION_ORIGINAL_V2_H
#define YNX_TRANSACTION_ORIGINAL_V2_H
#include "tx_batch.h"
#ifdef __cplusplus
extern "C" {
#endif

/* Local Darwin/Linux producer. V1 sign ABI stays unchanged for legacy users.
 * A protected owner MUST exclude V1 for these operations. No user-selectable
 * path, JS, RPC, callback, grant, key handle, key export or signing retry.
 *
 * The same admitted Native actor must own the original stable directory
 * (private local filesystem, mode 0700, no other writers, no rollback), pin
 * dev/ino independently on enrollment, keep the original FD open throughout,
 * exclude lost/replaced history and fence revocation/current before and after.
 * This ABI cannot authenticate supplied descriptors/metadata or enroll a user.
 * Only an independently NEW, approved operation may call SignOnce. Missing
 * history or a lost ACK is UNKNOWN: read only, never sign again, even on IO,
 * changed directory, reboot or an invalid/missing result. No power-loss claim.
 */
#define YNX_TRANSACTION_ORIGINAL_ABI_V2 2u
#define YNX_TRANSACTION_ORIGINAL_UNKNOWN_V2 11
#define YNX_TRANSACTION_ORIGINAL_OBSERVED_V2 12
typedef struct {
    uint32_t abi_version;
    size_t struct_size;
    int32_t profile_fd;
    uint64_t profile_device;
    uint64_t profile_inode;
    YNXTransactionBytesV1 operation_id; /* exact [A-Za-z0-9_-]{1,128} */
    YNXTransactionBytesV1 review_original; /* 1..8388608 original bytes, not a grant */
    YNXTransactionBytesV1 message_original;
    YNXTransactionBytesV1 policy_original;
    YNXTransactionExpectedV1 expected;
} YNXTransactionOriginalRequestV2;

typedef struct {
    size_t struct_size;
    YNXTransactionBytesV1 pkcs8_a, pkcs8_b, pk_a, pk_b; /* V1 exact sizes */
} YNXTransactionKeyBorrowV2;

typedef struct {
    size_t member_length;
    int32_t original_status;
    uint32_t original_cleanup;
} YNXTransactionOutcomeV2;

/* Same memory/borrow obligations as tx_batch.h. Zero-initialize outcome and
 * set status=UNKNOWN, cleanup=UNKNOWN before calling. Invalid layout writes
 * nothing. Supply exactly 98304 bytes. No probing or retries. Return 0 only
 * for a newly completed sign; observation ALWAYS returns 12 for a verified
 * stored result (including a stored failure), not a fresh sign. Check both
 * original_status and original_cleanup. Output length stays zero otherwise.
 * All readbacks are DATA ONLY; even a valid signature proves neither approval,
 * submission nor finality. No secret or current private key required to read.
 */
int32_t YNXTransactionBatchSignOnceV2(YNXTransactionOriginalRequestV2 *,
    YNXTransactionKeyBorrowV2 *, uint8_t *, size_t, YNXTransactionOutcomeV2 *);
int32_t YNXTransactionBatchReadOriginalV2(YNXTransactionOriginalRequestV2 *,
    uint8_t *, size_t, YNXTransactionOutcomeV2 *);
#ifdef __cplusplus
}
#endif
#endif
