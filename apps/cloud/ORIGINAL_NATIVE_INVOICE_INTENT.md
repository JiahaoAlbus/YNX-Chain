# Original Cloud Native invoice intent DATA

The original producer contract is P06 `internal/payproduct/pq_cloud.go`:
`productId = cloud.ide-usage`, `sourceOrder = original Request.BillID`,
`domainData = json.Marshal(original Request)`. Auth's original
`internal/authnativesource/cloud_bill.go` compares these same original values.
No new locator encoding or bill identity is introduced.

`(*cloud.IDEUsageBillProvenance).NativeInvoiceIntentDATA(productID, sourceOrder)`
maps only its currently held, validated original bill. The eleven DATA fields
are productId, optional storeId, sourceOrder, merchant, recipient, genesis,
nativeChainId, assetId, unitVersion, amountAtoms and domainData. Cloud has no
original StoreID; it remains absent. The original merchant/recipient must be
canonical lowercase accounts and the original asset must be YNXT/unitVersion1.
Zero charges, unsupported or missing original fields and changed references
are refused. Price or Source authority is never inferred from these fields.

Normal protected route:
`GET /api/v1/ide/deployments/{request}/billing/{period}/native-intent`.
There is no body or query. The existing IDE Source authenticates the caller
and authorizes the exact original operation before capture and before return.
Response: `{request, original, originalSHA256}`. `request` is the detached
eleven-field object; `original` retains the complete bill, tariff revision,
approval/registration/sample bindings, manifest version and full project Ref,
including original UNKNOWN state. The SHA256 binds Cloud provenance DATA,
not a Core signing message. Reads do not enter billUsage, Pay lookup, confirm,
invoice creation, pricing, signing or deployment execution.

The normal Node client consumes this route through
`nativeInvoiceIntentOriginal(selection, utcDay, {productId, sourceOrder, signal})`.
It checks the original V2 selection, project/Catalog distinction, operation,
amount/asset and exact original request DATA. The qualified owning Source must
already hold the original request/day locator and product reference; this
reader does not scan tenants or infer a locator from a BillID. P06 unwraps
`view.request` only after checking its original two-field reference. An opaque
Go holder stays in process. This DATA route does not create a Native source,
Root admission, Core terms, payer review or payment/refund permission.

P04 owns the Cloud reader/mapping/router. P06 owns normal consumer composition.
Original Auth owns independent qualified ProductSource/Native admission.
