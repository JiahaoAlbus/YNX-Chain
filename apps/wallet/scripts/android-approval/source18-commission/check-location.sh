#!/bin/bash
# Offline host-only control using the same Kotlin cache as the issuer tools.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
out=$(mktemp -d "${TMPDIR:-/tmp}/public-location.XXXXXXXX")
trap 'rm -rf "$out"' EXIT
cache="$HOME/.gradle/caches/modules-2/files-2.1"
libs=("$cache"/org.jetbrains.kotlin/{kotlin-stdlib,kotlin-compiler-embeddable,kotlin-script-runtime,kotlin-reflect}/2.1.20/*/*.jar "$cache"/org.jetbrains.intellij.deps/trove4j/1.0.20200330/*/*.jar "$cache"/org.jetbrains.kotlinx/kotlinx-coroutines-core-jvm/1.8.1/*/*.jar "$cache"/org.jetbrains/annotations/13.0/*/*.jar)
compiler=$(IFS=:; echo "${libs[*]}")
D=../../../android/app/src/withCustody/java/com/ynxweb4/wallet
java -Xmx300m -XX:ActiveProcessorCount=1 -Djava.io.tmpdir="$out" -cp "$compiler" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler \
  -no-stdlib -no-reflect -cp "${libs[0]}" "$D"/{DeviceChallenge,IssuerChallenge,EnrollmentLocation}.kt CheckLocation.kt -d "$out/check.jar"
java -cp "$out/check.jar:${libs[0]}" com.ynxweb4.wallet.CheckLocationKt
