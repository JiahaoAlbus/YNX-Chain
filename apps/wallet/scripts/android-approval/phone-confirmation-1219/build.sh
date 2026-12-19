#!/bin/bash
# Offline platform tools only. No device bridge, app install or keystore creation.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
root="$PWD"
sdk="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
tools="$sdk/build-tools/36.0.0"
android="$sdk/platforms/android-36/android.jar"
export JAVA_HOME="${CONFIRMATIONCHECK_JDK:-/opt/homebrew/opt/openjdk@17}"
export PATH="$JAVA_HOME/bin:/usr/bin:/bin"
export JAVA_TOOL_OPTIONS="-Xmx320m -XX:ActiveProcessorCount=1 -XX:+UseSerialGC -XX:TieredStopAtLevel=1 -Duser.language=en"
pkg=com.ynxweb4.wallet.confirmationcheck
cert=d4e562610ecb4e304fa00ee07e7adae7da862ce108bda7bdfe933c28831f154e
key="$HOME/.android/debug.keystore"
(cd "$sdk" && shasum -a256 -c "$root/sdk.sha256")
wallet=../../../modules/ynx-pq-custody
cache="$HOME/.gradle/caches/modules-2/files-2.1"
(cd "$wallet" && shasum -a256 -c "$root/wallet.sha256")
(cd "$cache" && shasum -a256 -c "$root/kotlin.sha256")
compiler=''
while read -r hash file; do
    compiler="${compiler:+$compiler:}$cache/$file"
    case "$file" in
        org.jetbrains.kotlin/kotlin-stdlib/*) stdlib="$cache/$file";;
        org.jetbrains/annotations/*) annotations="$cache/$file";;
    esac
done < kotlin.sha256
[[ -f "$key" && -O "$key" && ! -L "$key" ]]
actual=$(keytool -list -v -keystore "$key" -alias androiddebugkey -storepass android |
    awk '/SHA256:/ {gsub(/:/, "", $2); print tolower($2)}')
[[ "$actual" == "$cert" ]] || { echo "Unexpected debug certificate" >&2; exit 1; }
mkdir -p build
out=$(mktemp -d "$root/build/confirmationcheck.XXXXXXXX")
echo "Build output: $out"
mkdir "$out/classes" "$out/dex" "$out/test"
shasum -a256 src/*.java test/*.java test/invocations.txt shrink.pro kotlin.sha256 AndroidManifest.xml res/drawable/check.xml build.sh sdk.sha256 wallet.sha256 > "$out/inputs.sha256"
java -cp "$compiler" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-stdlib -no-reflect -jvm-target 1.8 \
    -classpath "$stdlib" -d "$out/classes" "$wallet/android/src/main/java/com/ynx/wallet/pq/OriginalConfirmationPayload.kt"
cp="$out/classes:$stdlib"
javac --release 8 -encoding UTF-8 -g:none -classpath "$android:$cp" -d "$out/classes" src/{ScreenCheck,MainActivity}.java
javac --release 8 -encoding UTF-8 -classpath "$cp" -d "$out/test" test/ScreenCheckTest.java
java -cp "$out/test:$cp" "$pkg.ScreenCheckTest" | tee "$out/test.log"
"$tools/aapt2" compile --dir res -o "$out/res.zip"
"$tools/aapt2" link -I "$android" --manifest AndroidManifest.xml -o "$out/base.apk" "$out/res.zip"
jar --create --file "$out/classes.jar" -C "$out/classes" com
java -cp "$tools/lib/d8.jar" com.android.tools.r8.R8 --release --min-api 28 --thread-count 1 \
    --lib "$android" --lib "$annotations" --pg-conf shrink.pro --output "$out/dex" "$out/classes.jar" "$stdlib"
(cd "$out/dex" && touch -t 200001010000.00 classes.dex && zip -q -X "$out/base.apk" classes.dex)
"$tools/zipalign" -P 16 4 "$out/base.apk" "$out/aligned.apk"
apk="$out/YNX-ConfirmationCheck-1.0.0-debug.apk"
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
  if grep 'uses-permission' badging.txt; then exit 1; fi
  [[ "$(awk '$1=="E:" {print $2}' manifest.txt | paste -sd, -)" == 'manifest,uses-sdk,application,activity,intent-filter,action,category' ]]
  grep -E 'android:allowBackup.*0x0$' manifest.txt
  grep -E 'android:usesCleartextTraffic.*0x0$' manifest.txt
  [[ "$(paste -sd, entries.txt)" == 'AndroidManifest.xml,res/drawable/check.xml,resources.arsc,classes.dex' ]]
  # Compare every invoke target, including inherited Activity methods.
  awk -F'}, ' '/invoke-/{split($2,r," ");print r[1]}' dex.txt | LC_ALL=C sort -u > invocations.txt
  diff -u "$root/test/invocations.txt" invocations.txt
  for method in isSupported presentPrompt cancelPrompt; do
      grep -F "Landroid/security/ConfirmationPrompt;.$method:" invocations.txt
  done
  grep -F 'Lcom/ynx/wallet/pq/OriginalConfirmationPayload;.matches:' invocations.txt
  for method in onConfirmed onDismissed onCanceled onError; do
      grep -F "name          : '$method'" dex.txt
  done
  # Only the foreground click handler may issue a prompt, and exactly one call site exists.
  [[ "$(awk '/name *: /{name=$NF} /invoke-.+ConfirmationPrompt;.presentPrompt:/{print name}' dex.txt)" == "'testFromTap'" ]]
  [[ "$(awk '/name *: /{name=$NF} /invoke-.+MainActivity;.testFromTap:/{print name}' dex.txt)" == "'lambda\$buildPage\$3'" ]]
)
shasum -a256 -c "$out/inputs.sha256"
(cd "$out" && shasum -a256 "${apk##*/}" | tee apk.sha256)
