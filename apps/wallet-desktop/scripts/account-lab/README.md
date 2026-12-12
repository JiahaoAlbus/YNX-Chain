# Isolated YNX account interoperability

These tools target macOS arm64. Use an isolated QA profile only. The launcher in the
account build discards ledger settings. Normal production admission, signatures and
network state are never inferred from these tests.

Use Chain commit `85a9e9eaf975358358ff5feb962daee13b4b7b2b` with its own Go module,
including internal, third_party/cometbft, packages/wallet-auth and the locked module
cache for Go 1.26.11. From apps/wallet-desktop, set CHAIN to that repository, BIN to
the matching reviewed arm64 binaries, and APP to the extracted QA application.
Use Node 26.7.0 and npm 11.19.0 for this local QA run. Playwright and jsQR must be
available to the runner. The Electron child receives a clean environment.

```sh
set -eu
lab=$(mktemp -d)
git -C "$CHAIN" archive 85a9e9eaf975358358ff5feb962daee13b4b7b2b go.mod go.sum internal third_party packages/wallet-auth | tar -x -C "$lab"
mkdir -p "$lab/cmd/wallet-account-lab" "$lab/cmd/wallet-wire-check"
cp scripts/account-lab/main.go "$lab/cmd/wallet-account-lab/"
cp scripts/account-lab/wire-check/main.go "$lab/cmd/wallet-wire-check/"
node scripts/account-lab/wire-check/check.mjs "$lab"
(cd "$lab" && GOTOOLCHAIN=go1.26.11 GOPROXY=off GOMAXPROCS=2 GOMEMLIMIT=400MiB go build -buildvcs=false -p 1 -o "$lab/generate" ./cmd/wallet-account-lab)
TMPDIR=/tmp/ node scripts/qa-ynx-account.cjs --bundle "$APP" --lab "$lab/generate" "$BIN"
```

The first command-level test creates temporary keys, signs offline and compares the
exact single-member message and both transaction hashes with Chain. It also checks
invalid signatures and policy inputs. It never publishes anything.

The UI test creates a fresh account and records the public address from its QR.
Only this address goes to the local generator. It seeds 1000 disposable test units
in migration state. Four ephemeral validators and a mutation-frozen Gateway run on
loopback. Their genesis and migration hashes come from local generation independently
of the Gateway. The app shows an observation with height and nonce. The spendable
balance stays unavailable. Cold reopen, A/B/A, restore, disconnection and reconnection
must all agree with the original account. An absent account must not show zero.
The test is not a transfer, a finality proof, production admission or Native custody.
Temporary profiles, generated validator data and any logs must remain private.
