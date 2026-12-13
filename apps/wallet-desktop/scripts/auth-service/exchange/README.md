# One original publisher enrollment on the isolated YNX network

The Wallet publisher role is distinct from a device enrollment. No operator
can grant their own publisher role, run this as a transaction signer, or
treat a proposal, file name or socket reply as admission.

## Before the window

Use the pinned service6 graph with Node 26.7.0 and OpenSSL 3.6.4. Only the
designated packaged operator Wallet can expose 测试服务登记. Build 8 is
account QA and cannot do this. On the dedicated host, protect
/Library/Application Support/YNX Wallet QA/Publisher and all ancestors
against non-root writes. Public plan files there must be regular root-owned
0444 single-link files. Pin host.json to version 1, service
wallet-product-session-v2, uid, account, fromMs and untilMs. Lifetime at
most one day. A system operator must verify this host independently.

Prepare the publisher holder once in an unlocked, backed up Vault. Use
导出原登记资料 for the exact selection.json and readback.json. Never
reinitialize missing state. Keep all output outside the repo. Prepare the
public input as canonical JSON with no newline, independently verify its
SHA-256 and the digest of selection.json.

* version 1, root as in ../publisher/README.md, operationId, issuedAt and
  expiresAt in milliseconds, gatewayManifestDigest, targetConsumerManifestDigest
* roleExpiresAt after expiresAt, at most one day after issuedAt
* publisher and issuer as separate positive OS uids, dedicated shared gid
  group, and the publisher keyId

Use a future start after human review, with at most 30 seconds between
issuedAt and expiresAt. The private parent must be owned by the operator
and mode 0700. The last path component is SHA-256 of UTF-8 operationId.

    node --no-addons prepare.mjs "$STAGE" "$INPUT" "$INPUT_SHA" "$EXPORT" "$SELECTION_SHA" "$PRIVATE/$OP_SHA"

Keep REVIEW-INDEX.json and its five inputs together. Preflight generates one
nonce. Never replace a previous operation or move its deadline. Before
proceeding, compare both manifest pins, the service host, the original
Vault identity and the review digest with the independent parties.
Install first-enrollment.json, exchange.json and REVIEW-INDEX.json under Publisher.
The operator checks the protected index against the exact Vault snapshot before
review and before the first write. A read-only lookup does not require an empty Vault. Provision
/Library/Application Support/YNX Wallet QA/Exchange/<reviewDigest> with
root-owned protected ancestry. Its two real child directories publisher
and issuer belong to the two corresponding uids and the dedicated gid,
mode 0750. No other group members. Store protected copies of root.json
and review.json separately under each authorized identity.

The issuer and key custodian follow ../publisher/issuer/README.md.
selection.unsigned lacks a decision. Only the independent approver selects
a decision and the trusted journal identity. Plan the exact review in both
journals. Verify the public key and provider independently. The socket
requires the separate protected process and its existing registered key.
Do not substitute a generated test key.

## Original exchange

Before issuedAt, after independent approval and plan binding, start the
issuer relay. On the publisher station review the exact operation, root,
account, expiry and digest in 按预审时间提交首次登记. Cancel is the default.

    node --no-addons relay.mjs "$STAGE" run "$ADMIN" "$ADMIN_SHA" "$ROOT" "$EXCHANGE_SHA"

The issuer reads pending.json, returns receipt.json and can issue role.json
only after recorded.json matches the original Vault. Files are single-write
and pinned to that review. A revoked decision cannot produce a certificate.
Verify the recorded original and role again before observer provisioning.
A signed result alone does not open a current session.

After any lost reply replace run with lookup. deliver-original can restore
missing delivery of retained bytes. recover-receipt and recover-role only
query the existing device claim with the exact public inputs. Never run
again, modify a record or prolong the window. Use 只读核查原登记回执与证书
to export retained public evidence. It does not mutate Vault history.
A missing Vault adoption, missing device outcome or expired window requires
original reconciliation. A signed file does not repair an absent Vault row.
