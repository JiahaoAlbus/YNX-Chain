#pragma once
#include "ProtectedMobilePQ.h"
#include <MobileSelectedOriginalPrivate.h>
// Explicit review entry, never reached from current(), query or select.
extern "C" int32_t ynx_auth_mobile_pq_review_submit_v1(YNXMobilePQCapture*);
extern "C" int32_t ynx_mobile_pq_selected_original_claim_submit_review_v1(
 YNXMobilePQSelectedOriginal*,YNXMobileSelectedPublicSpan);
