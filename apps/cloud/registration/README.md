# First publisher registration for the IDE custodian

This private Cloud candidate attaches to Auth R4 under the V13 877b7aaa source graph. It has no public endpoint, trust rows, installation authority or deployment privileges. Keep both custodian build tags out of ynx-cloudd. The new decision format is proposed for independent review. Acceptance by the actual authority remains outstanding.

## Host

Compile the original Auth R4 installation source, review_common.go and publisher_review.go together under internal/developerauthority in a separate custodian build. The test overlay in qa.py gives the exact input mapping. Exclude every test file from the production package.

The admitted host owns both authenticated database pools, the complete selected publisher role bytes, subject identity, original operation, file pins, target, anchor and height floor. It must bind the pools to distinct preselected physical services and login policies. Database names alone cannot establish that identity. No CLI or environment setting selects an authority. Use one private publisherHost with a deadline and one retained publisherAdmission per operation. A recovery-only host calls observe. An independently commissioned first-registration host calls register, which binds the original owner and invokes installReviewed. It retains the independent review transaction around the entire R4 installOnce call. The writer refuses a verification outside that transaction. A missing response never permits re-entry.

The custodian supplies publisherSelection from its own protected record, including the exact expected firstStatement, original role bytes, file pins, approved authority commitment, minimum height and independently authenticated pools. Never reconstruct that record from the presented decision. currentPublisher must return the original selection only while the operation and the caller remain admitted. The host checks it at ledger access, after signature validation and before returning success. releasePublisher is called once on exit, even on early denial. The host borrows the pools and does not close them.

A read after restart requires a newly admitted read-only lease for the same durable operation with the original decision and role. A local instance cannot be reused, including after cancellation or release failure. Treat errors.Is(err, ErrUnknown) first. Never schedule registration automatically after a failed observation. The host supplies no key enrollment, privileged launcher, authority selection or write grants.

Use the ledger login selected by R4 for the operation. Recovery requires read-only sessions and removal of mutation grants for that login. Each connection must be constrained identically, with no role switching and at least two available ledger connections for transaction-time rechecks. Apply a bounded context. The protected host must fence rollback and operation ownership and set bounded connection and statement timeouts. The read lease serializes changes to the selected decision and authority revision through the ledger commit while the review connection is alive. Cancellation stops the ledger operation. The lease is released only when that call returns. A lost review connection, failover, deadline expiry during commit or a lost commit response cannot be resolved atomically across independent databases. Preserve UNKNOWN and reconcile read-only. Never use this component alone for distributed commit guarantees.

## Independent review

review.sql is an empty schema for a separately administered primary database. It grants no access. The reviewer maintains authenticated authority keys, policy, current height, expiry and withdrawals. Restrict the consumer to schema usage and SELECT on first_publisher_current, first_publisher_lease and received in read-only sessions. Require the matching schema and enabled triggers. The shared transaction locks use advisory namespaces 1431193651 and 1431193652. A contended lease stops before R3 reservation. Mutations acquire the corresponding exclusive locks. A new statement after acquisition checks the exact selected identifiers and current status. Hash collisions can delay unrelated changes but cannot authorize a decision. Keep key management, approval insertion and append-only withdrawal rights separate. The host must enforce immutable approved history and prevent rollback. A decision enters the view only after the independent issuer has approved the recorded purpose, authenticated the principal namespace and established actual separation from the submitter and publisher.

The reader requires review_intake.sql and a matching immutable received row at both lease acquisition and every current check. Publisher intake and recovery use SHA256 of originalIDEJSON([Source, Instance, Operation]). Both installation purposes use the retained OperationID in lowercase hex. Each lookup also binds purpose and the exact envelope digest. Missing receipts cannot be inferred from a current decision. A legacy installation missing the table or reader privileges must remain unavailable pending independent provisioning. Never backfill receipts from caller data.

The reviewer signs the exact originalIDEJSON encoding of firstStatement as one YNXBatch message with purpose ide-publisher-first-registration/v1. The envelope is exact originalIDEJSON of firstEnvelope with an unpadded base64url CertificateWire. The decision hash is SHA256 of the envelope bytes. The protected host obtains the authority commitment independently using firstCurrent.anchor and an authenticated minimum chain height. Never derive either from the applicant. The decision references the complete original deployment-release-v2 role by digest. The verifier compares the network and both key branches against the selected original. R3 rechecks the held originals and all signed facts. There is no transfer of authority to E11, execution approval, TLS admission, V4 or V5.

## Protected installer decisions

Use a separate build of internal/developerauthority with review_common.go and installer_review.go, the V13 six runtime tags and ide_installer_review only. Exclude ide_ledger_custodian, ide_publisher_review, publisher_review.go and the Auth publisher installer. In particular, the installation verifier must have no ledger writing privileges. Only isolated regression combines them.

The independently admitted host retains a read-only READ COMMITTED transaction to the original primary, two independent original decision envelopes, commitments and height floors, and an authenticated copy of the original installation facts. Call acquireInstallReview with a bounded context. Keep the transaction through the last physical publication and call current on every subsequent SDK check. Roll back the transaction on every exit including failed acquisition. Never accept these inputs from a signer request. The host must separately fence connection loss, rollback, peer identity and the physical installation. A failed current check invalidates this acquisition permanently.

