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
