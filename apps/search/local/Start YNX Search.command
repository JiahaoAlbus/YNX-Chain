#!/bin/sh
set -eu
cd "$(dirname "$0")"
if command -v node >/dev/null 2>&1; then
  node_bin=$(command -v node)
elif [ -x /opt/homebrew/bin/node ]; then
  node_bin=/opt/homebrew/bin/node
elif [ -x /usr/local/bin/node ]; then
  node_bin=/usr/local/bin/node
else
  echo 'YNX Search 需要 Node.js 20.11 或更高版本。' >&2
  exit 1
fi
exec "$node_bin" apps/search/scripts/start-local.mjs --bundled-docs "$@"
