# Fixed Arti workspace notice increment

This is source-notice evidence for the existing Arti 2.7.0 / Lyrebird 0.9.0
cohort. It does not replace executable bytes, change the running source contract,
provide signing identity, or approve release or isolation.

The pinned Arti crate has SHA256 a567e05cf614b579609d958e41b54602eea6983bccfec46d1e933a45605dd813.
Its Cargo.lock has SHA256 866b32b0fea381705308414e976d4125644c7b88772dbf508ea950369dd29689.
The root and 49 selected dependency crates publish the same VCS commit
ce8bc6e0998bd5a4efdf06dd62dce53c98ea1087 and declare MIT OR Apache-2.0.
Original MIT and Apache texts were retrieved from that exact official Tor GitLab
commit. Their Git blob identities match the directory response for that commit.
The exact README, workspace Cargo.toml, GPL-3, LGPL-3 and LGPL-and-rust discussion
are retained as well. The latter document has an exact-commit HTTPS receipt;
unlike the six root files, it was not independently matched to a directory blob.

The README's optional equix/hashx LGPL exception is preserved. Both occur in the
full lock but neither occurs in the existing 431-dependency selected target.
Coverage is for this existing target only; changing build features/target needs
its own closure. No alternative license is selected on the user's behalf.

The baseline ledger has 374 covered / 57 unknown dependencies and an unknown
root notice. The earlier exact five-package increment gives 379 / 52. This
increment includes those seven original files and seven new workspace originals:
428 / 3 dependencies, and root notice BYTES_PRESENT. The three remaining unknowns
are objc2-core-foundation 0.3.2, objc2-io-kit 0.3.2 and void 1.0.2. The objc2
publisher's licensing discussion and SPDX references are not a replacement for
full attributable original notice bytes. The void crate's MIT label is likewise
not a full notice. No generic license template is substituted.

Candidate coverage SHA256:
2431ff363af1a2fa1226a074e6cb31dfc1195207ab6e6ff55f8461342eafa8e0.
This is a third exact reviewed revision; old revisions keep their own counts.
The old rootFailureEvidence array is historical baseline evidence, preserved
verbatim; rootResolutionEvidence records the newly obtained original bytes.
Legal clearance remains UNKNOWN and the formal release license gate still
raises LicenseCoverageUnavailable because three dependencies remain unknown.

Generate a NEW directory, offline, from the original immutable inputs:

```
python3 apps/browser/privacy-routing/tor/workspace_notice_intake.py \
  PRIOR_FIVE_PACKAGE_CANDIDATE BASELINE_NOTICE_COVERAGE \
  SAVED_PRIMARY_EVIDENCE LOCKED_CRATE_CACHE ARTI_2_7_0_CRATE NEW_OUTPUT
```

The source pins all original response bytes, validates the saved exact successful
HTTPS receipts, rechecks root/lock/archive checksums and each selected crate's
VCS/workspace/license binding, and refuses a changed target set. It never fetches.

Targeted validation / CI entry, using the existing original supply and saved
public-source evidence artifacts (no host-specific default or fabricated supply):

```
python3 apps/browser/privacy-routing/tor/tests/test_workspace_notice_intake.py \
  ORIGINAL_TOR_SUPPLY NEW_OUTPUT SAVED_PRIMARY_EVIDENCE
```

To review integration, overlay ONLY the appendRecipe LICENSES files and revised
NOTICE-COVERAGE-v1.txt in a new copy of the original supply. Do not copy the
receipt into LICENSES or mutate an installed/frozen supply. `read_supply('tor',
...)` then validates all referenced bytes against the exact new ledger pin.
`read_release_tor_supply(...)` remains blocked. Signed intake can select the new
notice digest only in its reviewed source contract, after its existing real
Developer ID and payload-projection checks; recompilation still binds signed
executable identities. This increment does not change the selected contract.
