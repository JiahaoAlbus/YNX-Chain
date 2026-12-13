#!/bin/bash
# Disposable native authorizations only. No contact with a public gateway.
set -euo pipefail
umask 077
probe=check.mjs
if [[ ${1:-} == --wallet-review ]]; then probe=check-wallet.mjs; shift; fi
if [[ $# != 3 || $EUID = 0 || "$2" != /* || "$3" != /* || -e "$3" || -L "$3" ]]; then
  echo "usage: bash run-isolated.sh [--wallet-review] REPO ABS_SERVICE6 NEW_PRIVATE_ABS_DIRECTORY" >&2
  exit 2
fi
src=$(cd "$(dirname "$0")" && pwd -P)
base=85a9e9eaf975358358ff5feb962daee13b4b7b2b
[[ $(git -C "$1" rev-parse --verify "$base^{commit}") = "$base" ]]
mkdir -m700 "$3"
git -C "$1" archive "$base" go.mod go.sum internal third_party/cometbft packages/wallet-auth | tar -xf - -C "$3"
mkdir -p "$3/cmd/wallet-native-registry"
cp "$src/registry_test.go" "$3/cmd/wallet-native-registry/"
export GOWORK=off GOPROXY=off GOTOOLCHAIN=go1.26.11 GOMAXPROCS=2 GOMEMLIMIT=400MiB
unset NODE_OPTIONS NODE_PATH NODE_EXTRA_CA_CERTS NODE_TLS_REJECT_UNAUTHORIZED GOFLAGS WALLET_REGISTRY_CHILD
cd "$3"
go test -mod=readonly -p 1 -c -o ./registry-check ./cmd/wallet-native-registry
WALLET_STAGE="$2" WALLET_PROBE="$src/$probe" ./registry-check -test.v -test.run='^TestNativeRegistry$'
