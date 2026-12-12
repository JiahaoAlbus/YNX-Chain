# Disposable Wallet PQ genesis preparation

For the isolated arm64 macOS acceptance lab only. This creates a fresh four-validator chain
with a finite initial-account allowlist. The sender's 1000 test units come from the actual
testnet Faucet transaction before migration. The optional receiver starts absent. Registration
requires the original device holder, approval, both signatures and a separate admission.
Neither an entry in this genesis nor a successful observation grants spending rights.

Use Go 1.26.11 and Chain 85a9e9eaf975358358ff5feb962daee13b4b7b2b, as in the parent account-lab
instructions. The source export must contain go.mod, go.sum, internal, third_party and
packages/wallet-auth. Run from apps/wallet-desktop, with LAB pointing to that isolated
Chain export and BIN to the matching reviewed binaries. No production identity or
real funds may be used. Commands assume a private local test directory.

```sh
mkdir "$LAB/cmd/wallet-pq-bootstrap"
cp scripts/account-lab/pq-bootstrap/*.go "$LAB/cmd/wallet-pq-bootstrap/"
(cd "$LAB" && export GOPROXY=off GOTOOLCHAIN=go1.26.11 GOWORK=off GOMAXPROCS=1 GOMEMLIMIT=256MiB &&
 go test -p 1 ./cmd/wallet-pq-bootstrap &&
 go build -buildvcs=false -p 1 -o generate-pq ./cmd/wallet-pq-bootstrap)
node scripts/account-lab/pq-bootstrap/check.mjs "$LAB/generate-pq"
```

The Node check uses the selected Wallet SDK and two freshly generated temporary key pairs.
It discards the keys without signing, prints a private workspace path and the public
configuration SHA256, and does not launch any processes other than the generator.
Use its output for a non-spending observation, supplying the literal reviewed hash.
Only run on a host with normal memory pressure and no conflicting ledger.
The check uses ports 41800–41812. To verify a cold restart, repeat only the observation.

```sh
node scripts/account-lab/pq-bootstrap/observe.mjs "$workspace/private" "$configSHA256" "$BIN"
```

With an actual QA profile, use only the public projection from the original selected
Wallet account. The expected JSON is the compact output of
`JSON.stringify(pqPublicBindingToRegistrationKeys(await vault.readPQProposalBinding(networkId)))`
in the existing Main-only path after selection and current-account checks. It contains
chainId, owner, algorithmVersion, pkA, pkB, in order. Never expose a selection handle to
IPC or send private material. A generator cannot prove the provenance of the public
proposal. Have the operator verify the same selected pair and independently pin the
generated genesis and state for each installed build. Use a new output path and a
free range of thirteen consecutive ports for every new network, never for recovery.

```sh
"$LAB/generate-pq" -output "$fresh" -base 41300 -sender "$publicA" -receiver "$publicB"
shasum -a 256 "$fresh/config.json"
node scripts/account-lab/run-prepared.mjs "$fresh" "$configSHA256" "$BIN"
```

Only config.json contains the app-facing loopback port and three public network pins.
Keep private validator files, logs, unbound drafts and all state outside Git and the app.
The foreground launcher verifies the original pins and checks that the sender still has
the untouched test allocation. It expects stdin commands offline, reconnect or stop.
Gateway mutations remain frozen. This launcher is for pre-registration observations, not
for after a user transaction. A production operator requires its own authenticated HTTPS
source, protected path and independent review. The original account-lab network.mjs is
unchanged. The sibling prepare.mjs is for the earlier public-address-only observation lab
and pins that original generator build. It does not prepare a PQ allowlist.

## Installed A/B check on macOS arm64 (account QA Build 5)

Use the same test-only binary inputs as the parent README, plus the built
generate-pq and two new disposable accounts. This runner drives account
creation and local key preparation only. It cannot drive any transaction
approval. A closed app is reopened with the same temporary profile, and
both original public pairs are compared against all four Genesis files.

```sh
YNX_QA_REQUIRE_MANIFEST=1 YNX_QA_REQUIRE_NATIVE=1 node scripts/qa-ynx-account.cjs \
  --bundle "$APP" --bind-pq "$LAB/generate-pq" 46905 --run-bound "$BIN"
```

Use a free loopback range of thirteen ports. To exercise upgrade, append
`--upgrade-from "$BUILD3"` with the original 0.6.10-3 app. In this case the
mnemonic account is created on Build 3, both independent key pairs on Build 5.
Only public projections go to the generator. The separate fresh-profile
mnemonic restore checks the address and read-only balance, never recovery
of an independently generated pair. The launcher strips lab configuration.
Do not export temporary validator homes, profiles, passwords or recovery words.

For the system installer, run `scripts/package-protected-account-qa.sh` with
the clean Build 5 output directory and a new absolute pkg path. It places
only the application under /Library/Application Support/YNX Wallet QA/Build5,
not any user data. It does not run a script on install or issue any identity.
After an authorized installation, run `node scripts/measure-installed-auth-image.mjs`
with the full app path on the final host. A nonzero status means the protected
file check failed. Never use staging paths or rebase a measurement to issue
a profile. Even a successful measurement is not registration or approval.
