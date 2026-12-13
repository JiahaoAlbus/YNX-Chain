/* Test-only bridge to the existing public E5 formatter. No key, member,
 * credential, signer or authority entry point is linked. */
#include "../ProductSessionDeviceV4.h"
#include <stdio.h>
int main(void) {
  uint8_t bytes[32 + 42 + YNX_AUTH_DEVICE_V4_MESSAGE_MAX];
  uint8_t output[YNX_AUTH_DEVICE_V4_MESSAGE_MAX];
  const size_t count=fread(bytes,1,sizeof(bytes),stdin);
  size_t written=0;
  if(ferror(stdin)||!feof(stdin)||count<=74)return 1;
  if(ynx_auth_device_http_v4_e5_data(bytes,bytes+32,bytes+74,count-74,output,sizeof(output),&written))return 2;
  return fwrite(output,1,written,stdout)==written&&fflush(stdout)==0?0:3;
}
