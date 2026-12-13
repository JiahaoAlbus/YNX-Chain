# Publisher enrollment before instance selection

This offline helper prepares the two distinct original messages for the
independent testnet publisher root. It uses the reviewed service6 source
through ../commissioning/stage.mjs. It cannot choose a decision, sign,
generate a key, approve a registration, enroll a device or start a listener.
Its result does not establish that a Vault snapshot is still the latest.
Keep all original files and output directories outside Git.

## Inputs

Use Node 26.7.0 with OpenSSL 3.6.4 as the unprivileged owner of the original
protected sources. The operator keeps all private keys in their original
custody. Files here contain public material only. Each JSON input must be
the exact canonical UTF-8 bytes from the SDK with no trailing newline.
Use fresh output directories immediately under a private mode 0700 directory.

* ROOT is the independently selected publisher root file used by the
  original SDK admission holder binding. It contains version 1, purpose
  wallet-product-session-v2-admission-publisher/v1, rootId, rootKeyId and
  publicKey in canonical Ed25519 SPKI PEM format. This root is separate
  from the runtime instance signer.
* READBACK is the PUBLIC result of publicOriginalWalletServiceRoleEnrollmentReadback
  from the actual protected Vault. Never export the catalog or the holder
  private key. For first registration the Vault must have durably recorded
  exactly one original operation with codec.begin. Its nonce must be the
  unpadded base64url encoding of 32 bytes for the later publisher binding.
  READBACK_SHA is the SHA-256 of exactly that selected readback. Refresh
  both after the actual operator receipt is recorded. The utility refuses
  UNKNOWN and cannot issue a replacement operation.
* ROOT, READBACK and the eventual ROLE must be guarded SDK sources, mode
  0600 owned by the invoking user with no writable group or other ancestry,
  no hard links and no symlinks. Use canonical absolute paths.
* SELECTION is an independently controlled operator file, regular and
  root-owned with mode 0400, 0444 or 0600 under root-owned ancestors
  protected against group and other writes. SELECTION_SHA must be from
  separate review. The original has exactly these fields.

| Field | Source |
| --- | --- |
| version | 1 |
| sdkDigest | service6 inputs.stamp.digest |
| rootDigest | SHA-256 of ROOT |
| operationId | original first enrollment operation |
| reviewDigest | SHA-256 of the original canonical enrollment review |
| holderPublicKey | original Vault Ed25519 public key, raw 32 bytes as unpadded base64url |
| targetConsumerManifestDigest | independently reviewed consumer manifest |
| gatewayManifestDigest | independently reviewed gateway manifest |
| keyId | operator's publisher key identifier |
| decision | operator's explicit approved or revoked decision |
| roleExpiresAt | exclusive Unix expiry in milliseconds within 24 hours of review issue |

The SDK checks the product, service, platform and origin. The tool also
checks the registry digest of the actual verified SDK, the original root
anchor, operation, expiry, holder and manifests. It cannot turn the
operator file into a signed receipt. Prepare the review and signing
transaction in the original operator workflow. The pending review is
valid for at most 30 seconds. Do not extend it, replace an operation,
or reuse an expired output.

## Sequence

    node --no-addons prepare.mjs "$SERVICE6" receipt-request "$NEW_OUT1" \
      "$SELECTION" "$SELECTION_SHA" "$ROOT" "$READBACK" "$READBACK_SHA"

The independent issuer signs the exact request.bytes in the enrollment
receipt domain after its own checks. Only use an output with the matching
final REVIEW.json and an unexpired validUntilExclusive. The issuer returns
the canonical envelope with body and signature. The protected Vault must
record that original envelope under the original operation with
codec.recordApproved or codec.recordRevoked in the same review window.
A revoked decision stops here. An uncertain decision needs original
readback from the responsible operator. This command does not write the
Vault or contact an issuer.

    node --no-addons prepare.mjs "$SERVICE6" role-request "$NEW_OUT2" \
      "$SELECTION" "$SELECTION_SHA" "$ROOT" "$NEW_READBACK" "$NEW_READBACK_SHA"

This verifies the signed enrollment receipt using the SDK public approval
verifier and matches its complete body to the independently selected
decision. The second request.bytes uses the publisher certificate domain.
It binds the original nonce, review issue time and approved role expiry.
The independent issuer must check the latest status and role policy before
signing. The resulting original ROLE is the flat canonical certificate
body with an extra signature field, not the enrollment envelope. Both
signatures use the original Ed25519 unpadded base64url representation.
Neither is a transfer signature.

    node --no-addons prepare.mjs "$SERVICE6" verify "$NEW_OUT3" \
      "$SELECTION" "$SELECTION_SHA" "$ROOT" "$NEW_READBACK" "$NEW_READBACK_SHA" \
      "$ROLE" "$ROLE_SHA"

The original admission holder verifier checks the signed role and
validity. The resulting REVIEW.json.roleSource is input for independent
review of ../commissioning/assemble.mjs in observer-request mode. Do not
use REVIEW.json itself as an original. The normal operator, live Vault
current check, independently signed instance, runtime readiness, device
identity, admission and revocation checks remain required.

## Focused verification

    SERVICE6="$SERVICE6" node --no-addons --test publisher.test.mjs

The tests use expired public-only material for unsigned byte framing
and rejection cases. No signed enrollment, running issuer, current
device, live operator or end-to-end transfer is asserted.

## Dedicated publisher station

The macOS packaged Main process offers the operator menu only on an
independently configured station. There is no renderer, IPC, environment or
URL switch. These are public, canonical UTF-8 JSON files, without newline,
in /Library/Application Support/YNX Wallet QA/Publisher. Each must be
root-owned, mode 0444, single-link, maximum 8192 bytes, with only
root-owned protected ancestors. The operator installs the files. Keep
the machine offline from public services. No credential is installed by
these files. Use a dedicated, backed-up, single-account operator vault.

1. host.json has exactly version 1, service wallet-product-session-v2,
   uid (non-root station UID), account (exact 0x address), fromMs and
   untilMs (epoch milliseconds, at most 24 hours). Start after installing
   this designation. Unlock that account and choose 测试服务登记, then
   导出原登记资料. Inspect the account, vaultId and snapshotDigest. If
   the vault is new, choose 首次准备申请密钥 only after explicit review
   of the catalog upgrade. This creates a service key inside the encrypted
   vault. It is never an account, device or transaction signing grant.
2. The operator prepares first-enrollment.json with exactly version 1,
   account, vaultId, holderPublicKey, root (the complete original ROOT
   object), operationId, registryDigest, gatewayManifestDigest,
   targetConsumerManifestDigest, issuedAt and expiresAt. Use independently
   selected manifests. Do not start the 30 second window until the
   independent issuer workflow is ready.
3. command.json contains action begin, the latest snapshotDigest and
   operatorDigest (SHA-256 of first-enrollment.json). Choose 核对受保护的原申请或回执
   and confirm only the intended account and digest. The public result is
   written to a fresh private publisher-public- directory under userData.
   The final selection.json carries the readback.json digest. Have the
   independent authority inspect and protect the exact readback before
   receipt-request. Do not transfer vault files.
4. Only after actual approval or revocation, the operator replaces
   command.json with action receipt, the new snapshotDigest, the same
   operatorDigest and receipt (signed SDK envelope). Use the same menu
   item. The host checks the same session and account throughout.
   Reopen the original public readback before role-request. Reuse of
   an old snapshot fails. For an interrupted or expired application, use
   readback and original issuer reconciliation, never a replacement
   request. The menu cannot extend the window, approve a decision, or
   install a role certificate. The installation and review ceremony
   requires a real independent operator with automated handoff.
