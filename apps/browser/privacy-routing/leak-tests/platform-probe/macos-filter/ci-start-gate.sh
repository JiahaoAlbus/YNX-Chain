#!/bin/sh
# Existing macOS Native CI invokes this focused module; no install/activation/network.
set -eu
if [ "$#" -ne 1 ]; then
  echo 'Usage: ci-start-gate.sh /absolute/fresh-output-directory' >&2
  exit 64
fi
case "$1" in /*) ;; *) echo 'An absolute fresh output directory is required.' >&2; exit 64 ;; esac
if [ "$(uname -s)" != Darwin ] || [ "$(uname -m)" != arm64 ]; then
  echo 'NOT_RUN: this installed-SDK/owned-process module requires macOS arm64.' >&2
  exit 77
fi
exec /usr/bin/python3 "$(dirname "$0")/build.py" --test-start-gate --output "$1"
