# Private Android directory commissioning handoff

This is a request and original-measurement reader for the deployment operator.
It never creates a directory, grants a role or signs anything. Keep it outside
the public app, JNI exports, JS, enrollment UI and Core signing binary.

## Existing authority and the missing first decision

The installation check in the native enrollment screen can show the binding
digest for an existing device request. The digest covers the original request
and the credential-encrypted app root. It does not prove account ownership,
a clean install or absence of earlier role directories. A new APK or matching
device dimensions must never reset history.

The original issuer's YNX2-APPROVE covers the operation, account reference,
deployment and hardware challenge. The current EvidenceReview comparison does
not accept the deployment or grant filesystem rights. MobileSourceMath checks
the existing Root enrollment, profile and current statements for
wallet-mobile-qualified-source-v1. The three operations are mobile.transaction,
mobile.registered-restore and mobile.original-query. None delegates first
provisioning. The selected original needs three existing physical identities.
An enrollment, transaction or restore approval cannot break that dependency.

## Before a first decision

Build Installation.cpp into the independently controlled native provisioning
component only. Use the original SelectedAppDirectory.cpp, Android Context and
platform SHA-256 implementation and the adjacent source18-commission/DirectoryReceipt.cpp.
Include the real module native/, android/auth-component/ and source18-commission/
directories. The operator must serialize ownership on the Context actor. There
is no shell entry, directory setter, grant parameter or app registration API.

The original issuer controls the four EvidenceReview lines and retains all
originals. The Root owner separately selects the deployment scope and opaque
locators. The operator must verify the Root, network, registry and software
identity independently. Supply only their public pins. In the private operator
call ynx::mobilepq::first_directory::pending(scope, packet) on that actor.
Use the original request SHA-256, EvidenceInputs.reference and the independently
observed installation digest. The source id and locators are identifiers,
never filesystem components. The request is eight printable ASCII lines with
one LF each, no CR, no trailing spaces or other bytes.

~~~text
YNX-ANDROID-FIRST-DIRECTORIES-REQUEST/v1
com.ynxweb4.wallet
REQUEST_SHA COMPARISON_SHA INSTALLATION_SHA
NETWORK_ID ROOT_SHA REGISTRY_SHA SOURCE_ID
UID GID
1 source SOURCE_LOCATOR
2 journal JOURNAL_LOCATOR
3 slot SLOT_LOCATOR
~~~

On the original issuer's protected host use the unchanged classpath and build
instructions in ../evidence-review-1219/README.md. After building review.jar
include this Java file using JDK 17. Use an empty private output directory and
the reviewed launcher. Do not include test code on the classpath.

~~~sh
javac --release 17 -cp "$CP:$PRIVATE/review.jar" -d "$OUT" \
  scripts/android-approval/first-directory-1219/FirstRequest.java
java -Xmx768m -cp "$CP:$PRIVATE/review.jar:$OUT" com.ynxweb4.wallet.FirstRequest \
  "$APK" "$REQUEST" "$DELIVERED_REPLY" "$PEM" < "$PINNED_INPUT"
~~~

PINNED_INPUT is exactly 14 ASCII lines, at most 4096 bytes. The first four
are the independent EvidenceReview compare pins (at most 2048 bytes).
Next come two independent lines, then the untrusted eight-line packet above.
Never copy a phone assertion into the first six lines.

~~~text
YNX2-DIRECTORY-SCOPE NETWORK_ID ROOT_SHA REGISTRY_SHA SOURCE_ID SOURCE_LOCATOR JOURNAL_LOCATOR SLOT_LOCATOR
YNX2-LOCATION INSTALLATION_SHA UID GID
~~~

Use nonzero lowercase SHA-256 hex and positive canonical decimal app IDs.
The reference is the original four-line EvidenceInputs correlation digest.
This commits to the signed APK, original applicant and operation, evidence,
deployment, hardware key and floor without exporting the request or device
data to JS. The program reconstructs the packet exactly and invokes the
original live compare on the four exports in the same process. No historical
or status-only mode, stored CLI output or caller assertion is accepted.
A successful exit prints the existing comparison and the pending packet
digest with DELEGATION=NOT_ESTABLISHED HISTORY=UNKNOWN. Keep the exact
packet and independent digest in the original private review record. Neither
the CLI result nor the unkeyed digest is evidence of the commissioner's will.

## Required independent service before any creation

There is no authorized first-directory issuer or consumed grant in this
source. The following are requirements for the missing owner, not new roles
or an accepted grant syntax.

1. The independent Auth/Root owner must authenticate the deployment actor,
   installation, live principal, current hardware binding, approved APK and
   subject account, and recheck revocation against the original enrollment.
   Verify the original Root and registry at the correct network and height.
   Bind an explicit separate one-time decision to the exact packet digest,
   approved installation generation, operation, lifetime, issuer and actor.
   No unsigned DATA, fixed UID or local flag may act as this decision.
2. The service needs rollback-resistant history indexed by installation,
   principal and roles across operations and generations. Require affirmative
   first-use eligibility and atomically claim all three roles before effect.
   A missing row, empty device storage, changed inode or new operation ID
   cannot establish freshness. Unknown history, existing or partial state,
   lost response and interruption require original lookup only. Do not
   enumerate an existing app, repair it or start another initialization.
3. Only an independently commissioned same-UID operator can create new
   private objects with exclusive no-replace semantics and retained parent
   and child FDs. It must durably record the original identities and each
   transition, recheck currentness and seal the exact physical receipt before
   submitting it for separate release review. A local user or normal Wallet
   process cannot grant itself this responsibility. This code never performs
   those writes.

## Existing commissioned originals only

After the independent operator obtains its own three role descriptors, pass
them to the existing commission::measureForRequest in their original order.
Save the complete bound receipt and independent digest with the request
packet digest and the three ordered device/inode pairs. Never reconstruct the
archive from current device state. Follow the existing source18-commission
release process for any later enrollment, profile or current preparation.

For a cold comparison the protected owner supplies that same Scope and
ArchivedMeasurement to first_directory::compareOriginal. This invocation owns
the app Context FD and three role FDs only for its synchronous lifetime.
Physical.openRole derives the three exact names within that parent and
checks the archived identities and owner. measureForRequest reopens them
against the same live app. The owner compares the original bound receipt
digest and checks the app again. Child FDs close before the Context owner.
Only success returns the exact original measurement bytes. An invalid archive,
identity mismatch, missing role, uncertain close or other failure returns a
9701–9708 directory error and no bytes. A successful comparison proves only
this measurement, never the service ledger, rollback history or permission.

Run bash check.sh on an unprivileged local POSIX host with the same C++17,
JDK and Kotlin cache as the existing public controls. This exercises ordinary
temporary files, the real private reader and the JVM packet comparison.
It does not simulate Android identity, access a live issuer, perform a launch,
test a phone, issue a decision or establish an authorized directory set.
