# Offline first use of the Wallet V2 profile

The account QA app cannot create a signing daemon or a transaction profile. The service uses its own Unix identity and the protected base `/Library/Application Support/YNX Wallet/PQ-V2`. Run the commissioning executable only with the service stopped. Its executable and module path are fixed. The selected UID belongs to the ordinary Wallet user and must differ from the service UID.

1. The installer must verify both signed images, the registration and selected operator. Deposit the reviewed runtime, its inventory and public references. Give the daemon a local APFS directory owned by its service identity at `service/<wallet-uid>`, mode 0700. Neither an applicant nor a service client may supply a database path.
2. As the dedicated service UID run `measure` below. Separately review the folder identity, realm, registration, device, decision, consent point, network, operation and time window. A measurement is never an approval.
3. The independent installer supplies the exact authorized first-use record in the user's protected public directory as `journal-first.json`. Set PIN to its separately verified SHA-256. Run `inspect` before `initialize`. Only the latter creates the single database in the original empty directory.
4. If the initial reply is lost preserve every file, including partial state. Use `read-original` with the same UID and PIN. It can recover a complete, unused original SQLite file even after the decision window. A changed or unproven store stays unknown. Never repeat initialization or move the store aside.
5. Have the independent operator verify the exact returned selection and launch arguments, then deposit `selection.json` and use `verify-existing` before startup. This verifies an existing store and makes no new claim. The runtime independently checks live user approval and revocation.

```sh
base='/Library/Application Support/YNX Wallet/PQ-V2'
cd /
commissionProfile() {
  env -i LANG=C TZ=UTC "$base/runtime/node" --no-global-search-paths --no-addons \
    "$base/runtime/apps/wallet-desktop/scripts/auth-service/transaction-profile/commission.mjs" "$@"
}
commissionProfile measure "$WALLET_UID"
# Supply PIN only after independent approval. Choose exactly one action at a time.
# commissionProfile inspect "$WALLET_UID" "$PIN"
# commissionProfile initialize "$WALLET_UID" "$PIN"
# commissionProfile read-original "$WALLET_UID" "$PIN"
# commissionProfile verify-existing "$WALLET_UID" "$PIN"
```

The isolated controls exercise file identity, SQLite first use and a killed writer in a private temporary directory. They establish neither registration nor power-loss tolerance. Do not count a returned selection as a transaction signature.
