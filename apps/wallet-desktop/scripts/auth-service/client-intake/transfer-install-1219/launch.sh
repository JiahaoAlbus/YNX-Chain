#!/bin/sh
# The administrator must verify this immutable wrapper independently BEFORE
# invoking /bin/sh -f with the clean environment documented in README.md.
set -eu
set -f
umask 077
cd /
fail() { echo 'CURRENT_LAUNCH_REFUSED' >&2; exit 2; }
base='/Library/Application Support/YNX Wallet QA'
review="$base/Client Current Review"
program="$review/install.cjs"
launcher="$review/launch.sh"
node="$base/Client Intake/node"
[ "$0" = "$launcher" ] && [ "$#" -eq 9 ] || fail
[ "$(/usr/bin/id -u)" = 0 ] && [ "$(/usr/bin/id -g)" = 0 ] || fail
case "$1" in inspect|install) ;; *) fail ;; esac
for value in "$2" "$3" "$4" "$5" "$6" "$7" "$8" "$9"; do
    case "$value" in ''|*[!0-9a-f]*) fail ;; esac
    [ "${#value}" -eq 64 ] || fail
done
no_acl() {
    listing=$(/bin/ls -ldne "$1") || fail
    case "$listing" in *'
'*|??????????+*) fail ;; esac
}
for item in / /Library '/Library/Application Support' "$base" "$review" "$base/Client Intake"; do
    [ -d "$item" ] && [ ! -L "$item" ] || fail
    attrs=$(/usr/bin/stat -f '%u %Lp' "$item") || fail
    case "$attrs" in '0 '[5-7][0145][0145]) ;; *) fail ;; esac
    no_acl "$item"
done
for item in "$launcher" "$program" "$node"; do
    [ -f "$item" ] && [ ! -L "$item" ] || fail
    mode=444
    [ "$item" != "$node" ] || mode=555
    [ "$(/usr/bin/stat -f '%u %g %Lp %l' "$item")" = "0 0 $mode 1" ] || fail
    no_acl "$item"
done
digest() {
    sum=$(/usr/bin/shasum -a 256 "$1") || fail
    [ "${sum%% *}" = "$2" ] || fail
}
digest "$program" "$2"
digest "$node" af2ae32b3a2d58e945a6d7620ee1af5f89826211ffa842c10afacd88a5bf6ffd
exec /usr/bin/env -i HOME=/var/empty PATH=/usr/bin:/bin LC_ALL=C TZ=UTC \
    "$node" --no-addons --no-global-search-paths --disable-sigusr1 "$program" "$@"
