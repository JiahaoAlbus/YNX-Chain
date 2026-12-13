# Isolated issuance result retention

Build this service candidate separately from the original service6 SDK.
No original files, selectors or service approvals are modified. Use the
same Darwin arm64 build host and a new absolute output path immediately
under the current operator's private 0700 directory.

    node stage.mjs "$SERVICE6" "$RETAINED"
    node ../commissioning/assemble.mjs --retained-issuer "$RETAINED" "$REVIEW"
    node check.mjs "$RETAINED" "$PRIVATE/public-controls"

The new graph must match 18d064ef6af38dcc7ec1920eabcb9a6fab834fd7d35fb8bf5ce09a2245522a75.
Only issuer-request and issuer can be prepared with --retained-issuer.
Use ../commissioning/README.md for the actual, separately protected decision
and original dedicated roles. Never repin an old decision. Service6 remains
the default and refuses a retained graph. No issuance or current service
is selected by this build.

The one-shot SDK kernel still persists entered before signing. It now
includes the verified original envelope and its digest in the same
exclusive terminal write, after both observations and unchanged role
checks. Journal data remains private. Use the original Native reader with
the existing absolute journal directory and exact 64-hex operation marker.
The marker is SHA-256 of SDK canonical JSON containing approvalDigest,
bodySHA256 and role. Keep the output within the original protected station.

    node read.mjs "$RETAINED" "$EXISTING_JOURNAL" "$MARKER"

This returns local DATA only. A retained envelope requires separate original
signature, registration and current-policy verification before use. The CLI
cannot sign, create a journal, approve, activate or retry. Failure or an old
hash-only journal yields UNKNOWN. A crash between creating a signature and
the terminal write remains UNKNOWN. Never delete a claim or infer no signature.

The control uses the original isolated R248 public test inputs, Native journal
and separate processes. It exits immediately after each write. Its signatures
are scoped to the SDK test and never provide a live identity. The original
R243 stale hash pair is retained as a negative control. The corrected public
case uses originalHash equal to 0x followed by nativeWireHash.
