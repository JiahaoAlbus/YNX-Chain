# Bundled Nym supply and factory contract

### Normal directory-progress candidate

The original release owner receives the 1.1.88 pre-sign executable with SHA-256
`bfcf8838bf48e452917d543554c5366c750c10ccd4bd2619b5d038a10bf0a928` and its
fixed provenance set. After distribution signing, `signed_supply_intake.py`
checks the submitted Mach-O payload and the actual Developer ID signature.
It writes the seven package resources and the corresponding source inputs for review.

To select that release, the Browser owner reviews the returned
`bundled-supply-manifest.json`, `bundled-supply-schema.json` and
`BundledNymBuildPins.swift` together. The first two belong in this directory.
The Swift file belongs in `native/Sources/YNXBrowserCore/`. The normal macOS
builder checks their agreement before compiling. Its packager, DNS capability
check and native loader then use the same fixed runtime identity. The current
checked-in selection still identifies the 9cf032 build. WebKit admission and
the route filter retain their independent release and runtime checks.

This is an offline loader/plan factory, not a profile initializer, network client or isolation admission. It reuses `NymRouteLaunchPlan` and `NymRouteAdapter`. The original `runID`/`reviewedOrigin` controlled-probe contract remains unchanged. No B1/historical profile, keys, database or epoch is copied into an app.

## Exact resources

Copy the directory listed by the external `bundled-copy-recipe.json` into **each** app's `Contents/Resources/NymRuntime`: ordinary app and independent Nym helper. Helpers are self-contained and do not read their parent's resources. Exactly these six regular files are permitted:

- `manifest.json`: exact bytes of repository `bundled-supply-manifest.json`, SHA256 `7efd56feacf472240cab3bf41f5d2230612c05a28fc86680e2c967ddffc55b79`.
- `nym-socks5-client`: original immutable **YNX overlay** runtime, SHA256 `04d788aa0ed3395162fc475e4973353fa71afd4c0ce75c5e00bd36326e357248`, 21998160 bytes, thin arm64 Mach-O.
- `recovery-overlay-pin.json`: exact eleven-file before/after source pin, SHA256 `811149c9a0bbf069a9734e663051a197523341a46be8962c71102ef0ab70db7e`.
- `resume-unconfigured.patch`: SHA256 `28b6d9447563a8fd459344f97569502e3c9472c7cb826ab9a9ea905d975324a1`.
- `build-receipt.json`: original successful fixed-source build receipt, SHA256 `3edc7fcea4831aaa43f0f9399106402a966d32c1b1bc9484859237bfb780e479`.
- `LICENSE.Apache-2.0.txt`: official fixed-source `LICENSES/Apache-2.0.txt`, SHA256 `c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4`.

The manifest/schema instance contains no dynamic package identity or profile/directory authorization. It identifies base source f92749c5f45bf1fdaacb824f9796bca2d641c6f9 and the **YNX overlay**, not official original binary bytes. The raw provenance files bind archive, unchanged lock, eleven source changes, 6603-file tree and actual build. Do not regenerate/trim/reformat these pinned files. The schema file is for package tooling and is not a seventh bundled resource.

Preserve runtime bytes and its existing linker-ad-hoc signature. Do not recursively re-sign it. Sign/seal the enclosing app after copying resources. The loader separately validates outer resource seal and inner runtime signature/hash. Re-signing the runtime changes its bytes and is rejected; a future Developer ID variant needs a deliberately reviewed new artifact pin. Current QA signature identity is not Gatekeeper/notarization/platform admission.

## Trust input and caller assembly

```swift
let packagePin = try NymCodeSignatureIdentity(
    identifier: trustedReceipt.identifier,
    codeDirectoryHash: trustedReceipt.cdHash,
    teamIdentifier: trustedReceipt.teamIdentifier)
let supply = try BundledNymSupply.load(
    bundle: Bundle.main, expectedPackageIdentity: packagePin)
let dedicated = try NymDedicatedProfile(
    id: explicitProvisioningReceipt.profileID,
    configSHA256: explicitProvisioningReceipt.configSHA256)
let fresh = NymLatestDirectoryInput(
    basic: latestNormalTLSBasicBytes,
    described: latestNormalTLSDescriptionBytes,
    epoch: latestNormalTLSEpochBytes,
    receivedAt: actualRetrievalCompletionTime)
let plan = try supply.makePlan(profile: dedicated, latestDirectory: fresh, port: allocatedLoopbackPort)
// Existing reviewed probe is constructed by its owner; no synthetic default or fake admission.
let provider = NymRouteAdapter(plan: plan, probe: reviewedRunSpecificProbe)
```

