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


## Loopback server entry for an already authorized TLS host

`normal-proof-server.mjs` adapts the same handler to real HTTP. It binds only
`127.0.0.1`; there is no public-bind switch and it creates no TLS identity. The
original host owner must already possess and authorize the HTTPS front end and
forward only the proof prefix, preserving the approved Host. The adapter maps
that configured external origin to the loopback request; **this mapping does not
prove that TLS occurred**. Requests with a different Host fail closed.

The original operator retains the process handle and uses a fresh private0700
canonical receipt directory (use its real path, not a symlink):

```text
node apps/browser/privacy-routing/nym/normal-proof-server.mjs
  --serve-loopback
  --origin <approved canonical HTTPS origin>
  --response-sha256 c979ef3cdfb5aae8a69400ba1fd93abd81e5cbe8805b1bef0829ada7f2edee4a
  --port <approved loopback port, or 0 for an isolated local test>
  --receipt <fresh absolute private receipt filename>
```

Ready output is one bounded JSON record with the original PID and actual local
port. SIGINT/SIGTERM closes the listener and its connections, then writes/syncs
one final receipt. No request URL, UUID, header, address or body is logged.
Headers are limited to8KiB, sockets/requests to5seconds and concurrent connections
to8. The static service has no QA session expiry or128-request lifetime. These
server limits do not renew or change any native client's deadline or authority.

## Remote HTTPS readback, only after the original owner approves that request

`normal-proof-verify.mjs` is an independent **direct proof-origin health** tool.
It is not a Nym proxy client and its result cannot prove Nym traversal or admit a
Browser window. It has no default origin and requires an explicit `--execute`:

```text
node apps/browser/privacy-routing/nym/normal-proof-verify.mjs
  --execute
  --origin <approved canonical HTTPS origin>
  --response-sha256 c979ef3cdfb5aae8a69400ba1fd93abd81e5cbe8805b1bef0829ada7f2edee4a
  --receipt <fresh absolute private receipt filename>
```

It issues one GET with a fresh public UUID, using Node's default CA trust,
normal hostname verification, TLS1.2-or-newer, an explicit non-proxy HTTPS agent
and no redirects or retries. It refuses Node trust/runtime override environment
variables. It requires200, at most4096 bytes, complete declared length when
present and the exact fixed digest. The immutable total request cap is20seconds
plus at most2seconds to observe cleanup. Cancellation closes the owned request.
Receipts preserve a real completed TLS handshake separately from a later
HTTP/body failure, and successful body bytes separately from cleanup uncertainty.
They contain only finite reasons, protocol/status/count/timings, never the URL,
body, certificate identity, credentials or error text. Native URLSession's own
platform trust and protected-route proof remain separate acceptance steps.

The proof-origin tools have not been granted a public endpoint or deployment.
Their local tests send only numeric127.0.0.1 HTTP requests and exercise the remote
tool's plan/body/pre-cancellation controls without opening a remote socket:

```sh
node --test apps/browser/privacy-routing/nym/normal-proof-server.test.mjs \
  apps/browser/privacy-routing/nym/normal-proof-verify.test.mjs
```