Each installEnvelope contains a canonical installStatement and an unpadded base64url YNXBatch CertificateWire over just the statement. Slot zero requires ide-e11-signer-installation/v1 and slot one requires ide-e11-native-release/v1. For the two native purposes the authority, submitter and revocation fields are lowercase hex representations of the authenticated 32-byte principal and revocation digests. Keep one principal namespace. A trusted administrator must establish actual independence and issue each policy revision for its specific purpose. The schema deliberately contains no such rows. Its views are shared across the three purposes. Consumers select by digest and exact purpose and require independent policy commitments. Do not reuse the previous single-purpose SQL definition or apply any schema automatically.

The subject uses SDK R3 reviewDigest and subjectDigest ordering. Both decisions bind the same original request, six review digests, operation, installation identity, issuer and publisher epochs, selected native group and installed image. The private verifier produces no business authorization. No native installation, account selection, E11 signing or runtime deployment is attempted in this package. The physical receiver must hold the admitted installation and directory continuously and consume the authenticated views in process.

## Isolated regression

With the pinned Go toolchain and dependencies available offline, a local Docker engine and postgres:16-alpine already present, run from this directory with a fresh private output directory and the original V13 source, Auth R4 and Auth R2 public schema fixture.

For offline signature, SDK frame and publisher lifecycle checks append `--offline` to this command. That mode exits before Docker discovery or database access. To run the isolated PostgreSQL flow with fresh client processes and without restarting the database use `--fresh-processes` instead. It still verifies removal of write permissions, observation and revocation. It does not test a database restart.

    python3 -u qa.py "$V13" "$AUTH_R4" "$AUTH_R2_PUBLIC_SCHEMA" "$NEW_OUTPUT" "$SDK_R3"

On macOS an unprivileged operator may instead use a reviewed local PostgreSQL
16 build. Pass the physical directory containing postgres, initdb and psql.
This mode uses no Docker, existing DB, data directory, credentials or TCP.
The runner creates an ephemeral cluster under a new owner-only directory
in /private/tmp. Only local socket access inside that directory is trusted.
The Go test dialer checks the directory owner, mode and the current
postmaster socket lock before connecting. It cannot select a supplied DSN.
The runner shuts down only its own child process and removes only its own
cluster after a clean shutdown. Server logs stay in the private QA output.

    python3 -B -u qa.py --local-pg-bin "$PG16_BIN" "$V13" "$AUTH_R4" "$AUTH_R2_PUBLIC_SCHEMA" "$NEW_OUTPUT" "$SDK_R3"

Both database modes preserve the selected public test pins and decision
files across a restart. A fresh process reads the two installation decisions
through separate observer and consumer roles with writes disabled. It
checks matching views, changed authority keys, restoration and withdrawal,
and compares all three receipt bindings before and after recovery.

The runner pins the Auth R4 and SDK R3 inputs, compares the native C++ and Go subject bytes, overlays source without modifying it, builds a race-enabled test executable and uses one disposable PostgreSQL 16 container with two databases and no network or mapped ports. It uses a transient test signing key, public fixture role and isolated operations only. The original decision remains local to the test output. It pauses an actual deferred ledger commit to check concurrent decision withdrawal, authority withdrawal and policy changes. A separate authority can still be registered during this interval. It checks the signature pair, first insertion, denial of re-entry, restart with write access removed, same-operation recovery, height advance, key change and withdrawal. A successful run must end with one committed row. It removes only its own temporary container and anonymous volume.

## Independent signed decision intake

The independent operator links review_intake.go, installer_review.go and review_common.go under ide_review_intake and ide_installer_review. Keep these separate from the ledger writer and cloudd. Install review_intake.sql once after review.sql in the review database only. The migration inserts no trust rows. The operator obtains the original expected statement, authority commitment and height floor from its own authenticated selection before reading the delivered envelope. Never populate these values by decoding the submitted decision.

The host consumes a single private reviewDesk. Use publisher for the first publisher or installation for both installation decisions together. The selected login requires schema usage, SELECT on authority, withdrawn_authority, withdrawn_decision, received and first_publisher_current, and INSERT only on decision and received. Use a separate non-writing login and observeOnly for cold recovery. The SQL pool and peer authentication belong to the independently appointed operator. Enforce a bounded context and keep the signer, application and reviewer identities separate.

For publisher, pass one independently retained OriginalVerifierFile. For installation,
pass two pins in signer-installation and native-release order. Keep the original
operation, path, byte count and SHA-256 for each decision with the protected
reviewer across restarts. Do not derive pins from a file discovered on restart.
The desk consumes the lease on the first attempt, even if opening a file fails.
It holds the original descriptors and checks file identity and content after
acquisition, before recording receipts, and immediately before and after commit.
A failed check after commit leaves the operation UNKNOWN. Reopen with a separate
read-only desk and the original pins. Never replace or reissue a decision to
resolve an ambiguous write. File identity checks do not make filesystem changes
atomic with the database transaction.

The installation pair commits together. A conflict or uncertain commit requires observation with the original operation and exact signed bytes. Never issue a new decision or submit again because a receipt was missing. Observation verifies the signatures against the current approved authority, checks withdrawal and the immutable original receipt, and grants no installation or execution rights. The publisher and installer still independently verify the decision at use time. The QA harness uses ephemeral test identities and SQL roles and exercises actual PostgreSQL restart with the intake writer disabled.

Build the two private component archives separately with the original V13 environment (GOCACHE, TMPDIR, PKG_CONFIG_PATH). Use a fresh destination.

    python3 build_review.py "$V13_R1" "$AUTH_R4" "$NEW_BUILD"

BUILD.json lists the actual Go inputs of each component. The builder checks that the intake excludes the R4 ledger implementation and the custodian excludes the intake writer. These archives still need the protected operator integration in their respective packages. They do not provide a launcher or install a service.
