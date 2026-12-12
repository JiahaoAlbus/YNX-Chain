# Android observer QA

Use only a disposable Wallet1212 Android emulator with fresh test accounts.
Versions 37 and 38 share the separate package `com.ynxweb4.wallet.observer`.
Both retain local biometric protection and are read-only for ledger data.
Keep the validator directory private. Never copy it into an APK or attach it
to a report. No observation grants access to a real wallet.

## Direct 38

This emulator build connects to the host loopback alias 10.0.2.2 with a
fixed port and three hashes obtained offline from the four-validator
generator. There is no reverse socket, DNS lookup, redirect, endpoint
discovery or public fallback. The lab uses local HTTP for public test
addresses only. The three hashes identify the configured snapshot family.
They do not authenticate a process on the host or prove independent finality.
Use only on an isolated test machine. The manifest requests INTERNET for
local TCP, limits platform cleartext to this host and omits platform TLS
roots. The faucet module refuses lab applications.

1. Use the matching desktop scripts/account-lab prepared launcher and
   Chain 85a9e9eaf975358358ff5feb962daee13b4b7b2b binaries. Prepare a
   fresh private LAB directory with the disposable account's public 0x
   address. Obtain CONFIG_SHA from the original generator handoff.
2. Set RUNTIME to the directory containing the reviewed arm64 V2 library
   and header. The build checks both original hashes, required exports,
   architecture and 16 KiB segments. Use the same development certificate
   as the installed 37 package. From apps/wallet run

   ~~~sh
   (cd android && ./gradlew :app:assembleDirect --offline --max-workers=1 \
     --no-daemon --no-parallel -PreactNativeArchitectures=arm64-v8a \
     "-PynxLabConfig=$LAB/config.json" "-PynxLabConfigSha256=$CONFIG_SHA" \
     "-PynxLabRuntime=$RUNTIME")
   APK=android/app/build/outputs/apk/direct/app-direct.apk
   node scripts/check-direct-ledger-apk.mjs "$APK" "$LAB/config.json" \
     "$CONFIG_SHA" "$ANDROID_HOME/build-tools/36.0.0" "$PREVIOUS_APK"
   adb -s "$SERIAL" install -r "$APK"
   node "$(realpath "$DESKTOP/scripts/account-lab/run-prepared.mjs")" "$LAB" "$CONFIG_SHA" "$BIN"
   ~~~

3. After READY, use Assets → Read balance and nonce. Compare balance,
   nonce and height with the same original Gateway. Switch to an unrecorded
   test account. Verify unknown balance and nonce. Test offline, reconnect
   and stop using the lab console. A changed deployment requires a rebuild.
4. A successful read requires the original packaged V2 bytes and dynamic
   loading of the read/verify exports. Neither export is invoked for an
   account observation. No registration, approval, signature, original
   operation recovery or finality is inferred. The production custody
   module and transaction methods are not registered in either lab build.

## ADB observer 37

This variant has no INTERNET permission and uses an ADB reverse socket.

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
