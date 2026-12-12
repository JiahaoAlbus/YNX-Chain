# Android observer QA

Use only a disposable Wallet1212 Android emulator with fresh test accounts.
Versions 37, 38 and 39 share the separate package `com.ynxweb4.wallet.observer`.
All retain local biometric protection and are read-only for ledger data.
Keep the validator directory private. Never copy it into an APK or attach it
to a report. No observation grants access to a real wallet.

## Pinned HTTPS 39

Build 39 upgrades the QA package. It connects only after the user requests a
read. On Android Emulator the destination is 10.0.2.2 on the generated
Gateway port plus one. A dedicated TLS listener accepts only the bounded
committed-observation request and forwards it unchanged to the corresponding
loopback Gateway. No ADB reverse socket or system trust-store edit is needed.

A physical device has no approved endpoint in this source revision. It must
report an unknown balance and nonce without offering a read. A future device
deployment requires an independently reviewed IPv4 address, system-trusted
certificate for the fixed host, SPKI SHA-256, expiration and all three chain
digests from the issuing team. The emulator leaf and ledger do not supply any
of that authority. There is no signing, payment or submission path.

1. Use the same prepared LAB, CONFIG_SHA, RUNTIME, tools and previous APK as
   Direct 38 below. Keep the emulator server key private in a separate
   temporary directory. For example, with OpenSSL 3 and a five-day lifetime

   ~~~sh
   umask 077
   TLS=$(mktemp -d)
   openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
     -subj '/CN=YNX Android QA' -addext 'basicConstraints=critical,CA:FALSE' \
     -addext 'keyUsage=critical,digitalSignature' -addext 'extendedKeyUsage=serverAuth' \
     -addext 'subjectAltName=IP:10.0.2.2' -days 5 \
     -keyout "$TLS/test.key" -out "$TLS/test.pem"
   openssl x509 -in "$TLS/test.pem" -outform der -out "$TLS/test.der"
   LEAF_SHA=$(shasum -a 256 "$TLS/test.der" | cut -d' ' -f1)
   ~~~

2. Build and check the APK against the independent original files

   ~~~sh
   (cd android && ./gradlew :app:assembleSecure --offline --max-workers=1 \
     --no-daemon --no-parallel -PreactNativeArchitectures=arm64-v8a \
     "-PynxLabConfig=$LAB/config.json" "-PynxLabConfigSha256=$CONFIG_SHA" \
     "-PynxLabRuntime=$RUNTIME" "-PynxEmulatorLeaf=$TLS/test.der" \
     "-PynxEmulatorLeafSha256=$LEAF_SHA")
   APK=android/app/build/outputs/apk/secure/app-secure.apk
   node scripts/check-direct-ledger-apk.mjs "$APK" "$LAB/config.json" \
     "$CONFIG_SHA" "$ANDROID_HOME/build-tools/36.0.0" "$PREVIOUS_APK" "$LEAF_SHA"
   adb -s "$SERIAL" install -r "$APK"
   ~~~

3. Start the original prepared ledger in its own terminal as for Direct 38.
   In another terminal use the matching server key and empty ADB reverse list

   ~~~sh
   node scripts/android-ledger-tls.mjs "$LAB/config.json" "$CONFIG_SHA" \
     "$TLS/test.der" "$LEAF_SHA" "$TLS/test.key"
   ~~~

4. Confirm the original public address in Receive. Use Assets → Read balance
   and nonce. After stopping the TLS listener with `stop`, refresh and check
   that the old numbers disappear. With a second independently generated
   leaf and key on the listener only, check rejection before any address GET.
   Restart with the original leaf and refresh. Stop both terminals with
   `stop`. Expiration or changing the server key requires a new build.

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
