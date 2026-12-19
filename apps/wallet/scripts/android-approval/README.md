# Android approval key evidence

Only the non-debuggable `com.ynxweb4.wallet` release may open the native
screen from Account. JavaScript can ask to open it and cannot provide a
request, signature, certificate or key. The activity is private. A device
must support Android Protected Confirmation on API 28 or later.

No operator asset ships by default. The reviewed operator must put **exactly
one** of the inputs below in `android/app/src/release/assets/` before signing.
Never commit an active request, operator key material, device evidence or
issuer files. Both files together disable the entry. An invalid v2 input
never falls back to v1.

## Shared signed APK, independent challenge per installation

Use `ynx-approval-issuer-p256.v2` for this mode. The release operator obtains
the independent challenge signer's **public** P-256 key via its approved
channel. It pins the original DER SPKI as 182 lowercase hex characters,
including the uncompressed point, in this exact ASCII line with one final LF.

    YNX2-ISSUER <minimum-level> <issuer-spki-hex>

Level 2 requires TEE or stronger. Level 3 requires verifiable StrongBox and
API 31 or later here. The issuer can require more protection, never less.
P-256 authenticates the offline challenge only. It confers no authority to
enroll a signer, approve an operation, dispatch a transaction or replace
either post-quantum signature.

1. In Account open device setup and choose **Save request**. Select a local
   document. Send it privately to the original issuer and compare the request
   and issuer fingerprints independently. Re-export before a challenge is
   claimed gives the same request. No private key or account credential is
   exported.
2. The issuer authenticates the applicant and original account independently,
   verifies the reviewed release and reserves a fresh 32-byte nonce for that
   one request and protection level in its own durable ledger. Reject duplicate
   applications, mismatched accounts and unrecognized releases. Never trust
   an identity asserted by a file. Use the offline tool below to prepare the
   exact signing input, then have the approved independent issuer sign those
   bytes externally. The tool does not create keys, reservations or signatures.
3. Use **Import challenge** and select the issuer's signed file. The app
   verifies the exact request, signature and validity period. Compare the
   displayed challenge fingerprint with the issuer's separate record before
   pressing **Prepare proof**. The signed envelope is retained in no-backup
   storage before the existing exclusive alias claim. Creating the hardware
   key requires a separate foreground action.
4. Use **Save certificate chain**. Certificates contain device information.
   Transfer the PEM only to the independent issuer. A successful export
   indicates neither enrollment nor authorization.

The three wire records are ASCII with one LF after **each** line. All hashes
are lowercase SHA-256 hex. The release signer is the hash of the current
single APK signing certificate in DER, obtained from Android. The install
nonce is 32 random bytes from the native app, encoded as lowercase hex.
The device request has one line.

    YNX2-REQUEST com.ynxweb4.wallet <version-code> <release-signer> <issuer-spki-hash> <minimum-level> <install-nonce>

The challenge file has two lines. The independently reserved 32-byte nonce
is hex on the wire. The issuer signs the entire first line **including LF**
using SHA256withECDSA. The second line is the lowercase hex of its DER
signature. The 10-digit UTC Unix seconds define a half-open validity period
of at most 86400 seconds.

    YNX2-CHALLENGE <request-hash> <level> <issued> <expires> <reserved-nonce>
    <signature>

The KeyStore attestation challenge is the 32-byte SHA-256 of that signed
first line. The UI shows SHA-256 of those 32 bytes. The signed envelope
binds the public app identity and installation request for transport.
The issuer must still validate the original hardware evidence and enforce
one-time consumption independently.

### Offline input and verification

Use Kotlin 2.1.20 and JDK 17 from the Wallet directory. Build tools and
private input/output paths belong outside the checkout. Use a new private
directory with unused output names. Operator inputs are never derived from
the submitted request. PUBLIC is the exact reviewed public asset, REQUEST is
the original request, VERSION and SIGNER come from the verified release,
LEVEL, START and END are the issuer's independently reserved policy and time
window, and RESERVATION is exactly 32 original binary bytes.

~~~sh
umask 077
set -euC
D=android/app/src/withCustody/java/com/ynxweb4/wallet
S=scripts/android-approval
kotlinc "$D/DeviceChallenge.kt" "$D/IssuerChallenge.kt" "$S/ChallengeHandoff.kt" \
  -include-runtime -d "$PRIVATE/handoff.jar"
set -- "$PUBLIC" "$REQUEST" "$VERSION" "$SIGNER" "$LEVEL" "$START" "$END" "$RESERVATION"
java -jar "$PRIVATE/handoff.jar" input "$@" >"$PRIVATE/original-body.txt"
~~~

Have the original signing service check and sign the exact bytes from
`original-body.txt`. Keep the private signing key in that service. DER_SIG
is its binary DER result. Retain the original inputs unchanged.

~~~sh
java -jar "$PRIVATE/handoff.jar" attach "$@" "$DER_SIG" >"$PRIVATE/challenge.txt"
java -jar "$PRIVATE/handoff.jar" verify "$@" "$PRIVATE/challenge.txt"
~~~

Only hand over a file after **both** commands succeed. Check all fingerprints
against the original transaction in the issuer's enrollment ledger. The
tool neither sends the challenge nor writes any issuer ledger, attestation
root or acceptance row. Do not use the public test vector as an asset.

## Legacy commissioning build

The existing `ynx-approval-challenge.v1` file is specific to a single
installation and must never be distributed to a cohort. The release signer
binds one independent request in a dedicated APK, as before.

    YNX1 <level> <issued-unix-seconds> <expires-unix-seconds> <64-lowercase-hex>

The final field is the original 32-byte challenge directly. There is no
runtime import in this mode.

