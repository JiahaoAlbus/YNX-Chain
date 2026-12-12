# Normal Auth Source composition

Apply the original Auth request-envelope successor to the exact qualified R11
source through the same normal composer:

```
node apps/cloud/scripts/compose-pinned-cloud-runtime.mjs --auth-finite-get \
  /frozen/P04/normal-v4-source-qualified-r11 \
  /frozen/Auth/frozen-trailer-r1-g3194F /fresh/owned/output
```

This path verifies all 437 original source leaves and the exact Auth before and
after pins before writing a fresh closure. It changes only the original Auth
request parser, retaining all six build tags and the existing V4 parser/Core,
nonce ledger, Source, listener and current checks. It copies no old binary or
cache. Supplier production build and envelope controls remain supplier evidence;
full inherited package tests are still unverified because of the retained TLS
test-source mismatch. The trailer-only successor supplies neither per-request
child cleanup nor independent receiver-release rows, and starts no service.

The former live Cloud source overlay is **disabled**. Supplying a `CLOUD_SOURCE`
argument now fails before any supplier or Cloud source is read or output is created. Its partial
file list does not establish the complete, compatible finite-GET build-tag,
Cloud runtime and original Auth owner closure. Re-enabling it requires a
reviewed, exact pinned closure and separate build and test evidence. The
trailer-only and original Auth child-only paths remain distinct.

### Fixed Cloud consumer source candidate

`apps/cloud/scripts/compose-reviewed-cloud-consumer.mjs` is a separate
source-only candidate composer. Its fixed profile selects the original 477-leaf
base manifest SHA-256 `6e89dc9ad6f25c6181a7a5669dbb6e7977ad928c633f4b2d2321bfbdfe2a89bf`
and archive SHA-256 `96808f35fffb0ae9cce0cd80e0d89a69070efa8e1d09d58e9fba04d956adbed4`.
The V12 validation candidate selects 39 overlay leaves through
`INPUT-V12-SHA256.txt` SHA-256 `87d262d2b3691e7b4723d432377ff422c57555e0eff3312b92852ce7db60706d`.
The supplier's `overlay-v12.json` is separately pinned at SHA-256
`af26a05cda38f7222b8191e4834404a3fc73c617824a9253de11dc9d9b21467e`,
but its absolute paths do not select files or targets. The 37 V11 leaves remain
byte-identical; V12 adds the Cloud runtime-fence implementation and its test.

V11 is historical: its first physical Go/race attempt failed during Cloud
compilation because `originalProjectRuntimeFence` was undefined. The original
`/Volumes/西部数据/YNX-large-work/coordination-v5-20261031/owners/P04/finite-get-consumer-20261114-r1/run-v11-physical.X6dllnzJ/CLOUD.jsonl` has SHA-256
`1c5ee4c0393341339a853bf9f7a7cf413f20f50d608d64f804d34ca47cbcdb7f`;
its original failure and exit are retained. V12 has not been compiled or tested
with Go by this composition. It is source only and does not approve, sign,
deploy, or establish a release. A registered SDK actor and Root/A row are not
supplied.

Separately, a supervised run on the physical V12 source completed six targeted
Go/race groups on macOS with Go 1.26.10. Its `RESULT.json` SHA-256 is
`507e3a57d1fc68f5b1247b372f6546f93ac011f722a6d894a84ff446a220e09f`.
That evidence covers PUBLIC controls on V12; it does not test a later client
successor or establish a Linux image, registered receiver, signing or deployment.

The source-only invocation shape is:

```
node apps/cloud/scripts/compose-reviewed-cloud-consumer.mjs \
  '/Volumes/西部数据/YNX-large-work/coordination-v5-20261031/owners/P04/share-same-source-held-fix-20261114-r1' \
  '/Volumes/西部数据/YNX-large-work/coordination-v5-20261031/owners/P04/finite-get-consumer-20261114-r1' \
  '/Volumes/西部数据/YNX-large-work/coordination-v5-20261031/owners/P04/FRESH-SOURCE-ONLY-OUTPUT'
```

