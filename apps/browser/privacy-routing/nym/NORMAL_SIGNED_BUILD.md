# Select a signed normal Nym successor for a Browser build

`prepare_normal_build.py` connects the original signed-intake output to the
existing normal Browser build. It does not sign, compile, launch, install,
activate, enroll a profile, contact a website or grant route qualification.
The old repository and frozen candidates are never edited.

The release owner supplies:

- The reviewed frozen Browser source manifest and its external SHA-256.
- Its exact `source/` tree. A relocated archive may place the manifest under
  `evidence/BUILD61-SOURCE-INPUTS.json`, with `source/` beside `evidence/`.
- A successful original `signed_supply_intake.py` output containing
  `RESULT.json`, `resources/` and `source-review/`, and the externally reviewed
  SHA-256 of that result. An ad-hoc executable or signature claims in JSON are
  insufficient.
- A fresh output path outside those input directories.

From the extracted source or original owner's checkout:

```sh
/usr/bin/python3 -B apps/browser/privacy-routing/nym/prepare_normal_build.py \
  --base-manifest /extracted/evidence/BUILD61-SOURCE-INPUTS.json \
  --base-manifest-sha256 EXTERNALLY_REVIEWED_SOURCE_MANIFEST_SHA256 \
  --frozen-source /extracted/source \
  --signed-intake /received/original-signed-intake \
  --intake-receipt-sha256 EXTERNALLY_REVIEWED_INTAKE_RESULT_SHA256 \
  --output /owned/fresh-normal-nym-build
```

The command checks every frozen source hash, all seven resources, the three
received source-review files against the original generator, the bfcf Mach-O
payload projection and a fresh strict Developer ID/Team/identifier/runtime/
timestamp verification of the retained signed bytes. It then copies the exact
source tree, automatically selects the three corresponding source files, and
reuses both `check_source_set()` and the normal `read_supply('nym', ...)` against
the new snapshot. It rechecks its original inputs before publishing
`BUILD-SELECTION.json` and `RESULT.json`. Failure never publishes readiness;
partial output is diagnostic material, not an accepted supply.

The result's `build.argv` is an argument array for the original entry:

```text
/bin/bash <output>/source/apps/browser/scripts/build-macos-app.sh
  --prepare-reviewed-inputs <output>/normal-build
```

Use the existing release-owner resource queue/guard to execute that command.
The tool discards the manifest's original-machine command paths and arguments;
it always constructs the fixed script path inside the verified new source tree.
No copy back to an old `/Volumes/...` path and no manual three-file edit is needed.
The normal build independently checks those source files again before compiling.
Source version metadata is retained; a later approved version change remains
the original candidate owner's explicit action.

`formalAssembly` in the selection records the same snapshot's reviewed packager,
actual future Browser/gate input paths, required application Team, and
`--nym-supply <output>/resources`. The original signer must supply the real
compiled hashes, identity and reviewed filter/proof inputs to `assemble`.
This selects Nym only and does not silently add an old Tor supply. A signed Nym
runtime cannot pass the normal loader inside an ad-hoc app with a different
Team; `--build-candidate` is deliberately not the generated command. Platform,
proof-service, qualification and whole-window acceptance remain separate.

Offline controls:

```sh
/usr/bin/python3 -B apps/browser/privacy-routing/nym/tests/test_prepare_normal_build.py \
  --output /owned/fresh-controls
```

These exercise the actual build shell and Python preflight, terminating at a
compiler sentinel. Positive resource fixtures are explicitly non-executable
DATA, not signed supplies; they never publish a ready selection. No signature
verifier is mocked as successful and no compiler or vendor runs.
