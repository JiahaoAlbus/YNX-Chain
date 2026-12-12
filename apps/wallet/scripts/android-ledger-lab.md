# Android observer QA

This is a separate local test app. Its package is `com.ynxweb4.wallet.observer`.
It has no INTERNET permission, transaction transport, payment action, registered
custody package or wallet deep links. Use only a disposable Wallet1212 emulator
and newly generated test accounts. Keep all generated network material private.
Neither its display nor a shell connection grants access to a real wallet.

1. Build with the existing Android toolchain in `apps/wallet/android`.

   ```sh
   ./gradlew :app:assembleObserver -PreactNativeArchitectures=arm64-v8a --max-workers=2 --no-daemon --no-parallel --offline
   adb -s "$SERIAL" install -r app/build/outputs/apk/observer/app-observer.apk
   ```

2. Launch YNX Wallet Lab QA. Use Android Settings to enroll local system
   biometrics in the disposable test profile. Create a new account, confirm
   its backup and unlock. Use Receive to copy only its public ynx1 address.
   Set PUBLIC_ADDRESS to this address. Do not supply a recovery phrase or key.
3. Use the desktop account lab launcher and matching isolated Chain
   `85a9e9eaf975358358ff5feb962daee13b4b7b2b` generator and binaries
   described in the desktop `scripts/account-lab/README.md` at commit
   `d81514fdb14c4077d4787f95f40aafce05001b01`. The approved
   launcher hash is pinned in this script and the launcher checks both node
   binary digests. Set TMPDIR to a private scratch directory with enough space
   for the validator state. Run the following from `apps/wallet`.

   ```sh
   node scripts/android-ledger-lab.mjs "$SERIAL" "$PUBLIC_ADDRESS" "$DESKTOP/scripts/account-lab/network.mjs" "$GENERATOR" "$BIN"
   ```

4. After READY, tap **Read balance and nonce** in Assets. Compare the ledger
   height, 1000 test units and nonce 0. A second fresh account should display
   absence with unknown balance and nonce. Refresh is explicit. Test the lab
   console commands `offline`, `reconnect`, `stall`, `resume`, refreshing after
   each. Check account switches, lock and cold launch. Enter `stop` to close
   this lab's bridge and validator processes.

The adb reverse socket carries three digests derived by the launcher from the
generator, followed by one GET for the same selected public address. The bridge
forwards the Gateway HTTP response without rewriting it. Only a local shell peer
is accepted. Pins are fixed for the lifetime of the app process. Restart the app
before changing labs. The check against older heights or conflicting AppHashes
is in process only. Neither an observation nor a node restart proves independent
finality. There is no fallback to a public endpoint or to a cached numeric value.
