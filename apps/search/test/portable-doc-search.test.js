import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createContext, runInContext } from "node:vm";
import { publicPythonSource } from "../scripts/seed-local-doc.mjs";
import { SearchStore, canonicalDocumentUrl } from "../src/store.js";

const catalog = JSON.parse(await readFile(new URL("../local/python-docs.json", import.meta.url), "utf8"));
const script = await readFile(new URL("../src/portable-doc-search.js", import.meta.url), "utf8");
const context = createContext({}, { codeGeneration: { strings: false, wasm: false } });
runInContext(script, context);
const day = 86400000;
const newest = Math.max(...catalog.documents.map(doc => Date.parse(doc.fetchedAt)));
const now = newest + 3600000;
const latest = new Date(newest).toISOString();
const byModule = name => catalog.documents.find(doc => doc.url.endsWith("/" + name + ".html"));
const sqlite = byModule("sqlite3");
const source = publicPythonSource(sqlite.url);
const noRows = state => ({ state, count: 0, updatedAt: null, results: [] });

function search(query, db, time = now, docs = catalog) {
  return JSON.parse(JSON.stringify(context.YNXSearchDocs(query, docs, db, time)));
}

// Use the real v4 source registry, indexing transaction, digests, case updates
// and disk representation. The clock and profile are isolated from real users.
async function profile(t) {
  const directory = await mkdtemp(join(tmpdir(), "ynx-local-doc-search-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const clock = () => new Date(now).toISOString();
  const store = new SearchStore(join(directory, "index.json"), { clock });
  for (const doc of catalog.documents) {
    const current = await store.registerSource({ ...publicPythonSource(doc.url), authorizationReviewedAt: clock() });
    await store.indexDocument(current.id, { ...doc, text: "", dataClass: "public-docs", contentType: "text/html" }, current);
  }
  return store;
}

test("bare context exposes only a pure callable and the 11 exact catalog rows", () => {
  assert.deepEqual(Object.keys(context), ["YNXSearchDocs"]);
  for (const name of ["URL", "TextEncoder", "require", "fetch", "process", "Buffer"]) {
    assert.equal(runInContext("typeof " + name, context), "undefined");
  }
  const docs = structuredClone(catalog);
  docs.documents.reverse();
  const before = structuredClone(docs);
  const result = search("Python 标准库", null, now, docs);
  assert.equal(result.state, "ok");
  assert.equal(result.count, 11);
  assert.equal(result.updatedAt, latest);
  assert.deepEqual(result.results, [...catalog.documents].sort((a, b) => Date.parse(b.fetchedAt) - Date.parse(a.fetchedAt)));
  assert.deepEqual(search("Python 3.15.3 documentation", null), result);
  assert.deepEqual(docs, before);
});

test("English phrases, Chinese aliases and module names return only matching source metadata", () => {
  const queries = {
    zoneinfo: ["IANA time zone", "timezone", "Python 时区转换", "時區", "时 区"],
    asyncio: ["async io", "Asynchronous I/O", "异步协程", "事件循环"],
    csv: ["CSV file reading and writing", "csv 读写", "逗号分隔"],
    decimal: ["decimal fixed-point", "floating point arithmetic", "十进制运算"],
    graphlib: ["graph-like structures", "图算法", "拓扑排序"],
    logging: ["logger", "logging facility", "日志记录", "write log file"],
    pathlib: ["filesystem paths", "path", "文件路径", "目錄", "file path"],
    sqlite3: ["SQLite", "ＳＱＬｉｔｅ３", "DB-API", "SQLite databases", "如何打开数据库？", "資料庫"],
    statistics: ["mathematical statistics", "mean", "统计平均值"],
    tomllib: ["TOML parser", "配置文件", "read a TOML file"],
    zipfile: ["ZIP archives", "zip compression", "解压缩文件", "壓縮", "How do I read a ZIP file in Python?"],
  };
  for (const [name, aliases] of Object.entries(queries)) {
    for (const q of [name, ...aliases]) assert.deepEqual(search(q, null).results, [byModule(name)], q);
  }
  assert.deepEqual(search("sqlite3 and time zone", null).results, [sqlite, byModule("zoneinfo")]);
  assert.deepEqual(search("路径 ZIP 压缩包", null).results, [byModule("zipfile"), byModule("pathlib")]);
});

test("unknown text, query boundaries and punctuation cannot become code or generic Python matches", () => {
  const noMatch = { state: "ok", count: 11, updatedAt: latest, results: [] };
  for (const q of ["python platinumunlistedreference", "Python 无此主题", "Python 4.0", "___", "☁️", "a".repeat(256),
    "__proto__", "constructor", "[](){}", "'));globalThis.foo = 42;//"]) {
    assert.deepEqual(search(q, null), noMatch, q);
  }
  assert.equal(context.foo, undefined);
  for (const q of [false, 1, null, [], {}, "", "   ", "a".repeat(257), "\u0000sqlite3", "\ud800"]) {
    assert.deepEqual(search(q, null), noRows("invalid"));
  }
});

test("existing index must be structurally usable and cannot default to fresh seed data", () => {
  const skeleton = { version: 4, revision: 0, sources: {}, documents: {}, cases: {}, removedUrls: [] };
  for (const input of [undefined, true, "null", [], {}, skeleton, { ...skeleton, removedUrls: null }]) {
    assert.deepEqual(search("sqlite3", input), noRows("unavailable"));
  }
  for (const change of [
    docs => { docs.rightsHolder = "Unknown"; },
    docs => { docs.licenseUrl += "?other"; },
    docs => { docs.documents[0].title = "unreviewed title"; },
    docs => { docs.documents[0].url = "https://docs.python.org/3/library/unreviewed.html"; },
    docs => { docs.documents[0].url = "https://docs.python.org@unreviewed.invalid/"; },
    docs => { docs.documents[0].fetchedAt = latest; },
    docs => { docs.documents[0] = docs.documents[1]; },
  ]) {
    const modified = structuredClone(catalog);
    change(modified);
    assert.deepEqual(search("Python", null, now, modified), noRows("unavailable"));
  }
});

test("original SearchStore matches all 11 modules with the current metadata-only grant", async t => {
  const store = await profile(t);
  const db = await store.snapshot(), before = structuredClone(db);
  for (const doc of catalog.documents) {
    const name = doc.url.slice(doc.url.lastIndexOf("/") + 1, -5);
    const stored = await store.search(name);
    const hit = search(name, db);
    assert.equal(hit.count, 11);
    assert.deepEqual(hit.results, stored.results.map(row => ({
      url: row.sourceUrl, title: row.title, fetchedAt: row.freshness.fetchedAt,
    })));
    assert.deepEqual(hit.results, [doc]);
  }
  assert.deepEqual(db, before);
});

test("a removed row is hidden after a later status change, restart and same-source reapproval", async t => {
  const store = await profile(t);
  const prior = await store.snapshot();
  const item = await store.createCase("removal", {
    sourceUrl: "HTTPS://DOCS.PYTHON.ORG.:443/3/library/%73qlite3.html#section", reason: "Isolated test case only",
  });
  assert.deepEqual(search("database", await store.snapshot()).results, [sqlite]);
  await store.updateCase(item.id, "removed", "Approved in isolated profile");
  await store.updateCase(item.id, "rejected", "Subsequent case status");
  await store.registerSource(source);
  const restarted = new SearchStore(store.path);
  assert.equal((await restarted.search("sqlite3")).total, 0);
  const db = JSON.parse(await readFile(store.path, "utf8"));
  const expected = { state: "ok", count: 10, updatedAt: latest, results: [] };
  assert.deepEqual(search("SQLite", db), expected);
  assert.deepEqual(search("read a SQLite database file", db), expected);
  assert.deepEqual(search("How do I read a ZIP file in Python?", { ...db, removedUrls: [byModule("zipfile").url] }).results, []);
  // A historical v4 index can contain an obsolete row and only the case audit.
  db.documents = prior.documents;
  delete db.removedUrls;
  assert.deepEqual(search("数据库", db), expected);
  assert.deepEqual(search("zoneinfo", db).results, [byModule("zoneinfo")]);
  assert.deepEqual(search("sqlite3", await restarted.snapshot()), expected);
});

test("URL withdrawal aliases agree with SearchStore and never merge distinct resources", async t => {
  const db = await (await profile(t)).snapshot();
  const base = "https://docs.python.org/3/library/";
  for (const value of [
    sqlite.url, "HTTPS://DOCS.PYTHON.ORG.:443/3/library/%73qlite3.html#abc",
    base + "other/../sqlite3.html", base + "%2e/sqlite3.html", base + "sqlite3%2ehtml",
    base + "SQLite3.html", sqlite.url + "/", sqlite.url + "?q=1", base + "sqlite3.html%2F",
    "http://docs.python.org/3/library/sqlite3.html", "https://docs.python.org:8080/3/library/sqlite3.html",
  ]) {
    const expected = canonicalDocumentUrl(value) === sqlite.url ? [] : [sqlite];
    assert.deepEqual(search("SQLite", { ...db, removedUrls: [value] }).results, expected, value);
  }
  for (const broken of [
    { version: 3 }, { revision: -1 }, { sources: [] }, { documents: null }, { removedUrls: {} },
    { removedUrls: ["malformed"] }, { cases: null }, { cases: { id: { status: "removed" } } },
  ]) assert.deepEqual(search("SQLite", { ...db, ...broken }), noRows("unavailable"));
});

test("source withdrawal and changed grants shield historical metadata, same grant can be reapproved", async t => {
  const store = await profile(t);
  for (const changes of [
    { enabled: false },
    { authorizationEvidence: "A different approved grant for this test only" },
    { languages: ["fr"] },
    { defaultDataClass: "public-web", allowedDataClasses: ["public-web"] },
    { enabled: true },
  ]) {
    await store.registerSource({ ...source, ...changes });
    const stored = await store.search("sqlite3");
    const db = await store.snapshot();
    const expected = changes.enabled ? [sqlite] : [];
    assert.equal(stored.total, expected.length);
    assert.deepEqual(search("SQLite", db).results, expected);
    assert.equal(search("database", db).count, expected.length + 10);
    assert.deepEqual(search("asyncio", db).results, [byModule("asyncio")]);
  }
});

test("damaged correspondence, changed scope and unexpected content cannot add results", async t => {
  const original = await (await profile(t)).snapshot();
  for (const edit of [
    s => { s.indexingStatus = "disabled"; }, s => { s.permittedScope = ["*"]; },
    s => { s.dataRights.storage = false; }, s => { s.dataRights.aiRetrieval = true; },
    s => { s.terms.permittedUse = "index-fulltext-link"; }, s => { s.robots.policy = "explicit-override"; },
    s => { s.authorization.referenceDigest = "0".repeat(64); }, s => { s.retentionDays = -1; },
    (_, d) => { d.disabled = true; }, (_, d) => { d.removed = true; }, (_, d) => { d.text = "unreviewed"; },
    (_, d) => { d.indexingStatus = "disabled"; },
    (_, d) => { d.title = "unreviewed"; }, (_, d) => { d.url = "https://unreviewed.invalid/"; },
    (_, d) => { d.sourceId = "other"; }, (_, d) => { d.fetchedAt = latest; },
    (_, d) => { d.indexReceipt.digest = "0".repeat(64); }, (_, d) => { d.indexReceipt.revision++; },
    (_, d) => { d.indexReceipt.status = "removed"; }, (_, d) => { d.indexReceipt.extra = true; },
  ]) {
    const db = structuredClone(original);
    edit(db.sources[source.id], Object.values(db.documents).find(doc => doc.url === sqlite.url));
    assert.deepEqual(search("SQLite", db), { state: "ok", count: 10, updatedAt: latest, results: [] }, String(edit));
  }
  const db = structuredClone(original);
  db.documents.extra = { url: "https://unreviewed.invalid/", title: "unreviewed" };
  for (const doc of Object.values(db.documents)) doc.terms = ["unreviewed"];
  db.privacyAudit = [{ text: "unreviewed" }];
  db.walletChallenges = { example: "unreviewed" };
  assert.deepEqual(search("unreviewed", db).results, []);
  assert.deepEqual(search("Python", db), search("Python", null));
});

test("an out-of-scope sibling body disables the whole title-only source after applying removals", async t => {
  const store = await profile(t), db = await store.snapshot();
  const record = Object.values(db.documents).find(doc => doc.url === sqlite.url);
  const url = "https://docs.python.org/3/library/example-other.html";
  db.documents.old = { ...record, url, text: "Isolated synthetic stale content" };
  for (const removed of [false, true]) {
    if (removed) db.removedUrls.push(url);
    await writeFile(store.path, JSON.stringify(db));
    const expected = removed ? 1 : 0;
    assert.equal((await store.search("sqlite3")).total, expected);
    assert.equal(search("sqlite3", db).results.length, expected);
    assert.deepEqual(search("pathlib", db).results, [byModule("pathlib")]);
  }
});

test("source dates survive the 96-hour stale threshold and expire individually at the shorter retention", async t => {
  const db = await (await profile(t)).snapshot();
  const fetched = Date.parse(sqlite.fetchedAt);
  const stale = search("sqlite3", db, newest + 4 * day);
  assert.deepEqual(stale.results, [sqlite]);
  assert.equal(stale.updatedAt, latest);
  assert.deepEqual(search("sqlite3", null, fetched + 365 * day - 1).results, [sqlite]);
  assert.deepEqual(search("sqlite3", null, fetched + 365 * day).results, []);
  for (const time of [newest + 365 * day, 0, NaN, Infinity]) {
    assert.deepEqual(search("Python", db, time), noRows("unavailable"));
    assert.deepEqual(search("Python", null, time), noRows("unavailable"));
  }
  db.sources[source.id].retentionDays = 1;
  assert.deepEqual(search("sqlite3", db, fetched + day - 1).results, [sqlite]);
  assert.deepEqual(search("sqlite3", db, fetched + day).results, []);
  db.sources["python-stdlib-zipfile"].enabled = false;
  assert.equal(search("unmatched", db).updatedAt, byModule("tomllib").fetchedAt);
});
