# Social QA16 login and R6 service overlay

Client commit `777684d05a0aa017d12afead67f3ca8ca96ae0cd` and version code 16. This directory preserves the public portions of the QA login handler, original request lookup, authenticated transaction log migration, Android package selection, release verifier, and the same-kernel data framing bridge. Each path under go-overlay is relative to the matching YNX-Chain Go module. The directory is a source overlay, not a standalone Go module. Build with Go 1.25.13.

The full internal build also needs the matched private Source, ordinary role, joint custodian, device reader, and system libraries. Do not synthesize credentials, service rows or Root approvals from this tree. No operation grants, live approval, deployment metadata, host inventory, private receipts, Android credentials, or deployment actions are included.

The lookup must never begin another request. A missing original remains unresolved. Stop before switching generations if secure journal authentication or registration verification fails. Once any successor operation is persisted, do not restore an older file or authorize an automatic downgrade. Preserve unresolved states and the actual journal. The two earlier device review tests remain unresolved. This branch does not claim activated registration or two-device acceptance.

R6.1 registers a single process-local diagnostic per QA consumer on failure of
the current profile check before admission. No login key, request, account or
private error is logged. The HTTP error contract and original custody are
unchanged. The QA route checks run in the actual Linux kernel package. The
server is a linked candidate without activation pins. Approval and actual
deployment remain outstanding. This does not change the Android package.
