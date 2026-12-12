import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { SearchStore } from "../src/store.js";
import { indexRegisteredSource } from "../src/crawler.js";
import { createSearchBackup, restoreSearchBackup, reindexSearchBackup } from "../src/recovery.js";

// Newly authored synthetic samples. No public source permission or real credentials.
const registration = {
  id: "owned-withdrawal-a", url: "https://owned-withdrawal.example/guide", label: "Owned withdrawal sample",
  sourceType: "authorized-public", owner: "Local sample author", jurisdiction: "Isolated local tests only",
  authorizationEvidence: "direct-task-approved newly authored synthetic samples only",
  authorizationReviewedAt: "2026-11-29T00:00:00.000Z", robotsPolicy: "respect",
  permittedScope: ["owned synthetic sample"], termsUrl: "https://owned-withdrawal.example/terms",
  permittedUse: "index-snippet-link", storageRight: true, snippetRight: true, aiRetrievalRight: false,
  retentionDays: 1, languages: ["en"], freshnessSloSeconds: 60, maxRequestsPerMinute: 30, backoffSeconds: 30,
  allowedDataClasses: ["public-docs"], defaultDataClass: "public-docs",
  removalUrl: "https://owned-withdrawal.example/removal", correctionUrl: "https://owned-withdrawal.example/correction",
};
const document = { url: registration.url, title: "Amberwithdrawal synthetic guide",
  text: "Amberwithdrawal is a newly authored harmless synthetic document for source withdrawal checks.",
  dataClass: "public-docs", language: "en", contentType: "text/plain" };
const control = { ...registration, id: "owned-control-b", url: "https://owned-control.example/guide" };
const controlDocument = { ...document, url: control.url, title: "Cobaltretained synthetic guide",
  text: "Cobaltretained remains searchable when only the separate source is withdrawn." };

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "ynx-source-withdrawal-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "index.json"), store = new SearchStore(path);
  const source = await store.registerSource(registration);
  return { root, path, store, source };
}
function transport(store, action = async () => {}) {
  const calls = { resolve: 0, fetch: 0 };
  return { calls, options: {
    resolveHost: async () => { calls.resolve++; return [{ address: "93.184.216.34", family: 4 }]; },
    fetchImpl: async value => {
      calls.fetch++;
      const robots = String(value).endsWith("/robots.txt");
      await action(robots ? "robots" : "content");
      return new Response(robots ? "User-agent: *\nAllow: /" : document.text,
        { status: 200, headers: { "content-type": "text/plain" } });
    },
  } };
}

test("withdrawn source rejects its stale crawler before any DNS or request", async t => {
  const f = await fixture(t), io = transport(f.store);
  await f.store.registerSource({ ...registration, enabled: false });
  const error = await indexRegisteredSource(f.store, f.source, io.options).then(() => null, error => error);
  assert.deepEqual(io.calls, { resolve: 0, fetch: 0 });
  assert.equal(error?.code, "SEARCH_SOURCE_DISABLED");
  const current = (await f.store.snapshot()).sources[f.source.id];
  assert.equal(current.enabled, false); assert.equal(current.indexingStatus, "disabled");
  assert.equal(current.nextEligibleAt, null);
});

test("withdrawal during robots stops content fetch and retains disabled status", async t => {
  const f = await fixture(t);
  const io = transport(f.store, async phase => {
    if (phase === "robots") await f.store.registerSource({ ...registration, enabled: false });
  });
  const error = await indexRegisteredSource(f.store, f.source, io.options).then(() => null, error => error);
  assert.equal(io.calls.fetch, 1);
  assert.equal(error?.code, "SEARCH_SOURCE_DISABLED");
  const current = (await f.store.snapshot()).sources[f.source.id];
  assert.equal(current.indexingStatus, "disabled"); assert.equal(current.documentCount, 0);
});

test("late response cannot commit into a withdrawn then explicitly reapproved source", async t => {
  const f = await fixture(t);
  const io = transport(f.store, async phase => {
    if (phase === "content") {
      await f.store.registerSource({ ...registration, enabled: false });
      await f.store.registerSource({ ...registration, enabled: true });
    }
  });
  await assert.rejects(indexRegisteredSource(f.store, f.source, io.options), { code: "SEARCH_SOURCE_CHANGED" });
  assert.equal((await f.store.search("amberwithdrawal")).total, 0);
  const current = (await f.store.snapshot()).sources[f.source.id];
  assert.equal(current.indexingStatus, "registered"); assert.equal(current.documentCount, 0);
  const fresh = transport(f.store);
  await indexRegisteredSource(f.store, current, fresh.options);
  assert.equal((await f.store.search("amberwithdrawal")).total, 1);
});

test("queued late status and document writes cannot replace withdrawal", async t => {
  const f = await fixture(t);
  await f.store.registerSource({ ...registration, enabled: false });
  await assert.rejects(f.store.setSourceStatus(f.source.id, "ready", {}, f.source), { code: "SEARCH_SOURCE_DISABLED" });
  await assert.rejects(f.store.indexDocument(f.source.id, document, f.source), { code: "SEARCH_SOURCE_DISABLED" });
  assert.equal((await f.store.snapshot()).sources[f.source.id].indexingStatus, "disabled");
});

