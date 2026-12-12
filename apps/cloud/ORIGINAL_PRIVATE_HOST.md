# Original Cloud parent in the private Core host

The existing standalone `ynx-cloudd` constructs `cloud.New(Config)` then `cloud.NewServerWithLimits`. No equivalent shared in-process host previously existed. `cloud.OpenOriginalPrivateHost` now uses those same constructors and the original storage-recovery worker/API handler. Per the controller's current assignment, P06 owns necessary normal product-host composition glue; Core retains ownership of the real ledger/Application/BlockStore and does not take on Cloud glue. Pay owns its Service/Store and native hosting; Auth owns its Source; LINK owns its transport. Cloud does not import Core/Pay or instantiate a ledger.

```go
cloudHost, err := cloud.OpenOriginalPrivateHost(ctx,
    cloud.OriginalPrivateHostConfig{
        Cloud: cloud.Config{
            StatePath: absoluteQADataDirectory + "/state.json",
            ObjectDir: absoluteQADataDirectory + "/objects",
            // Actual original Cloud Config providers only, if supplied.
            // Missing Wallet/Auth/AI providers retain normal unavailable defaults.
        },
        Limits: cloud.ServerLimits{MaxConcurrent: 128, RequestsPerMinute: 120},
        LifecycleInterval: 2 * time.Second,
        LifecycleBatch: 8,
    })
// Retain cloudHost BEFORE checking err, including an unavailable partial.
// On success borrow its exact parents; do not call New/NewServer again.
service, server, reader, err := cloudHost.Parents()
// Pass this exact reader to the original Pay/Auth normal host.
```

`StatePath` and `ObjectDir` must be explicit absolute canonical paths selected by the actual normal owner. These match the original Cloud data layout. QA must use its own newly assigned directory; this module does not move/migrate a running user's data. It never selects an environment credential, opens a TCP/Unix listener, scans existing accounts, commissions Source, signs, submits, installs or deploys anything.

`Parents() (*Service, *Server, *IDEUsageBillReader, error)` returns the exact single objects created by the host, with the same individual `Service`, `Server` and `BillReader` getters. Parent access after retire/cancellation fails closed. `Handler() (http.Handler, error)` returns the retained original Cloud API handler with an admission/drain wrapper, not a test/static handler or an authorization provider. The owning normal private listener may mount it once. No Cloud/Docs Web route is created. `StorageRecoveryError() error` retains the first worker error for the normal host's private diagnostics.

The original journal path is exactly `clean(StatePath) + ".ide-deployments"`. The unique Server owns one journal descriptor and one reader. Binding a reader creates no directory, lock, usage file or deployment service. The original `Capture` opens only existing private canonical original records under a shared read-only lock and validates the original full bill. Missing journal/bill fails closed. This removes an accidental dependency on first enabling IDE execution with Source/OCI. It does not turn a bill into Pay authority. If independently admitted IDE execution is enabled on this same Server, it reuses the same journal object and original writer constructor; it cannot replace the reader or open a second bill database.

The original signed selection, current Core terms/member/nonce, merchant/store association/epoch and independent Root/anchor remain mandatory in Auth/Pay. They cannot be inferred from a Cloud parent pointer, local health or an available reader. The factory can supply real parents without those credentials; sensitive routes still fail closed. Normal private Cloud host readiness is distinct from Pay Source admission.

Shutdown is owned, without foreign callbacks or closing borrowed Core/Pay parents:

1. Stop private listener admission. Retire Pay/Auth using their original normal lifecycle, and call `cloudHost.Retire()`; this stops Cloud admission, cancels its original storage worker and retires the reader.
2. Drain admitted Pay/Auth children separately. Call `cloudHost.Join(ctx)` to drain Cloud handlers and the storage worker. A cancelled Join reports its error and retains the parents; it does not imply successful cleanup.
3. Close original Pay/Auth children before any borrowed Cloud parents. Then call `cloudHost.Close()`. Cloud closes only its reader and owned V2 authority children; the original Service has no independent Close/parent FD. Original Catalog/Source and Core/Pay parents remain under their own owners.
4. Close Core-owned resources in the Core owner's order. Do not obtain replacement parents or renew an entered UNKNOWN operation.

Close with live Cloud children is nonblocking and returns sticky `ErrOriginalPrivateHostChildrenRetained`; it retains the parents. After Join, another Close completes cleanup while preserving that same first error. Repeated successful Close stays successful. Constructor failures also retain their first cause and nonnil partial. No cleanup clears UNKNOWN or performs a monetary/billing write.

The functional controls use actual Cloud constructors, API handlers, storage worker and private original bill files. PUBLIC pricing/approval fixtures only create isolated test originals; they are not production commissioning or real payment evidence. Cold original UNKNOWN capture performs no invoice lookup, reserve, confirm or POST. P06 and LINK must still run the complete normal private hosting chain against the original resource owners; Cloud's local checks alone do not prove that integration.

`apps/cloud/tests/private-host-normal-consumer.go.txt` is the executable minimal QA composition. Copy it unchanged into an owned command directory inside the matching normal module and build it with the original Go toolchain. Run `cloud-private-host-qa -qa-root /absolute/new/qa-directory`. It refuses a preexisting directory, runs two normal factory cycles over its own new state, checks exact reader identity, exercises the real Cloud health/deployment gates without opening a listener, checks that no IDE journal was created, and retires/joins/closes the real worker and handlers. It does not create Core/Pay objects or substitute their authority. The original host constructor itself does not refuse established original Cloud paths; that fresh-directory restriction belongs only to this QA consumer.