`packagePin` must come from the existing verified launch/role dispatcher or a packaging-owner receipt supplied over its trusted control path. It must not come from the supply manifest, an unverified Info.plist, a page/URL, or “read this unknown app's actual signature and trust it.” Package tooling records the actual final identifier/CDHash/Team after signing outside the sealed app; embedding the final app CDHash into its own resource manifest would be circular. Each helper has its own expected package pin. Local unit fixtures deliberately generate their own QA expectation and grant no production authority.

The runtime requirement exported as `BundledNymSupply.runtimeRequirement` is:

```
identifier "nym_socks5_client-d952e04b5f9c2a28" and cdhash H"5d5a3357c20c3fd0f1a799ca0bb244a326a754f1"
```

This module verifies **static/pre-exec** identity. The parent must wire the existing `OwnedBackendAuditReader.readReviewPin(for:expectedPath:expectedSHA256:codeRequirement:)` immediately after its owned `Process.run`, before granting network admission/readiness. Pass the actual Nym child handle, `plan.executable.path`, the fixed runtime SHA and the exported requirement. A wrapper/pre-exec PID/token cannot replace it. That post-exec read is **NOT_RUN here**: this task executes no backend and changes no old lifecycle file. Reader failure must remain blocked, not converted to a synthetic pin or blamed on Team alone.

## Restricted profile and latest epoch input

Only explicit `ynx-route-bundled-<lowercase UUID>` IDs are accepted. The existing profile must already reside in the current user's `.nym/socks5-clients/` tree. Root/config/data directories must be owner-only; config, existing stores and five key files must be owner-only regular files. No symlink is followed. All nine official storage paths must point to the expected filenames inside that exact profile/data directory; client ID and config hash must match. Missing keys or gateway-registration store block. The factory checks metadata/path confinement without reading key bodies or claiming cryptographic validity; the official Nym loader remains responsible for key decoding at actual start.

Profile provisioning, permissions normalization and gateway reconciliation are separate explicit owning code. This factory does not create a profile, generate/import/copy a key, initialize/reinitialize, rewrite TOML or chmod data. Tests use only public non-key fixtures on external scratch, not real Nym identities. An absent separately provisioned profile remains a concrete input gap, not a Team requirement.

Latest directory input is caller-retrieved control-plane data, not bundle metadata. Receipt age must be -5...120 seconds. Existing directory selection verifies epoch ID/time, current assigned roles, identity/recipient binding, full pages and a five-minute startup margin; the factory does not weaken that contract. Passing cached epochs as current authorization is rejected. `makePlan` revalidates supply and profile and returns no connected/ready state. Existing adapter/probe, owned-process audit, isolation filter and real readiness acceptance remain required.

## Validation

New `BundledNymSupplyTests` cover fixed manifest/official-original/path substitution, B1 namespace rejection, confined read-only public profile fixtures, permission and symlink rejection, extra key material in resources, actual fixed runtime in a locally signed outer test app, wrong expected package identity, tampered resource seals and stale directory input. No Nym executable is run. Artifact tests use the explicitly supplied staged directory; CI without that fixture reports those two cases as skipped, not passed. The current owning run supplied it and exercised both.

Current V2 successor: see [protected Native contract](tests/PROTECTED_NATIVE_CONTRACT.md) and `protected-numeric/source-pin.json`. The current manifest is `YNX_BUNDLED_NYM_SUPPLY_V2`, runtime82d716…fab28,29-file YNX overlay,6609 source files and explicit numeric-v2 runtime contract. Old04d/11-file supply remains a preserved historical artifact, not the V2 capability. Native first-use effects and full platform isolation remain NOT_RUN/disabled; no historical identity is bundled.

## Final protected V2 successor (2026-10-31T19Z)

The authoritative final V2 supply is external `supply/nym/bundled-runtime-9cf032`, with the exact six resources in `protected-numeric-overlay/bundled-copy-recipe-v2.json`. Runtime SHA `9cf0324880bdb8d8b8909581c81b91f750174b6ff0569e4f5270426c0dacb5a6`,22280288bytes; requirement `identifier "nym_socks5_client-2d93f5f5e2100c75" and cdhash H"4b92708ce3ede1f9f2f12dfc76064d0c614b5c64"`. Manifest SHA `81f19fa99fcb9261adc42dc8e586dde3c0a4911b9fe3a3f35da447f2c48b2529`;33-file full overlay/6611 source records, actual installed-policy absolute deadlines, separate closed HTTP0.11/0.13 transports and numeric original-SNI WSS. Existing04d/7212/82d resources/evidence remain historical. All package bytes are a YNX overlay, never official original or publisher-signed distribution. Current source constants/schema/manifest must agree with this supply.

No historical profile/config/keys/database/directory is included. Actual new-hash source/CLI expiry checks passed; network QA and protected Native/NE admission remain separate. The supply receipt is immutable and records new-hash RFC as not run at freeze; a later external successor receipt can add observed results without changing packaged provenance.
