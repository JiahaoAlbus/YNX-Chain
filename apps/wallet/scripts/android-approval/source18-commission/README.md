# Android Source18 operator handoff

These tools prepare unsigned public data for the existing independent owners.
They install no role, store no approval, produce no signature or registration,
and expose no API to the Wallet UI. Do not include them in a public APK.

## Physical identities before release review

The authorized Android provisioning process must already own three original
directories as the installed application UID/GID. The existing reader cannot
initialize or replace them. In that owner's private Android build, include
`DirectoryReceipt.cpp` with the Wallet module's `native/` and
`android/auth-component/` include paths. Use the same protected Android
Application Context binding and `SelectedAppDirectory.cpp`. A standalone
shell, a second app UID, a web client or an arbitrary path is insufficient.

Call `ynx::mobilepq::commission::measureInstalled(held, receipt)` on the
owner thread. `held` is a `Roles` array of three `Role{fd,locator}` entries
in Source, journal, slot order. The owner retains all three FDs. Hold the
deployment stable throughout. The routine reopens the exact
`ynx-pq-<role>-<st_dev>-<st_ino>` names relative to the real app directory.
It reads no role contents. Any nonzero directory error (9701–9708) leaves
the string empty. A zero result is a current comparison only. It is not
proof of commissioning or of the durability of any state.

The independent installer retains the original receipt and its separately
reviewed SHA-256. The receipt contains only decimal uid/gid and the three
ordered locator/device/inode triples, in the format expected by the existing
reviewed release manifest. Do not export descriptors or private data to JS,
accept a phone self-assertion, or replace an existing installation after a
mismatch. Recheck the physical identities after any process or device restart.

## Pair the retained installation request

Android supplies the credential-encrypted application root. It does not
create the three Source directories. On an eligible release the existing
foreground **Check original request** action measures that root, correlates
it to the retained request and displays a comparison digest in the native
activity. The requester need not manage the service or create directories.
The comparison concerns this observation. It neither backdates a measurement
nor authenticates the installation. Unreadable state must stay unknown.
An upgrade does not replace the request with one for today's build.

The independently authorized installer calls
`measureForRequest(held, requestSHA256, boundReceipt)` using the request hash
retained by the independent issuer. Link the same Android os43 platform
digest as used by the original private actor. A bound receipt adds
`requestSHA256` and `installationSHA256` to the nested `measurement` object.
The app and installer compute SHA-256 over these exact ASCII lines, each
including LF, decimal IDs unsigned, single spaces between numbers.

~~~text
YNX-ANDROID-REQUEST-LOCATION/v1
com.ynxweb4.wallet
<lowercase SHA-256 of the original request>
<effective uid> <effective gid> <device> <inode> <app root gid>
~~~

Compare the installation digest independently in the operator's protected
review. Keep the bound receipt and separate review digest, and retain the
nested measurement in its original compact JSON + LF representation. The
old unbound `measureInstalled` cannot stand in for this receipt. Do not
transport application paths, descriptors, request bytes or personal details
to the React client. No user or operator should retry issuance on mismatch.
The operator still needs independent authority to provision the physical
directories before this comparison. The reader never creates them.

## Original issuer inputs

Use `prepare.mjs` on the independent issuer's protected host. Process only
immutable snapshots from that owner. All outputs are unsigned. Each draft
returns role, owner, networkID, original frame, exact canonical
`bodyOriginal` Buffer and `bodySHA256`. No signing or write operation is
available. Recheck the original bytes, authority, rollback history and
deadline independently at use. Never select a signer from this output.

1. Before review, `prepareUnsigned('enrollment', request)` normalizes the
   authorized proposal. Supply `measurement` (the original Buffer),
   `measurementSHA256` (the separately held digest), `root` (original
   public bytes), `sourceId`, `profileOwner`, `currentOwner`, `subjectOwner`
   and `enrollmentWindow` with millisecond issuedAtMs/expiresAtMs. Supply the
   proposed release `plan` (uid, gid, applicationId, variant, platform,
   networkID, rootDigest, registryDigest) and `row` (source, journal, slot,
   spki, previousTimeFloor and three currentFrames). Use the three exact
   operation names even though the transaction package selects modes 1 and
   3 only. The independent Root service signs the reviewed enrollment if
   authorized. Pin the complete original signed statement, not the unsigned
   draft hash, as enrollmentDigest in the existing reviewed release.
2. For an already reviewed release use
   `prepareReviewed('profile', manifest, mode, reference, material)`.
   `manifest` is the exact reviewed Buffer. The function opens the existing
   independent review, compares manifest/header, selects only the exact
   mode/reference row and rechecks before return. This includes the request
   digest pinned in the protected YNX2-ORIGINAL comparison before and after
   preparation. With no review the result
   is `NO_INDEPENDENT_AUTH_ROOT_RELEASE`. Material contains the same root,
   measurement, separate digest, sourceId and enrollmentWindow as before,
   the new `boundReceipt` Buffer, `boundReceiptSHA256` (independent digest),
   `installationSHA256` (independent installation comparison), the approved
   `enrollment` envelope Buffer, `registeredOriginals` in
   Root, profile, current, subject order (four original Buffers), and the
   historical `originalSubject` Buffer only when required by the query row.
   `profileInput` contains instanceId, generation, minimumSequence,
   minimumFloor, issuedAtMs, expiresAtMs and `scope`, the exact
   walletMobileQualifiedV1 public metadata. The scope includes typed
   references to originals, never their secret contents. The operation
   identifier, network and account must be those of the original request.
3. For `prepareReviewed('current', manifest, mode, reference, material)`
   also supply the retained `profile` envelope Buffer and the independently
   selected `profileSHA256`, plus `currentInput` containing the actual status,
   subjectKeyVersion, executionHeight, sequence, floor, nonce and time window.
   The independent Current service owns live status and continuity. A
   historical subject version used by a query cannot stand in for the
   current subject. The head covers the canonical scope. The profile digest
   covers the full original approved profile. Do not overwrite the originals
   held by an active operation or refresh them in place. The source owner
   must serialize publication, expiry and retirement with the physical owner.

The maximum enrollment and profile lifetime is 24 hours each. A selection
has at most 120 seconds and a current observation has at most 30 seconds.
There is no automatic renewal. The existing native `verifySourceOriginals`
and full Core Source18 signatures remain mandatory. Draft comparison, file
digests or stored history cannot establish current status. The independent
issuer must also refuse absent signers, stale or revoked roles and rollback.
The exposed low-level `prepareUnsigned` formatter is for offline review
only. It cannot replace `prepareReviewed` or any authorization decision.

## Isolated controls

Run `node controls.mjs /path/to/qualified-original-successor/final-r1/source`
with a private POSIX temporary filesystem. Run `bash check-location.sh`
for the matching pure Kotlin vector with the existing local compiler cache. Controls use the pinned canonical
parser, actual name pairing and synthetic public bytes. They do not generate
a signer, signed statement, user or enrollment. The no-review control applies
to this uncommissioned source checkout. Real profile/current signing,
installation, identity, network and physical device remain unverified.
