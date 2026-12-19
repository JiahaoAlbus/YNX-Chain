# Wallet mobile Native Pay original DATA observation

This is an independent, portable **public schema/binding adapter**, not a
production Native bridge, a receipt signature verifier or an authorization
provider. It is not imported by App and does not enable Wallet Pay. No service,
Root, issuer, actor, key, intent, operation, Member or invoice is created.

`observation.mjs` uses only ordinary JavaScript builtins. It has no Node,
Buffer, HTTP, filesystem, token, credential or SDK signing dependency. The
Node-only files in this folder are isolated controls and are not mobile code.
The fixtures are public DATA only and must never be used as admitted records.

## Existing contract consumed

The exact three Desktop owner source files and SHA-256 pins are recorded in
`SOURCE_PINS.json`. The private order/archive schema functions are ported from
`invoice-product-intent.mjs` and `archive-receipt.mjs`; the extra session,
terms-hash and expected-payer checks come from the existing business consumer
`pay-business-client.mjs`. No SDK cryptography or Native Source recognizer is
ported or replaced.

The contract binds the original product request, sourceOrder/store, original
server-generated `npi_…` intent/operation, merchant, invoice, session, terms,
genesis, chain, YNXT unit version and uint64 atom strings. Current original-order
binding is `shop.order`; another product must not be relabelled to fit it.
This reads an existing order contract only; it does not start a Shop/Commerce
product task or construct a product Source.

Native Member hash and ABCI envelope hash remain different named fields.
Selecting an operation by its ABCI hash does not find its native-hash map key.
Terms, settlement and refund keep their original identities. No nonce, price,
amount, payer or recipient is inferred from an entered link or hash.

Receipt principal is **that operation's** principal. Refunded and Net amounts
on it are the historical snapshot at that receipt, not today's order balance.
Reconciliation checks one settlement followed by its bound refund originals,
rejects duplicate/cross-order receipts and inconsistent totals, and preserves
unknown/pending original hashes. `completeKnownOriginals` is about this known
archive only. It is neither chain finality nor proof that all possible
operations were discovered. Fees stay separate atom strings and are never
silently subtracted from principal Net.

Older compact receipts may omit the execution/refund/payer detail group. The
adapter leaves it absent; it does not invent zero, an execution position,
a recipient, a refund identifier or a client timestamp. Partial new detail
groups fail closed, matching the original consumer.

## Input boundary and public API

Create the observer using primitive JSON **text from the owning native public
DATA producer**:

```js
const view = createPayNativeOrderObserver(originalRequestJSON, originalIntentJSON,
  assertSameWalletViewCurrent);
const plan = view.readPlan('intent');
const observation = view.bill(originalBillJSON, expectedOriginalNativeHash);
```

The view fence is synchronous, returns `undefined` on success and throws when
the selected account/network/view/session has retired. It is a UI lifecycle
fence only. It is not Native Source/current, device qualification, registered
holder ownership, protected authentication or payment authority.

Do **not** turn an arbitrary bridged object into input with `JSON.stringify`:
that would already execute its getters before this boundary. Native must
serialize only its compact public projection under its original owning worker.
The adapter rejects objects (including Proxy) without inspecting them. Its
private object-taking helpers can only receive its own JSON-decoded objects;
Node `util.types.isProxy` is therefore deliberately not faked in Hermes.
Duplicate decoded JSON keys (including escaped spellings), raw text with
unpaired Unicode surrogates, excessive nesting/nodes and oversized input are
refused. Public parse
errors contain a fixed code, never the body or its error fragment.

Capacity bounds are local fail-closed limits: original request 256 KiB,
intent 512 KiB, a single compact receipt 16 KiB, and bill/reconciliation 4 MiB;
original domain DATA retains the source 64 KiB/depth/node limits and receipt /
pending arrays retain the source 1024-item limit. These limits do not extend
any service or signing contract. Private Member/envelope bytes are never
included in the returned bill/operation projection.

Methods:

