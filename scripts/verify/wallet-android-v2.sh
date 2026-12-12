#!/usr/bin/env bash
# Component only. This does not install an app or admit a device.
set -euo pipefail
umask 077
[[ $# == 2 && $1 = /* && $2 = /* && ! -e "$2" ]]
root=$(cd "$(dirname "$0")/../.." && pwd -P)
manifest="$root/scripts/verify/wallet-android-v2.sha256"
ndk="$1"
grep -Eq '^Pkg.Revision = 27\.1\.12297006$' "$ndk/source.properties"
tools="$ndk/toolchains/llvm/prebuilt/darwin-x86_64/bin"
export CC="$tools/aarch64-linux-android24-clang" CXX="$tools/aarch64-linux-android24-clang++" AR="$tools/llvm-ar"
export GOTOOLCHAIN=go1.26.11 GOOS=android GOARCH=arm64 CGO_ENABLED=1 GOWORK=off GOFLAGS= GOPROXY=off GOMAXPROCS=1 GOMEMLIMIT=256MiB
unset CGO_CFLAGS CGO_LDFLAGS CGO_CPPFLAGS CGO_CXXFLAGS
[[ "$(go env GOVERSION)" = go1.26.11 ]]
mkdir "$2"
out=$(cd "$2" && pwd -P)
mkdir "$out/src";cd "$out/src"
count=0
while read -r hash file; do
  [[ $hash =~ ^[0-9a-f]{64}$ && $file =~ ^[A-Za-z0-9_./-]+$ && $file != /* && $file != *..* ]]
  [[ ! -e $file && -f "$root/$file" && ! -L "$root/$file" ]]
  mkdir -p "$(dirname "$file")"
  cp "$root/$file" "$file"
  count=$((count+1))
done < "$manifest"
[[ $count = 63 ]]
shasum -a 256 -c "$manifest" > "$out/checked.log"
name=libynx_artifact_release.so
go build -p 1 -mod=readonly -buildvcs=false -trimpath -buildmode=c-shared \
  -ldflags="-extldflags=-Wl,-soname,$name,-z,max-page-size=16384" \
  -o "$out/$name" ./cmd/ynx-artifact-release-cabi
shasum -a 256 -c "$manifest" > "$out/after.log"
cmp "$out/checked.log" "$out/after.log"
cd "$out"
"$tools/llvm-readelf" -W -h -d -l "$name" > elf.log
grep -Eq 'Machine:[[:space:]]+AArch64' elf.log
grep -F '(SONAME)' elf.log |grep -F "[$name]"
awk '/^ *LOAD / {if ($NF!="0x4000")exit 1; n++} END{if(n<1)exit 1}' elf.log
"$tools/llvm-nm" -D --defined-only "$name" > exports.log
for symbol in YNXAuthSourceStatementVerifyV2 YNXTransactionBatchSignOnceV2 YNXTransactionBatchReadOriginalV2 YNXTransactionBatchSignV1; do
  [[ $(grep -c " T $symbol$" exports.log) = 1 ]]
done
shasum -a 256 "$name" libynx_artifact_release.h |tee hashes.log
