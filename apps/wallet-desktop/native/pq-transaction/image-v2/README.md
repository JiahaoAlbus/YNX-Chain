# Wallet desktop transaction image V2 intake

This directory prepares and checks the source closure and can build an **offline Core archive**. It does not compile Swift, dispatch an addon, link, register a user or commission an application. A successful comparison never approves a transaction or an image. The commissioning owner must independently establish source provenance, build and signature evidence, installation identity, service roles and actor eligibility.

## Why a single new Core input is needed

The original Git objects are read from the project's own object store. The working checkout, index, installed files and original build receipts are not changed. The following inputs have distinct functions.

| Commit | Selected input |
| --- | --- |
| 760a30fcb2d5f3a74a2b2b924f584b437b900009 | Wallet transaction claim, SignOnceV2, ReadOriginalV2, SourceStatementVerifyV2, original Go dependency graph and in-tree Comet test dependencies |
| ecdf8073e9f2b03bbb8e8b8d6e9d1bf28673b6a3 | Original device V4 keypair producer, 4 files |
| 928f49a2ad6bc7d087110a550317712ccf7e651d | Original typed deployment manifest V2 dependency of the existing shared image, 7 files |
| 8d134c93d3f5500aea01cd0f0f5e88127d4dd37f | Original HTTP proof V5, 7 files |

All 18 additions are byte-identical to files still present in the last supplier commit. Only the listed paths in `core.py` are selected. The resulting source has 17 named C exports including the 14 historical ones. It preserves the transaction producer's claim hook in `tx_core.go` and the original journal format. The older caller tree by itself lacks the new original-operation contract. The isolated output is a derived review candidate, without a new upstream commit or authority. No deployment, user access or additional product role is requested.

## Repeatable public check

Run from this directory in the original desktop source layout. The supplied Node 24.5.0 headers, the portable supplier set and the reviewed desktop files must match exactly. Set the three absolute paths to the same materials when moving the review directory. Paths must be canonical, including `/private/tmp` on macOS.

```sh
set -eu
umask 077
repo="$HOME/Desktop/YNX Chain"
supplier="/Volumes/西部数据/YNX-large-work/wallet-main-portable-pack-interface-20261101"
headers="$HOME/Library/Caches/node-gyp/24.5.0/include/node"
qa="$HOME/Applications/YNX Wallet Account QA 0.6.10-13.app"
go="$HOME/go/pkg/mod/golang.org/toolchain@v0.0.1-go1.26.10.darwin-arm64/bin/go"
out=$(mktemp -d /private/tmp/ynx-image-check.XXXXXXXX)
python3 -B core.py prepare "$repo" "$out/core"
python3 -B image.py plan "$repo" "$out/core" "$supplier" "$headers" > "$out/plan.json"
python3 -B test_image.py "$repo" "$out/core" "$supplier" "$headers" "$qa"
(
  cd "$out/core"
  env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin LC_ALL=C TMPDIR="$out" HOME="$HOME" \
    GOMAXPROCS=1 GOMEMLIMIT=128MiB GOTOOLCHAIN=local GOWORK=off GOENV=off GOPROXY=off \
    CGO_ENABLED=1 MACOSX_DEPLOYMENT_TARGET=13.0 "$go" test -p=1 -mod=readonly -vet=off \
    -count=1 -v -run '^(TestWalletImageOriginalPublicJournal|TestDeploymentManifestV2CorePublicPreflight|TestProductSessionHTTPV5FinalSDKOriginalAND|TestProductSessionHTTPV5ActualBinaryAndStrict23)$' \
    ./cmd/ynx-artifact-release-cabi ./internal/ynxbatch
)
python3 -B core.py verify "$repo" "$out/core"
```

`prepare` creates only a fresh private child named `core` and never repairs existing output. A partial output must be preserved. The C ABI tests have a transitive dependency on the in-tree Comet package graph even though those tests are not selected for execution. Only the four named public tests above have been validated. The new test copies into the Go package with a test-only filename and uses a fresh private directory, no keys or signing. It confirms that a second open of a claimed operation cannot take it, a changed review cannot reuse or read it, and a stored failure remains a failure. It does not exercise a restart of a signed Wallet, a power cut or a live Secure Enclave.

| Evidence | SHA-256 |
| --- | --- |
| 331 input paths in SOURCE.json, Git objects plus the local public test | fd9eafc495956a0620f21b03e10c883678d357c7d836db879f1d0e12cde3c546 |
| Desktop subset in desktop.json, 127 files | 189d32dd5a4158eb10da581c0b61ac242f5ad1a0ef52ac2fe8db92963c05e5ad |
| plan.json, 347 inputs, 382 local quoted include edges, 14 Core headers | eefcfa1fc300864c0803bebe5807beaeb7c7041827bc6ab4e0015d61ac77a312 |

