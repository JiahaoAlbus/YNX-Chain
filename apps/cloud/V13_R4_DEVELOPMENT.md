# Cloud V13 with SDK49 R4 on Darwin arm64

This integration uses the V13 recovery daemon (source index 877b7aaa, binary
2af718bd), SDK49 base 8edbfc57 plus overlay d2ff25b7, and P03 observation
b77e4961. The overlay is essential. The base lacks the IDE held-read export.
The R3 JavaScript change resolved that export but the identity addon still
lacked acquireOriginalIDEHeldSessionReadCapture. R4 builds the capture in the
same native translation unit with the original device and HTTP producer.

Use the original absolute inventory paths. The two offline probes below take
an empty, new output path. They use the exact Cloud Node 24.19.0 executable
and P03 source directory. Set SDK to the R4 successor directory and OBS to
the matching native-observation-04 directory. ROOT_REVIEW identifies the
independently measured R4 DEVELOPMENT_REVIEW.json. All binaries require
a compatible arm64 Mac (27.2 for the complete set).

```sh
env -i PATH=/usr/bin:/bin "$NODE" apps/cloud/tests/v13-native-prefix.mjs \
  "$SDK/runtime-v1/COMPLETE_PREFIX_INVENTORY.json" "$IDE" "$NEW_PREFIX"
env -i PATH=/usr/bin:/bin "$NODE" apps/cloud/tests/v13-native-load.mjs \
  "$SDK/ORIGINALS.json" "$OBS/after" "$OBS/DEVELOPMENT_OBSERVATION.json" "$NEW_PREFIX"
python3 apps/cloud/scripts/stage-v13-macos.py "$DAEMON" "$OBS" "$ROOT_REVIEW" "$NEW_SERVICE"
```

The prefix probe copies 10,048 files using the original P03 implementation.
The load probe rechecks the full prefix including native sources. Only the
nested ad-hoc signed images are loaded. Exit 2 reports missing held-session
capture. The probe does not call an acquisition or signing method. The service
packager checks all eleven observations, copies only the required OpenSSL
libraries and notices, then verifies the relocated daemon's loaded paths.
It runs the CLI help path without opening a service. Its BUILD.json records
the measured minimum OS for each binary.

The following separate local test runs a single fixed, reviewed sample with
an already installed Docker Desktop image. Use a fresh private absolute
directory accessible to Docker Desktop. The script binds no host port, reads
the exact bytes inside the container, checks the two endpoints on container
loopback, and records status, logs and exit. It removes its own exited
container. If interrupted, inspect the recorded container ID before acting.
The test never submits to a Cloud endpoint.

```sh
python3 apps/cloud/tests/v13-inventory-local.py "$ARTIFACT" "$NEW_EVIDENCE"
```

Local signatures and an independent byte comparison confer no publisher,
issuer or execution authority. Preserve the separately selected release
tables, original ledger records, operator and E11 approval requirements.
Do not enable an administrative ledger writer in the Cloud service.

## V13 R4 macOS component

For an Apple Silicon development machine, use the original pinned R4 build, bridge bundle, staged Auth tree and TLS inventory. The observed component minimum is macOS 27.2. The component has no activation scripts. It does not include the independent custodian or signer registration service.

    python3 apps/cloud/scripts/package-v13-macos.py build "$DAEMON_DIR" "$BUNDLE" "$AUTH_STAGE" "$TLS_INVENTORY" "$NEW_OUTPUT"

The historical unsigned development package can be inspected without installation. Use absolute physical paths and a new output directory. The inspector checks the exact archive before expanding it, payload, per-file modes, internal signatures, installation metadata and ownership records. A rebuild may have different archive bytes.

    python3 apps/cloud/scripts/package-v13-macos.py inspect-r4 "$ORIGINAL_PKG" "$NEW_OUTPUT"
    python3 apps/cloud/scripts/package-v13-macos.py check-installed

The last command only inspects /Library/YNXCloud/Development/v13-r4. Missing installation returns status 1. No command grants trust, signs a deployment or starts a listener.

For the offline bridge test use the inspected payload as ROOT and the public SDK deployment-v2 manifest fixture.

    "$ROOT/bin/node" apps/cloud/tests/v13-install-bridge.mjs "$ROOT" "$ARTIFACT" "$PUBLIC_VECTOR"

The inventory-v2 artifact is fixed to SHA256 a05b61ff555c796adb284b69450e8360920418b511e5bb86fded7c1a4b2b18eb. The fixture has no project authority.

## TLS review pair

The local-only successor builds a read-only TLS checker alongside the daemon. Its directory, component identifier and archive hash are separate from the original R4. Keep a new physical output path at each step. Use the original Go 1.26.10 macOS arm64 toolchain, preloaded module cache and OpenSSL 3.6.4. Set GOCACHE, TMPDIR and PKG_CONFIG_PATH before the build.

    python3 apps/cloud/scripts/build-v13-reviewed-tls.py "$V13_R1" "$LINK_TLS_INTAKE" "$PAIR"
    python3 apps/cloud/scripts/stage-v13-macos.py "$PAIR" "$OBS" "$ROOT_REVIEW" "$STAGE"
    python3 apps/cloud/scripts/package-v13-macos.py build --tls-review "$STAGE" "$BUNDLE" "$AUTH_STAGE" "$TLS_INVENTORY" "$FRESH_OUTPUT"
    python3 apps/cloud/scripts/package-v13-macos.py inspect-r4 --tls-review "$PINNED_TLS_PKG" "$FRESH_INSPECTION"

