# SDK / Wallet legacy source preservation — WIP

This is the user-requested 2026-12-12 code closeout, based on verified project origin/main abea0a4be441cf63d26e66bef2f4d8c6c9b1d93e. It adds isolated source snapshots only. It does not merge the old runtime into the current product or activate any service.

- sdk49-fixed-v4-math: full existing text-source candidate from the original SDK /root/auth_contract_audit snapshot, version 1.3.0-pq.3.32-auth.49. All eleven original changed source/test/CI files are preserved byte-for-byte. Direct private registration and Source provenance remain unqualified; this partial candidate must not unblock release.
- legacy-wallet-dapp: DApp SDK and Wallet Web text source from 6864645bcfc0d335f9e63c42ab9385e7f7870c08. Artwork validation fix was previously tested locally; this closeout reruns no tests or build.
- dapp-optional-data: exact prior source/fixture snapshot, previously integrated by the IDE owner as 645692a. That IDE owner owns the current source and release chain.
- legacy-worktree: original saved AGENTS.md and modified Web artifact manifest. These are historical bytes, not new delivery evidence; the old 6efe directory is currently absent.

Preserved source versions: DApp SDK 0.1.0-p0.0; legacy Wallet Web 0.1.0-testnet-preview.1; SDK/Auth 1.3.0-pq.3.32-auth.49. JavaScript ESM / TypeScript, Node, React TSX DApp UI, existing C/C++/Objective-C++ native source and Go adapters are retained.

No new feature work, tests, compilation, GUI, signing, transactions, installation, deployment, main merge, remote reconfiguration, or restricted operation was performed. Previous local fixture results do not establish installed Wallet, Source/Native admission, actual authorization or finality. The complete product goal is unfinished; this line remains in closeout.

Dependency caches, archives/static libraries, generated binaries, compressed fixtures and historical screenshot evidence are excluded from this new snapshot and remain in their original locations/Git objects. See SOURCE_MANIFEST.json and EXCLUSIONS.json. Their omission means this snapshot is not asserted to be a complete standalone build graph. Existing failure tests are retained. No real account database or private receipt is included.