## Recovery and acceptance

All writers use the original fixed alias. Never uninstall, replace the key,
change modes or remove files on failure. If a request is pending, retain
the same release until resolution. A changed signer or policy, a modified
claim, a mismatched attestation challenge, a missing original, or a partial
key creation blocks setup. Resolve these with the original issuer. An
existing alias is never regenerated. An already claimed v2 enrollment can
read its original evidence after an update with the same issuer, policy and
signer. The old signed request is valid for evidence recovery only. An
expired ticket cannot create a key or establish a fresh enrollment.

The PEM is untrusted evidence. The independent issuer must verify a pinned
hardware attestation root, revocation, the attested package, version and
signing certificate, verified boot, key origin and hardware enforcement
including trusted confirmation, the original unconsumed challenge, account
binding, expiry on the issuer clock and required protection. Only after
independent acceptance may the reviewed operator pin the device DER SPKI
hash in ReviewedMobileRelease. The app does not write that row. No initial
operator key, issuer service, accepted row or authenticated submission
transport is supplied by this change.

## Local regression

~~~sh
kotlinc "$D/DeviceChallenge.kt" "$D/IssuerChallenge.kt" "$S"/*.kt -d "$PRIVATE/check.jar"
kotlin -classpath "$PRIVATE/check.jar" com.ynxweb4.wallet.CheckDeviceChallengeKt
kotlin -classpath "$PRIVATE/check.jar" com.ynxweb4.wallet.CheckIssuerChallengeKt
~~~

These JVM controls cover the original v1 parser, a public P-256 known-answer
vector, exact app and device binding, negative envelopes and the attestation
challenge field. They do not attest to an installed app, a real signed
device challenge, hardware, the authenticated issuer or a live transaction.

### Confirm the installed build and recover an earlier request

Use **Check device for transfers → Check installation** to compare the local
version, APK signer certificate SHA-256, and, where supplied, the V2 issuer
SPKI SHA-256 with independent release records. This uses the installation
fields read by the request producer. An absent key cannot start enrollment.
Do not uninstall the app or clear storage to get a fresh request.

After an update with the same signer and issuer, a pending earlier request
can be compared with the original issuer's **lookup** output using **Check
original reply**. Select only the original signed envelope. The app checks
the signature and local request and shows the original dates. The check
does not import the challenge, enable enrollment on the newer build, or
establish current authorization. The V2 **Challenge input** is the SHA-256
of the signed body, as printed by issuer **inspect**. **Challenge
fingerprint** is the separate SHA-256 of the attestation challenge printed
by the handoff verifier. Never substitute either for a registration record.

## When there is no existing issuer or protected signing service

Wallet cannot complete self-enrollment from a device check. No issuer or
reviewer key is generated by Wallet, and no software key, public test vector
or copied hardware assertion is a substitute for authorized independent
custody. If those roles and the protected signing service have not been
established, enrollment and protected approval remain unavailable. Do not
borrow someone else's credentials or install test assets to remove this
restriction. Creating or restoring an account does not establish those roles.

The current package can still explain the device conditions before an
account is created. On the welcome screen select **Check device for
transfers**, or use the same check in Account. It reports the installed
build and APK identity, issuer configuration and OS-reported conditions.
Compare public release information independently. None of it is a hardware
endorsement or an enrollment result.

The same check observes only the fixed local enrollment file metadata,
without reading a request, a claim, a reply, a key or an account:

- **Files observed**: preserve Wallet data. File contents, original identity,
  approval and current status have not been verified. Do not apply again.
- **Not observed**: this check did not find those files. It does not prove
  no prior enrollment, no retained operation, a missing Keystore key, an
  empty issuer journal or permission to apply again.
- **Could not check**: keep the outcome unknown and preserve the original
  installation. Missing configuration or biometrics must not cause a reset.

A compatible issuer-configured release may expose **Check original
request** in its native account setup screen. Only that checked projection
supplies an original request digest for the issuer's read-only `status`
command. The metadata-only device check does not supply a request digest or
an account binding. Do not derive either identifier from a filename or hash.

### Responsibilities when authorized prerequisites are actually supplied

1. The issuer administrator supplies its existing protected PKCS#11 service
   and separately controlled public certificate. The independent reviewer
   verifies custody, hardware origin, identity, release scope and revocation.
   These are external decisions; the tools cannot appoint either role.
2. The release operator uses the [public pin preparation](public-review/README.md),
   [first hardware review](original/hardware/README.md), and
   [release handoff](original/release/README.md) with independently approved
   original inputs. Candidate files are not approvals and must stay out of
   the APK until that review is complete. The exact signed APK must pass the
   existing release handoff verifier before distribution.
3. The user saves the installation request from that configured package,
   compares the public fingerprints through the established channel, and
   gives the original request to the issuer. The issuer independently
   authenticates the applicant and account; the request file cannot do so.
4. The issuer obtains the independent per-operation review, runs `inspect`,
   and invokes the existing `issue` once using the reviewed digest. After
   any lost response or interruption it uses only `lookup`/`status` with the
   same operation/request and original account. UNKNOWN never permits another
   issuance. A historical lookup is not permission to deliver a challenge;
   the separate `deliver` checks require the current matching approval.
5. The user imports the exact signed challenge and compares its fingerprints
   before the separate native proof action. Exported certificates still need
   independent review. Auth's subsequent same-installation registration and
   current transaction authorization are separate prerequisites, not a result
   of the device check or proof export.

With the prerequisites absent, the verifiable positive path in this release
is viewing accurate package/device conditions and preserving local records.
It is not successful enrollment, hardware acceptance or a signed transfer.
