#!/bin/bash
# Public controls only. Host filesystem fixtures, no Android process or credentials.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
out=$(mktemp -d "${TMPDIR:-/tmp}/first-directory.XXXXXXXX")
trap 'rm -rf "$out"' EXIT
L=../../../modules/ynx-pq-custody
T=../source18-commission
opts=(-std=c++17 -Wall -Wextra -Werror -I "$L/native" -I "$L/android/auth-component" -I "$L/test" -I "$T")
clang++ "${opts[@]}" -D__ANDROID__ -fsyntax-only Installation.cpp "$T/DirectoryReceipt.cpp"
clang++ "${opts[@]}" -fsanitize=address,undefined -fno-omit-frame-pointer test/Lease.PUBLIC.cpp -o "$out/lease"
mkdir "$out/parent"
"$out/lease" "$out/parent" > "$out/public"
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
  "$O/release/ReleaseHandoff.kt" "$K"/*.kt ../evidence-review-1219/EvidenceReview.kt -d "$out/review.jar"
javac --release 17 -cp "$cp:$out/review.jar" -d "$out" FirstRequest.java test/CheckRequest.java
java -Xmx128m "${java_opts[@]}" -cp "$cp:$out/review.jar:$out" com.ynxweb4.wallet.CheckRequest "$out/public"
# Exercise CLI boundary before it can reach a real issuer. Neither an earlier
# comparison message nor a fabricated location can become a live review.
printf 'COMPARISON_ONLY\n' > "$out/invalid"
if java -Xmx128m "${java_opts[@]}" -cp "$cp:$out/review.jar:$out" com.ynxweb4.wallet.FirstRequest     "$out/apk" "$out/request" "$out/reply" "$out/pem" < "$out/invalid" > "$out/stdout" 2> "$out/stderr"; then
  exit 1
else
  [[ "$?" -eq 2 && ! -s "$out/stdout" ]]
  grep -Fxq 'BLOCKED=SCOPE_OR_PACKET HISTORY=UNKNOWN PRESERVE_ORIGINALS NO_RETRY' "$out/stderr"
fi
echo 'PASS prior CLI output cannot replace original inputs.'
