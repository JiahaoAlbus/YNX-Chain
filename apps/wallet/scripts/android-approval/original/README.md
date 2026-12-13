# Original Android issuer operation

This offline tool belongs on the independent issuer's protected host. It
consumes approvals and a configured hardware signer. It has no setup,
credential import, key creation, approval, enrollment or payment command.
Do not include the tool, registry or journal in an APK. The original
[Android challenge format](../README.md) is unchanged.

The repository supplies no authorized provider, hardware evidence, approved
deployment or actual device request. No end-to-end issuance is claimed.

## Interface

Build with Kotlin 2.1.20 and OpenJDK 17, from `apps/wallet` into a separate
private directory. The same Kotlin implementation that checks challenges on
the device also checks every retained envelope.

~~~sh
D=android/app/src/withCustody/java/com/ynxweb4/wallet
O=scripts/android-approval/original
kotlinc "$D/DeviceChallenge.kt" "$D/IssuerChallenge.kt" "$O"/*.kt \
  -include-runtime -d "$PRIVATE/original.jar"
~~~

Only the existing issuer service account may run this JAR. The deployment
owner must control the launcher, JRE, provider configuration, module and
native libraries. Use the approved JDK configuration with SUN and SunEC for
public verification and an already configured SunPKCS11 provider for the
token. Do not load provider code or allow JVM options from an applicant.

* `inspect OP` verifies the independently signed hardware row and approved
  request. Compare the resulting hashes, level, time and account binding
  with the original issuer records. This does not consult a token.
* `issue OP REVIEW_SHA256` is the only command that can request a signature.
  It requires a separate authorized operator decision on the exact reviewed
  record. REVIEW_SHA256 is SHA-256 of all four approved lines, including the
  signature and final LF. The digest itself grants no authority. An issuer
  signature is retained locally and never printed by this command.
* `lookup OP` re-verifies the retained approval and exact signed challenge.
  It does not open the PKCS#11 KeyStore or create or update any records.
  On success stdout contains only the original two-line challenge. Diagnostics
  go to stderr. Use a private destination that cannot overwrite another
  file. Never deliver partial output or output from a failed invocation.
  Lookup supports historical evidence outside the original window. A
  historical result does not refresh a deadline or supersede revocation.
  Confirm the issuer's current status before any handoff.

Invoke the approved JAR as `java -jar "$PRIVATE/original.jar" COMMAND ARGS`.
After any interruption or ambiguous result use **lookup only**. If an
original cannot be verified, keep UNKNOWN and all files. Do not retry
issuance, change OP or delete markers. Consult the existing issuer's
operation ledger and hardware audit record.

## Before commissioning or issuing

For a first hardware endorsement, see the [read-only hardware review
helper](hardware/README.md). It prepares the exact pending line for an
independent reviewer, checks an externally supplied signature and compares
an existing registration without installing or replacing it.

Run the checks on the independent issuer host, as the approved service
user with its normal protected launcher. The checks do not open the token
KeyStore, resolve a PKCS#11 signing service, log in, generate keys, write a
journal, create a role or issue a signature. Use only public material.
The original JDK configuration must put SUN and SunEC ahead of hardware
providers for all public verification.

~~~sh
java -jar "$PRIVATE/original.jar" preflight
java -jar "$PRIVATE/original.jar" preflight "$OP"
java -jar "$PRIVATE/original.jar" preflight-cert "$OP" < "$PUBLIC_CERT_DER"
~~~

The first command checks deployment metadata without an applicant. The
second also authenticates the original approved request and checks its
window and existing claims. The optional third form takes only a single
public end-entity X.509 DER signing certificate on stdin (maximum 16384
bytes). It checks canonical bytes, expiry, signing usage, non-CA status,
the exact endorsed certificate hash and the reviewed APK public key hash.
It can also run without OP. Never provide a private key, PIN or token dump.

* Exit 2 identifies a blocked prerequisite. REGISTRY_PATH includes missing
  directories and incorrect ownership or permissions. Resolve the specified
  stage with the existing authority. If an operation, installation request
  or reservation is occupied or unclear, stop and consult the original
  issuer ledger. Only look up the original operation, never change its ID
  or reset markers.
* JDK_CRYPTOKI indicates the presence of a JVM module. A TEMPLATE_ONLY
  SunPKCS11 declaration lacks a provider configuration argument. Even a
  CONFIG_ARGUMENT does not prove a matching name, valid library, live slot,
  correct certificate or available signing key. Dynamically registered
  providers are outside this static declaration check.
* Exit 0 covers only the requested offline checks. TOKEN=NOT_PROBED
  and ISSUANCE=NOT_AUTHORIZED always apply. Unchecked certificate and
  operation inputs are identified explicitly. Exit 1 indicates invalid
  arguments or an unavailable command. Do not trigger issuance from the
  exit code or use issuance as a diagnostic.
* A check is a point-in-time observation. Issuance separately refuses
  known claim conflicts before opening the token and retains exclusive
  creation for races. No claim publication, successful disk flush, power
  loss recovery, certificate possession or hardware capability is proved
  by a preflight.

The independent commissioning owner must decide which approved human or
service controls the reviewer and which distinct protected token controls
the signing key. They must authorize the release identity and issuer asset,
the actual JDK provider and slot, hardware qualification, service UID and
single authoritative journal. The external reviewer must then endorse the
exact deployment and separately approve each original request. This tool
cannot make those decisions, initialize blank state or authorize a device.

## Required original issuer inputs

All inputs and file names below are an interface for the existing approved
operator. The consumer never provisions them. OP is the lowercase SHA-256
of the original issuer operation identifier in the issuing system's fixed
encoding. ACCOUNT is the SHA-256 binding to that original authenticated
applicant/account record. Never derive either from user-provided paths.

The fixed registry location is `/opt/ynx/android-approval/v2`. Its ancestors
under the filesystem root must be root-owned real directories with mode
0755. The registry and its `approved` directory are root-owned 0750 and
readable by the dedicated service group. Input files are root-owned 0440
regular files, no symlinks or hard links. Limit group membership to that
service. Use the original non-root service UID. Protect these files against
ACL write overrides, bind mounts, rollback and replacement by other
processes. The issuer must serialize promotion, retirement and revocation
of approved inputs with its own active operations.

* `ynx-approval-issuer-p256.v2` is byte-identical to the reviewed APK public
  asset. `approval-reviewer.v2` contains the independently pinned approval
  authority public key in the same encoding. Their public keys must differ.
* `hardware-review` contains the original external hardware qualification
  evidence, up to 1 MiB. The independent approver must have verified the
  token identity, exact provider, certificate-to-key pairing, local hardware
  origin, always-sensitive and never-extractable properties, device policy
  and current authorization before endorsing its hash. JCA opaque key
  handles alone cannot establish those properties.
* `approved-hardware.v2` is the following two-line endorsement. Replace the
  uppercase field names with the original values. No extra whitespace.
  All records are ASCII with one LF after each line. Hashes are lowercase
  SHA-256 hex. All numeric fields use positive canonical decimal.

~~~text
YNX2-HARDWARE-LOCAL-ALWAYS-SENSITIVE-NEVER-EXTRACTABLE PUBLIC_SHA REVIEWER_SHA PROVIDER ALIAS CERT_SHA EVIDENCE_SHA VERSION SIGNER UID DEV INO FROM UNTIL com.ynxweb4.wallet
ENDORSEMENT
~~~

PUBLIC_SHA, REVIEWER_SHA and EVIDENCE_SHA cover their complete files.
PROVIDER is the exact installed SunPKCS11 name including its prefix.
CERT_SHA covers the token's end-entity DER signing certificate. VERSION and
SIGNER bind the Android version code and single APK signing certificate
hash. UID, DEV and INO identify the existing service and its pre-provisioned
private `journal` directory, mode 0700. FROM and UNTIL are the deployment
UTC Unix seconds, with an exclusive upper limit. ENDORSEMENT is the
independent reviewer's DER P-256 SHA256withECDSA signature of line one
including LF, encoded as lowercase hex.

* `approved/OP` contains four lines. Line one is the **original** device
  request. Line three is the **original** signing input from the existing
  ChallengeHandoff input tool, containing the hash of line one and the
  original issuer reservation. DEPLOYMENT_SHA covers all bytes of
  `approved-hardware.v2`. APPROVAL is the independent reviewer's lowercase
  hex DER P-256 SHA256withECDSA signature over lines two and three including
  both LFs. The original challenge window must fit inside the deployment
  validity window and cannot exceed 24 hours.

~~~text
YNX2-REQUEST com.ynxweb4.wallet VERSION SIGNER ISSUER_SPKI_SHA MINIMUM INSTALL_NONCE
YNX2-APPROVE OP ACCOUNT DEPLOYMENT_SHA
YNX2-CHALLENGE REQUEST_SHA LEVEL START END RESERVED_NONCE
APPROVAL
~~~

The operator must have independently authenticated the original applicant,
approved the exact account, operation and request, and reserved the single
nonce. An approved hardware deployment alone cannot authorize a challenge.
The provider must accept the existing protected authentication path without
a software PIN. The tool rejects exportable formats, private scalar
interfaces, a different token certificate or public key and a missing
approved row. It never calls a private key encoding method.

## Persistence and limitations

Before the single JCA signing call the tool exclusively creates the original
operation archive plus request and reservation markers, forces each file
and parent directory, then reads them back. It checks the window and current
approval again before signing. A verified result is persisted before its
ready digest. Concurrent contenders cannot both claim the same operation,
request or reservation on the same original filesystem. An incomplete
claim remains blocked. Reopening checks all markers, the independently
signed original and the issuer signature. Historical recovery requires
the matching protected deployment and original journal, even if the live
request was retired.

This requires a local filesystem with correct exclusive creation and
durability, one authoritative journal across all writers and an issuer
that prevents rollback or alternative issuance outside this path. The tool
cannot make the hardware signature atomic with disk persistence. A crash
between them can leave UNKNOWN indefinitely. It grants no new signing
attempt. Hardware attestation, enrollment, confirmation and both PQ
transaction signatures remain separate.

## Public controls

~~~sh
kotlinc "$D/DeviceChallenge.kt" "$D/IssuerChallenge.kt" "$O"/*.kt "$O"/test/*.kt \
  -d "$PRIVATE/check-original.jar"
java -cp "$PRIVATE/check-original.jar:$KOTLIN_STDLIB" com.ynxweb4.wallet.CheckOriginalLedgerKt
~~~

The tests use isolated scratch files and child JVMs. They do not load
credentials, create an issuer or sign anything. They exercise file races,
interrupted writes and read-only reopen, not hardware, physical power loss,
cross-host exclusion or acceptance of a real signed operation.

## Resolve an original device challenge after a lost operation reference

In the unlocked Wallet, open **Account → Prepare device approval proof →
Check original request**. The read-only view uses the retained, signer-bound
request, including after a compatible app upgrade or an interrupted key claim.
Share just the original build and displayed SHA-256 with the verified issuer.
Never send recovery material. On an uncommissioned build, **Check device for
transfers → Check installation** displays the digest of the actual single APK
when available. A split or changed package has no full digest. The installed
digest is for comparison with the independently reviewed release only.

The original issuer must authenticate the applicant and retrieve ACCOUNT from
its own records. Using the same protected service and deployment as issuance,
provide a single ASCII line on private stdin with a final LF. REQUEST_SHA
is the unaltered installation request SHA-256 from the device. ACCOUNT is the
original authorized account binding described above. The two 64-character
lowercase hashes cannot authorize a request or transaction.

~~~text
YNX2-STATUS REQUEST_SHA ACCOUNT
~~~

~~~sh
java -jar "$PRIVATE/original.jar" status < "$PRIVATE/status.input"
~~~

This command never uses the token, signs, creates a marker or returns a
deliverable challenge. It locates the exact claim by the original request
marker, verifies the reviewer signature, account, reservation, ready record,
issuer signature and envelope. It reopens the registered deployment and
checks the original and current approval twice. Treat output as private
operator data. Compare the returned challenge input hash with the phone.

* ENTRY_MATCHED_IN_WINDOW means the exact reviewed entry was present and in
  its original time window at inspection. It does not attest live hardware,
  final authorization, token state, independent revocation or an active user.
* ENTRY_ABSENT means the retained result remains historical. Check the issuer
  withdrawal log. Configuration loss and withdrawal cannot be distinguished
  by absence alone. EXPIRED and NOT_STARTED likewise prevent use.
* Missing, ambiguous or incomplete claims and conflicting data return
  UNKNOWN. The reverse search is bounded to 262144 directory entries.
  With a larger journal, use the existing operation identifier and lookup.
  Never clear an unresolved claim or retry issuance. Even with a match,
  returning a reply requires the existing signed release delivery checks.

A first device needs a release containing the reviewed public issuer asset
before an installation request can exist. That asset binds the approved
package signer and version, not the new device key. The unsigned review data
from this command cannot fill the separate transaction registration table.
After the device proof is verified, the Auth release owner must independently
commission the approved SPKI, application storage identities, Source originals
and policy in a subsequent compatible build for that same installation.
