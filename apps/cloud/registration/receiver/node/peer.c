// Private operator build. Never returns an audit token or reads application data.
#include <node_api.h>
#include <CommonCrypto/CommonDigest.h>
#include <limits.h>
#include <arpa/inet.h>
#include "original-peer.h"

static napi_value observe(napi_env env, napi_callback_info info) {
    size_t count = 2;
    napi_value args[2], value;
    double fd = -1;
    ynx_peer peer = {0};
    uint8_t result[56];
    if (napi_get_cb_info(env, info, &count, args, NULL, NULL) != napi_ok ||
        count != 1 || napi_get_value_double(env, args[0], &fd) != napi_ok ||
        !(fd >= 0 && fd <= INT_MAX) || fd != (int)fd ||
        !ynx_read_peer((int)fd, &peer) ||
        !CC_SHA256(&peer.audit, sizeof(peer.audit), result+24)) {
        napi_throw_error(env, "E11_PEER_UNAVAILABLE", "Installer peer unavailable");
        return NULL;
    }
    uint32_t uid = htonl(peer.uid);
    memcpy(result, &uid, 4);
    memcpy(result+4, peer.cdhash, 20);
    if (napi_create_buffer_copy(env, sizeof(result), result, NULL, &value) != napi_ok) {
        napi_throw_error(env, NULL, "Cannot retain observation");
        return NULL;
    }
    return value;
}
NAPI_MODULE_INIT() {
    (void)exports;
    napi_value fn;
    if (napi_create_function(env, "observe", NAPI_AUTO_LENGTH, observe, NULL, &fn) != napi_ok)
        return NULL;
    return fn;
}