test("existing admin source API withdraws all source hits, preserves control and survives cold server", async t => {
  const root = await mkdtemp(join(tmpdir(), "ynx-source-api-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "index.json"), token = randomUUID();
  const prior = { data: process.env.YNX_SEARCH_DATA_PATH, token: process.env.YNX_SEARCH_ADMIN_TOKEN,
    logs: process.env.YNX_SEARCH_STRUCTURED_LOGS };
  process.env.YNX_SEARCH_DATA_PATH = path; process.env.YNX_SEARCH_ADMIN_TOKEN = token;
  process.env.YNX_SEARCH_STRUCTURED_LOGS = "off";
  t.after(() => {
    for (const [key, value] of Object.entries({ YNX_SEARCH_DATA_PATH: prior.data, YNX_SEARCH_ADMIN_TOKEN: prior.token,
      YNX_SEARCH_STRUCTURED_LOGS: prior.logs })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  async function start() {
    const instance = await import("../src/server.js?withdrawal-test=" + randomUUID());
    instance.server.listen(0, "127.0.0.1"); await once(instance.server, "listening");
    const origin = "http://127.0.0.1:" + instance.server.address().port;
    async function close() { instance.server.closeAllConnections(); await new Promise(resolve => instance.server.close(resolve)); }
    t.after(close);
    return { ...instance, origin, close };
  }
  async function request(instance, route, value, authorized = false) {
    const response = await fetch(instance.origin + route, { method: value === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", ...(authorized ? { authorization: "Bearer " + token } : {}) },
      body: value === undefined ? undefined : JSON.stringify(value) });
    return { status: response.status, value: await response.json() };
  }
  const first = await start();
  assert.equal((await request(first, "/api/sources", registration, true)).status, 201);
  assert.equal((await request(first, "/api/sources", control, true)).status, 201);
  // Real original Store ingestion, not an assertion that the public crawler ran.
  await first.store.indexDocument(registration.id, document);
  await first.store.indexDocument(registration.id, { ...document, url: registration.url + "/two" });
  await first.store.indexDocument(control.id, controlDocument);
  const beforeQuery = (await request(first, "/api/search?q=amberwithdrawal")).value;
  assert.equal(beforeQuery.total, 2);
  assert.equal(beforeQuery.indexRevision, (await request(first, "/api/index/status")).value.revision);
  assert.equal((await request(first, "/api/sources", { ...registration, enabled: false })).status, 401);
  assert.equal((await request(first, "/api/search?q=amberwithdrawal")).value.total, 2);
  const withdrawn = await request(first, "/api/sources", { ...registration, enabled: false }, true);
  assert.equal(withdrawn.status, 201); assert.equal(withdrawn.value.enabled, false);
  assert.equal(withdrawn.value.indexingStatus, "disabled");
  const withdrawnQuery = (await request(first, "/api/search?q=amberwithdrawal")).value;
  assert.equal(withdrawnQuery.total, 0);
  assert.ok(withdrawnQuery.indexRevision > beforeQuery.indexRevision);
  assert.equal(withdrawnQuery.indexRevision, (await request(first, "/api/index/status")).value.revision);
  assert.equal((await request(first, "/api/search?q=cobaltretained")).value.total, 1);
  // No public URL fetch: a disabled source must refuse before the normal crawler.
  const denied = await request(first, "/api/sources/" + registration.id + "/index", {}, true);
  assert.equal(denied.status, 409); assert.equal(denied.value.code, "SEARCH_SOURCE_DISABLED");
  await first.close();
  const cold = await start();
  assert.equal((await request(cold, "/api/search?q=amberwithdrawal")).value.total, 0);
  assert.equal((await request(cold, "/api/search?q=cobaltretained")).value.total, 1);
  assert.equal((await cold.store.snapshot()).sources[registration.id].enabled, false);
});

for (const [name, recover] of [["restore", restoreSearchBackup], ["reindex", reindexSearchBackup]]) {
  test(`withdrawn source blocks old ${name}; post-withdrawal recovery and control remain current`, async t => {
    const f = await fixture(t);
    await f.store.registerSource(control);
    await f.store.indexDocument(f.source.id, document);
    await f.store.indexDocument(control.id, controlDocument);
    const backup = await createSearchBackup({ sourcePath: f.path, bundleDir: join(f.root, "old-backup") });
    await f.store.registerSource({ ...registration, enabled: false });
    const original = await readFile(f.path), oldBytes = await readFile(backup.dataPath);
    const destinationPath = join(f.root, "old-" + name + ".json");
    await assert.rejects(recover({ manifestPath: backup.manifestPath, destinationPath, currentIndexPath: f.path }), /source governance differs/);
    await assert.rejects(access(destinationPath), { code: "ENOENT" });
    const currentBackup = await createSearchBackup({ sourcePath: f.path, bundleDir: join(f.root, "current-backup") });
    const currentDestination = join(f.root, "current-" + name + ".json");
    await recover({ manifestPath: currentBackup.manifestPath, destinationPath: currentDestination, currentIndexPath: f.path });
    const restarted = new SearchStore(currentDestination);
    assert.equal((await restarted.search("amberwithdrawal")).total, 0);
    assert.equal((await restarted.search("cobaltretained")).total, 1);
    assert.deepEqual(await readFile(f.path), original);
    assert.deepEqual(await readFile(backup.dataPath), oldBytes);
  });
}
