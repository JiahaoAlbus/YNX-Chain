#pragma once
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif
// Private in-process memory only. No path, key, signature or trust selection
// crosses an IPC boundary. Digest order is checked against R3 at runtime.
typedef struct {
    uint8_t digest[33][32];
    uint64_t epochs[2], validity[4], now;
} ynx_install_snapshot;
typedef struct {
    int outcome, attempted, finished, fault, first_error, cleanup_error;
} ynx_install_result;
int ynx_cloud_held_current(uintptr_t,ynx_install_snapshot*);
ynx_install_result ynx_run_held_install(uintptr_t, int, const char*, const uint8_t*, const uint8_t*, const uint8_t*);
int ynx_cloud_held_fence(uintptr_t,int,uint8_t*);
int ynx_check_held_binding(uintptr_t);
#ifdef __cplusplus
}
#endif
