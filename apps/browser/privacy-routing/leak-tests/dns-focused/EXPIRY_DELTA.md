# Absolute expiry delta

This is an additive C module. The five earlier Rust candidates, seven frozen Swift files and owned spawn helper remain unchanged. Original B owns the actual fork/Native/pins. The previous `82d716b1...75fab28` runtime, its 29-file source pin, existing18 source-callee checks,12 CLI negatives and actual B1 HTTPS200/RFC download/DDG202 CAPTCHA evidence remain bound to that runtime; they do not transfer to a successor build.

The necessary source boundary was in `gateway-client/client/numeric_gateway.rs`: `map.validate(expected)` used one entry timestamp, then the peer loop could start a second pre-approved connection after the first wait crossed expiry. HTTP resolvers also return numeric peer lists before the client spends its fixed8s connection/20s request budget. A builder-time TTL cap alone fails when a prepared client is held before sending.

`expiry_deadline.rs`, SHA256 `30ad633a3f4a5a3dd1258d14b82801898f1faddbdc0ad16b3ff88018227bad95`, supplies a working pure API:

```rust
let scope = AbsolutePolicyDeadline::from_unix_seconds(expires_at)?;
let remaining = scope.remaining()?;
let output = scope.run(step_cap, || async { /* actual operation */ }).await?;
```

Use the **same** scope for the entire immutable policy and all numeric attempts/TLS/body work. It computes the full `UNIX_EPOCH + Duration::from_secs(expires_at) - SystemTime::now()` duration, rejects zero, and retains a monotonic deadline. It never subtracts truncated `now.as_secs()`, which could grant almost an extra second. Every operation factory and subsequent poll is guarded; timeout wrappers alone may first poll a completed/expired inner future. `PolicyExpired` ends the operation; `StepTimedOut` permits another already-approved peer only while the shared policy remains live. A callback or held request must not restart that total deadline.

B's required production call sites were sent directly: gateway before each socket/after FD callback and through each TCP/TLS future; every nym-http request `execute` and response-body loop; the reviewed-directory direct client; legacy Reqwest0.13 RPC; and a private-inner Tendermint0.11 client wrapper covering upstream `Client::perform` without raw inner/Deref escape. HTTP request timeout is recalculated immediately before execution from fresh remaining policy time and any stricter caller timeout, with the same outer scope covering send through body completion. RPC builder timeout alone is insufficient because its injected client overrides builder options and survives until later requests.

Only five new cases ran:

- Expired entry rejects before its factory:0 attempts,0 target connections.
- A deliberately controlled pending **future** crosses TTL: its second factory never runs and the owned target observes0 connections. This does not pretend to be an OS TCP blackhole.
- Before expiry, a refused first future and real second loopback TCP connection succeed as a calibration.
- A prepared Reqwest0.13 client is held until189ms remains; its actual loopback TLS ClientHello is intentionally stalled, then it returns `PolicyExpired`3ms after the absolute boundary, with0 late retry factories.
- The same Reqwest0.11 case has196ms remaining and returns1ms after the boundary, with0 late retry factories.

The TLS-stall endpoint sends no certificate or fake success; normal TLS is intentionally incomplete. No trust setting/certificate verification is bypassed. These are owned-process deadline tests, not real Nym/WebKit/NE or packet-isolation evidence. Existing normal TLS/body/name tests remain separately preserved; old23/14 were not rerun. The resolver tripwire is reused unchanged and reports0 calls on these numeric-only cases. Own children exited and the loopback listener closed.

Final build: external `expiry-delta-20261101-4/build-receipt.json`; final run `c-expiry-11dcb531a4b5/receipt.json`, SHA256 `0078a0f4d541707085a48b54242fcff280cc507c73ce4fef70c28fb70c54395f`. The builder only links this small fixture from read-only cached crates; no Cargo/vendor build or run occurs. It selects matching production Tokio fingerprints for both Reqwest versions, since mixing cached test/release reactor identities would be an invalid runtime test. Initial RootCertStore/default and panic-profile compile failures remain in their original output directories; the mixed-profile compilation was not executed as a passing test.

Focused CI command, with explicit existing immutable dependencies:

```sh
/bin/sh apps/browser/privacy-routing/leak-tests/dns-focused/ci-expiry-delta.sh \
  /absolute/prior-C-build-receipt.json /absolute/vendor-release/deps /absolute/fresh-output
```

No external network, GUI, profile/key operation, signing/activation or old green suite is part of that command. Original B still must build and validate its actual fork successor and produce new source/binary pins. C's fixture result does not close actual NE attribution/RTC/crash gates; production admission stays false and the original real RTC IPv4/IPv6 FAIL is unchanged.
