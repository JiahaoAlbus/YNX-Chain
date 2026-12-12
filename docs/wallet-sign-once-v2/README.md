# Wallet original transaction producer V2

This directory is an offline, partial source export for a Wallet Native
integration candidate. Base commit **a59f7673f487e50d3a176bf48293e3647092e2cb**,
repository tree 293567fbf08c6257b5df980fc9bfbcfe09088493, C ABI package
tree 47406c99cf3927ab034e68248648f9a1950a5b74. Only integrate paths in
`evidence/changes.sha256` against that base. Preserve other checkout files.
The base tx_core.go SHA256 is 5665bfbdffeda886b1294798e12dd83524a5f4add01bdda96b4df488e6832e25.
The original go.mod (Go 1.26.10), go.sum, cgo V1 entry and algorithm files are
unchanged. Build and test with Go 1.26.11 on Darwin arm64. No release receipt,
approved Native image, deployment or device acceptance accompanies this source.

## Contract for the admitted Native owner

1. Keep the originally authenticated actor and the exact registered profile
   open throughout each call. Use one private 0700, local, persistent, dedicated
   operation directory. The issuer owns its creation, independent device/inode
   enrollment, access controls, non-replacement, single writer policy, loss
   detection, non-rollback guarantees and current-session checks. Pass a
   directory fd opened read-only with O_DIRECTORY, O_NOFOLLOW and O_CLOEXEC,
   plus the independently retained device/inode. Never reconstruct trust from
   the current fd or create a fresh directory on recovery. Verify path ancestry
   in the owner. Keep the fd valid until return, then close it in that owner.
2. Before signing retain a protected reference to the original application
   operation, exact public review, original canonical message, exact authorized
   policy bytes, network32, canonical owner, native chain ID, both public keys,
   key version and execution height. Use the original Wallet operation ID bytes
   from the review/reservation, 1–128 ASCII letters, digits, underscore or
   hyphen, including UUIDs. No lowercasing, new ID or live RPC reconstruction.
   Caller data does not establish a Source, current policy, approval or grant.
   Never put credentials, tokens or secret keys into the public review.
3. Only an independently new and approved operation in the original actor can
   enter YNXTransactionBatchSignOnceV2. See cmd/ynx-artifact-release-cabi/tx_original.h.
   Reserve in the original Wallet first, hold the same actor/session and
   recheck current and permission across the synchronous call. Wipe the
   original borrowed keys in the owner. Preserve both the outer return code
   and the original status and cleanup, including a successful crypto status
   followed by failed persistence. Only return 0 with original status 0,
   cleanup 2 and positive length is a fresh signer result. No result removes
   the independent completion, close, submission or recovery requirements.
4. On any existing reservation, late response, interruption or failure, keep
   UNKNOWN. Never call sign again. Cold-read through the C/C++ inline module
   consumer/ynx_wallet_original_read.h with the same protected public context.
   Add -Icmd/ynx-artifact-release-cabi to the include search path. Supply a
   separate live 98304-byte buffer. No private key, callback or RPC is used.

```c
YNXWalletObservationV2 observed =
    YNXWalletObserveOriginalV2(original_public_request, buffer, sizeof buffer);
```

Only YNX_WALLET_RETAINED_MEMBER_V2 returns public original bytes for protected
review. YNX_WALLET_RETAINED_FAILURE_V2 preserves failure and cleanup. All other
cases remain unknown. Recheck the holder and current operation before using
any result. Retain exact bytes in protected custody, wipe the working buffer
and never pass raw bytes to the renderer. This module has no sign/replay path.
A recovered result is not a completed approval, broadcast or finality.

## Failure boundaries

The existing key import verifies both public keys before the V2 exclusive
claim. V1 keeps its existing behavior. V2 uses the predecessor's operation-key
domain and exclusive op-<digest>.claim creation. No journal file is truncated,
deleted or overwritten. The claim binds the complete original input and
directory identity. After both real signatures, verification and logical
cleanup, the producer writes the original outcome, synchronizes file and
directory and closes the file before publishing a SHA256 seal. Query rechecks
the claim, seal, result, exact message and both signatures against the original
policy. Damage or absence never grants permission to retry. Only hashes,
public signed member bytes and statuses are written, never keys or raw review.

There is no proof of power-loss durability. Crashing after primitive signing
but before the complete result and seal, losing history, or ambiguous close
may prevent recovery. Keep UNKNOWN. Checksums detect accidental corruption,
not a malicious writer. Filesystem trust, a protected external record of prior
operations and original public context, anti-rollback and V1 exclusion remain
mandatory in the original Native owner. The existing V1 call cannot be used
for the same operations. No linking, SDK override or JS change is included.

## Reproduction

Use a local cache containing the dependencies. No real accounts, approval,
external network or original Wallet journal are required. Only the dedicated
probe build tag includes the in-process C ABI test driver.

```sh
GOTOOLCHAIN=go1.26.11 GOPROXY=off GOMAXPROCS=1 GOMEMLIMIT=256MiB \
go test -p 1 -mod=readonly -count=1 -tags ynx_original_cabi_probe \
  -run '^Test(Original|TransactionBatch(Core|Public|Policy|Member|Borrow|Owns))' \
  -v ./cmd/ynx-artifact-release-cabi
```

The exit tests use a fresh random synthetic keypair inside a child process.
Only public input and digest pass to the other processes. A new process
reopens the original isolated directory and reads through the C consumer.
RLIMIT_FSIZE=128 in the signing child forces a partial write after actual
signing. No host resource limit is changed.
