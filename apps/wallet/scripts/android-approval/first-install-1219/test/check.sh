#!/bin/bash
# Run in the offline development checkout, never under the service classpath.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
mkdir -p build
out=$(mktemp -d "$PWD/build/control.XXXXXXXX")
echo "Control directory: $out"
cache="$HOME/.gradle/caches/modules-2/files-2.1"
libs=("$cache"/org.jetbrains.kotlin/{kotlin-stdlib,kotlin-compiler-embeddable,kotlin-script-runtime,kotlin-reflect}/2.1.20/*/*.jar "$cache"/org.jetbrains.intellij.deps/trove4j/1.0.20200330/*/*.jar "$cache"/org.jetbrains.kotlinx/kotlinx-coroutines-core-jvm/1.8.1/*/*.jar "$cache"/org.jetbrains/annotations/13.0/*/*.jar)
compiler=$(IFS=:; echo "${libs[*]}")
bc=("$cache"/org.bouncycastle/bcprov-jdk18on/1.79/*/*.jar)
gson=("$cache"/com.google.code.gson/gson/2.11.0/*/*.jar)
apk="${ANDROID_HOME:-$HOME/Library/Android/sdk}/build-tools/36.0.0/lib/apksigner.jar"
verify() {
  local digest
  digest=$(shasum -a 256 "$1" | cut -c1-64)
  [[ "$digest" == "$2" ]] || { echo 'Unverified dependency' >&2; exit 2; }
}
verify "$apk" 3716d9311e55d2b0918a2fd9d54ba9e406c5f6abeea700b287f11259bc163dec
verify "${bc[0]}" 0d81ecc3124536b539bce9aa3fe9621b7f84c9cee371b635a5b31c78b79ab1da
verify "${gson[0]}" 57928d6e5a6edeb2abd3770a8f95ba44dce45f3b23b7a9dc2b309c581552a78b
cp="${libs[0]}:$apk:${bc[0]}:${gson[0]}"
D=../../../android/app/src/withCustody/java/com/ynxweb4/wallet
O=../original
K=../../../modules/ynx-pq-custody/android/auth-component/commissioning
java_opts=("-Djava.io.tmpdir=$out" -XX:+UseSerialGC -XX:ActiveProcessorCount=1 -XX:TieredStopAtLevel=1)
compile() {
  java -Xmx320m "${java_opts[@]}" -cp "$compiler" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler \
    -no-stdlib -no-reflect -jvm-target 17 "$@"
}
compile -cp "$cp" "$D/DeviceChallenge.kt" "$D/IssuerChallenge.kt" "$O/OriginalLedger.kt" \
  "$O/ReviewedIssuer.kt" "$O/RequestStatus.kt" "$O/IssuerPreflight.kt" ../public-review/PublicPins.kt \
  "$O/release/ReleaseHandoff.kt" "$K"/*.kt ../first-commission-1219/SnapshotHandoff.kt FirstInstall.kt -d "$out/compare.jar"
printf '%s\n' "$cp:$out/compare.jar" > "$out/classpath"
compile -cp "$cp:$out/compare.jar" -Xfriend-paths="$out/compare.jar" test/CheckFirstInstall.kt -d "$out/control.jar"
java -Xmx768m "${java_opts[@]}" -cp "$cp:$out/compare.jar:$out/control.jar" com.ynxweb4.wallet.CheckFirstInstallKt "$@"
