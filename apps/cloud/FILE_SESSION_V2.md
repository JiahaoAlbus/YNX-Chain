# Original file Product Session v2 consumer

This is the Cloud file-session consumer, separate from IDE deployment runtime
admission. The original SDK owns request, approval, reference return, completion,
live introspection, cryptography and account policy. No Cloud token is minted
from a returned JSON session. The registered caller is currently Cloud **web**:
`ynx-cloud-web-v1`, `com.ynxweb4.cloud.web`, origin
`https://web4.ynxweb4.com`, callback `/wallet-auth/callback`, and only
`files.read` / `files.write`. Native/CLI identity and `permissions.manage` are
not granted by this implementation.

Normal server startup consumes the original installed code and explicitly
configured endpoints:

```
ynx-cloudd -file-session-v2-node /original/package/runtime/node \
  -file-session-v2-bridge /original/package/apps/cloud/client/file-session-v2-server-entry.mjs \
  -file-session-v2-authority ACTUAL_AUTH_HTTPS_ORIGIN \
  -file-session-v2-endpoint ACTUAL_REGISTERED_CLOUD_HTTPS_API
```

All four arguments are required together. They are code/configuration, not
Source admission or proof that an endpoint is deployed. The original SDK
`ProductSessionServerAuthorizer` checks each file request with a fresh signed
introspection proof, fixed registry identity and server-selected route scope.
Cloud retains its ordinary object ownership, byte validation, CAS and durable
original-operation rules. Unsupported routes refuse access. Old session-create
and challenge endpoints return 410 in this mode; bearer authentication is not a
fallback. Missing/unavailable verification returns 503 without declaring a
session revoked or replaying a file operation.

The normal browser consumer is `openOriginalCloudFileSessionV2` in
`client/file-session-v2-client.mjs`. It opens the original browser factory, same
non-extractable device, pending request, reference completion and storage. Its
`begin`, `finish`, `restore`, `retry`, `disconnect` and `setNetworkAvailable`
methods delegate to that same SDK client. The existing Wallet protected UI and
retained reference return remain the approval/return path; no new HTTP request
or create endpoint is introduced. A reference URI is not a session grant.

The resulting same-process owner can be borrowed by the existing object client:

```
const files = new CloudObjectClient(owner.endpoint, undefined, {fileSessionV2: owner});
await files.currentSession();
```

The owner refuses a different endpoint, unregistered route or mixed credentials.
It creates one fresh original proof per request, never sends a legacy bearer or
cookie, and performs no automatic replay. Close/network loss cancels local
waits and late response bodies; durable original file receipts remain the
recovery path. A standalone CLI cannot impersonate the registered web origin
or import a raw callback/session file as authority.

Validation is separated: post-verifier expiry/cancellation/clock/pending-change
regressions; actual original SDK synthetic-key math/introspection controls;
local lifecycle stand-ins; fresh normal production dependency install; and
normal QA service process startup/401/410/403/readback/shutdown. None is a real
Wallet protected approval, authenticated public deployment or installed GUI.

The first actual reference-publication attempt correctly returned
`ACCOUNT_POLICY_SOURCE_NOT_SUPPLIED`; its original error is retained. Main has
confirmed the normal PQ return is a reference. Actual current gateway policy
and qualified endpoints remain necessary. The sole SDK owner has frozen the browser factory's first-reference/cold
completion signing-context repair at source
`03cf65963980eecd1c009e652fd3ca4169be58ac`; Cloud verified its 20 handoff
references and 12 source deltas without changes. Its formal normal package is now available through original SDK PR462 / CI
42443747501, job 128618229925: hosted archive 9,561,938 bytes, SHA256
`c14ea672d3a9820d381b8b6050e37ac1d53b1b1128c49459965ea3cbab0d622e`.
The normal composition accepts only its exact 9572-byte supplier handoff and
`cloud-sdk-browser462-production-lock.json`. All 1304 installed SDK members
were independently compared with that archive; only npm-declared bin mode
normalization differs. Existing SDK420 outputs remain separate immutable
versions. Package intake does not establish real protected Wallet approval,
Root/current policy, an installed browser GUI or public service deployment.
