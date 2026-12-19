#!/bin/bash
# Offline public inputs only. Runs without a device, Gradle, a service or an APK.
set -euo pipefail
if [[ $# != 6 || "$1" != /* || "$3" != /* ]]; then
  echo 'Expected absolute config, config hash, absolute DER, DER hash, host, prefix.' >&2
  exit 2
fi
cd "$(dirname "$0")/.."
mkdir -p build
q=$(mktemp -d "$PWD/build/check.XXXXXXXX")
echo "Controls: $q"
node test/control.mjs "$@"
node prepare.mjs "$@" "$q/generated"
node --input-type=module -e 'import{deviceInputs}from "./prepare.mjs";import{writeFileSync}from"node:fs";writeFileSync(process.argv[7],deviceInputs(process.argv.slice(1,7)).binding,{flag:"wx"})' "$@" "$q/ledger.txt"
cache="$HOME/.gradle/caches/modules-2/files-2.1"
libs=("$cache"/org.jetbrains.kotlin/{kotlin-stdlib,kotlin-compiler-embeddable,kotlin-script-runtime,kotlin-reflect}/2.1.20/*/*.jar "$cache"/org.jetbrains.intellij.deps/trove4j/1.0.20200330/*/*.jar "$cache"/org.jetbrains.kotlinx/kotlinx-coroutines-core-jvm/1.8.1/*/*.jar "$cache"/org.jetbrains/annotations/13.0/*/*.jar)
compiler=$(IFS=:; echo "${libs[*]}")
kotlin() {
  java -Xmx340m -XX:+UseSerialGC -XX:ActiveProcessorCount=1 -XX:TieredStopAtLevel=1 \
    -cp "$compiler" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-stdlib -no-reflect -jvm-target 1.8 "$@"
}
kotlin -classpath "${libs[0]}" -d "$q/jvm" java/DevicePins.kt "$q/generated/java/DeviceDeployment.kt" test/DevicePinsTest.kt
java -cp "$q/jvm:${libs[0]}" com.ynxweb4.wallet.DevicePinsTestKt "$q/ledger.txt" "$q/generated/assets/isolated-leaf.sha256" "$q/generated/assets/isolated-leaf.der"

# Compile against the existing generated BuildConfig for type checks only.
# The custodyLab fallback is intentionally NOT an admitted deviceLab BuildConfig.
app=../../android/app
pre="$app/build/generated/source/buildConfig/deviceLab/com/ynxweb4/wallet/BuildConfig.java"
if [[ ! -f "$pre" ]]; then
  pre="$app/build/generated/source/buildConfig/custodyLab/com/ynxweb4/wallet/BuildConfig.java"
fi
echo "Type-checking with $pre"
sdk="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
rn=("$HOME"/.gradle/caches/9.3.1/transforms/*/transformed/react-android-0.86.0-release/jars/classes.jar)
android="$sdk/platforms/android-36/android.jar"
kotlin -classpath "${libs[0]}:${rn[0]}:$android" -d "$q/classes" "$pre" \
    "$app/src/observerCommon/java/com/ynxweb4/wallet/LedgerObserver.kt" \
    "$app/src/verifiedRuntime/java/com/ynxweb4/wallet/LabRuntime.kt" java/*.kt "$q/generated/java/DeviceDeployment.kt"
jar cf "$q/classes.jar" -C "$q/classes" com
mkdir "$q/dex"
"$sdk/build-tools/36.0.0/d8" -JXmx320m --min-api 24 --thread-count 1 --lib "$android" \
    --classpath "${libs[0]}" --classpath "${rn[0]}" --output "$q/dex" "$q/classes.jar"
node --input-type=module -e 'import {verifyDeviceDex} from "./prepare.mjs"; import {readFileSync} from "node:fs"; const receipt=verifyDeviceDex(process.argv.slice(1,7),["classes.dex"],()=>readFileSync(process.argv[7])); console.log("DEX marker only, no APK or endpoint",receipt.deploymentSHA256)' "$@" "$q/dex/classes.dex"
