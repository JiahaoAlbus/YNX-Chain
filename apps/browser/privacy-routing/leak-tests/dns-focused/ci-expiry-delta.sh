#!/bin/sh
# Only the new five expiry cases; no old DNS matrix, vendor build/run, GUI or NE action.
set -eu
if [ "$#" -ne 3 ]; then
  echo 'Usage: ci-expiry-delta.sh /absolute/prior-C-build-receipt.json /absolute/vendor-release/deps /absolute/fresh-output' >&2
  exit 64
fi
if [ "$(uname -s)" != Darwin ] || [ "$(uname -m)" != arm64 ]; then
  echo 'NOT_RUN: cached exact Mach-O dependency fixture requires macOS arm64.' >&2
  exit 77
fi
expiry_source_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
/usr/bin/python3 "$expiry_source_dir/build-expiry-fixture.py" --prior-build "$1" --vendor-deps "$2" --output "$3"
node "$expiry_source_dir/run-expiry-delta.mjs" "$3/build-receipt.json" "$3"
