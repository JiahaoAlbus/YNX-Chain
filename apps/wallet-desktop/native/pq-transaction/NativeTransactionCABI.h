#ifndef YNX_AUTH_NATIVE_TRANSACTION_CABI_PRIVATE_H
#define YNX_AUTH_NATIVE_TRANSACTION_CABI_PRIVATE_H
/* Exact Protocol header/archive supplied by original owner; not another SDK. */
#include "tx_batch.h"
#if defined(YNX_TRANSACTION_ORIGINAL_NATIVE_V2)
#define YNX_AUTH_PQ_IMPORT_PROFILE_ONLY 1
#include "NativePQCustody.h"
#undef YNX_AUTH_PQ_IMPORT_PROFILE_ONLY
#endif
#if defined(YNX_ACCOUNT_INITIAL_NATIVE_V1)
/* Exact Protocol fa55/537 header; same archive must actually export it. */
#include "account_initial.h"
#endif
#endif
