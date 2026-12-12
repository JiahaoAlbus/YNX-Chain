#pragma once
#include "ProtectedMobilePQ.h"

// Additive private phase on current_v1 only. A legacy producer rejecting phase
// 6 must leave the retained Member intact and block submission. Never probe a
// different phase as fallback; this is neither sign nor broadcast authority.
constexpr uint32_t YNX_MOBILE_PQ_CURRENT_SIGNED_ORIGINAL = 6;
