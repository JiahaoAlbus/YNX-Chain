#!/bin/bash
# Internal testing only. There is no privileged install script, signing key,
# registration data, postinstall or auto-launch in this package.
set -euo pipefail
test "$(uname -s)" = Darwin
test $# -eq 2 || { echo "Expected clean Build 6 output and absolute new pkg filename" >&2; exit 64; }
root=$(cd "$1" && pwd -P)
out=$2
[[ "$out" = /*.pkg && ! -e "$out" && ! -L "$out" ]]
app="$root/YNX Wallet Account QA.app"
test -d "$app" && test ! -L "$app"
test "$(/usr/bin/plutil -extract CFBundleVersion raw "$app/Contents/Info.plist")" = 6
test "$(/usr/bin/plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist")" = com.ynxweb4.wallet.accountqa
test -z "$(find "$root" -mindepth 1 -maxdepth 1 ! -name 'YNX Wallet Account QA.app' -print -quit)"
test -z "$(find "$root" ! -type l \( -perm +022 -o -perm +6000 \) -print -quit)"
cd "$(dirname "$0")/.."
node --input-type=module - "$app/Contents/Resources" <<'JS'
import {checkQaSdkBytes,checkQaLinks,verifyQaScope} from './scripts/build-local-account-qa.mjs';
import {verifyInstalledDevNative} from './scripts/install-dev-native-component.mjs';
import {verifyInstalledAuthClosure} from './scripts/install-wallet-auth-closure.mjs';
const r=process.argv[2];
checkQaLinks(r);
checkQaSdkBytes(r+'/packages/wallet-auth');
verifyQaScope(r+'/apps/wallet-desktop');
verifyInstalledAuthClosure(r+'/packages/wallet-auth');
verifyInstalledDevNative(r+'/apps/wallet-desktop/native');
JS
# Versioned, non-relocatable. No replacement of ~/Applications, /Applications
# or any user's wallet profile. Never use --ownership preserve.
work=$(mktemp -d "${TMPDIR:-/tmp}/ynx-pkg.XXXXXXXX")
# The scratch parent is private. The installed version directory must be
# traversable by the unprivileged app after ownership is assigned to root.
mkdir -m 755 "$work/payload"
/usr/bin/ditto "$app" "$work/payload/YNX Wallet Account QA.app"
root=$work/payload
/usr/bin/pkgbuild --analyze --root "$root" "$work/bundles.plist"
/usr/bin/plutil -insert 0.BundleIsRelocatable -bool NO "$work/bundles.plist"
/usr/bin/pkgbuild --root "$root" --component-plist "$work/bundles.plist" \
  --ownership recommended --identifier com.ynxweb4.wallet.accountqa.internal.build6 \
  --version 0.6.10.6 --install-location '/Library/Application Support/YNX Wallet QA/Build6' "$out"
/usr/sbin/pkgutil --expand "$out" "$work/check"
/usr/bin/lsbom "$work/check/Bom" | /usr/bin/awk -F '\t' '
 $1=="." && $2=="40755" && $3=="0/0" {root=1}
 $2 ~ /^4/ && ($2!="40755" || $3!="0/0") {bad=1}
 $2 ~ /^10/ && $3!="0/0" {bad=1}
 $2 ~ /^10/ && $2 !~ /^100(644|755)$/ && !($2=="100754" && $1 ~ /\/node_modules\/qrcode\/lib\/core\/(\._)?(version|error-correction-code)\.js$/) {bad=1}
 END {exit (!root || bad)}'
/usr/bin/shasum -a 256 "$out"
