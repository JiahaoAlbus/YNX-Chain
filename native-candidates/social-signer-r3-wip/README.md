# Social signer R3 source preservation — WIP

This isolated source snapshot preserves four actual Native Rust files from the five-file R3 successor. The source is incomplete and is not independently buildable. Its corresponding C/header implementation and other dependencies are absent; no replacement or permission is implied. The separately owned Go bridge is not included.

The R3 Android arm64 API 24 image was strictly linked for the original frozen graph. This snapshot alone is not that graph, an APK, a device test, or deployment. Signer output lost between signing and durable acceptance is not recoverable by this code. Preserve the original first cause, partial outcome and UNKNOWN; do not re-sign or replay. Root/Source and real device acceptance remain unproven.

The two test sources are earlier PUBLIC controlled logic harnesses with replacement types, not real signers, physical Source, crash recovery or a complete crate test. Historical controls were reported as passing; they were not rerun during this preservation.

The original crate declares AGPL-3.0-only. The accompanying license and notice are retained from the previously published Native candidate. C/header files with unconfirmed distribution rights, credentials, device data, generated binaries and runtime evidence are deliberately omitted. This snapshot does not include later unrelated WIP and does not claim those changes are complete.

Source successor patch SHA-256: `4ebec00794cbeca7a706cb077498f679c646de1c4394587115b2515eb4019371`. Original R3 strict-link handoff SHA-256: `c3a2141eda2ef96beac1ba27d8b03fba82b99b1e1c6020f5d469c6d6c24a5001`.
