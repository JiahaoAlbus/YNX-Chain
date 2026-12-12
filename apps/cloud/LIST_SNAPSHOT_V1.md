# Cloud list-snapshot-v1

This is an opt-in service-source contract, not a claim that any deployed server
or mobile build supports it. It preserves the existing `nextCursor` contract:
the cursor is the last returned object ID. Existing requests without `snapshot`
retain legacy behavior and do **not** acquire a complete-list guarantee.

1. On the same endpoint and authenticated account/product used for the list,
   require HTTP 200, a valid matching session account/product, and
   `list-snapshot-v1` in the authenticated `GET /api/v1/session` response's
   `X-Cloud-Object-Protocols` header. It is protocol discovery, not a
   permission or a proof of provider state.
2. Begin with `GET /api/v1/objects?...&snapshot=begin`. Require a complete JSON
   response with `snapshot` matching `^v1_[0-9a-f]{64}$`. Preserve the exact
   account, product, endpoint, parent, view and query. The optional
   `nextCursor` remains exactly the last returned item ID.
3. For every subsequent page send both `cursor=<nextCursor>` and the original
   `snapshot=<snapshot>`, keeping the selection unchanged. Require the returned
   `snapshot` to equal the original and reject duplicate items or cursors.
4. HTTP 409 with `file listing changed; refresh the folder` means discard the
   entire partial list and start a fresh selection. HTTP 400 means malformed
   snapshot input. Missing protocol discovery, a missing/malformed snapshot,
   transport failure, or a different endpoint/account is not a complete list.

The snapshot binds the authorized selection's member IDs and sort timestamps,
not the full object metadata, a durable holder, or a cross-device transaction.
Other folders or accounts do not invalidate it unless they change the actual
authorized selection. A listing that changes and then returns to exactly the
same membership and order is observationally equivalent for this contract.
The snapshot value is unkeyed DATA and grants no authority; all requests still
pass the current session and per-object authorization checks. It is not an
attestation against a malicious or substituted server.

The original Web client now negotiates this protocol from its same-endpoint
authenticated session. A valid session without the protocol header uses the
legacy cursor and labels the result a live listing; it cannot claim that the
entire selection is complete. An invalid or unverifiable session does not
qualify for fallback. A changed snapshot or the protocol's specific 409 drops
the partial selection; an unrelated error is not reclassified as that 409.