- `describe()` returns the captured original references and no grant.
- `bill(json, optionalExpectedNativeHash)` checks only the original bill and
  optionally returns its exact existing operation's seven public fields.
- `receipt(json, expectedNativeHash)` checks an original compact receipt and
  the extra session/terms/payer bindings.
- `reconciliation(json)` checks the same order's known-original collection.
- `readPlan(kind, optionalNativeHash)` returns a **descriptor**, never executes
  it. `intent` and `invoice` contain only the fixed original GET method/path
and the matching existing getter name/arguments. These names are inert
references to the Desktop contract, not newly supplied Android exports.
  `archive-receipt` and `archive-reconciliation` contain only the existing
  original getter name and captured reference. The caller cannot replace the
  merchant, invoice, origin, amount, account or nonce through this API.

All results remain DATA only, query-only, canRetry=false,
SourceAdmission=false, nativeGrant=false, paymentAuthorized=false,
clientIndependentFinality=false and consensusFinality=false. The retained
`proofVerification` literal describes the original producer's DATA contract;
this adapter does not independently establish that proof or authenticate its
producer. Structurally valid JSON is not a qualified Source.

## Exact production supplier still missing

The original Desktop worker/loan consumes these existing callees:

| Existing callee | Original input | Public output |
| --- | --- | --- |
| `readInvoiceIntent(intentId, current)` / raw `readInvoiceIntentPacket` | the held original `npi_…` | same original NativeInvoiceIntentView / six-field raw response |
| `readInvoice(merchant, invoiceId, current)` / raw `readInvoicePacket` | merchant + invoice from that original intent | same Native Pay invoice / six-field raw response |
| `readOriginalArchiveReceipt(ref, current)` | `{productId, sourceOrder, merchant, invoiceId, nativeHash}` | `ynx.pay.native.archive-receipt/v1` |
| `readOriginalArchiveReconciliation(ref, current)` | `{productId, sourceOrder, merchant, invoiceId}` | `ynx.pay.native.archive-reconciliation/v1` |

An admitted Android same-actor/same-worker public DATA producer and typed secure
bridge for those reads has **not** been supplied to this module. It must retain
the real original request/order and protected Source/holder lifetime, perform
its own current checks and any physical release under its original contract,
and return only compact public JSON. JS fields, the fence above, Node tests or
old V2 mobile activity cannot supply that producer. No JNI, Main, native-module
or App composition is changed here.

Use only the exact retained intent ID. An order-only lookup may perform a POST
or create/lookup work and is not a substitute for losing the original reply.
No create, lookup-intent, reconcile POST, sign, review, submit, broadcast,
refund or retry action is accepted by `readPlan`. Where the original ID/holder
is unavailable, retain UNKNOWN and obtain the original through its real owner;
do not synthesize an ID from a digest.

Raw GET packets must remain the actual six original fields and be retained by
the original owner before later processing. The SDK's Pay POST inspection
contract must not be fed a GET relabelled as POST/Core. This adapter accepts
public DATA projections, not those raw packets, and does not replace SDK
inspection, authenticated H/H+1 verification or original response custody.

## Reproducible controls and CI entry

From the repository:

```sh
node apps/wallet/scripts/pay-native-observation/ci.mjs
node apps/wallet/scripts/pay-native-observation/compare-desktop.mjs /absolute/frozen/Desktop/src/native-pay-client
```

The first command is the self-contained CI entry and requires no private
suppliers or installation. The second requires the exact source pins before
and after comparison and imports only the original public schema helpers;
it does not construct a Main, ProductSource or service. The supplied execution
compared the owner's `$U/src/native-pay-client` closure. A clean-JS-realm control
also executes the mobile module with no Node, Buffer, fetch or platform globals.
This is not Hermes execution or device acceptance.

The parent owns wiring this new entry into the normal workflow: the authorized
write set for this change is this folder only. No workflow, package/lock,
runner, Android build or application file was edited. Source controls and the
frozen differential passed; native linkage, account admission, actual read
transport and mobile UI integration remain unverified/unmounted.