The plan records the old common cohort's actual selection of 57 C-family translation units, the two new units `profile-v2/Profile.cpp` and `confirmation-v1/WalletConfirmation.mm`, and the exact Swift pair. Enrollment is included from the confirmation implementation and must not be linked as a second implementation. The two query-source files with the same basename in the SDK and Wallet have distinct purposes and are resolved relative to each includer. Preserve the directories. The HTTP V5 manifest supplies historical unit names and definitions, not the authority to choose a different supplier version. A plan is a static review of local includes, not compiler dependency evidence. A release owner must compare actual dependency and link records before deployment.

## Rebuild the V2 Core archive

Use the prepared `core` source above. A fresh child is mandatory. The build checks the original source inventory before and after compilation, uses the approved local Go 1.26.10 toolchain without module downloads and examines all required symbols without loading any private component.

```sh
python3 -B archive.py "$repo" "$out/core" "$go" "$out/review-core"
```

On 2026-12-19 two separate macOS arm64 outputs matched byte for byte. SHA-256 for the archive was `957b86674257d6e743becce0d5670c0f54e650f67b81c7559df2ded611d5744d` and for its generated header `b08d72d3c57a5df895a4f50f13fb48f56f78224009123e5b13f300b35713cf0e`. The first comparison without ZERO_AR_DATE differed in the archive table time and Go build identifier. Those two earlier outputs are excluded. Exact output can also depend on the Apple tools and build user. A matching SHA on another machine is a separate check.

The archive includes SignOnceV2 and ReadOriginalV2. No assertion about custody, final linking, full image or device authorization follows from symbol inspection.

## Independent supplier handoff

1. Original Core owner reviews the combined source and all 17 names. The archive step in the existing `scripts/verify/artifact-release-cabi-check.sh` at the base revision uses the Darwin arm64 cgo package `./cmd/ynx-artifact-release-cabi` with Go build mode `c-archive`. The full upstream script has its own fixture and signing steps and is not an entry point of this tool. Deliver one reviewed archive, its matching generated header, all 14 source headers, Go version, target, dependency hashes, command and artifact evidence bound to SOURCE.json. Never link two Go runtimes or substitute the Android shared library. The old R2 archive pin dcaca724… and portable pin 59aa3310… are separate historical inputs.
2. The authorized build owner needs a new, verifiable same-source custody object and compilation records for the same image. Both the Swift conditions and C importer must enable original V2 and the independent account-initial role. Keep the Node compilation's existing custody switch and add original V2 as recorded in plan.json. The old `link-wallet-native-cohort.py` fixes an earlier V1 object and 57 units. It cannot produce this image. Do not replay blocked compilation steps. Do not replace old records or remove the independent approval path. Link the profile, confirmation, custody, wipe, Core and existing SDK cohort exactly once. Preserve strong definitions and inspectable symbol records. Keep the profile daemon, registration tools and public controls outside the addon.
3. Check a single supplied, independently pinned file with `python3 -B image.py inspect ROLE /absolute/file SHA256`. Supported roles are archive, binding, profile, confirmation, custody, unit and image. Exit 1 means an incompatible or unverifiable file. A historical V1 entry can still exist in the combined Core archive. No client object may reference the V1 transaction signer. Account-initial V1 is separate. Ordinary signing must consume the same actor's current lease and original approval once. Recovery uses the original V2 read operation without keys. Code 12 means observation only and still requires validation of the result, cleanup and complete original member. Lost history, changed selection or incomplete release remains UNKNOWN, never permission to re-sign.
4. For an independently pinned collection, use `python3 -B image.py intake "$repo" "$out/core" "$supplier" "$headers" /absolute/review/collection EXPECTED_DELIVERY_SHA256`. This is a review copy only. Supply `delivery.json` as compact sorted UTF-8 JSON plus LF with exactly version (integer 2), planSHA256 and sha256. The last object maps exactly 62 relative names to lowercase file SHA-256. Use `core/libynx_artifact_release.a`, `objects/WalletPQV2.o`, `objects/<basename including source extension>.o` for each of the 59 units, and `apps/wallet-desktop/native/original-auth-identity.node`. Nothing else belongs in the collection. Keep independent signed build, dependency, generated header and link records separately. This check does not establish that the supplied objects were the actual linker inputs, nor that a method name in the image is callable. The original owner must verify those records and perform a same-image test.
5. Existing `scripts/install-dev-native-component.mjs` consumes `account-qa-native-v3.json` and bootstrap `compose-service.mjs` pins d864df0c… independently. An approved successor needs a separate release profile, renewed SDK runtime image binding, original profile enrollment, current/revocation checks, independent operator commissioning and protected app identity. The QA bundle is not the ordinary Wallet. Do not transplant a new node file into it. Only the independently verified `com.ynxweb4.wallet.macos` image may proceed to registration, confirmation, private publication and controlled original-result recovery.
