# Cloud V13 original binary request integration

Build from the reviewed V13 source, LINK V13 kit and separate LINK binary delivery.
Pass absolute paths and a new output directory. The original three arguments
alone reproduce the historical 542-file source without this change.

```sh
node apps/cloud/scripts/compose-v13-link-runtime.mjs \
  "$V13_SOURCE" "$LINK_V13" "$NEW_OUTPUT" "$LINK_BINARY"
cd "$NEW_OUTPUT"
tags=cloud_auth_v2,cloud_http_v5,cloud_auth_finite_get,cloud_link_finite_get,securelink_openssl,securelink_reviewed_server_tls
CGO_ENABLED=1 GOWORK=off go build -mod=readonly -tags="$tags" -o "$NEW_BINARY" ./apps/cloud/cmd/ynx-cloudd
CGO_ENABLED=1 GOWORK=off go test -mod=readonly -tags="$tags" -run 'TestIDEOriginalBinaryTransport|TestIDEProtectedTransportStartup' ./internal/cloud ./apps/cloud/cmd/ynx-cloudd
```

The build uses the existing V13 Go toolchain, module cache and OpenSSL profile.
The binary delivery pins the original source manifest and both LINK files.
Cloud observes the same live transport before and after Principal. It never
claims the Auth cancellation handle. Auth must consume its own original
ClaimOriginalCloudBinaryCapture once, retain the original request context
and drain its own resources. The prior Auth adapter replaces the context
and cannot satisfy the new continuity check. Keep that path closed until the
matching Auth release is supplied.

For the separate live transport test only, create a Go overlay with two
absolute destination keys under NEW_OUTPUT. Point
internal/cloud/ide_binary_link_mtls_test.go to the Cloud tree's
apps/cloud/tests/ide_binary_link_mtls_test.go and
internal/securelink/original_server_tls_public_fixture.go to LINK_BINARY's
qa/internal/securelink/original_server_tls_public_fixture.go. Run

```sh
CGO_ENABLED=1 GOWORK=off go test -race -mod=readonly -overlay="$QA_OVERLAY" \
  -tags="$tags,securelink_public_server_tls_test,cloud_link_binary_qa" \
  -run TestIDEOriginalBinaryTransport ./internal/cloud
```

The local test listener supplies a fixed unapproved POST over mutual TLS.
The consumer uses a denying counter to observe entry into Principal. Never
include these test flags or the overlay in a product binary.

Release requires both original TLS selections, the V4 receiver, the V5 root,
the SDK and native E11 profiles, a current authorized project and publisher,
and independent verification of the exact signed payload and artifact.
Preserve the original request ID through submission and read-only recovery.
A transport observation grants no authority to submit or resubmit.
