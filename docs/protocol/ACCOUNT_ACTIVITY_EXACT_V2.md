# Account activity exact integer observation

`GET /accounts/{account}/activity?view=exact-v2` selects
`ynx-account-activity-observation-v2`. Omitting `view` retains the original v1
wire encoding. An unsupported, empty or repeated `view` is rejected.
Malformed query strings are rejected for both views; they cannot silently
discard a view selector and return the other format.

The v2 page carries the same account, original transaction identities,
configured-RPC observation, migration/source and upper-height anchors,
unresolved references, and bounded continuation semantics as v1. Every 64-bit
integer in `transactions` is encoded as a canonical decimal string: amount,
fee, nonce, block number and resource consumed; this also applies to each lot
flow amount and each log's block number, transaction index and log index.
Signed values keep their sign. Existing omitted-zero behavior is retained.
PQ member amount, fee and nonce, unresolved height and the migration/upper
heights are already decimal strings in v1 and remain so; the `uint32` indices
are exact JSON numbers. No transaction hash, key or signed payload is changed.

Use the returned relative `nextPageURL` on the **same actual responding
origin**. It carries `view=exact-v2` and a view-specific previous-position
marker. A v1 continuation cannot be accidentally used as v2, or vice versa.
The marker is not authenticated and is not an authorization or anti-tampering
token. Validate response version, account, source and upper anchors on every
page, bound the amount of work, and retain any unresolved records and failure
without treating an empty page with a continuation as complete.

This endpoint is a configured-RPC observation with completeness `unknown`;
it provides no independent finality proof. A missing source or an oversized
original page can prevent continued reading. It does not sign, broadcast or
authorize transactions.
