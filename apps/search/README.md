# YNX Search

YNX Search is a bounded, persistent index over sources with recorded indexing
authorization. It never claims global web coverage or neutrality. Every result
includes its source URL and fetch/index freshness; empty and failed index states
remain visible.

### Use Search on this computer

With Node.js 20.11 or newer, run `npm run start:local` in `apps/search` and open
`http://127.0.0.1:4313/`. The browser search template is
`http://127.0.0.1:4313/?q={query}`. This entry serves the local index on
loopback and starts without operator or external-provider credentials. A new
profile starts empty.

To search an existing approved index, use
`npm run start:local -- --seed /path/to/index.json` on the first launch. It
copies the supplied snapshot into a dedicated profile for that port. Later
launches reuse the same profile. `--port 4314` selects another port and
`--data-root /path/to/profiles` selects another profile directory. Press
Ctrl+C in the service terminal when finished.

The standalone local package indexes titles and links for 11 Python standard
library pages. Try `sqlite3`, `pathlib`, `decimal`, or `asyncio` after startup.
Its launcher uses `--bundled-docs` and defaults to port 4318. The bundled
catalog initializes a new profile once, while existing profiles keep their
current records and withdrawals. Build the ZIP from a committed tree with
`python3 scripts/package-local.py --revision <commit> --output <new-zip-path>`.

```bash
npm run check
YNX_SEARCH_ADMIN_TOKEN='<operator secret>' npm start
```

Registering and indexing a source is an authenticated operator action:

```text
POST /api/sources
Authorization: Bearer <YNX_SEARCH_ADMIN_TOKEN>
{"url":"https://docs.example/","label":"Docs","authorizationEvidence":"ticket-1234","robotsPolicy":"respect"}

POST /api/sources/<source-id>/index
Authorization: Bearer <YNX_SEARCH_ADMIN_TOKEN>
```

The abbreviated registration payload above shows the endpoint shape, not a
complete approval record. Validation also requires the reviewed source type,
owner/jurisdiction, authorization review date, permitted scope, terms and use,
storage/snippet/AI rights, retention, languages, crawl limits, data classes and
remedy URLs (`validateSource` in `src/store.js`). A source record or a local QA
sample does not confer publication rights. The normal crawler retrieves the
registered URL after its public-network and robots checks; it does not promise
automatic whole-site crawling or arbitrary document upload.

Public endpoints include `/api/search`, `/api/index/status`, `/api/removal`,
`/api/correction`, and `/api/appeal`. Cases retain audit events and appeals must
link to an existing case. The web UI submits all three case types with source,
reason, evidence URLs, and the required parent case for appeals; it shows the
persistent case ID and current Trust-referral boundary after submission.

An operator decision of `removed` retains a durable URL denial. Later indexing,
source re-registration, case-status edits and process restart cannot reinstate
that URL. The crawler checks before fetching and the index checks again inside
its write transaction. Equivalent host/default-port, fragment and unreserved
percent-escape spellings share the denial; distinct paths and query ordering do
not. Submitted or rejected requests alone do not remove content. No automatic
reinstatement operation is exposed.

Existing v4 snapshots derive missing denials from their original removal audit;
reads hide previously resurrected documents and correct source counts. Verified
backup rebuilds retain the URL denials without copying private case text into
the public index. This local behavior does not grant any source or publication
rights.

Runtime recovery from an older backup must merge the **current original index**
withdrawals. Stop index/case writes throughout recovery and cutover, retain that
current index, and build a new destination:

```bash
npm run recovery -- restore --manifest /backup/manifest.json --destination /new/index.json --current-index /original/index.json
npm run recovery -- reindex --manifest /backup/manifest.json --destination /new/rebuilt.json --current-index /original/index.json
```

The source path, revision and unchanged source governance are checked; changed
governance requires explicit review rather than silently restoring old rights.
Current denials are merged, counts repaired, and concurrent current-index changes
reject the new candidate. Keep writes quiescent until the verified candidate is
selected and restarted; `snapshotReady` alone is not a live cutover receipt.
The original backup and current index are never overwritten. The exported
recovery functions retain historical exact-byte compatibility when no
`currentIndexPath` is provided, but label that output `archiveOnly: true` and
`runtimeReady: false`. CLI historical copies explicitly require
`--archive-only true`; they must not be selected as a runtime replacement.

The UI accepts results only from its latest search request, including empty and
failed responses; an older in-flight response cannot overwrite a newer query or
bring withdrawn rows back after a newer empty response. API responses are not
cached by the service worker. A visible page showing local results checks the
index revision every 15 seconds. A new revision or a restarted service triggers
a local refresh of the last submitted query and filters. This removes withdrawn
URLs and disabled sources from the page. Returning to the tab or reconnecting
also refreshes the submitted query. A failed check clears the displayed local
results and offers Retry. Draft text and external-provider searches are excluded
from these requests. Browser scheduling and request time affect when a change
becomes visible.
Submitted local query controls and the page number are retained in the current
browser history entry, without storing result rows or external-provider consent.
Returning from a result restores those controls and requests the current index
again, including any newer withdrawal. A failed refresh shows the normal Retry
action; external search requires another explicit opt-in.

The interface supports 12 locales (English, Simplified and Traditional Chinese,
Japanese, Korean, Spanish, French, German, Portuguese, Russian, Arabic, and
Indonesian); Arabic renders right-to-left. Security and coverage language comes
from the shared contract so translations cannot silently turn limited coverage
or bounded privacy into a stronger claim. The optional AI flow uses
`YNX_AI_GATEWAY_URL` and
`YNX_AI_GATEWAY_CLIENT_TOKEN`; without both it returns an honest unavailable
state. Context preview and explicit consent precede streaming, and citation
metadata is rejected unless every URL belongs to the retrieved indexed set.

## Staging operations

`deploy/` contains the reviewed loopback-only systemd unit, Caddy route and
environment template. The active Testnet Preview is:

- UI: <https://search-staging.43.153.202.237.sslip.io>
- health/version: <https://search-staging.43.153.202.237.sslip.io/api/health>

It starts with an empty approved-source inventory. AI, Wallet Gateway and Trust
remain unavailable until central operators provide their reviewed integrations;
no secret is stored in this repository.
