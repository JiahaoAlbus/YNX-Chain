# Network resource execution

The normal helper defaults to disabled contribution. `Runner` retains its
original fixed hash/histogram and separately named controlled compute profiles.
The original Source/SDK/NoIO consumer still admits only its qualified histogram
contract. A new task name does not extend that authority.

`OpenControlledTaskDispatcher` composes the actual fixed worker, managed PUBLIC
`ObjectStore`, and same-request `ChunkServer`. It accepts only an existing
controlled Runner with a real manifest/consent verifier, never a disabled or
OriginalSource Runner. The separate store/serve signing domain is
`YNX_NETWORK_MANAGED_PUBLIC_TASK_SANDBOX_V1`; existing task signing bytes remain
unchanged. Original production publisher, user consent and request admission
must be supplied and qualified by their owners before any normal activation.
No production helper dispatch route or public listener is added here.

Every new task verifies its exact manifest, consent, input, limits and expiry.
Serve also verifies the original requester before consuming the dispatch nonce.
One shared active operation spans real child Wait, disk completion and stream
drain. A durable original job/consent-nonce claim precedes an effect. Interrupted
claims become UNKNOWN on reopen; duplicate jobs are historical lookup only.
Unknown temporary files, foreign backups and replaced records are preserved.

Local outcomes remain distinct:

- `LOCAL_COMPUTE_VERIFIED`: pinned no-import WASM plus independent Go recomputation;
- `LOCAL_STORED_AND_READ_BACK`: actual managed bytes, full double-hash readback,
  random readback challenge and allocated-block quota;
- `LOCAL_WRITTEN`: bytes accepted by the held authenticated transport's Write;
  remote acknowledgement remains false;
- `UNKNOWN`: an effect or durable result may be incomplete; no automatic retry.

All records keep `CONTROLLED_SANDBOX`, `authority:false`,
`productionEnabled:false` and `rewards:NOT_AUTHORIZED`. Local verified input
counts include the original canonical task envelope, not a claim of economic
CPU service or settled network contribution. Object/transport counters retain
their actual byte units. Nothing creates a reward or settlement rule.

Explicit Stop persists the scheduling seal, cancels and waits owned work.
Ordinary Close cancels and drains the current session and releases its locks;
it does not turn an app exit into a persistent user Stop. Reopen never resumes
an old child, file write or send, and never restores old consent authority.

The normal helper CI discovers the fixed-profile, object-store, serve and
controlled-dispatch modules through their tests in `cmd/ynx-network-helper`.
These isolated real-byte/process/stream tests do not prove normal Native
composition, installed mobile behavior, production authorization or rewards.
