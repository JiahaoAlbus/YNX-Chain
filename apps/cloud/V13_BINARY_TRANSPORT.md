# Cloud V13 original binary request integration

Use the reviewed V13 source, LINK V13 kit, separate LINK binary delivery and
the six-file Auth delivery. Pass absolute paths and a new output directory.
The composer uses the pinned 49719bcc5 Git object for the historical main.go.
Three arguments reproduce the 542-file source. Four select the 546-file
transport predecessor. Five assemble the 554-file integrated candidate.
An optional sixth argument selects the Auth R1 recovery directory with
SOURCE_INDEX.json digest 926d14d5debbd8c39cca955906b370017395422ad1e332b339791649e374edc1.
That successor checks the complete 554-file predecessor manifest before
replacing the three runtime files and adding two tests in a new tree.
Its read path requires the existing verified request holder. It cannot
mint a holder on a cache miss or replay an original operation.

```sh
node apps/cloud/scripts/compose-v13-link-runtime.mjs \
  "$V13_SOURCE" "$LINK_V13" "$NEW_OUTPUT" "$LINK_BINARY" "$AUTH_DIRECTORY"
cd "$NEW_OUTPUT"
tags=cloud_auth_v2,cloud_http_v5,cloud_auth_finite_get,cloud_link_finite_get,securelink_openssl,securelink_reviewed_server_tls
CGO_ENABLED=1 GOWORK=off go build -mod=readonly -tags="$tags" -o "$NEW_BINARY" ./apps/cloud/cmd/ynx-cloudd
CGO_ENABLED=1 GOWORK=off go test -mod=readonly -tags="$tags" -run 'TestIDEOriginalBinaryTransport|TestIDEProtectedTransportStartup|TestV13' ./internal/cloud ./apps/cloud/cmd/ynx-cloudd
```

The build uses the existing V13 Go toolchain, module cache and OpenSSL profile.
The binary delivery pins the original source manifest and both LINK files.
Cloud observes the same live transport before and after Principal. It never
claims the Auth cancellation handle. The included Auth adapter claims the
handle once and retains the original request context. The four-argument
predecessor still replaces the context and cannot satisfy the continuity check.

With -require-ide-deployment, the startup path checks the identity, execution
approval and finite GET verifier pins and the matching four release selections
before opening the Auth database. Live Source, listener, catalog and execution
authorization remain mandatory. The bundle contains no approved release.

For the optional offline R2 retention test set CLOUD_QA_VERIFIER_PACKAGE to the
canonical directory containing verifier-inventory.json and verifier-sdk,
CLOUD_QA_VERIFIER_NODE to the bundled macOS arm64 Node 24.19.0 executable and
CLOUD_QA_VERIFIER_INVENTORY_SHA256 to
42c242eb29b7e1c5eafedd03dfce4a5df15df23de4aa1db89137ce120020bed0.
The test opens the original verifier with the exact 224 files. The earlier
109-file package lacked both execution approval and the finite GET entry.
TLS qualification uses its own separate reviewed runtime and runner.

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

## Review intake for the original candidate

The request tool checks the exact initial development bundle, Auth and
LINK deliveries, SDK verifier and TLS inventories, IDE caller and sample.
The original application stays bound to the 554-file build. Submit changes
as separate attachments. Keep the independently selected project manifest,
reviewer credentials, signing operations and execution approvals outside
this intake. The tool never posts a deployment or accepts a decision.

```sh
node apps/cloud/scripts/v13-release-review.mjs prepare "$NEW_REQUEST" \
  "$BUNDLE" "$AUTH_DIRECTORY" "$LINK_BINARY" "$TLS_R1" "$IDE_DEVELOPER" \
  "$SDK_E11_ARCHIVE" "$INVENTORY_V2_ARTIFACT"
node apps/cloud/scripts/v13-release-review.mjs verify "$NEW_REQUEST" \
  "$BUNDLE" "$AUTH_DIRECTORY" "$LINK_BINARY" "$TLS_R1" "$IDE_DEVELOPER" \
  "$SDK_E11_ARCHIVE" "$INVENTORY_V2_ARTIFACT"
```

Run from the Cloud checkout. Both modes check source bytes against the
same pinned inputs. Preparation creates the file exclusively. Verification
only reads it. A matching digest or intake receipt conveys no approval.

Release requires both original TLS selections, the V4 receiver, the V5 root,
the SDK and native E11 profiles, a current authorized project and publisher,
and independent verification of the exact signed payload and artifact.
Preserve the original request ID through submission and read-only recovery.
A transport observation grants no authority to submit or resubmit.
