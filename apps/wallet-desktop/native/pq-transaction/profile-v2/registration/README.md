# Review a Wallet PQ V2 registration on macOS

Run these tools outside Wallet with the unprivileged Wallet UID on arm64 Darwin. They never start the application, daemon or service runtime, contact a server, obtain a credential, or write system files. They emit review data on stdout. Any nonzero exit invalidates all output. An independent operator must approve the original inputs through a separate trusted channel and keep the installation quiescent. No result grants permission to register a device, use an account, sign, send or retry.

## Inputs and order

1. Inspect the materialized service with `node --no-addons runtime.mjs "$GRAPH"`. GRAPH contains the original `runtime/`, `runtime.tsv` and `REVIEW.json` from `scripts/auth-service/transaction-profile/materialize.mjs`. This reads the actual release inventory and compares the ten packaged service scripts to the current review sources. It rejects the earlier graph without the commissioning entry, a stale service script, missing Node, changed files and extra entries. For an installed review the operator must separately approve the actual final role and table digests. The stage report alone cannot provide those approvals.
2. This proposal selects `/Library/Application Support/YNX Wallet/Application/YNX Wallet.app`. The SDK requires protected ancestors and the signed binding to the exact normal package root under `Contents/Resources/packages/wallet-auth`. It does not fix a global app directory. `/Applications` on the review host is group-writable. No alternative paths, QA launcher, developer role or ad hoc signature are accepted. The inspector checks the signed plist, ordinary application identifier, hardened runtime, no debug entitlement, Apple anchor, separately selected Team and CDHash for each executable. These offline checks do not attest live revocation, notarization or organizational independence.
3. The separate installer prepares the role and runtime at the fixed locations in `../INTERFACE.md`. A real, pre-existing Wallet private `original` directory and the separate service user/group must be present. The inspector opens the directory only for metadata. It checks local writable APFS on the Data volume, exact UID, mode, device, inode and birth time. The service UID must differ from Wallet and its group must give Wallet traversal. It never reads a journal or changes a lock. It cannot prove absence of rollback or a concurrent privileged writer.
4. Run `Inspect --facts` using the trusted inspection tool. The result is labeled `unapproved-facts`. The fields after the protocol and label are Wallet UID, service UID, traversal GID, client and service Teams, client and service CDHashes, signed daemon SHA-256, table SHA-256, original device, inode, birth seconds and nanoseconds, registry file SHA-256. Treat them as observations only. The comparison mode rejects this frame. A missing fixed bundle or component returns 2202. The inspector will not overwrite an existing admission, selection or listener.
5. Supply the independently protected ordinary Wallet originals and the decision used by `scripts/auth-service/client-record/install.mjs --wallet-review`. Its live checks and trusted provisioning remain independent. The review SDK is the exact `verifiedWalletReview` joint stage. This tool validates the original selector, registry, all four registered roles at one height, signed enrollment, profile and prior head with the SDK, and holds and rehashes the actual runtime image. It treats the head as historical only. Live authority, rollback protection and the second device-source role remain with the service.

## Review command

Use Node 26.7.0 and OpenSSL 3.6.4 with the reviewed scripts. The review request is a root-owned, single-link public file of at most 65,536 bytes under protected parents, readable by the operator. Its SHA-256 is supplied independently. Use exact UTF-8 SDK canonical JSON, without trailing LF. Include only the following fields.

* `version` is 1 and `purpose` is `YNX-WALLET-ISOLATED-PROFILE-REGISTRATION-REVIEW/v1`.
* `uid`, `serviceUid`, `traversalGid` and the `original` fields `device`, `inode`, `birthtimeNs` are positive unpadded decimal strings. Use exact integers for these measurements.
* `clientTeam`, `serviceTeam`, `cdHash`, `daemonCD`, `roleDigest`, `runtimeDigest` are the approved Teams, lowercase 40-hex CDHashes, and SHA-256 of the final signed daemon and runtime.tsv.
* `profileDigest` covers the exact signed profile bytes. `installationDigest` covers the SDK canonical JSON of the signed runtimeImageBindingV1. The installed selector and approved decision independently pin the Root and enrollment originals.
* `request` references that exact client-record decision. `clientRecord` references the public record already installed at its original selector path. `registrations` contains the four original references `root`, `profile`, `current` and `subject`. Each reference uses the SDK protected-input fields `path, device, inode, uid, gid, mode, bytes, sha256` with public-original ownership and protected parent checks. Do not include credentials.
* `registrationWindow` contains numeric `notBeforeMs` and `expiresAtMs` with a maximum 30-second interval, as in the original pair release. The operator must independently supply current same-height originals throughout this window.
* `inspector` is the separately reviewed executable file reference for Inspect. It must be root-owned, executable without set-ID, with protected parents and outside both inspected installations. No reviewed input may select an executable in either product.

```sh
node --no-addons review.mjs "$JOINT" "$REQUEST" "$REQUEST_SHA256"
node --no-addons review.mjs --compare-installed "$JOINT" "$REQUEST" "$REQUEST_SHA256" "$APPROVED_ADMISSION_SHA256"
```

The first command requires no existing admission. Its JSON field `admissionCandidate` contains the 17-string frame including one LF. `registrationDigest` hashes that exact frame. Do not redirect the report into an installation. Only the independent installer may approve and place a reviewed row. The second command requires a separate approved row digest. It checks the existing root:wheel 0444 single-link, ACL-free admission before and after measurement, and returns `admissionCompared:true` only on agreement. Use a fresh independently reviewed request if the role window has expired. Neither mode works after selection or service activation.

For commissioning, independently compare `registrationDigest`, `roleDigest`, `runtimeDigest`, `traversalGid`, the original binding and exact Source documents to the service decision. The existing `transaction-profile/commission.mjs` additionally requires the real protected device consent, independent device role, private directory and separate first-use decision. This tool never produces approval.json, selection.json, a database, a launch job or an authorization. Keep UNKNOWN and original evidence on interruption.

## Isolated verification

Build only the inspection and public control binaries in a fresh private directory. Do not use the private test binaries as trusted installation inputs.

```sh
out=$(mktemp -d /private/tmp/ynx-registration-review.XXXXXXXX)
for name in Inspect Public
do
  /usr/bin/clang++ -std=c++17 -Wall -Wextra -Werror -O2 -fstack-protector-strong "$name.cpp" -framework CoreFoundation -framework Security -o "$out/$name" || exit 1
done
YNX_WALLET_REVIEW_STAGE="$JOINT" \
YNX_WALLET_QA_SDK="$QA_APP/Contents/Resources/packages/wallet-auth" \
YNX_WALLET_GRAPH="$GRAPH" \
YNX_WALLET_EARLIER_GRAPH="$GRAPH_WITHOUT_COMMISSION" \
YNX_WALLET_STALE_GRAPH="$GRAPH_WITH_OLDER_SELECTION" \
YNX_REGISTRATION_CONTROL="$out/Public" \
node --no-addons --test review.test.mjs
```

The public test compares the actual JS registration parser and C++ Row digest, rejects swapped identities, roles, frames and changed inputs, and verifies the QA selector remains unconfigured. It never supplies an approved row or a successful Apple publisher signature.
