# First publisher registration for the IDE custodian

This private Cloud candidate attaches to Auth R3 under the V13 877b7aaa source graph. It has no public endpoint, trust rows, installation authority or deployment privileges. Keep both custodian build tags out of ynx-cloudd. The new decision format is proposed for independent review. Acceptance by the actual authority remains outstanding.

## Host

Compile the original R3 installation source and publisher_review.go together under internal/developerauthority in a separate custodian build. The test overlay in qa.py gives the exact input mapping. Exclude every test file from the production package.

The admitted host owns both authenticated database pools, the complete selected publisher role bytes, subject identity, original operation, file pins, target, anchor and height floor. It must bind the pools to distinct preselected physical services and login policies. Database names alone cannot establish that identity. No CLI or environment setting selects an authority. Call bindFirstOwner before publishing the private custody object. A recovery-only host calls observe. An independently commissioned first-registration host calls installOnce. A missing response never permits re-entry.

Use the ledger login selected by R3 for the operation. Recovery requires read-only sessions and removal of mutation grants for that login. Each connection must be constrained identically, with no role switching and at least two available ledger connections for transaction-time rechecks. Apply a bounded context. The protected host must fence rollback, operation ownership and revocation through commit. Rechecking an independent database cannot provide an atomic cross-database fence.

## Independent review

review.sql is an empty schema for a separately administered primary database. It grants no access. The reviewer maintains authenticated authority keys, policy, current height, expiry and withdrawals. Restrict the consumer to schema usage and SELECT on first_publisher_current in read-only sessions. Keep key management, approval insertion and append-only withdrawal rights separate. The host must enforce immutable approved history and prevent rollback. A decision enters the view only after the independent issuer has approved the recorded purpose, authenticated the principal namespace and established actual separation from the submitter and publisher.

The reviewer signs the exact originalIDEJSON encoding of firstStatement as one YNXBatch message with purpose ide-publisher-first-registration/v1. The envelope is exact originalIDEJSON of firstEnvelope with an unpadded base64url CertificateWire. The decision hash is SHA256 of the envelope bytes. The protected host obtains the authority commitment independently using firstCurrent.anchor and an authenticated minimum chain height. Never derive either from the applicant. The decision references the complete original deployment-release-v2 role by digest. The verifier compares the network and both key branches against the selected original. R3 rechecks the held originals and all signed facts. There is no transfer of authority to E11, execution approval, TLS admission, V4 or V5.

## Isolated regression

With the pinned Go toolchain and dependencies available offline, a local Docker engine and postgres:16-alpine already present, run from this directory with a fresh private output directory and the original V13 source, Auth R3 and Auth R2 public schema fixture.

    python3 -u qa.py "$V13" "$AUTH_R3" "$AUTH_R2_PUBLIC_SCHEMA" "$NEW_OUTPUT"

The runner pins the Auth inputs, overlays source without modifying it, builds a race-enabled test executable and uses one disposable PostgreSQL 16 container with two databases and no network or mapped ports. It uses a transient test signing key, public fixture role and isolated operations only. The original decision remains local to the test output. It checks the signature pair, first insertion, denial of re-entry, restart with write access removed, same-operation recovery, height advance, key change and withdrawal. A successful run must end with one committed row. It removes only its own temporary container and anonymous volume.
