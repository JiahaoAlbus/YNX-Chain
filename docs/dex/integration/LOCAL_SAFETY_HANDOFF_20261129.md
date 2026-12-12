# DEX local integration status — 2026-11-29

This is a **local, uncommitted candidate**, not a deployment or a replacement
for prior release evidence. Worktree branch `codex/finance-exchange-xmldom-owner-20260912`,
base `beb1473e96b4333fa5edb6a6929ddb5cb128e42c`. Exact release provenance,
installed artifacts and current public endpoint behavior have not been verified
by this handoff.

## Consumer-visible boundaries

- EVM position reads fail closed if EVM events exist: historic LP transfers may
  be absent, and a liquidity burn recipient is not necessarily the LP owner.
  New transfer events are recorded, but there is no proven complete backfill or
  production balance projection. Empty local state is not proof of zero holdings.
- Wallet callbacks use a local IndexedDB once-selection before POST. Entered,
  old unmarked and partial records remain UNKNOWN; no automatic resend or
  replacement is authorized. A local transaction hash is unverified and is not
  a receipt. Browser data can be cleared or rolled back and does not provide
  cross-device or protected-owner guarantees. A matching HTTP response is not
  accepted as an authenticated original outcome, so the local record remains.
- The web page requires a same-origin Chain REST path; its existing CSP allows
  only same-origin connections while the current fallback URL is cross-origin.
  No production proxy or release route is supplied here. Wallet review must stay
  unavailable until the original Chain/hosting owners provide and verify it.
- The local `internal/api` account response wraps its account and its single-pool
  endpoint returns a bare pool. The `internal/bftgateway` uses different list
  envelopes and its BFT pool/event types lack the block hash expected by this
  indexer. These are source observations, not a statement about deployed APIs.
  The candidate Wallet consumer can parse the observed account and pool wrapper
  variants and checks the returned account identity, but this is not a verified
  deployed provider, an authenticated source, or a same-origin route.
  Do not fill missing identities from display data or fabricate a block hash.
- Native indexer snapshots turn stale at poll entry and on failed polling;
  event-derived HTTP reads and native token reads are serialized with the
  poll and refused until a recent successful local observation. The separate
  snapshot endpoint can still return an explicitly stale copy. Desktop/local
  race controls cover in-flight upstream failure and later recovery. This does
  not make the separately fetched upstream assets, pools and events an atomic
  authenticated chain snapshot. Before writing, the candidate additionally
  checks that each pool's assets were observed and that its last observed pool
  event matches its transaction, block and update time; unexpected event types,
  asset disagreement and descending per-pool heights are refused. Synthetic
  mixed-read controls preserve the original file and exercise later recovery.
  A later native observation must also reproduce all previously stored native
  original events exactly; missing or changed originals leave the file intact
  and the market stale. Native pools and spot ratios come from the current
  guarded pool observation, not the ordering of synthetic sync rows; synthetic
  sync rows are excluded from transaction listings and event counts. These
  checks cannot detect an event omitted before its first local observation.
- Local native token metadata now uses `observed-unverified-chain-native-testnet`
  rather than claiming an authenticated registry; the matching Web consumer and
  visible warning were updated together. EVM market observations likewise carry
  an explicit unverified-source warning. Health reports local availability
  separately from `sourceAuthenticated:false` and `snapshotCoverageProven:false`.
  The metadata label is a candidate contract change, not a deployed source.
- EVM RPC and Wallet introspection readers reject bodies over their limits even
  if the bounded prefix is valid JSON; controlled oversized-prefix tests cover
  both. This does not authenticate either upstream.
  This detects only those inconsistencies and cannot prove omitted events or a
  common committed source. A source snapshot/coverage contract remains needed
  from Chain. The EVM candidate has an
  in-process poll/read gate, not a separately authenticated source-health
  contract. Cross-file EVM cursor/store crash consistency,
  multi-process coordination, and anti-rollback remain unresolved. Version-1
  unbound and version-2/3 old-decoder cursor files are rejected and retained;
  version 4 identifies ordered decoding and static-fee observation. No migration of old originals
  is supplied: do not delete them or silently reindex to bypass the rejection.
  The local candidate records a pending rewind before changing the event file;
  a targeted child-process termination test covers restart after intent and
  after event rewind. This does not establish power-loss durability or atomicity
  of all cursor/store updates.
- The normal DEX daemon now holds local advisory writer locks on its resolved
  state path and, when EVM is configured, its cursor path. A second cooperating
  local daemon fails closed; shutdown keeps the locks through polling and HTTP
  handler drain. Controlled process tests cover path aliases, simultaneous
  owners, child exit and an in-flight HTTP body. Linux/macOS have the local lock
  implementation; other platforms compile with an explicit not-supplied error.
  This assumes an owner-controlled, non-replaced local directory and working
  filesystem lock semantics. Uncooperative writers, multiple hosts, rollback,
  cross-file atomicity and distributed/multi-instance storage remain unsolved.