The build checks the 556-file parent, incorporates four pinned runtime sources with one replacement and excludes LINK test overlays. The stage accepts only the recorded same-build pair and checks that both private TLS libraries load from the component. The inspector expects the original 13.4.1 development archive. It does not install it. The package has no scripts, credentials, independent reviewer, ledger writer or activation.

The command bin/ynx-ide-tls-review takes no arguments. It reports public input status only. The current empty selectors yield exit 78 before any protected material is opened. An eventual zero means only that the public files match. Live identity, V4 and V5 approval, signing and deployment remain separate requirements.

## Same-instance inventory readback

Run only with the original pinned V13 R1 and cli-v2-read directories, inventory-v2
artifact, offline Go environment, local Docker and the already present pinned
image. Use a fresh private absolute output path. Preserve stdout and stderr.

    python3 apps/cloud/tests/v13-runtime-logs.py "$V13_R1" "$CLI_V2_READ" "$ARTIFACT" "$NEW_OUTPUT"

The isolated PUBLIC harness creates one disposable no-network instance. It
compares the request and runtime handle lookups against the executor and
artifact before and after the reads. It sends the original runtime Host to
the loopback Cloud handler without resolving the test domain. The four
independent API GETs diagnose every route even if the first is unavailable.
The actual receipt command runs separately and stops on its first failure.
No request submits the operation again.

Inspect readback.json together with the exit status and original output.
RuntimeURL names the tested route only. State records the executor observation,
not a successful authenticated GET. The wrapper requires the concrete
AuthIDEDeploymentV2Authority with the same original owner. The deployment
routes separately need the original finite GET owner attached to the server
catalog. The PUBLIC harness supplies neither. Preserve both failures and
the nonzero exit. Never use this harness to create a trusted owner or infer
a live deployment. The host-side IDE adapter directory and V13 reviewed
Source selections must be verified separately on the intended installation.

## Checking the four registration selections before commissioning

Use the opt-in successor to the TLS pair. The previous package and its
installation manifest remain pinned to the earlier graph. Never replace
a file in an existing package with this separate diagnostic build.

    python3 apps/cloud/scripts/build-v13-reviewed-tls.py --registration-review "$V13_R1" "$LINK_TLS" "$OUTPUT"
    "$OUTPUT/bin/ynx-cloudd" -check-ide-registrations "$PROTECTED_REFERENCE"

Use the exact release reference from the independent custodian. The reference
file contains only the three fields path, bytes and sha256 of the original
publication Source v3 release. It must be a private 0600 regular file in
a physical 0700 directory owned by the process user. Do not pass the full
startup configuration, credentials, a candidate-generated reference or an
approval to this command. It takes no other flags.

Exit 64 indicates incorrect usage. Exit 78 indicates that the checks did
not establish a match. Exit 74 indicates a report write failure. Exit 0
means the compiled static checks matched the supplied reference. The report
contains no source path or raw errors. An omitted finding does not establish
that its selection passed. A release read or parsing failure may stop the
check before it reaches any selection. The TLS pair depends on the original
V4 receiver's identity. Recheck both when that receiver changes.

The command never opens the SQL pool, starts a listener, contacts a principal
service or invokes a signer. Even a static match confers no authority.
Protected startup still requires the live owners and all existing checks.

For the original unregistered development graph only, exercise the actual
binary on isolated PUBLIC input under a physical private directory with
non-writable-by-others ancestors. This expects all four findings and never
supplies any registration.

    python3 apps/cloud/tests/v13-registration-check.py "$OUTPUT/bin/ynx-cloudd" "$NEW_PUBLIC_DIRECTORY"

## Offline macOS registration handoff

The 13.4.2 development component uses the separate registration review
pair. Keep the old 13.4 and 13.4.1 archives unchanged. This package has
ad-hoc component signatures and no package signature or activation scripts.

    python3 apps/cloud/scripts/stage-v13-macos.py "$OUTPUT" "$OBS" "$ROOT_REVIEW" "$NEW_STAGE"
    python3 apps/cloud/scripts/package-v13-macos.py build --registration-review "$NEW_STAGE" "$BUNDLE" "$AUTH_STAGE" "$TLS_INVENTORY" "$NEW_PACKAGE"
    python3 apps/cloud/scripts/package-v13-macos.py inspect-r4 --registration-review "$ORIGINAL_REGISTRATION_PKG" "$NEW_INSPECTION"
    python3 apps/cloud/tests/v13-registration-payload.py "$NEW_INSPECTION/expanded/Payload" "$TLS_INVENTORY"

The archive inspection requires the original package digest. Rebuilding
the component may change the archive bytes. The payload check verifies
the observation code on expanded files and rejects them as installed input.

Only after separately authorized installation can the custodian obtain
the public runtime file identities from the fixed host location.

    python3 apps/cloud/scripts/package-v13-macos.py check-installed --registration-review --public-runtime-inventory "$TLS_INVENTORY"

The command reads /Library/YNXCloud/Development/v13-r4-registration.
It checks the entire installed payload and holds the 111 public files
together during each observation. The report separates Node, the runner
and 109 dependencies. Preserve integer precision for device and inode.
Treat the observations as local review data only. They neither authorize
a release nor establish live credential custody. The independent reviewer
must select the installed originals, verify the Source and revoke stale
decisions after any change. Never copy expanded package identities into
registration rows.
