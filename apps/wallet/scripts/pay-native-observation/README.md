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

## Actual producer-entry check: Android / local Main

The follow-up check found **no existing callable Android Pay receipt producer
to wire honestly**. No producer implementation or callback scaffold is added.
Keep the DATA observer above independent until the original Native/Auth owner
supplies the same-holder read path.

| Actual existing entry | What it really supplies | Why it cannot supply this Pay DATA |
| --- | --- | --- |
| `modules/ynx-pq-custody/index.ts`: `selectOriginalQuery()` → `PQHeldOperation.queryOriginal()` / `copyOriginalPublicOutcome()` | A real protected Android-selected child and `PQPublicOutcome` | The public result exposes account/network/request/operation/transaction digests, retention/submission observations and native causes, not product/order/invoice/receipt fields. A digest cannot reconstruct them. |
| `native/selected-original-host/runtime.ts`: `querySelectedOriginal()` / `queryRetainedPQOriginal()` | Same already-issued child tracking, original identity fences and cleanup ownership | This remains the existing Core original-query contract. It cannot lend a Pay ProductSource, original invoice, archive or independent verifier. |
| `NativeGatewayTransport.kt`: `lookup(host, spki, size)` through `AndroidGateway.cpp` | Same native worker supplies its retained Member; pinned GET `/transactions/pq/originals/{sha(Member)}` returns only a correlation boolean | It is the existing V2 Core gateway query, not a Pay V5 invoice or archive getter. There is no public response-body return to turn into Pay DATA. Do not widen the URL or reuse this activity's permission. |
| Desktop `main.mjs`: `acquireOriginalMainPaySource()` | Reads the actual Main journal plan and `readPQPaySubmissionTarget`, captures current unlocked Main context, then enters the original fixed SDK getter | The same AsyncLocal Main context, native owner and retained target are required. This is not an Android callable bridge or an identity that may be borrowed by a script. |
| SDK `pq-native-pay-source.js`: `acquireOriginalPaySource()` | Delegates the same original request/original/target to the fixed Native image; returned owner/partial is adopted before recognition | Importing the function or parsing those objects creates no qualified owner. It has Node-only dependencies and is not the Android JSI API. It was not invoked during this check. |
| `main-product-peer-pay.mjs`: `createMainProductPeerPayProducer()` | A facade for an already selected ProductRoot resource with `requestPrivate/current/retire/join/close`, same account/network/revision and restricted original products | `scopeDATA` is a restriction, not authentication. No such same-holder Android resource/loan was supplied. A fabricated resource or callback cannot replace it. |

The optional `native-pay-client/desktop-entry.mjs` also requires a fixed,
source-pinned normal runtime selected by its build. There is no
`desktop-runtime.json` beside that entry in the supplied `$U` source closure.
This observation is about that source copy, not proof that all installed Main
instances are unavailable. No Main was imported/booted and no installed user
profile, service credential, registered actor or protected resource was opened.

### Existing on-device portrait, without rebranding it as Pay

The current original-query UI can show `networkId`, `requestDigest`, optional
`transactionHash` / `operationDigest`, `retainedSignature`,
`submissionEntered`, `localResponse`, and a matched/unknown gateway
observation. It keeps `canRetry=false` and `consensusFinality=false`.
These are the actual existing local original-transaction facts. Missing hashes
must stay unavailable. They cannot provide invoice ID, sourceOrder, session,
terms, payment/refund principal, cumulative refunds or Net, and must not be
captioned as paid/refunded or a qualified Pay receipt.

A same-order Pay portrait needs the real producer to return the original
public request/intent and compact invoice/archive DATA through the exact
existing getters listed above. That requires the registered Native owner,
same operation/target and original worker/current/loan handling first. The
Native owner must preserve raw responses, partial outcomes, first cause and
UNKNOWN before any UI-lifecycle rejection. The mobile observer supplies only
schema binding and display-safe public fields after that ownership boundary.

There is therefore no safe producer code delta in this follow-up. The prior
DATA adapter and its existing controls remain usable by the parent; no second
DTO, public endpoint, V2-to-Pay adaptation, mock actor, service process or
approval/write path has been introduced. No redundant tests are reported as
production wiring. The parent can attach this exact missing native read
contract to its original Native/Auth integration and verification flow.