- The normal native position page now consumes an account-scoped
  `/v1/account/lp-balances` observation from the original pool share maps.
  Missing maps, invalid or duplicate account aliases, negative balances and a
  share-total mismatch make it unavailable. The UI explicitly says the source
  is unverified and history incomplete; the public snapshot omits the account
  map. History-shaped position and Finance reads are refused for the configured
  native poller until complete history is supplied. This is not Wallet admission,
  source authentication, finality or proof that all pools were returned.
- The EVM forward path now checks under the store lock that any already stored
  EVM events at or beyond the old cursor are exactly reproduced by the requested
  replay range before appending or advancing. A changed, omitted, or out-of-range
  original stops the poll without rewriting the store or cursor. Controlled
  local tests cover reopening the event file with an old cursor and a changed
  RPC response; this is not a power-loss test. The EVM normal server entry now
  gates event-derived HTTP reads until a successful recent poll, serializes
  them against in-flight polling, and disables the separate event-ingestion
  route for that configuration. Tests cover failed concurrent polling, stale
  reads, unresolved empty-range recovery and the actual HTTP handlers. The two
  files still do not form one transaction, other processes are not fenced, and
  a successful RPC response is not independently authenticated finality. This
  guard is not a complete recovery protocol or authorization to deploy.
- A poll now observes the target range's endpoint before and after its logs and
  cumulative-price reads, and rechecks the prior cursor anchor before writing.
  Controlled RPC tests change each anchor during one poll and check that neither
  event state nor cursor is written. These checks detect the tested moving-view
  cases; they do not prove that an RPC is honest, that a reorg cannot happen
  immediately afterward, or that a storage write is power-loss atomic.
- EVM LP issuance/burn and reserve snapshots are associated in original log
  order rather than overwriting all operations in the same transaction with the
  last transfer. Missing/mismatched evidence is rejected. Non-reserve Transfer
  events no longer fabricate zero reserves. Fixture tests cover two operations
  of each type in one transaction, locked initial liquidity and missing logs;
  these tests do not prove the RPC supplied a complete or authentic log set.
- The EVM candidate reads the original pool's immutable base fee and protection
  address at the observed block; it rejects protected pools without original
  dynamic fee evidence. Zero fee is not replaced with a default. Native swap
  fee estimates follow the chain's effective-input rounding; old persisted
  native swaps with incompatible fee rounding are refused and preserved, not
  silently rewritten. A protected pool currently blocks its EVM poll rather
  than providing partial market coverage. The SDK candidate now selects the
  native chain's two-step integer rounding for native pool identifiers and the
  CPMM contract formula for EVM identifiers. A local cross-language test runs
  the actual Go chain quote functions against the SDK for multiple small and
  larger amounts and fee tiers; the mounted Swap page has a small-amount
  rounding control. The SDK rejects native reserve-plus-input overflow, and
  the chain-side int64 addition boundary was separately referred to the chain
  owner; client validation does not repair or establish a consensus rule.
  This does not prove installed Wallet/chain
  versions, actual RPC state, route authorization or an executed transaction.
- SDK EVM transaction-data builders now reject invalid/future/stale quote
  timestamps, altered or mixed-domain paths/steps, uint256 intermediate
  overflow, and a zero minimum output. These are self-consistency checks,
  not source authentication or user authorization. The existing contract
  integration script compares 100 SDK quote vectors against freshly compiled
  local CPMM contracts and checks overflow rejection; an isolated simulated
  Hardhat run passed. No public chain transaction was made.
- Before creating a local pending native swap request, the Wallet bridge now
  recomputes the expected amount and exact 0.5% bound from the same fetched pool
  object and rejects mismatches or a zero minimum. The mounted page retains a
  read-only tiny quote but disables review when its minimum rounds to zero.
  A desktop/mobile Chromium control with a synthetic session and intercepted
  local reads runs the real request constructor: a mismatch leaves no pending
  request, a matching preview stores one original, and a subsequent attempt
  preserves it without making a POST. This fixture is not Wallet admission.
  This is local consistency checking only: the same-origin route, Wallet actor,
  signatures and authenticated outcome are still not established by it.

## Evidence and integration conditions

- Local `go test -race ./internal/dex ./cmd/ynx-dex-indexerd`, DEX Web Vitest
  and TypeScript checks passed during development. The latest full Web run had
  56 passing tests; subsequent source changes require the final graph to be
  retested. Controlled Chromium tests cover local pending-marker concurrency and
  interrupted-response no-resend using synthetic fixtures and intercepted
  requests; no actual transaction was broadcast.
- `.github/workflows/dex.yml` now includes the isolated pending-action browser
  control, but no remote CI result for this candidate has been observed.
- Chain/Wallet/hosting integration requires a versioned same-origin route,
  exact account and pool response schemas, source/current and block identity,
  and a same-original-operation authenticated read-only outcome contract.
  Missing contracts block the relevant activation; local JSON or fixture
  responses are not authorization.
- No schema migration, production data change, deployment, signing or real
  funds operation is performed by this candidate. The safe rollback is to keep
  existing deployed artifacts and preserve all local UNKNOWN and old state;
  do not reset or remove them to bypass an incompatible cursor.
