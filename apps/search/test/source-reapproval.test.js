import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SearchStore } from "../src/store.js";

// Fresh harmless records. No real source authority, public requests or user data.
const registration = {
  id: "reapproval-source", url: "https://owned-reapproval.example/", label: "Reapproval sample",
  sourceType: "authorized-public", owner: "Local test author", jurisdiction: "Local synthetic records only",
  authorizationEvidence: "original local sample grant", authorizationReviewedAt: "2026-11-29T00:00:00.000Z",
  robotsPolicy: "respect", permittedScope: ["owned test documents"],
  termsUrl: "https://owned-reapproval.example/terms", permittedUse: "index-snippet-link",
  storageRight: true, snippetRight: true, aiRetrievalRight: true, retentionDays: 1,
  languages: ["en", "fr"], freshnessSloSeconds: 60, maxRequestsPerMinute: 30, backoffSeconds: 30,
  allowedDataClasses: ["public-docs", "public-release"], defaultDataClass: "public-docs",
  removalUrl: "https://owned-reapproval.example/removal", correctionUrl: "https://owned-reapproval.example/correction",
};
const document = { url: registration.url + "guide", title: "Amberlegacy document",
  text: "Amberlegacy is harmless original local text retained for source reapproval tests.",
  language: "en", dataClass: "public-docs", contentType: "text/plain" };

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "ynx-reapproval-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "index.json"), store = new SearchStore(path);
  await store.registerSource(registration);
  await store.indexDocument(registration.id, document);
  const control = { ...registration, id: "independent-control", url: "https://owned-control.example/" };
  await store.registerSource(control);
  await store.indexDocument(control.id, { ...document, url: control.url, title: "Cobaltstable control",
    text: "Cobaltstable must remain searchable independently of the reapproved source." });
  return { root, path, store };
}

for (const [name, input] of [
  ["authorization reference", { authorizationEvidence: "new separate local reviewed grant" }],
  ["origin", { url: "https://new-owned-reapproval.example/" }],
]) {
  test(`same-id ${name} change hides old receipt before ranking and allows fresh indexing`, async t => {
    const f = await fixture(t), old = (await f.store.snapshot()).documents;
    const current = await f.store.registerSource({ ...registration, ...input });
    assert.equal((await f.store.search("amberlegacy")).total, 0);
    assert.equal((await f.store.search("amberlegacy", { aiRetrievalOnly: true })).total, 0);
    assert.equal((await f.store.search("cobaltstable")).total, 1);
    assert.deepEqual((await f.store.snapshot()).documents, old); // No historical erasure/rewrite.
    await f.store.indexDocument(current.id, { ...document, url: current.url + "fresh", title: "Jadecurrent record",
      text: "Jadecurrent is newly indexed under the actual current source grant." });
    assert.equal((await f.store.search("jadecurrent")).total, 1);
    assert.equal((await new SearchStore(f.path).search("amberlegacy")).total, 0);
  });
}

for (const [name, documentChange, sourceChange] of [
  ["data class", { dataClass: "public-release" }, { allowedDataClasses: ["public-docs"] }],
  ["language", { language: "fr" }, { languages: ["en"] }],
]) {
  test(`same-id ${name} narrowing excludes historical terms without disabling valid new rows`, async t => {
    const f = await fixture(t);
    await f.store.indexDocument(registration.id, { ...document, ...documentChange });
    const old = (await f.store.snapshot()).documents;
    await f.store.registerSource({ ...registration, ...sourceChange });
    assert.equal((await f.store.search("amberlegacy")).total, 0);
    assert.equal((await f.store.search("amberlegacy", { aiRetrievalOnly: true })).total, 0);
    assert.deepEqual((await f.store.snapshot()).documents, old);
    await assert.rejects(f.store.indexDocument(registration.id, { ...document, ...documentChange }));
    await f.store.indexDocument(registration.id, { ...document, url: registration.url + "current", title: "Jadecurrent valid row",
      text: "Jadecurrent remains permitted within the narrowed source policy." });
    assert.equal((await f.store.search("jadecurrent")).total, 1);
    assert.equal((await f.store.search("cobaltstable")).total, 1);
    assert.equal((await new SearchStore(f.path).search("amberlegacy")).total, 0);
  });
}

test("same grant reapproval preserves lawful historical records across a fresh registration generation", async t => {
  const f = await fixture(t), before = (await f.store.snapshot()).sources[registration.id];
  const current = await f.store.registerSource({ ...registration, label: "Reviewed descriptive label", languages: ["en"] });
  assert.notEqual(current.registrationGeneration, before.registrationGeneration);
  assert.equal((await f.store.search("amberlegacy")).total, 1);
  assert.equal((await f.store.search("amberlegacy", { aiRetrievalOnly: true })).total, 1);
  assert.equal((await new SearchStore(f.path).search("amberlegacy")).results[0].sourceLabel, "Reviewed descriptive label");
});

test("current metadata-only indexing cannot match discarded body text", async t => {
  const f = await fixture(t);
  const source = await f.store.registerSource({ ...registration, id: "metadata-current",
    url: "https://owned-metadata.example/", permittedUse: "metadata-only", snippetRight: false, aiRetrievalRight: false });
  await f.store.indexDocument(source.id, { ...document, url: source.url, title: "Metacatalog public title",
    text: "Bodyexclusive should be discarded before lexical matching." });
  assert.equal((await f.store.search("bodyexclusive")).total, 0);
  assert.equal((await f.store.search("metacatalog")).total, 1);
});

test("stale cached lexical terms outside the receipt-bound text do not affect matches", async t => {
  const f = await fixture(t), snapshot = await f.store.snapshot();
  const record = Object.values(snapshot.documents).find(record => record.sourceId === registration.id);
  // Deliberate corruption of a newly authored private fixture, never a live index.
  // Derived terms are outside the receipt: the verified text must remain the truth.
  record.terms.push("unboundcacheword");
  await writeFile(f.path, JSON.stringify(snapshot));
  assert.equal((await new SearchStore(f.path).search("unboundcacheword")).total, 0);
  assert.equal((await f.store.search("amberlegacy")).total, 1);
});
