#pragma once
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Main-thread, one-shot delivery of the reviewed canonical envelope.
// original = UTF-8 canonicalJSON({approval,proposal})
// proposal = {version:2,original:v2Original,salt,proofHeader}
// approval = unpadded base64url of the device confirmation DER signature
// The independent service verifies the device proof and its nonce binding.
// The SHA256 acknowledgement covers all envelope bytes, up to 8 MiB.
// Zero acknowledges receipt under the same authenticated peer and challenge.
// This is never user approval, signature production or authority to replay.
int32_t ynx_auth_pq_profile_publish_v2(const uint8_t *operation, size_t operationLength,
                                       const uint8_t *original, size_t originalLength);
#ifdef __cplusplus
}
#endif
