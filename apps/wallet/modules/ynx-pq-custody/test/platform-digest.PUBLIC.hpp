#pragma once
// Only host controls. The APK uses NativeSecure43.digest through JNI.
#include "OS43Private.h"
#ifdef __APPLE__
#include <CommonCrypto/CommonDigest.h>
#else
#include <openssl/sha.h>
#endif
int32_t ynx::mobilepq::os43::platformSHA256(const uint8_t* b,size_t n,uint8_t* out) {
 if(!b||!n||n>98304||!out)return 1;
#ifdef __APPLE__
 return CC_SHA256(b,CC_LONG(n),out)?0:1;
#else
 return SHA256(b,n,out)?0:1;
#endif
}
