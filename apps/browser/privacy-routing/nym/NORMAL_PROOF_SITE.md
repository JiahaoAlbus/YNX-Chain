# Normal Nym static proof site

`normal-proof-site.mjs` is a standard Fetch handler for a persistent proof site.
It creates no listener, reads no files or environment, makes no fetches, retains no
request state and performs no deployment or signing. It is separate from the
bounded loopback QA listener in `proof-resource.mjs`; that listener is unchanged.

The exact UTF-8 representation is `YNX normal route proof v1` followed by one LF:

- Length: **26 bytes**.
- SHA-256: `c979ef3cdfb5aae8a69400ba1fd93abd81e5cbe8805b1bef0829ada7f2edee4a`.
- Status: **200** for an accepted GET, with `application/octet-stream` and exact
  Content-Length. HEAD returns the same representation length and no body; it
  cannot satisfy the native GET proof.

The original service owner supplies an approved canonical public HTTPS origin
(no path, slash, credentials, query or explicit port). There is no default domain.
Import the module in the owner's existing, legitimately authorized Fetch host:

```js
import { createNymProofSite, PROOF_RESPONSE_SHA256 } from './normal-proof-site.mjs';

// Set only from that owner's separately reviewed release configuration.
const proof = createNymProofSite({
  origin: approvedProofOrigin,
  responseSHA256: PROOF_RESPONSE_SHA256,
});

export default { fetch: request => proof.fetch(request) };
```

The host must pass the genuine external HTTPS Request URL, including after any
authorized TLS termination. Mount this as a **terminal proof-prefix handler**;
404/400/405 responses must not fall through to a file server or another route.
The exact accepted path is `/ynx-route-probe/<[a-z0-9-]{1,40}>/proof`, with no query,
fragment or encoded path components. The normal client generates its current
lowercase user-action UUID for this segment. A run ID is public correlation,
not a credential; every accepted GET receives the same explicitly public bytes.

The handler emits no redirects, validators, cookies or CORS headers. Conditional
cache requests receive a full 200 representation, never 304. Range, credentials,
body metadata and unsupported methods are rejected with an empty response.
All responses carry no-store directives. The original host owner must also
configure its existing proxy/CDN to preserve those bytes, status and no-store
policy, without automatic redirects, cached responses or fallback routing.
No new public service or domain is authorized by this module.

After the owner has approved the origin and actually verified its normal TLS,
dynamic-path GET, HTTP 200 and exact body digest, the original Browser signer can
use the **existing** assembly parameters:

```text
--nym-proof-origin <the approved canonical HTTPS origin>
--nym-proof-response-sha256 c979ef3cdfb5aae8a69400ba1fd93abd81e5cbe8805b1bef0829ada7f2edee4a
```

The packager writes them into Nym Route's signed `YNXNymProofOrigin` and
`YNXNymProofResponseSHA256` fields and checks the signing receipt on readback.
The native client still requires its own current qualification, protected graph,
SOCKS route, normal certificate/hostname trust, exact GET response and body hash.
This static handler adds no client timeout, scope renewal, trust root or network
permission. It is not evidence of deployment, TLS, Mixnet traversal, signed supply,
platform admission or an installed privacy window passing acceptance.

Local verification uses only Request/Response objects and the actual native
source contract; it opens no socket:

```sh
node --test apps/browser/privacy-routing/nym/normal-proof-site.test.mjs
```

The remaining external input is the original service owner's approved origin and
its authorized deployment/TLS/HTTP/body readback, followed by the original
release/qualification process. No private key or user profile belongs in this
handler or its test inputs.
