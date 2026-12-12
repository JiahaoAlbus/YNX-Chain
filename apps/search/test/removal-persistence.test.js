import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SearchStore, canonicalDocumentUrl } from "../src/store.js";
import { indexRegisteredSource } from "../src/crawler.js";
import { createSearchBackup, reindexSearchBackup, restoreSearchBackup } from "../src/recovery.js";

// New authored harmless QA text, not an asserted third-party or live publication grant.
const registration = {
  url: "https://owned-local-sample.example/~guide?q=note", label: "Owned local QA sample",
  sourceType: "authorized-public", owner: "Local sample author", jurisdiction: "Isolated local verification only",
  authorizationEvidence: "direct-task-authorized newly authored local samples only",
  authorizationReviewedAt: "2026-11-21T00:00:00.000Z", robotsPolicy: "respect",
  permittedScope: ["owned local sample only"], termsUrl: "https://owned-local-sample.example/terms",
  permittedUse: "index-snippet-link", storageRight: true, snippetRight: true, aiRetrievalRight: false,
  retentionDays: 1, languages: ["en"], freshnessSloSeconds: 60, maxRequestsPerMinute: 30, backoffSeconds: 30,
  allowedDataClasses: ["public-docs"], defaultDataClass: "public-docs",
  removalUrl: "https://owned-local-sample.example/removal", correctionUrl: "https://owned-local-sample.example/correction",
};
const document = { url: registration.url, title: "Amberorchid local sample",
  text: "Amberorchid is owned harmless local test text for durable URL removal verification.",
  dataClass: "public-docs", language: "en", contentType: "text/plain" };

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "ynx-removal-regression-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "index.json"), store = new SearchStore(path);
  const source = await store.registerSource(registration);
  return { directory, path, store, source };
}
async function remove(store, url = document.url) {
  const item = await store.createCase("removal", { sourceUrl: url, reason: "Owned local sample author requests durable removal" });
  return store.updateCase(item.id, "removed", "Approved for the owned local sample only", "local-test-operator");
}

test("approved URL removal survives reindex, restart, source re-registration and case status changes", async t => {
  const { path, store, source } = await fixture(t);
  await store.indexDocument(source.id, document);
  const item = await remove(store, "HTTPS://OWNED-LOCAL-SAMPLE.EXAMPLE.:443/%7eguide?%71=note#section");
  const restarted = new SearchStore(path);
  assert.equal((await restarted.search("amberorchid")).total, 0);
  assert.equal((await restarted.snapshot()).sources[source.id].documentCount, 0);
  for (const url of [document.url, "https://owned-local-sample.example/%7Eguide?q=note#other"]) {
    await assert.rejects(restarted.indexDocument(source.id, { ...document, url }), { code: "SEARCH_DOCUMENT_REMOVED" });
  }
  const otherSource = await restarted.registerSource({ ...registration, id: "same-origin-new-registration" });
  await assert.rejects(restarted.indexDocument(otherSource.id, document), { code: "SEARCH_DOCUMENT_REMOVED" });
  await restarted.updateCase(item.id, "under-review", "Case review alone cannot reinstate removed content");
  await restarted.updateCase(item.id, "rejected", "No reinstatement capability is supplied by this status change");
  await restarted.clearPrivateData();
  await assert.rejects(new SearchStore(path).indexDocument(source.id, document), { code: "SEARCH_DOCUMENT_REMOVED" });
  assert.equal((await restarted.snapshot()).cases[item.id].audit.filter(event => event.event === "removed").length, 1);
});

test("normalization does not remove distinct paths, reserved escapes or query order", async t => {
  const { store, source } = await fixture(t);
  const base = "https://owned-local-sample.example";
  for (const path of ["/guide", "/guide/", "/Guide", "/a%2Fb", "/a/b", "/guide?a=1&b=2", "/guide?b=2&a=1"]) {
    await store.indexDocument(source.id, { ...document, url: base + path });
  }
  await remove(store, base + "/guide#fragment");
  await remove(store, base + "/a%2fb");
  await remove(store, base + "/guide?a=1&b=2");
  const snapshot = await store.snapshot();
  assert.equal(snapshot.sources[source.id].documentCount, 4);
  assert.deepEqual(new Set(Object.values(snapshot.documents).map(item => new URL(item.url).pathname + new URL(item.url).search)),
    new Set(["/guide/", "/Guide", "/a/b", "/guide?b=2&a=1"]));
  assert.equal(canonicalDocumentUrl("HTTPS://OWNED-LOCAL-SAMPLE.EXAMPLE:443/%7eguide?%71=note#part"), document.url);
});

test("a submitted or rejected case does not grant removal", async t => {
  const { store, source } = await fixture(t);
  await store.indexDocument(source.id, document);
  const item = await store.createCase("removal", { sourceUrl: document.url, reason: "Unapproved local sample removal request" });
  assert.equal((await store.search("amberorchid")).total, 1);
  await store.indexDocument(source.id, document);
  await store.updateCase(item.id, "rejected", "Not approved");
  await store.indexDocument(source.id, document);
  assert.equal((await store.snapshot()).removedUrls.length, 0);
});

