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