The arguments are source locations and a fresh output, never pins or authority.
The program verifies the fixed manifest and tar, every regular tar member, the
fixed overlay manifest and description, the overlay's entire regular-file tree,
relative target names, and source/output boundaries before creating output. It derives ADD/MOD targets
from those manifests; `overlay-v6.json` and its absolute targets are not used.
It rereads every written leaf and writes an independent source manifest last,
with original manifest and source hashes and `approved:false`, `build:false`,
`deployed:false`. A non-input I/O error after output creation can leave an
incomplete directory without the final manifest; preserve the error and do not
consume that directory. Any successor requires a new fixed profile in code;
an argument or environment variable cannot replace the pins.

For historical reference, the following former command is now rejected:

```
node apps/cloud/scripts/compose-pinned-cloud-runtime.mjs --auth-finite-get \
  /frozen/P04/normal-v4-source-qualified-r11 \
  /frozen/Auth/frozen-trailer-r1-g3194F /fresh/owned/output \
  /frozen/Auth/frozen-child-r1-pRCdIf /original/20-cloud
```

The historical composition checked 134 child handoff/source/dependency pins,
applied the selected child CAS, and captured the then-current Cloud handler,
adapter and cleanup files into a 443-leaf closure. Those historical bytes and
their evidence do not verify the current Cloud source or a new closure. No new
build, CI result or genuine business admission is implied by this guard.

The LINK PUBLIC native-listener fixture has a separate test-only composition:

```
node apps/cloud/scripts/compose-pinned-cloud-runtime.mjs --auth-finite-get-test \
  /frozen/P04/read-request-lifecycle-r1/HANDOFF.json \
  /frozen/LINK/r11-public-fixture-r1 /fresh/owned/test-output
```

For the separately pinned historical 443-leaf delivery, it preserves those source
inputs except the two old consumer test files,
adds the portable default schema test and two explicitly tagged LINK PUBLIC
helper files, and verifies the resulting 446 leaves. It never adds the PUBLIC
fixture tag to a product build. Full-package acceptance requires the original
CI collector to run all five specified tops, including the native cases, and
all seven original rejection subtests. Run
`verify-finite-get-consumer-evidence.mjs ORIGINAL_GO_JSON_STDOUT` on that actual
output; zero-hit, omitted RUN, skip, fail, unfinished/duplicate tests or missing
package PASS are refused. Its Node self-tests are metadata tests only.

The collector must explicitly supply the original protected SDK, vector, Node
and `YNX_IDE_TEST_OWNED_ROOT`. The existing `verifierDirectory` ancestor checks
remain in force. The selected OpenSSL executable and linked library must both
be 3.6.4. A two-top LINK helper pass alone does not execute the five consumer
tops; default-tag success alone does not execute the native cases. The original
TLS test compile failure and all normal production Source/nonce/child evidence
remain preserved separately until matching full-package execution succeeds.

For the R2 SAME-original field controls, append the fixed LINK R2 directory and
the P04 child-contract test delta after the test-output argument. Only the
principal test leaf changes. Its four field rejections keep fresh proofs and
fixtures and zero SQL; restoring DATA cannot revive the R13 child whose first
cause was already retained before LINK observation. Cleanup must release that
same child with the same first cause. A foreign-context call that never selected
the genuine original child retains its independent original-context positive
control. Header rejection also retains its failed Auth attempt/phase. This
matches the original Auth child's stricter lifecycle without changing production
code, dropping rejection checks or replaying an UNKNOWN nonce attempt. R1/R2
supplier files and previous candidates remain immutable.

Cloud now calls the supplied original Auth
`OpenOriginalDeploymentV2AuthorityForSource(ctx, catalog, concreteSource)`.
The concrete publication owner passed to the binary-body adapter must be the
same owner retained by the original Catalog. An interface, typed nil, unrelated
Source owner, absent Catalog or cancelled context cannot acquire this authority.
An actual nonnil partial remains adopted before the constructor error. Cloud
does not replace the Source, create a second Catalog or install an issuer.

The normal composition command keeps its three explicit arguments:

