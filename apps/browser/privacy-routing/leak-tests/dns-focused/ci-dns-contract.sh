#!/bin/sh
# Pure fixture link + loopback synthetic checks. No cargo/vendor build, Nym run or NE load.
set -eu
if [ "$#" -ne 3 ]; then
  echo 'Usage: ci-dns-contract.sh /absolute/fixed-release/deps /absolute/rustc /absolute/fresh-output' >&2
  exit 64
fi
case "$3" in /*) ;; *) echo 'Fresh absolute output required.' >&2; exit 64 ;; esac
if [ "$(uname -s)" != Darwin ] || [ "$(uname -m)" != arm64 ]; then
  echo 'NOT_RUN: exact cached Mach-O fixture dependencies require macOS arm64.' >&2
  exit 77
fi
dns_source_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
/usr/bin/python3 "$dns_source_dir/build-fixture.py" --deps "$1" --rustc "$2" --output "$3"
node "$dns_source_dir/run-fixture.mjs" "$3/build-receipt.json" "$3"
