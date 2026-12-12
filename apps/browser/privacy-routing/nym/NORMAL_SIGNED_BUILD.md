# Select signed Nym and Tor inputs for a normal Browser build

`prepare_normal_build.py` selects Nym, Tor, or both routes in a fresh source tree
for the original Browser build. Each selected route requires its own signed
components and a reviewed receipt. This stage ends with build inputs.

The release owner supplies:

- The reviewed frozen Browser source manifest and its external SHA-256.
- Its exact `source/` tree. The Build 65 signer archive places the manifest
  under `evidence/SOURCE-INPUTS.json`, with `source/` beside `evidence/`.
- For Nym, a successful original `signed_supply_intake.py` output containing
  `RESULT.json`, `resources/` and `source-review/`, and the externally reviewed
  SHA-256 of that result. An ad-hoc executable or signature claims in JSON are
  insufficient.
- For Tor, the `candidate/` from the original `tor/signed_supply_stage.py`
  containing `RECEIPT.json`, `resources/`, and `source-review/` and the
  externally reviewed SHA-256 of that receipt.
- A fresh output path outside those input directories.

Run the updated selector from the original owner's checkout or the signer's
separate `tools/` tree. Keep its sibling Nym intake and both Tor helper modules
in their existing relative locations. The example selects both routes.

```sh
/usr/bin/python3 -B apps/browser/privacy-routing/nym/prepare_normal_build.py \
  --base-manifest /extracted/evidence/SOURCE-INPUTS.json \
  --base-manifest-sha256 EXTERNALLY_REVIEWED_SOURCE_MANIFEST_SHA256 \
  --frozen-source /extracted/source \
  --signed-intake /received/original-signed-intake \
  --intake-receipt-sha256 EXTERNALLY_REVIEWED_INTAKE_RESULT_SHA256 \
  --tor-candidate /received/original-signed-tor-stage/candidate \
  --tor-receipt-sha256 EXTERNALLY_REVIEWED_TOR_RECEIPT_SHA256 \
  --output /owned/fresh-normal-browser-build
```

For a single route, omit the two arguments for the other route. Missing or
invalid inputs for a requested route reject the entire selection. The original
build reads that route's frozen source unchanged when it was never selected.

For Nym the command checks every frozen source hash, all seven resources, the three
received source-review files against the original generator, the bfcf Mach-O
payload projection and a fresh strict Developer ID/Team/identifier/runtime/
timestamp verification of the retained signed bytes. It then copies the exact
source tree, automatically selects the three corresponding source files, and
reuses both `check_source_set()` and the normal `read_supply('nym', ...)` against
the new snapshot. It rechecks its original inputs before publishing
`BUILD-SELECTION.json` and `RESULT.json`. Failure never publishes readiness;
partial output is diagnostic material, not an accepted supply.

For Tor the pinned selection helper checks both executable payloads, current
Developer ID signatures and license coverage. Four generated source files are
selected together. The original release supply reader then checks the Tor
resources against the resulting source tree. With both receipts present the
single tree contains all seven source replacements.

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
future Browser/gate input paths and the supply arguments for each selected
route, `--nym-supply <output>/resources` and/or
`--tor-supply <output>/tor-resources`. A selected Nym runtime determines
the required application Team. The Tor supplier has its own verified Team.
The original signer must supply the real
compiled hashes, identity and reviewed filter/proof inputs to `assemble`.
A signed Nym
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