```
GOMODCACHE=/existing/independent/public/module-cache \
node apps/cloud/scripts/compose-deployment-v2-auth.mjs \
  /original/cloud/source /frozen/auth/closure /fresh/owned/output
```

The new Auth closure is selected by its fixed Handoff digest and all 100
supplier source leaves, six metadata pins, exact normal module inputs and the
Cloud consumer CAS after-image. The prepared output has physical original
Auth/Core package directories, the supplied original binary V5 module, the
selected existing public DATA package and original pinned Comet dependency.
This allows normal Go test/vet on the real package directories; no virtual
overlay-only package, shared-source edit or replacement test shim is required.
Only the fresh owned output is written. The source and prior prepared
composition remain unchanged. All new build cache/temp paths are inside the
output by default, and the existing public module cache is reused explicitly.
Verification may explicitly reuse an existing WD build cache; the actual build
environment is retained separately from these default output paths.

Build the normal service with both `cloud_auth_v2` and `cloud_http_v5`. The
second tag selects the original protected full-binary request/caller/current
implementation, never a UTF-8 or V4 fallback. The receipt retains source and
module hashes and explicitly reports no Root/Source admission or service start.

The established Source-purpose separation remains unchanged: IDE manifest
signing, Cloud execution and Cloud original-operation recovery are independent
authorities. Supplying or compiling this composition does not populate the
registered Source, protected release/TLS/current, issuer/review/role or server
resources. Missing real material stays an exact normal failure; no database
commissioning, migration, signature, account request or public activation is
performed by the composer. J23 actual OCI lifecycle evidence remains separate
and is reused without another container run.

The concrete LINK/Auth receiver and runtime-pin integration is also available
as a fixed source snapshot. Materialize that exact input without manually
copying Auth leaves:

```
node apps/cloud/scripts/compose-pinned-cloud-runtime.mjs \
  /frozen/P04/normal-v4-runtime-pin-r8 /fresh/owned/output
```

This command selects the fixed R8 handoff digest and checks all 436 manifest
files before creating output, then rechecks each copied file. It rejects
overlapping paths, including symlinked output parents. Only listed source and
module bytes are copied; the original Comet dependency remains an explicit
existing dependency. No old binary or cache is copied. The output receipt
retains the reference build separately from a new build, which has not run.
The six build tags are carried in that receipt. Without a LINK successor the
base retains its historical observed source snapshot. Select the original
owner's fixed, CI-qualified common source with the optional third argument:

```
node apps/cloud/scripts/compose-pinned-cloud-runtime.mjs \
  /frozen/P04/normal-v4-runtime-pin-r8 /fresh/owned/output \
  /frozen/shared/LINK/server-identity-next
```

The successor selects handoff SHA256
`174978f15dcd8f31057a83e9856d3021ce7982f237577925f0fa9d1688cb424e`.
It checks the archive and all 91 fixed source pins before creating output,
requires the three original Auth resource leaves to match, and replaces the
old LINK snapshot with exactly 83 common source files. The Cloud-specific
module inputs stay unchanged. The result contains 432 source/module files
and records the actual original CI run separately from Cloud verification.
This command does not grant Root admission, issue approval signatures, start
a listener or deploy a product.

The optional fourth argument selects the fixed Auth serverTLS Source-v2
qualification successor `frozen-source-r1-UxmoRu`. Its handoff is 5023 bytes,
SHA256 `f1d8fbd0059a61f75dca9137a83e98f383c4d3dbd83a23bc0bf4e7b03116100f`.
All supplier source pins and the five Go CAS rows are verified before output
creation. The original three resource leaves must match their exact before
images; the new qualification source and its test must be absent. This adds
two files and retains the common LINK borrowing ABI. SDK fragments are retained
as supplier evidence and must be merged by the sole SDK owner into a coherent
runtime package. This composition does not install those fragments into an
older SDK. The normal zero-input lease now requires protected original Source
qualification before Listen, and rechecks Source current outside the resource
mutex. Empty independently reviewed authority rows still refuse activation.
