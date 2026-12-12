#!/bin/sh
# Only new provider epoch/closure scope policy and Swift7 compile, never OS activation.
set -eu
if [ "$#" -ne 1 ]; then
  echo 'Usage: ci-epoch-closure.sh /absolute/fresh-output-directory' >&2
  exit 64
fi
case "$1" in /*) ;; *) echo 'Absolute fresh output required.' >&2; exit 64 ;; esac
if [ "$(uname -s)" != Darwin ] || [ "$(uname -m)" != arm64 ]; then
  echo 'NOT_RUN: installed public SDK module requires macOS arm64.' >&2
  exit 77
fi
exec /usr/bin/python3 "$(dirname "$0")/build.py" --test-epoch-closure --output "$1"
