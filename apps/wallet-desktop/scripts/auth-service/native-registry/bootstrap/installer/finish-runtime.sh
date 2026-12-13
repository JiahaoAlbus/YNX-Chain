#!/bin/sh
# Collect the successful one-time link, probe an isolated copy and export an
# inert review package. Never install the result or activate the service.
set -eu
umask 077
[ "$#" -eq 4 ] && [ "$(id -u)" -ne 0 ] && [ "$(uname -sm)" = "Darwin arm64" ] || exit 2
SOURCE=$1
OUT=$2
JOINT=$3
WORK=$4
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
export LC_ALL=C
NODE=/opt/homebrew/Cellar/node/26.7.0/bin/node
[ "$(shasum -a 256 "$NODE"|cut -d ' ' -f1)" = 1ef99ea25fe70c9b67e7efe768ef8ee22148d3cabc703db6131b57aeb617d040 ] || exit 3
[ -f "$OUT/node-archive.sha256" ] && [ -s "$OUT/node-links.log" ] || exit 4
[ "$(stat -f '%u.%p' "$(dirname "$WORK")")" = "$(id -u).40700" ] && [ ! -e "$WORK" ] || exit 5
mkdir -m 700 "$WORK"
[ "$(realpath "$WORK")" = "$WORK" ] || exit 6
export HOME="$WORK" TMPDIR="$WORK"
"$NODE" --no-addons inspect-build.mjs probe "$SOURCE" "$OUT" "$JOINT" "$WORK/probe.json"
PIN=$(shasum -a 256 "$WORK/probe.json"|cut -d ' ' -f1)
"$NODE" --no-addons pack-runtime.mjs "$SOURCE" "$OUT" "$JOINT" "$WORK/probe.json" "$PIN" "$WORK/package"
# Check runtime support with the combined SDK in temporary custody tests.
# Only a PUBLIC unapproved local process and a throwaway wrapping key are
# used. The exact unpacked image is copied to a private path for testing.
BIN="$WORK/package/expanded/Payload/node.arm64"
HASH=$("$NODE" --no-addons -e 'console.log(JSON.parse(require("node:fs").readFileSync(process.argv[1])).executableSHA256)' "$WORK/probe.json")
[ "$(shasum -a 256 "$BIN"|cut -d ' ' -f1)" = "$HASH" ] || exit 7
mkdir -m 700 "$WORK/test"
cp "$BIN" "$WORK/test/node"
chmod 500 "$WORK/test/node"
[ "$(shasum -a 256 "$WORK/test/node"|cut -d ' ' -f1)" = "$HASH" ] || exit 8
cp -R "$JOINT/release" "$WORK/test/cold"
cp "$JOINT/UNADMITTED.json" "$WORK/test/cold/"
"$WORK/test/node" --no-global-search-paths --no-addons --disable-sigusr1 ../test.mjs "$WORK/test/cold" > "$WORK/cold.log" 2>&1
[ "$(shasum -a 256 "$WORK/test/node"|cut -d ' ' -f1)" = "$HASH" ] || exit 9
cat "$WORK/cold.log"
