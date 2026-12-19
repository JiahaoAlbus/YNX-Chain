# First confirmation key, proof and installation review

The ordinary macOS Wallet and an independent reviewing operator exchange public data. The operator runs under the original receiving service UID, separate from root and from the Wallet UID. No command here writes a protected file, issues an approval, invokes an installer, or reuses an account read as transaction consent. The confirmation key is per installation. A second application or account cannot use the first application's proof. A new account, application identity, installation or key lifecycle needs a separate approved transition outside this first-use procedure.

## Original inputs

Use the reviewed Wallet V4 graph, including the registry file SHA-256 `5f2ea2546573903d684c2d19f0b568185f043130e44d50e537612deeac579bb6`. Keep the public review dependencies and the same transaction-profile code together. The default legacy registry and QA application identity are ineligible. Independent custody of the inbox and review decisions is mandatory. Follow the ordinary client-record, profile-v2/registration, identity-current and installation checks separately.

The installer controls `/Library/Application Support/YNX Wallet/PQ-V2/<uid>` and its `approval-review` subdirectory. Use protected root-owned parents without ACL or group/other write, and single-link root:wheel 0444 originals without ACL. Keep sensitive data out of this interchange. The review tool reads only the referenced public originals and the exact inbox entry. If provisioning cannot make the public review data available under these constraints, do not relax the checks. The Wallet reads only approval.json, approval-challenge.json and, after activation, admission.json. It never consumes a path from an applicant.

Use canonical SDK JSON with no trailing bytes for all review inputs except registration.json, which is the exact 17-string admission candidate with its terminal LF. All hashes are lowercase SHA-256 hex over the specified original bytes. Supply decision hashes through a separate, approved channel. Each time window uses numeric Unix milliseconds, end exclusive, positive length at most 600000 ms.

1. The reviewer checks the actual bundle identity, independent eligibility for the first key, and the original receiving account's receipt. An independent operator prepares `approval-review/first.json` with exactly `purpose, uid, client, cdHash, network, operationId, applicationDigest, notBeforeMs, expiresAtMs`. Purpose is `YNX-DESKTOP-CONFIRMATION-REVIEW/v1`, UID is the unpadded Wallet UID string, client is `com.ynxweb4.wallet.macos`, cdHash is the approved ordinary app's 40-hex CDHash, and network is the exact isolated network from transaction-profile/wire.mjs. The next two fields are the original inbox operation and application SHA-256. The CLI compares the original from the existing receiving journal using its service mode, even though the original socket parent has QA in its name.
2. Run the first command below. Only after independent review may the existing installer place the exact returned `permitCandidate` bytes as `approval.json`. The original six-field permit has no expiry or account field. The initial window bounds review, not the lifetime of a deployed permit. Never reissue this permit to recover a failure. The operator must independently control continued eligibility and retirement. The user explicitly creates the key or reads the original after an interruption and exports the same application's `.ynxreview` containing the P-256 point. The unverified point alone cannot be activated.
3. Independent reviewers must compare the same point with a protected local read on the actual admitted device and approve the exact client and service measurements and originals as described in `../../profile-v2/registration/README.md`. Do not install admission.json yet. Preserve that approved admission candidate in `approval-review/registration.json`, its original signed finalization profile in `profile.json` and the independently sourced matching account snapshot in `subject.json`. The latter two use the same public originals as the registration review. Public point possession alone cannot prove Secure Enclave provenance, current role, node authority or code identity.
4. An independent operator provides `approval-review/decision.json` with exactly `purpose, firstDigest, registrationDigest, subjectDigest, packetDigest, pointDigest, nonce, notBeforeMs, expiresAtMs`. Use the same purpose, digest first.json, registration.json, subject.json, the exact exported review and the 65 decoded point bytes respectively. Supply an independently chosen fresh 32-byte nonzero nonce as lowercase hex. Neither Wallet nor this tool creates it. The challenge command compares the inbox, selected subject, both active PQ account keys, installation binding, registered device, account, enrollment, UID and CDHash. This is a consistency check on already reviewed originals. It never turns a historical snapshot into trusted current evidence.
5. After independent approval, the installer may place the exact `challengeCandidate` bytes as `approval-challenge.json`. Preserve the original for all subsequent queries. Wallet probes this file, compares the packet and key, and requires explicit choice plus separate system presence. Only an original exported DER signature and the exact review packet can be submitted to the review command.
6. The review command returns `approvalCandidate` only within the challenge window, before admission or selection, after signature verification. It uses the service's original `approvalRecord`. The independent installer must check freshness, cancellation, unchanged originals, and the prior authorization again. It alone may promote the measured admission and matching active approval. Manage the two files as one protected transition. A partial transition is unavailable. No Wallet process should run during promotion. Verify the files using recover and the independent registration comparison before the separate journal commissioning. Its `consentPoint` must be the exact same point. The proof never substitutes for that decision.

