# Current SDK production composition for Cloud

`compose-current-cloud-sdk.mjs` installs an exact pinned published SDK whole
archive and original public DATA archive into a fresh private output. It uses
the checked-in production lock, `npm ci --omit=dev --ignore-scripts --offline`,
an independently populated public cache and empty user/global npm settings.
It never borrows dev node_modules, rewrites a frozen candidate, opens a Host,
loads Native or supplies a Root. The first isolated install populated the cache
from the public registry; its empty-cache ENOTCACHED result is retained.

Run with the explicitly selected original Node executable:

```
NODE apps/cloud/scripts/compose-current-cloud-sdk.mjs \
  CLOUD_SOURCE SDK_HOSTED_FINAL PRODUCTION_LOCK FRESH_OUTPUT
NODE apps/cloud/scripts/cloud-current-sdk-role-probe.mjs FRESH_OUTPUT
```

The output includes the existing normal Cloud client and Go DATA bridge, full
published SDK dependency package, exact lock and composition receipt. It can
be paired with the unchanged normal Go/Auth source composition. The DATA
bridge only decodes/asserts original payload and artifact bytes; it never
signs, allocates an instance or confers Source admission.

The composition includes the complete existing object CLI, private session and
original link workflow alongside the deployment modules. The deployment read
command session uses the existing original SDK proof callback, supports caller
abort/close and never acquires Native for recovery. The ordinary object CLI's
bearer is not a deployment read grant.

`package-current-cloud-client.mjs NORMAL_COMPOSITION ORIGINAL_NODE FRESH_OUTPUT`
creates a complete private Darwin arm64 candidate from the installed dependency
closure and pinned Node24.19 executable. It includes the normal object CLI,
same-process deployment command entry and unchanged installed SDK commissioning
entry, with per-file bytes/modes/link inventory. It does not build Native,
install an app, change the website, provide a Source or publish a download.

Version labels do not establish the runtime: the local `node@24` alias was
observed running Node26.7. The Cloud client check uses the original pinned
Node24.19/ABI137 executable. The account-policy runtime separately requires
Node26.7/OpenSSL3.6.4; importing that module on Node24 does not prove it can
execute. A Node image or Host role cannot be borrowed from another product.

The actual normal Cloud V5 client now resolves and enters
`openOriginalHTTPBinaryClientV5` from the complete current package. Root0
returns `AUTH_RUNTIME_IMAGE_ADMISSION_NOT_SUPPLIED`, with no JS proof/fallback
POST, Native request or signature. This is distinct from a missing package or
export. The generic published SDK's private runtime-image admission table is
empty; only the original Auth/release owners may supply its independently
reviewed release and normal preload/acquire chain. Cloud adds no installer,
provider, Root boolean, customer hash or alternate signer.

All SDK archive members match the installed bytes. npm makes two declared
`bin` targets executable (0644→0755); these are recorded as normal install
mode normalization and do not change the archive/source. The actual SDK,
production lock, runtime facts, member readback and Role0 result remain
separate from running Host, matching Native admission, registered Source,
real approval/independent verification, login and public deployment.

The composer recognizes the frozen SDK795 profile and the SDK d8d4/PR388
profile separately. Each exact supplier handoff is paired with its own
production lock; mixing them is rejected before output creation. The d8d4
whole provides same-parent retained GET custody. Its header method still has
the declared `never` result: it cannot produce a GET proof. Lookup typing and
the accepted proof/receiver contract are separate original SDK/Auth work.

`openOriginalCloudDeploymentV2Launcher(originalCloudSDK)` is the dedicated
Cloud Node launch entry. It first asynchronously acquires the original public
runtime-image admission owner, retains a returned partial before checking the
error, then rechecks admission before invoking the fixed Native V5 factory.
The result always retains the launch owner when acquisition fails; callers
must close that owner. Closing retires entry, waits for in-flight acquisition,
drains the original transport child, and then joins/closes admission. A submit
waiting on recheck cannot cross retirement. The runtime binding DATA has no
invented `purpose` field: release policy and the original Native Source enforce
their respective roles independently.

This entry owns one dedicated Cloud Node lifetime. Embedded IDE callers borrow
their existing admitted parent lifetime and must not open a second global
runtime admission owner. Lifecycle stand-in tests prove only Cloud ordering;
the separate current-package Root0 check proves the normal refusal path.

After an original `close()` failure, `continueClose()` continues cleanup of
the same retained child and admission owner. It acquires no new Source and
does not prepare/sign/send a request. A pending child keeps its parent alive;
an undefined drain return alone does not confirm physical completion. Once
the actual child status confirms no physical debt, parent join can continue.
Parent close is selected once. The original close failure, including false or
undefined, stays sticky even after physical completion; `statusDATA().closed`
reports cleanup completion without turning that failure into business success.
# Matched TLS/WPR successor

The Cloud composer also selects the original SDK's fixed 0184d145 TLS/WPR
cohort via its 3605-byte parent handoff, SHA256
`91629fa954f7dc3165ae3c80c1f459aac644c0f8bd391b0ce9151933d36699b1`.
Use `cloud-sdk-tls-wpr420-production-lock.json` with that parent-integration
directory. All referenced manifests and the complete 9446917-byte archive
are pinned. The production dependency metadata matches the prior 405 profile;
only the selected SDK tarball integrity changes. Installation uses fresh
output, offline production dependencies and disabled scripts.

This supplier archive was built and fully checked locally against final
0184d145 Git source and bundled originals. The hosted CI succeeded, but its
artifact was not downloaded and read back as this archive. Receipts retain
that distinction. Installing this package does not supply an independently
reviewed runtime/Source or enable the TLS listener. Existing 405/415/R11
candidates remain separate.

