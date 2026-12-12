# Private Wallet service commissioning

This offline tool prepares source for the existing Auth operator. It never
issues a credential or opens the role key files. Run it using Node 26.7.0
and OpenSSL 3.6.4 with a fresh private output directory for each call.

    node assemble.mjs "$STAGE" "$OUTPUT"
    YNX_SERVICE6_TEST_STAGE="$STAGE" node --test assembly.test.mjs

The first invocation writes only REVIEW.json. Its inputs.stamp.digest binds
all files of the 181c076a committed-role service build. The same digest is
required on the independent selection. The native pins are intentionally
specific to the reviewed arm64 administrative build. A rebuild with new
bytes needs a new review. These are not the daemon private service plugin.

The independent operator's offline build invocation is

    node assemble.mjs "$STAGE" "$OUTPUT" "$REVIEWED_FILE" "$REVIEWED_SHA256"

Use the original reviewed canonical JSON bytes and the separately approved
file SHA-256. The file and its ancestors must be root owned and protected.
The outer fields are version (1), sdkDigest, mode and request. No flag,
HTTP parameter or environment setting installs them into a running service.
Every referenced publicOriginal is the original commissioning tuple
(path, device, inode, uid, gid, mode, bytes, sha256). It is held and
rechecked with the original SDK. The SDK accepts a single-link root-owned
public original with mode 0400, 0444 or 0600 and a protected path. The
manifest, registry, role and instance records used by the listener instead
have the service UID and mode 0600 as required by its original verifier.
Never send the references, records, generated candidate files or request
bytes to a public repository.

## Independent device source

For issuer-request, issuer and current, request contains node (origin, spki,
nativeChainId), root (publicOriginal), policy (the original device source
policy), registrations (root, profile, current, subject, each an independent
canonical inner policy publicOriginal), registrationWindow (notBeforeMs and
expiresAtMs, at most 30000 ms) and action. The node needs an independently
pinned HTTPS origin. Runtime revalidation still requires four complete
authoritative producer envelopes at the same committed checkpoint. The
review window does not replace any live check.

1. For issuer-request, action has role (enrollment or profile), enrollment
   (null for enrollment, signed publicOriginal for profile) and body
   (unsigned device statement publicOriginal). The role verifier checks the
   actual source body against the four registrations. Submit request.bytes
   and REVIEW.json to the independent issuance approver. Neither the decision
   nor its lifetime is populated by this tool.
2. For issuer, repeat with the same operation and include action.approval
   (original approved publicOriginal with root-owned ancestors), roleKeys
   (A and B protected references only) and journalPath. Each key reference is
   path, device, inode, uid, gid, mode string 0600, bytes and sha256. Keep
   private key contents exclusively at the original custodian. The issuer
   uses scripts/ynx-auth-source-issue.mjs without arguments on the approved
   release. Preserve the returned original immediately. The original SDK
   issuance journal stores only its hash. An interrupted attempt is UNKNOWN,
   and a new journal must not be used to repeat it.
3. For current, action has enrollment (publicOriginal), profiles (one to 32
   signed publicOriginals with the same four-role registration snapshot) and
   currentKeys (protected A/B references). Each profile must include the
   actual runtimeImageBindingV1. Enrollment and profile signatures are both
   checked by the SDK. The resulting original service table supplies
   loadOriginalAuthSourceCurrentService before the Gateway starts listening.
4. For transition, request has source (the complete current request) and
   decision (publicOriginal). This is a separate independent operator
   decision with version 1, sourceId, profileDigest, status, sequence, floor,
   head, previousDigest, issuedAtMs, expiresAtMs and journalPath. Use the
   reviewed profile head and earliest sequence listed in the current review.
   Only the first transition may be active with an empty previousDigest.
   Revoked and retired require the exact preceding active journal digest
   and the next sequence. Use a dedicated stable attempt journal distinct
   from the signed current history. The administrative command
   scripts/ynx-auth-source-transition.mjs has no arguments and must run
   under the original exclusive owner while the daemon is offline. It
   reserves the operation before mutation and hands back only the verified
   original signed transition. A nonempty attempt journal blocks a repeat,
   even after failure. Missing prior data never justifies a new operation.

## Separate private Developer listener

For observer-request the request has roleSource (rootPath, rootDigest,
rolePath, roleDigest), instanceSource (rootPath, rootDigest,
gatewayManifestPath, gatewayManifestDigest, registryPath,
registryFileDigest) and instance (registrationId, instanceId,
currentReference, bindAddress, bindPort, issuedAtMs, expiresAtMs).
The publisher role must be signed and registered for the exact registry.
Submit request.bytes to the separate runtime instance authority. For
observer, supply the same inputs and add instancePath and instanceDigest
to instanceSource. Its signature, reviewed binding and host lifetime must
match. No publisher permission is inferred from the socket. For gateway,
request has observer and source, containing both reviewed requests together.
Only the real SDK host can recheck the live handler, socket and role.
The private daemon also needs the registered original-private-daemon
selection and same-build original-auth-identity.node.

## Release boundary

The output is valid for review only when the process succeeds and REVIEW.json
exists. Each .candidate file targets its listed original relative path under
packages/wallet-auth. Use the before SHA-256 (or verified absence for a new
file) and the after SHA-256 during independent source review. Integrate only
the specific approved mode into a fresh service source tree. Regenerate
the normal runtime inventories and obtain original release approval before
deployment. Never reuse the unmodified manifests, install these files into
the user-facing Wallet, or co-locate issuer and daemon key references.
Run the approved scripts/ynx-wallet-gatewayd.mjs with the original service
state and exactly the reviewed loopback listener. Public TLS termination,
SPKI, source-current, role verification, application admission and actual
device authorization remain independent requirements. Service shutdown
failure is not evidence of successful deployment.
