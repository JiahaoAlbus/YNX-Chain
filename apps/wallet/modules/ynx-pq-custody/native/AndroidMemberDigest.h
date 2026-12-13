#pragma once
#include "OS43Private.h"
#include "ProtectedMobilePQ.h"
#include <algorithm>
#include <cstring>
#include <vector>

namespace ynx::mobilepq::original {
// A chain lookup key derived only from a verified retained Member. This
// projection neither commits the transaction nor changes the durable claim.
inline bool matchOrFillHash(YNXMobilePQProjection& projection,
                            const std::vector<uint8_t>& bytes) {
 uint8_t digest[32]{};
 if(bytes.empty()||bytes.size()>98304||projection.transaction_hash_present>1||
    os43::platformSHA256(bytes.data(),bytes.size(),digest)||
    std::all_of(digest,digest+32,[](uint8_t c){return !c;}))return false;
 if(projection.transaction_hash_present)
  return !std::memcmp(digest,projection.transaction_hash,32);
 std::memcpy(projection.transaction_hash,digest,32);
 projection.transaction_hash_present=1;
 return true;
}
}
