#pragma once
#include <node_api.h>
#ifdef __cplusplus
extern "C" {
#endif
// The private Main binding only. Install after YNXInstallWalletConfirmationV1.
napi_status YNXInstallWalletConfirmationEnrollmentV1(napi_env env,napi_value exports);
#ifdef __cplusplus
}
#endif
