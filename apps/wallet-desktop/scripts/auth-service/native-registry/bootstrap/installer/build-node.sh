#!/bin/sh
# Continue the public source build. The locks from the incoming service SDK
# remain unchanged. This can only produce an unapproved alternate runtime.
set -eu
umask 077
[ "$(id -u)" -ne 0 ] && [ "$(uname -sm)" = 'Darwin arm64' ] || exit 3
[ "$#" = 1 ] || exit 4
OUT=$1
case "$OUT" in /Volumes/*/YNX-large-work/wallet-role-node.*) ;; *) exit 5;; esac
[ "$(realpath "$OUT")" = "$OUT" ] || exit 6
SSL="$OUT/openssl-3.6.4"
cd "$SSL"
shasum -a 256 -c ../ssl-archive.sha256
[ -f libcrypto.a ] && [ -f libssl.a ] && [ ! -e libcrypto.dylib ] && [ ! -e libssl.dylib ] || exit 7
export HOME="$OUT/home" TMPDIR="$OUT/scratch" CLANG_MODULE_CACHE_PATH="$OUT/scratch/cache"
export PATH=/Library/Frameworks/Python.framework/Versions/3.12/bin:/usr/bin:/bin:/usr/sbin:/sbin
export LC_ALL=C LANG=C
cd "$OUT/node-v26.7.0"
# Request an external OpenSSL from configure.py. Only the two locally
# generated .a files are in that directory. Do not use pkg-config, a package
# manager path, or the official Node binary linked against 3.5.7.
if [ ! -e out ]; then
python3 configure.py --download=none --without-npm --disable-single-executable-application \
  --shared-openssl --shared-openssl-libname=ssl,crypto \
  --shared-openssl-includes="$SSL/include" --shared-openssl-libpath="$SSL" \
  --openssl-use-def-ca-store --prefix=/Library/YNXWalletRoleRuntime/node-26.7.0 > ../node-configure.log 2>&1
fi
# Existing configuration is only reusable when every source-build binding
# matches. The JSON renderer escapes non-ASCII volume names.
python3 - "$SSL" <<'CHECK'
import json, pathlib, sys
prefix=sys.argv[1]
config=json.loads(pathlib.Path('config.gypi').read_text().split('\n',1)[1])
variables=config["variables"]
defaults=config["target_defaults"]
assert defaults["include_dirs"]==[prefix+"/include"]
assert defaults["libraries"]==["-L"+prefix,"-lssl","-lcrypto"]
assert variables["node_shared_openssl"]=="true" and variables["node_prefix"]=="/Library/YNXWalletRoleRuntime/node-26.7.0"
assert "NODE_OPENSSL_CERT_STORE" in defaults["defines"]
assert "/opt/homebrew" not in str(config) and "/usr/local/" not in str(config)
mk=pathlib.Path("out/node.target.mk").read_text()
assert "-I"+prefix+"/include" in mk and "-L"+prefix in mk
CHECK
[ ! -e ../node-build.log ] || exit 10
nice -n 15 make -j2 node > ../node-build.log 2>&1
test -f out/Release/node
otool -arch arm64 -L out/Release/node > ../node-links.log
awk 'NR>1 && $1 !~ /^\/(usr\/lib|System\/Library)\// { exit 11 }' ../node-links.log
codesign --verify --strict out/Release/node
shasum -a 256 out/Release/node > ../node-archive.sha256
