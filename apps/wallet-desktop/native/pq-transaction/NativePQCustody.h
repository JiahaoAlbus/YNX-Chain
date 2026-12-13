#ifndef YNX_AUTH_NATIVE_PQ_CUSTODY_PRIVATE_H
#define YNX_AUTH_NATIVE_PQ_CUSTODY_PRIVATE_H
#include <stddef.h>
#include <stdint.h>
#if defined(YNX_TRANSACTION_ORIGINAL_NATIVE_V2)
#include "tx_original.h"
#if YNX_TRANSACTION_ORIGINAL_ABI_V2 != 2u || YNX_TRANSACTION_BATCH_MEMBER_CAPACITY_V1 != 98304u
#error Incompatible Core original transaction header
#endif
#endif
/* ORIGINAL MAIN/NATIVE ONLY. Never preload/renderer/IPC an owner ID, recovery
 * credential, private buffer or raw C pointer. These are custody bodies, NOT
 * Source/approval/Genesis admission. Main must independently hold original
 * reviewed current/once, original vault file+unlock revision and journal. */
enum { YNX_AUTH_PQ_OK=0,YNX_AUTH_PQ_ARGUMENT=1,YNX_AUTH_PQ_BOUNDS=2,
 YNX_AUTH_PQ_CANONICAL=3,YNX_AUTH_PQ_BINDING=4,YNX_AUTH_PQ_AUTHENTICATION=5,
 YNX_AUTH_PQ_CLOSED=6,YNX_AUTH_PQ_PURPOSE=7,YNX_AUTH_PQ_DUPLICATE=8,
 YNX_AUTH_PQ_CRYPTO_BASE=100 };
#ifdef __cplusplus
extern "C" {
#endif
#if defined(YNX_TRANSACTION_ORIGINAL_NATIVE_V2)
/* Strong linkage to the independently registered Auth owner, never supplied
 * by N-API. The sole caller input is a locator. Auth must authenticate the
 * running app, actor, account and independent enrollment of the private
 * non-rollback profile. It must select the exact retained review and policy,
 * message, network, owner and both keys itself. No JS profile, path or fd.
 * Mode 1 must ALSO select and consume one independently NEW current approval.
 * Unknown history must never allow mode 1. Mode 2 is strictly read-only and
 * never acquires a key, approval, signing capability or a replacement claim.
 *
 * The lease owns all immutable spans and keeps the original directory open
 * and exclusive on the same thread. current checks this exact selection and
 * history before and after Core. A nonzero token (even on failed acquire)
 * requires exactly one release. The producer retains its own close debt.
 * All calls use 0 for success. No weak import, runtime override or default. */
enum { YNX_DESKTOP_PQ_NEW_ONCE_V2=1, YNX_DESKTOP_PQ_READ_ONLY_V2=2 };
typedef struct {
    uint64_t token;
    YNXTransactionOriginalRequestV2 request;
} YNXDesktopPQOriginalLeaseV2;
int32_t ynx_auth_pq_profile_acquire_v2(uint32_t mode,const uint8_t *operation,
    size_t operation_length,YNXDesktopPQOriginalLeaseV2 *out);
int32_t ynx_auth_pq_profile_current_v2(uint64_t token);
int32_t ynx_auth_pq_profile_release_v2(uint64_t token);
#endif

#if !defined(YNX_AUTH_PQ_IMPORT_PROFILE_ONLY)
#if defined(YNX_TRANSACTION_ORIGINAL_NATIVE_V2)
/* Private output sinks are disjoint, aligned, 98304 / 16 / 4 bytes. Return
 * value concerns Native custody only. Always check the separate Core call
 * code and exact original status + cleanup. Copy never invokes Core. */
int32_t ynx_auth_pq_native_transaction_once_v2(uint64_t,const uint8_t*,size_t,
    uint8_t*,size_t,YNXTransactionOutcomeV2*,int32_t*);
int32_t ynx_auth_pq_native_read_original_v2(const uint8_t*,size_t,
    uint8_t*,size_t,YNXTransactionOutcomeV2*,int32_t*);
int32_t ynx_auth_pq_native_copy_outcome_v2(uint64_t,uint8_t*,size_t,
    YNXTransactionOutcomeV2*,int32_t*);
uint32_t ynx_auth_pq_native_capabilities_v2(void);
#endif
/* Main's EXISTING encrypted backup+credential; no new store or publisher item.
 * out_owner initially0, aligned; never aliases input. Inputs stable/live for
 * the synchronous call. Purpose1 ordinary898; future purpose2 is separate. */
int32_t ynx_auth_pq_native_open_v1(const uint8_t*,size_t,const uint8_t*,size_t,const uint8_t*,size_t,uint32_t,uint64_t*);
int32_t ynx_auth_pq_native_current_v1(uint64_t);
int32_t ynx_auth_pq_native_retire_v1(uint64_t);
int32_t ynx_auth_pq_native_transaction_once_v1(uint64_t,const uint8_t*,size_t,const uint8_t*,size_t,uint64_t,const uint8_t*,size_t,const uint8_t*,size_t);
/* Copy ONLY retained public outcome after success/error/retirement/close.
 * NULL/capacity0 probes public length only; NEVER signs/probes the primitive.
 * All output allocations mutually disjoint/live/aligned; capacity<=98304. */
int32_t ynx_auth_pq_native_copy_outcome_v1(uint64_t,uint8_t*,size_t,size_t*,int32_t*,uint32_t*,uint32_t*);
/* Close wipes original Native private allocations and repeats first result.
 * Main captures original public outcome + first/cleanup debt before RELEASE;
 * release only removes a CLOSED exact ID. IDs monotonically never repeat. */
int32_t ynx_auth_pq_native_close_v1(uint64_t);
int32_t ynx_auth_pq_native_release_closed_v1(uint64_t);
/* Build capabilities only, never Source/approval/Genesis/installed evidence. */
uint32_t ynx_auth_pq_native_capabilities_v1(void);
/* Dedicated birth factory. Its message/fullGenesis/independent raw32 pin/
 * nativeID/exact decimalH are frozen before keys open. Generic open(purpose2)
 * remains rejected. Nonbirth builds return PURPOSE without reading secrets. */
int32_t ynx_auth_pq_native_open_initial_v1(const uint8_t*,size_t,const uint8_t*,size_t,const uint8_t*,size_t,const uint8_t*,size_t,const uint8_t*,size_t,const uint8_t*,size_t,uint64_t,const uint8_t*,size_t,uint64_t*);
/* No message/pin/H overrides after factory. Same current/once/outcome/close. */
int32_t ynx_auth_pq_native_account_initial_once_v1(uint64_t);
#endif /* !YNX_AUTH_PQ_IMPORT_PROFILE_ONLY */
#ifdef __cplusplus
}
#endif
#endif
