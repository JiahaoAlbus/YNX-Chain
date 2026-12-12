# Wallet source service integration

This target is independent of the desktop application payload. Use the private
SDK prefix from 84d489866a37f7bb22a2d378ff001e4ac252d33d, tree
37ff6b11bd3902acd72a0f3db225badd4d244d44. The original SDK manifest stays
untouched. The four role projections change the runtime closure. Never
substitute this candidate for the SDK that shipped in build 6.

From apps/wallet-desktop/scripts/auth-service on Darwin arm64 with Node
26.7.0, OpenSSL 3.6.4 and the local Node headers and Apple compiler, set
PREFIX to the absolute original prefix.json path and STAGE and REVIEW to
distinct, nonexistent paths in a private workspace. Keep the parent private.

    node build.mjs "$PREFIX" "$STAGE"
    node materialize.mjs "$PREFIX" "$STAGE" --committed-roles
    node review-closure.mjs "$STAGE/packages/wallet-auth" "$REVIEW"
    node verify.mjs "$STAGE"
    node --test "$STAGE/packages/wallet-auth/test/r185-source-current-async-integration.test.mjs" "$STAGE/packages/wallet-auth/test/r185-source-current-v2-kernel.test.mjs" "$STAGE/packages/wallet-auth/test/source-current-committed-roles.test.mjs"
    node gateway-observe.mjs "$STAGE"

The build verifies original native sources before compiling the two journal
addons. Materialization verifies the entire input inventory and the seven
review changes under delta before selecting them in the new service tree.
The runtime and relay inventories go to REVIEW only. verify.mjs creates
fresh disposable private storage under the current user's Application
Support directory. No installation, approval or enrollment is performed.

The last command runs only the original uncommissioned Gateway on loopback.
It expects 503 on the original Source current route and preserves the daemon
exit code. The tested revision reports startupFailurePresent and exits 1
because the runtime observer selection is null. It must never be used as a
success check for an admitted instance. Tests under delta use public local
test doubles only to verify ordering and rejection. Keep them out of apps.

An independent operator must bind the actual instanceSource and roleBinding
in scripts/original-wallet-runtime-observer-native-selection.mjs. The source
current and issuance releases in src/original-auth-identity-source-current.js
also require independently approved originals and custody. The existing
Root V2 read operator is scoped to its own contract. It cannot activate a
Wallet release. The offline build selector requires independent role
registrations. The new online reader requires full committed native envelopes
from the original pinned HTTPS transport at a common checkpoint.
