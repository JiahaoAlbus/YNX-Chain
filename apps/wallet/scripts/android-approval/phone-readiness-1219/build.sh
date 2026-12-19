#!/bin/bash
# Offline platform tools only. No device bridge, app install or keystore creation.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
root="$PWD"
sdk="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
tools="$sdk/build-tools/36.0.0"
android="$sdk/platforms/android-36/android.jar"
export JAVA_HOME="${DEVICECHECK_JDK:-/opt/homebrew/opt/openjdk@17}"
export PATH="$JAVA_HOME/bin:/usr/bin:/bin"
export JAVA_TOOL_OPTIONS="-Xmx320m -XX:ActiveProcessorCount=1 -XX:+UseSerialGC -XX:TieredStopAtLevel=1 -Duser.language=en"
pkg=com.ynxweb4.wallet.devicecheck
cert=d4e562610ecb4e304fa00ee07e7adae7da862ce108bda7bdfe933c28831f154e
key="$HOME/.android/debug.keystore"
(cd "$sdk" && shasum -a256 -c "$root/sdk.sha256")
(cd ../../../android/app/src/withCustody/java/com/ynxweb4/wallet && shasum -a256 -c "$root/wallet.sha256")
[[ -f "$key" && -O "$key" && ! -L "$key" ]]
actual=$(keytool -list -v -keystore "$key" -alias androiddebugkey -storepass android |
    awk '/SHA256:/ {gsub(/:/, "", $2); print tolower($2)}')
[[ "$actual" == "$cert" ]] || { echo "Unexpected debug certificate" >&2; exit 1; }
mkdir -p build
out=$(mktemp -d "$root/build/devicecheck.XXXXXXXX")
echo "Build output: $out"
mkdir "$out/classes" "$out/dex" "$out/test"
shasum -a256 src/*.java test/*.java test/invocations.txt AndroidManifest.xml res/drawable/check.xml build.sh sdk.sha256 wallet.sha256 > "$out/inputs.sha256"
javac --release 8 -encoding UTF-8 -d "$out/test" src/Readiness.java test/CheckReadiness.java
java -cp "$out/test" "$pkg.CheckReadiness" | tee "$out/test.log"
javac --release 8 -encoding UTF-8 -g:none -classpath "$android" -d "$out/classes" src/{Readiness,MainActivity}.java
"$tools/aapt2" compile --dir res -o "$out/res.zip"
"$tools/aapt2" link -I "$android" --manifest AndroidManifest.xml -o "$out/base.apk" "$out/res.zip"
"$tools/d8" --release --min-api 28 --lib "$android" --output "$out/dex" "$out/classes/com/ynxweb4/wallet/devicecheck/"*.class
(cd "$out/dex" && touch -t 200001010000.00 classes.dex && zip -q -X "$out/base.apk" classes.dex)
"$tools/zipalign" -P 16 4 "$out/base.apk" "$out/aligned.apk"
apk="$out/YNX-DeviceCheck-1.0.0-debug.apk"
"$tools/apksigner" sign --ks "$key" --ks-key-alias androiddebugkey --ks-pass pass:android --key-pass pass:android \
    --v1-signing-enabled false --v2-signing-enabled true --v3-signing-enabled true --v4-signing-enabled false \
    --out "$apk" "$out/aligned.apk"
"$tools/zipalign" -c -P 16 4 "$apk"
"$tools/apksigner" verify --verbose --print-certs "$apk" > "$out/signature.txt"
"$tools/aapt" dump badging "$apk" > "$out/badging.txt"
"$tools/aapt" dump xmltree "$apk" AndroidManifest.xml > "$out/manifest.txt"
"$tools/dexdump" -d "$apk" > "$out/dex.txt"
unzip -Z -1 "$apk" > "$out/entries.txt"
(
  cd "$out"
  grep -Fx 'Number of signers: 1' signature.txt
  grep -Fx "Signer #1 certificate SHA-256 digest: $cert" signature.txt
  grep -Fx 'Verified using v3 scheme (APK Signature Scheme v3): true' signature.txt
  grep -F "package: name='$pkg' versionCode='1' versionName='1.0.0-debug'" badging.txt
  grep -Fx "sdkVersion:'28'" badging.txt
  grep -Fx "targetSdkVersion:'36'" badging.txt
  grep -F "launchable-activity: name='$pkg.MainActivity'" badging.txt
  [[ "$(grep '^uses-permission' badging.txt)" == "uses-permission: name='android.permission.USE_BIOMETRIC'" ]]
  [[ "$(awk '$1=="E:" {print $2}' manifest.txt | paste -sd, -)" == 'manifest,uses-sdk,uses-permission,application,activity,intent-filter,action,category' ]]
  grep -E 'android:allowBackup.*0x0$' manifest.txt
  grep -E 'android:usesCleartextTraffic.*0x0$' manifest.txt
  [[ "$(paste -sd, entries.txt)" == 'AndroidManifest.xml,res/drawable/check.xml,resources.arsc,classes.dex' ]]
  # Compare every invoke target, including inherited Activity methods.
  awk -F'}, ' '/invoke-/{split($2,r," ");print r[1]}' dex.txt | LC_ALL=C sort -u > invocations.txt
  diff -u "$root/test/invocations.txt" invocations.txt
  grep -B1 'BiometricManager;.canAuthenticate:' dex.txt | grep -F '#int 15 '
  grep -F 'android.hardware.strongbox_keystore' dex.txt
)
shasum -a256 -c "$out/inputs.sha256"
(cd "$out" && shasum -a256 "${apk##*/}" | tee apk.sha256)
