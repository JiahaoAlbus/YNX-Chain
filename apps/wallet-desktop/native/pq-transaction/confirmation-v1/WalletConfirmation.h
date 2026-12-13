#pragma once
#include <node_api.h>
#ifdef __cplusplus
extern "C" {
#endif
/* Private Main only. Do not forward any method or handle to a renderer. */
napi_status YNXInstallWalletConfirmationV1(napi_env env,napi_value exports);
#ifdef __cplusplus
}
#endif
