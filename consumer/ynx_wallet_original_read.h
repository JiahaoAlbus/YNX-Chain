#ifndef YNX_WALLET_ORIGINAL_READ_V2_H
#define YNX_WALLET_ORIGINAL_READ_V2_H
/* Include the producer's tx_original.h with -Icmd/ynx-artifact-release-cabi.
 * Read-only Native adapter. Reopen the same registered profile in its actual
 * owning actor and retain that directory FD for the entire synchronous call.
 * Supply the independently retained original public request, never a fresh
 * policy, substituted review, caller-selected path, credential or private key.
 * Recheck the actor and session after the read. Never expose the member buffer
 * directly to renderer/IPC. No result below is an approval or submission.
 */
#include "tx_original.h"
#ifdef __cplusplus
extern "C" {
#endif

enum YNXWalletObservationKindV2 {
    YNX_WALLET_UNKNOWN_V2 = 0,
    YNX_WALLET_RETAINED_MEMBER_V2 = 1,
    YNX_WALLET_RETAINED_FAILURE_V2 = 2
};

typedef struct {
    enum YNXWalletObservationKindV2 kind;
    int32_t read_status;      /* original reader's status; never signing success */
    int32_t original_status;  /* exact stored first status if observed */
    uint32_t original_cleanup;
    size_t retained_length;   /* only nonzero for RETAINED_MEMBER */
} YNXWalletObservationV2;

/* No signing fallback, loop, operation generation or output on absence.
 * The caller must consume only retained_length bytes and wipe its buffer.
 * Do not interpret a query failure as a failed transaction or a free nonce.
 */
static inline YNXWalletObservationV2
YNXWalletObserveOriginalV2(YNXTransactionOriginalRequestV2 *original,
                           uint8_t *member, size_t capacity) {
    YNXTransactionOutcomeV2 outcome = {
        0, YNX_TRANSACTION_ORIGINAL_UNKNOWN_V2, YNX_TRANSACTION_CLEANUP_UNKNOWN_V1
    };
    YNXWalletObservationV2 view = {
        YNX_WALLET_UNKNOWN_V2, YNX_TRANSACTION_ORIGINAL_UNKNOWN_V2,
        YNX_TRANSACTION_ORIGINAL_UNKNOWN_V2, YNX_TRANSACTION_CLEANUP_UNKNOWN_V1, 0
    };
    view.read_status = YNXTransactionBatchReadOriginalV2(original, member, capacity, &outcome);
    if (view.read_status != YNX_TRANSACTION_ORIGINAL_OBSERVED_V2) return view;
    view.original_status = outcome.original_status;
    view.original_cleanup = outcome.original_cleanup;
    if (outcome.original_status == YNX_TRANSACTION_OK_V1 &&
        outcome.original_cleanup == YNX_TRANSACTION_CLEANUP_LOGICAL_COMPLETE_V1 &&
        outcome.member_length != 0 && outcome.member_length <= capacity) {
        view.kind = YNX_WALLET_RETAINED_MEMBER_V2;
        view.retained_length = outcome.member_length;
    } else if (outcome.member_length == 0 &&
               outcome.original_status >= YNX_TRANSACTION_SIGNING_V1 &&
               outcome.original_status <= YNX_TRANSACTION_INTERNAL_V1) {
        view.kind = YNX_WALLET_RETAINED_FAILURE_V2;
    }
    return view;
}
#ifdef __cplusplus
}
#endif
#endif