test("crawler rejects a known removal before DNS and a late response after approval", async t => {
  const { store, source } = await fixture(t);
  let release, signal;
  const bodyReady = new Promise(resolve => { signal = resolve; });
  const bodyRelease = new Promise(resolve => { release = resolve; });
  const requests = [];
  // Controlled transport race only; no fixture is claimed as live crawling evidence.
  const crawl = indexRegisteredSource(store, source, {
    resolveHost: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchImpl: async url => {
      requests.push(String(url));
      if (String(url).endsWith("/robots.txt")) return new Response("User-agent: *\nAllow: /\n");
      signal(); await bodyRelease;
      return new Response(document.text, { headers: { "content-type": "text/plain" } });
    },
  });
  await bodyReady;
  await remove(store);
  release();
  await assert.rejects(crawl, { code: "SEARCH_DOCUMENT_REMOVED" });
  assert.equal(requests.length, 2);
  assert.equal((await store.search("amberorchid")).total, 0);
  const retrySource = (await store.snapshot()).sources[source.id];
  assert.ok(Date.parse(retrySource.nextEligibleAt) > Date.now());
  await assert.rejects(indexRegisteredSource(store, retrySource, {
    resolveHost: async () => { assert.fail("known removal reached DNS"); },
    fetchImpl: async () => { assert.fail("known removal reached fetch"); },
  }), { code: "SEARCH_DOCUMENT_REMOVED" });
  assert.equal((await store.snapshot()).sources[source.id].documentCount, 0);
});

test("queued writes cannot race an approved removal", async t => {
  const { store, source } = await fixture(t);
  const item = await store.createCase("removal", { sourceUrl: document.url, reason: "Remove during concurrent local index writes" });
  const outcomes = await Promise.allSettled([
    store.indexDocument(source.id, document),
    store.updateCase(item.id, "removed", "Approved local removal"),
    store.indexDocument(source.id, document),
  ]);
  assert.equal(outcomes[0].status, "fulfilled");
  assert.equal(outcomes[1].status, "fulfilled");
  assert.equal(outcomes[2].reason.code, "SEARCH_DOCUMENT_REMOVED");
  const snapshot = await store.snapshot();
  assert.equal(Object.keys(snapshot.documents).length, 0);
  assert.equal(snapshot.sources[source.id].documentCount, 0);
});

test("legacy resurrected snapshots are hidden and counts repaired from the original removed audit", async t => {
  const { path, store, source } = await fixture(t);
  const oldDocument = await store.indexDocument(source.id, document);
  const item = await remove(store);
  const legacy = JSON.parse(await readFile(path, "utf8"));
  delete legacy.removedUrls;
  legacy.documents[oldDocument.id] = oldDocument;
  legacy.sources[source.id].documentCount = 17;
  legacy.cases[item.id].status = "under-review";
  // Deliberate old-version disk fixture, never a mutation of a real profile or corpus.
  await writeFile(path, JSON.stringify(legacy));
  const restored = new SearchStore(path);
  assert.equal((await restored.search("amberorchid")).total, 0);
  assert.equal((await restored.snapshot()).sources[source.id].documentCount, 0);
  await assert.rejects(restored.indexDocument(source.id, document), { code: "SEARCH_DOCUMENT_REMOVED" });
});

test("verified backup restore and public reindex preserve withdrawal without private case text", async t => {
  const { directory, path, store, source } = await fixture(t);
  await store.indexDocument(source.id, document);
  await store.indexDocument(source.id, { ...document, url: "https://owned-local-sample.example/control", title: "Cobaltanchor local control", text: "Cobaltanchor remains independently searchable after the other document is removed." });
  const item = await remove(store);
  const backup = await createSearchBackup({ sourcePath: path, bundleDir: join(directory, "backup") });
  const restoredPath = join(directory, "restored.json"), rebuiltPath = join(directory, "rebuilt.json");
  await restoreSearchBackup({ manifestPath: backup.manifestPath, destinationPath: restoredPath });
  const result = await reindexSearchBackup({ manifestPath: backup.manifestPath, destinationPath: rebuiltPath });
  assert.equal(result.removedUrlCount, 1);
  for (const database of [restoredPath, rebuiltPath]) {
    const reader = new SearchStore(database);
    await assert.rejects(reader.indexDocument(source.id, document), { code: "SEARCH_DOCUMENT_REMOVED" });
    assert.equal((await reader.search("amberorchid")).total, 0);
    assert.equal((await reader.search("cobaltanchor")).total, 1);
    assert.equal((await reader.snapshot()).sources[source.id].documentCount, 1);
  }
  const rebuilt = await new SearchStore(rebuiltPath).snapshot();
  assert.deepEqual(rebuilt.cases, {});
  assert.equal(JSON.stringify(rebuilt).includes(item.reason), false);
});
