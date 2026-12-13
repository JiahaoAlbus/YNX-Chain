#!/bin/sh
# Public QA source build. Keep all intermediates outside production and never
# execute a downloaded binary, install, run signing tools or activate a role.
set -eu
umask 077
[ "$(id -u)" -ne 0 ] && [ "$(uname -sm)" = 'Darwin arm64' ] || exit 3
[ "$#" = 2 ] || exit 4
SRC=$1
OUT=$2
case "$OUT" in /Volumes/*/YNX-large-work/wallet-role-node.*) ;; *) exit 5;; esac
[ "$(realpath "$OUT")" = "$OUT" ] && [ -z "$(ls -A "$OUT")" ] || exit 6
NODE=node-v26.7.0
SSL=openssl-3.6.4
[ "$(shasum -a 256 "$SRC/$NODE.tar.xz"|cut -f1 -d' ')" = e6b182cbeeab032d1082ca4ac4fe15e3a57de691d3bde78ecf8a761fd56ee356 ] || exit 7
[ "$(shasum -a 256 "$SRC/$SSL.tar.gz"|cut -f1 -d' ')" = 9bffaa1ad1e07b354c21bd3324ec02fa15579f45a7d0494b3e74bc449b7333ef ] || exit 8
cd "$OUT"
mkdir scratch home
export HOME="$OUT/home" TMPDIR="$OUT/scratch" CLANG_MODULE_CACHE_PATH="$OUT/scratch/cache"
export PATH=/Library/Frameworks/Python.framework/Versions/3.12/bin:/usr/bin:/bin:/usr/sbin:/sbin
export LC_ALL=C LANG=C
xcrun clang --version > compiler.log
python3 --version >> compiler.log
xcrun --show-sdk-version >> compiler.log
tar -xf "$SRC/$SSL.tar.gz"
(
 cd "$SSL"
 /usr/bin/perl Configure darwin64-arm64-cc no-shared --prefix=/Library/YNXWalletRoleRuntime/openssl-3.6.4 --openssldir=/Library/YNXWalletRoleRuntime/openssl-3.6.4/trust > ../ssl-configure.log 2>&1
 nice -n 15 make -j2 build_libs > ../ssl-build.log 2>&1
 [ -f libssl.a ] && [ -f libcrypto.a ]
 shasum -a 256 libssl.a libcrypto.a > ../ssl-archive.sha256
)
tar -xf "$SRC/$NODE.tar.xz"
