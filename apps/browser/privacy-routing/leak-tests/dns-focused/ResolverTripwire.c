// Linked into THIS synthetic fixture executable only. No DYLD injection, system hooks,
// vendor changes or whole-machine observation. Never reads/logs a hostname or service.
#include <netdb.h>
#include <stdatomic.h>
static _Atomic unsigned resolver_calls;
int getaddrinfo(const char *node, const char *service, const struct addrinfo *hints,
                struct addrinfo **result) {
    (void)node; (void)service; (void)hints;
    atomic_fetch_add(&resolver_calls, 1);
    if (result) *result = 0;
    return EAI_FAIL; // Any unexpected lookup fails locally; never emits DNS traffic.
}
unsigned ynx_fixture_resolver_calls(void) { return atomic_load(&resolver_calls); }
int ynx_fixture_resolver_negative_control(void) {
    struct addrinfo *result = 0;
    return getaddrinfo("only-own-resolver-negative.leak.test", "443", 0, &result);
}
