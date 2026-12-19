# Android Wallet 84/85 · isolated HTTPS account reads and draft estimates

The current read-only checks for `com.ynxweb4.wallet` require these exact pairs.

| Variant | Code | Version name | Transport |
| --- | --- | --- | --- |
| custodyLab | 84 | `1.0.78-testnet-preview-custody-lab` | `tlsLab` |
| deviceLab | 85 | `1.0.79-testnet-preview-device-lab` | `tlsPhoneLab` |

The instructions below target a disposable Android emulator. Phones require
the [dedicated device inputs](../direct-device-1219/README.md). The current
entry checks reject 74/75 and 76/77, including mixed metadata and stale bundle markers.
The [static package inventory](../wallet-scope-1219/README.md) retains the
older pairs for inspection. No balance, nonce, height, package signature or
successful TLS check grants approval to transact.

## Targeted checks

Run from apps/wallet.

```sh
node --import tsx --test scripts/direct-ledger-1219/*.test.mjs \
  scripts/check-custody-runtime-apk.test.mjs src/secureLedger.test.ts \
  src/chain/isolatedLabAdmission.test.ts src/ledgerObservationUI.test.ts \
  src/state/isolatedTransferPreview*.test.ts \
  src/directLedger.test.ts src/chain/isolatedAccount.test.ts \
  src/state/dashboardNavigation.test.ts src/security/androidRequestCreation.test.ts \
  src/i18n/approvalReadiness.test.ts src/state/historyModalUI.test.ts
```

As in Build 62, the draft checks the selected account again only after the user
explicitly requests an estimate. It reports what would be needed to cover the
amount plus fee. The next nonce is advisory and never reserved. The check is
discarded after 30 seconds, an edit, a lifecycle transition or a new selection.
No issuer power or write path follows from this observation. The installed
VersionName and the direct pinned transport must both match.

The lab shares foreground-only package measurement and fixed-file presence checks
with release. Its own YNXApprovalInspection exposes only inspectDevice. EnrollmentStore.open
still requires release. No issuer asset, enrollment activity or device request may
be supplied by the lab. The package still links the Wallet custody module. Its
separate registration and Native approval requirements remain in force.
Local transaction records, Pay receipts and pending results
stay available. A missing or old record does not imply a failed payment.

## Read-only build inputs

Use the independently known SHA-256 of the original four-validator generator's
config.json and of the dedicated short-lived public DER leaf described in
[the existing lab instructions](../android-ledger-lab.md#pinned-https-39).
The old Build 39 and 43 leaves expired on December 17, 2026. Do not derive trust
from a Gateway response, a previous APK or the staging directory. Supply the same
reviewed split runtime, Auth and custody build flags used by the current installation.
The original arm64 V2 runtime and header must both be in RUNTIME.

```sh
node scripts/direct-ledger-1219/verify.mjs "$LAB/config.json" "$CONFIG_SHA" "$TLS/test.der" "$LEAF_SHA"
```

The owner builds `:app:assembleCustodyLab` with its existing Android inputs,
using this extra set in place of any previous observer flags.

```sh
-PreactNativeArchitectures=arm64-v8a \
"-PynxAuthMobileCoreRuntime=$RUNTIME/libynx_artifact_release.so" \
"-PynxLabRuntime=$RUNTIME" "-PynxLabConfig=$LAB/config.json" \
"-PynxLabConfigSha256=$CONFIG_SHA" "-PynxEmulatorLeaf=$TLS/test.der" \
"-PynxEmulatorLeafSha256=$LEAF_SHA"
```

The post-package control uses the original build inputs again. To check the final
signed APK offline, from apps/wallet use the same NDK, SDK build-tools directory,
generated staging directory and independent inputs.

```sh
node scripts/check-custody-runtime-apk.mjs "$APK" "$RUNTIME/libynx_artifact_release.so" \
  "$NDK" "$TOOLS" custodyLab android/app/build/generated/custodyLabLedger \
  "$LAB/config.json" "$CONFIG_SHA" "$TLS/test.der" "$LEAF_SHA"
"$TOOLS/zipalign" -c -P 16 4 "$APK"
"$TOOLS/apksigner" verify --print-certs "$APK"
```

Compare the signing certificate independently with the installed development APK
before an in-place update. A mismatch blocks that upgrade. Do not uninstall or
clear Wallet data. The version, JS markers and merged manifest checks detect a
stale package. They cannot establish a production identity.

Use only the dedicated TLS listener from the original lab instructions. The private
server key never belongs in the source tree, APK, Gradle inputs or verifier.
On the matching emulator, test Assets → Read balance and nonce for a recorded
and an absent account, then disconnect and retry. Also verify lock, account
switch, cold launch, Account → Check device for transfers, and Records → Pay
payment receipts without sending or acknowledging a payment.