Run from this directory with separately reviewed Node, SDK and scripts. File arguments must be absolute canonical paths without aliases. Review and DER files are public single-link regular files without group/other write.

```sh
node --no-addons review.mjs first "$WALLET_UID" "$FIRST_SHA"
node --no-addons review.mjs challenge "$WALLET_UID" "$DECISION_SHA" "$PUBLIC_REVIEW"
node --no-addons review.mjs review "$WALLET_UID" "$DECISION_SHA" "$PUBLIC_REVIEW" "$PUBLIC_DER"
node --no-addons review.mjs recover "$WALLET_UID" "$DECISION_SHA" "$PUBLIC_REVIEW" "$PUBLIC_DER"
```

Use a literal dash for the last argument of recover when the proof was lost. That returns UNKNOWN. An invalid proof or missing protected reference fails closed. Recovery never emits a permit or install candidate. A match after expiry is historical comparison only. The operator must preserve independent non-rollback and account continuity evidence. Deletion of all original state is not evidence of a first installation.

## Private Main API

Include Possession.h and install the three methods after the existing installer succeeds. Include Possession.inc.mm once at the end of WalletConfirmation.mm. All three methods return promises, take copied plain Buffers and share the original operation gate, code checks and claim store.

* `originalPQConfirmationEnrollmentProbeV1(packet)` returns the exact protected challenge including LF, without prompting or reserving a claim.
* `originalPQConfirmationProveV1(packet, expected)` requires the exact 64-byte ASCII SHA-256 of the probed challenge as its second Buffer. It checks the file and pin before the single-use claim, requires a fresh OS presence prompt and verifies a DER ECDSA SHA-256 signature from the original hardware key. It re-reads the retained result before returning the DER Buffer. The signature domain is `YNX-DESKTOP-CONFIRMATION-POSSESSION/v1`, separate from transaction review. Protocol.hpp and review.mjs encode the exact same LF-terminated array.
* `originalPQConfirmationProofReadV1(packet)` loads and verifies only the retained result for that same original challenge and key, including after activation or expiry. It cannot sign, recreate or reset any key. Keep both the original service challenge and Main's pinned bytes. A consumed claim with no retained result, including a crash before persistence, remains UNKNOWN. A cancelled or failed OS prompt after claim also cannot be repeated. Never reinterpret absent state as permission to retry.

## Public controls

Use the same sources as the application with its reviewed V4 SDK, including the existing public account fixture and Main's wallet-confirmation-proof.mjs. The public checker contains only packet parsing and validation, never the Keychain implementation. The signature control uses an unrelated public verification vector for the literal message `sample` and checks that the enrollment message rejects it.

```sh
out=$(mktemp -d /private/tmp/ynx-confirmation-check.XXXXXXXX)
/usr/bin/clang++ -std=c++17 -fobjc-arc -fblocks -Wall -Wextra -Werror -framework Foundation -framework Security Public.mm -o "$out/public"
YNX_CONFIRMATION_ENROLLMENT_PUBLIC="$out/public" node --no-addons --test review.test.mjs
```
