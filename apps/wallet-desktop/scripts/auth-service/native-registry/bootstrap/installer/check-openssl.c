#include <openssl/crypto.h>
#include <openssl/evp.h>
#include <openssl/provider.h>
#include <stdio.h>
#include <string.h>
// Provider availability only. Never open a key or select a signing operation.
int main(void){
    if (OPENSSL_VERSION_MAJOR != 3 || OPENSSL_VERSION_MINOR != 6 ||
        OPENSSL_VERSION_PATCH != 4 || OpenSSL_version_num() != OPENSSL_VERSION_NUMBER) return 1;
    if (!OPENSSL_init_crypto(OPENSSL_INIT_NO_LOAD_CONFIG, NULL)) return 2;
    const char *algs[]={"ML-DSA-87","SLH-DSA-SHA2-256f"};
    for (size_t i=0;i<2;i++){
        EVP_SIGNATURE *sig=EVP_SIGNATURE_fetch(NULL,algs[i],"provider=default");
        if (!sig) return 3;
        printf("%s/%s available\n", OSSL_PROVIDER_get0_name(EVP_SIGNATURE_get0_provider(sig)),algs[i]);
        EVP_SIGNATURE_free(sig);
    }
    printf("%s\n",OpenSSL_version(OPENSSL_VERSION));
    return 0;
}
