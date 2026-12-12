# Explicit externally owned obfs4 transport

This increment keeps the original managed BridgeConfiguration default. An explicit nonzero `externalProxyPort` changes only the official transport section to `proxy_addr = "127.0.0.1:PORT"`, omitting the mutually exclusive managed `path`, `arguments`, and `run_on_startup`. Bridge lines are preserved, not logged. The fixed original executable/source pins and admission gates remain unchanged. No vendor rebuild, RPC, config watcher or bootstrap-release API is introduced.

`TorExternalTransport` owns only Lyrebird; Arti remains the parent's separate launch owner. `prepare(backend:preparation:helperExecutable:helperSHA256:codeRequirement:onGateCreated:)` verifies the pinned transport, derives exact numeric IPv4/IPv6 bridge peers before launch, prepares private0700 state with an exclusive no-follow owner lock, creates the C-owned start-suspended gate and synchronously hands it to `onGateCreated` before any helper/child operation. The returned PreparedBackendIdentity is this PT's independent suspended post-exec pin, not Arti's identity.

Parent integration order:

1. Establish the real Root deny preparation. Missing signing/NE capability must reject before a child starts.
2. Prepare both independently suspended backends. Track each exact gate in the parent's synchronous Native invalidation chain. The initial blocked graph includes both tokens, the original Arti entry port, no Arti destination yet, and exact Lyrebird bridge peers.
3. Enroll that full blocked graph. Call `transport.resume(after: ack, lease: { try protection.bootstrapControlLease })`. The getter is invoked at actual use and throughout startup; a saved ProtectionLeaseView is not a health lease.
4. Parse the owned PT's VERSION1, obfs4/socks5 loopback CMETHOD and CMETHODS DONE under byte/line/time bounds. A listener, partial method, arbitrary log, nonloopback endpoint or missing DONE cannot produce a protocol endpoint. No SOCKS target is sent. Protocol availability is not Tor bootstrap/readiness.
5. Write Arti's final configuration with defer_bootstrap=false and the returned external proxy address. Arti may have been prepared suspended with that config path; it must not resume before the final file and second blocked graph ACK exist. Do not toggle live security/bootstrap settings as a release mechanism.
6. Update only the reviewed same-incarnation loopback graph edge: Arti destination is this PT endpoint and the PT's allowed listening edge is independently checked. Only after the second ACK may the parent's Arti gate resume. The original official Arti functional signal and current protection lease are still required before connect/content.

`poll()` observes C gate waitpid status for the original child and consults the live lease after resume. `stop()` invalidates its generation and uses gate stop (stdin EOF/SIGINT, bounded kill/reap). It releases the state lock only after `childReaped=true`; helper disappearance or stop return without that observation stays `cleanupStatus=unconfirmed`, preserves the original gate/lock and rejects replacement. Parent lease/window/path failures must synchronously close preparation and invalidate WK/download state, then asynchronously stop all tracked exact gates; no dependency on deinit and no replacement process.

The gate preserves child stdin solely to honor TOR_PT_EXIT_ON_STDIN_CLOSE=1. Native provides only PATH, HOME and the four official PT environment variables. No control command, bridge string, user URL or secret is sent to child stdin. stdout is the private bounded protocol spool; there is no ordinary Process fallback if protection cannot acknowledge the graph.

`ExternalTransportProbe.swift` contains26 new synthetic protocol/peer/config/environment/local-state checks only; all passed with Swift6 and C's actual RootPreparationClient/OwnedBackendStartGate source. Compile the current Core sources (including those two additive files once supplied by C), PrivacyTorPlatform.swift, BundledTorBackend.swift, TorExternalTransport.swift and that probe in a dedicated scratch module. No old19/17 or live outlet matrix is rerun. Actual pinned Lyrebird protocol startup remains NOT_RUN while there is no real production graph ACK; C's synthetic diagnostic fixture does not authorize vendor resume or establish OS isolation. Production route admission remains false.

```sh
swiftc -swift-version 6 -module-name YNXBrowserCore -parse-as-library apps/browser/native/Sources/YNXBrowserCore/*.swift apps/browser/native/Sources/YNXBrowserNative/PrivacyTorPlatform.swift apps/browser/native/Sources/YNXBrowserNative/BundledTorBackend.swift apps/browser/native/Sources/YNXBrowserNative/TorExternalTransport.swift apps/browser/privacy-routing/tor/tests/ExternalTransportProbe.swift -o /tmp/ynx-p05-tor/external-transport-probe
/tmp/ynx-p05-tor/external-transport-probe
```

Before the parent copies C's two additive source files into Core, include their exact original macos-filter paths as extra swiftc arguments. The same-module imports emit expected warnings in this focused build; normal Native imports Core as a separate module. Bind the parent control client to Root preparation before graph review, as required by C; the PT consumer does not assemble, authorize or silently alter the full backend graph.
