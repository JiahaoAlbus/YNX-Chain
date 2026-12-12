# Original deployment runtime and readback

Reuse the normal IDE/Wallet bootstrap's original `YNXCloudClient` with its
original deployment request-proof producer. Construct `CloudDeploymentClient`
and pass it to `runDeploymentCommand(client, [command, privateReceipt])`.
The receipt comes from the original `submitDeploymentReceipt`; an existing
receipt remains query-only, including PREPARED and UNKNOWN. This entry does
not accept an arbitrary provider module or turn an ordinary Wallet bearer into
deployment authority. V2 consumers use the matching `CloudDeploymentV2Client`
methods with the original V2 selection instead of upgrading a legacy receipt.

The same-process `openOriginalCloudDeploymentCommandSession(original)` and
`runOriginalCloudDeploymentCommand(original, args, options)` now preserve the
exact `options.originalRequestContext` on every original read. When supplied,
its original signal remains owned by the caller: close retires new commands
and drains in-flight borrowed reads; the caller cancels that signal. Without
a borrowed context, close cancels the session's own local waits. Neither close
path revokes, stops or resubmits the remote deployment. An existing durable
receipt passed back to `submitDeploymentReceipt` also retains this context
through its GET-only recovery branch; the context is not a signing grant for
a new submission. A changed signal/context is refused before request proof.

Commands now include `runtime`, `usage-records` and `inspect`, alongside
existing `status`, `reconcile`, `logs` and explicit `usage` sampling.

- `status`/`reconcile` retain the original operation journal's observations.
  A previously observed running operation may still appear running when its
  resource cannot currently be inspected. This is historical status.
- `runtime` calls the existing authenticated `/runtime` route. A running or
  unknown original must be freshly observed and durably accepted, with the same
  instance, resource, selection and slot revision. Probe failure, a substituted
  instance or journal failure returns 503 instead of the historical running
  observation. Authorization is rechecked before returning data. Terminal
  records remain terminal; reading them does not restart an instance.
- `logs` verifies the normal server's instance/resource/slot/content binding
  against the selected original operation. Old or mismatched log responses
  fail closed. Logs alone never prove the current instance is running.
- `usage-records` reads existing original meter records. It never samples,
  prepares a bill, calls Pay or represents a paid receipt. No prior sample can
  return 404. Existing `usage` explicitly requests one original-resource sample.
- `inspect` reads runtime, logs and existing usage records, then reads runtime
  again. A changed state, instance, version binding, slot or runtime URL refuses
  the combined result as UNKNOWN. It uses GET only, preserves the receipt and
  caller cancellation, and never follows a project URL. Runtime observation
  is distinct from public readiness, DNS/TLS, Source admission and settlement.

The normal runtime executor remains the existing bounded OCI implementation:
same reservation/journal and selected installed engine/image, no engine install
or image pull, no network, 0.5 CPU, 128 MiB memory, 64 PIDs, readonly artifact,
bounded scratch/logs and original runtime cap. These changes do not create a
runtime, reserve a second slot, re-sign, change rollback semantics or authorize
an UNKNOWN replay. A forward rollback remains a new separately approved
operation pointing at the independently proven original artifact.

The new local normal-host/disk/HTTP/independent-CLI control drops one deployment
ACK and cold-opens twice; it checks runtime-unavailable and swapped-instance
503 responses, historical status retention, bound logs and GET-only stored
usage. Its executor and approval are explicitly PUBLIC protocol fixtures, not
real OCI execution, signing or Source admission. Prior actual OCI/rollback
evidence stays separate; the new delta needs its own actual-engine run.

Original runtime observations now hold the same staged artifact descriptor
through status, logs, project HTTP/probe and metric reads. The approved size,
SHA256 and optional dual content binding are checked before the read; pathname,
inode, parent, permissions, link count and change-time identity are checked
again around the final original-instance inspection. A changed or replaced
artifact, including a rewrite that restores its earlier mtime, refuses the
observation. Normal read-access time changes do not revoke the file identity.

Status and project HTTP observations also require stable observed runtime state
across the read. Logs and samples remain bound to the same inspected original
instance and isolation policy. Cancellation rejects that observation without
creating, starting, restarting or stopping any resource. Existing original
journals remain the recovery path; failed observations never authorize replay
or synthesize a successful state. Source/current authorization and pricing
remain independent checks. The focused tests use actual artifact files and
private Unix HTTP metric transport with PUBLIC engine-command fixtures; they
do not constitute a new actual Docker/Root/public-runtime acceptance.

Cold usage-record reads and appends validate the entire original sample set:
owner/request/instance, artifact byte size, canonical sequence/time/UTC day,
latest-as-final-sample and nondecreasing cumulative CPU/egress. Corrupt records
are refused and preserved. The independent legacy and V2 clients apply the
same DATA checks using integer nanoseconds, without rounding to JavaScript
milliseconds. This validation creates no fresh sample, tariff, bill or Pay
request. An inconsistent response remains UNKNOWN for the original operation.

The artifact-observation and stored-usage delta now has its own actual OCI QA
run: GitHub Actions 42438549637, job 128602627545, source commit
`56e1b72a861764f5afb50110644b62eab1ec76f2`. The 122-leaf normal source closure
is pinned by archive SHA256
`037435467fa630786deb31976d496c67562ba795bbe6fa6bba47848e8cf57846`.
Docker 29.4.2 on Linux/amd64 ran the locked official Node image through the
original private host and independent normal command modules. Same-artifact
project/runtime/status/logs/usage cold reads succeeded. Corrupt artifact reads
and a rewrite after actual Docker logs (with mtime restored) were refused;
corrupt cold usage returned the existing exact 404 unavailable contract, left
the stored bytes untouched, and preserved the original CLI receipt. The whole
segment created/started once, then removed only its exact QA instance.

The preceding runs 42438116890 and 42438316177 remain preserved: the first
correctly refused a direct test write to a 0444 artifact; the second exposed
the fixture's incorrect expectation for the existing usage-unavailable 404.
Only the test-owned fault injection and exact refusal assertions were fixed.
The ephemeral QA instance is gone. PUBLIC synthetic approval is not real V4
signing, Source admission, installed cloudd acceptance, or public deployment.
