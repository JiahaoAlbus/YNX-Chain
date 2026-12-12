import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile, access } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { SearchStore } from "../src/store.js";
import { createSearchBackup, restoreSearchBackup, reindexSearchBackup } from "../src/recovery.js";

const execute = promisify(execFile);
const cli = fileURLToPath(new URL("../scripts/recovery.mjs", import.meta.url));
const registration = {
  url: "https://owned-local-sample.example/", label: "Owned local recovery sample", sourceType: "authorized-public",
  owner: "Local sample author", jurisdiction: "Isolated local verification only",
  authorizationEvidence: "direct-task-authorized newly authored local samples only",
  authorizationReviewedAt: "2026-11-21T00:00:00.000Z", robotsPolicy: "respect", permittedScope: ["owned local sample only"],
  termsUrl: "https://owned-local-sample.example/terms", permittedUse: "index-snippet-link",
  storageRight: true, snippetRight: true, aiRetrievalRight: false, retentionDays: 1, languages: ["en"],
  freshnessSloSeconds: 60, maxRequestsPerMinute: 30, backoffSeconds: 30,
  allowedDataClasses: ["public-docs"], defaultDataClass: "public-docs",
  removalUrl: "https://owned-local-sample.example/removal", correctionUrl: "https://owned-local-sample.example/correction",
};
const document = { url: "https://owned-local-sample.example/~guide?q=note", title: "Amberrollback owned sample",
  text: "Amberrollback is newly authored harmless local QA text." };

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "ynx-current-recovery-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const currentIndexPath = join(root, "original.json"), store = new SearchStore(currentIndexPath);
  const source = await store.registerSource(registration);
  await store.indexDocument(source.id, document);
  await store.indexDocument(source.id, { ...document, url: registration.url + "control", title: "Cobaltanchor control", text: "Cobaltanchor remains searchable." });
  const backup = await createSearchBackup({ sourcePath: currentIndexPath, bundleDir: join(root, "old-backup") });
  const item = await store.createCase("removal", { sourceUrl: "HTTPS://OWNED-LOCAL-SAMPLE.EXAMPLE.:443/%7eguide?%71=note#section", reason: "Local author removes this owned sample after backup" });
  await store.updateCase(item.id, "removed", "Approved local sample only");
  return { root, currentIndexPath, store, source, backup };
}

for (const [name, recover] of [["restore", restoreSearchBackup], ["reindex", reindexSearchBackup]]) {
  test(`runtime ${name} carries newer current withdrawals into an older backup and restart`, async t => {
    const f = await fixture(t), destinationPath = join(f.root, name + ".json");
    const before = await readFile(f.currentIndexPath), backupBytes = await readFile(f.backup.dataPath);
    const result = await recover({ manifestPath: f.backup.manifestPath, destinationPath, currentIndexPath: f.currentIndexPath });
    assert.equal(result.archiveOnly, false);
    assert.equal(result.snapshotReady, true);
    assert.equal(result.runtimeReady, false); // Actual cutover/restart is a separate operation.
    assert.equal(result.requiresQuiescentCutover, true);
    assert.equal(result.effectiveRemovedUrlCount, 1);
    const restarted = new SearchStore(destinationPath);
    assert.equal((await restarted.search("amberrollback")).total, 0);
    assert.equal((await restarted.search("cobaltanchor")).total, 1);
    assert.equal((await restarted.snapshot()).sources[f.source.id].documentCount, 1);
    await assert.rejects(restarted.indexDocument(f.source.id, document), { code: "SEARCH_DOCUMENT_REMOVED" });
    assert.deepEqual(await readFile(f.currentIndexPath), before);
    assert.deepEqual(await readFile(f.backup.dataPath), backupBytes);
    if (name === "reindex") assert.deepEqual((await restarted.snapshot()).cases, {});
  });

  test(`runtime ${name} rejects a different current authority and changed source rights`, async t => {
    const f = await fixture(t), destinationPath = join(f.root, name + ".json"), copy = join(f.root, "copy.json");
    await writeFile(copy, await readFile(f.currentIndexPath));
    await assert.rejects(recover({ manifestPath: f.backup.manifestPath, destinationPath, currentIndexPath: copy }), /not the original backup source/);
    await assert.rejects(access(destinationPath), { code: "ENOENT" });
    await f.store.registerSource({ ...registration, id: f.source.id, enabled: false });
    await assert.rejects(recover({ manifestPath: f.backup.manifestPath, destinationPath, currentIndexPath: f.currentIndexPath }), /source governance differs/);
    await assert.rejects(access(destinationPath), { code: "ENOENT" });
  });
}

test("runtime reindex detects a concurrent current-index write and publishes no stale destination", async t => {
  const f = await fixture(t), destinationPath = join(f.root, "raced.json");
  const current = await readFile(f.currentIndexPath);
  let changed = false;
  await assert.rejects(reindexSearchBackup({ manifestPath: f.backup.manifestPath, destinationPath,
    currentIndexPath: f.currentIndexPath, clock: () => {
      // Deliberate local concurrent-writer integrity control, never real profile data.
      if (!changed) { changed = true; writeFileSync(f.currentIndexPath, Buffer.concat([current, Buffer.from("\n")])); }
      return new Date().toISOString();
    } }), /current index changed during recovery/);
  assert.equal(changed, true);
  await assert.rejects(access(destinationPath), { code: "ENOENT" });
  assert.equal((await f.store.search("amberrollback")).total, 0);
});

test("archive restore preserves exact historical bytes, and CLI requires an explicit recovery boundary", async t => {
  const f = await fixture(t), destinationPath = join(f.root, "archive.json");
  const result = await restoreSearchBackup({ manifestPath: f.backup.manifestPath, destinationPath });
  assert.equal(result.archiveOnly, true);
  assert.equal(result.runtimeReady, false);
  assert.deepEqual(await readFile(destinationPath), await readFile(f.backup.dataPath));
  for (const action of ["restore", "reindex"]) {
    const args = [cli, action, "--manifest", f.backup.manifestPath, "--destination", join(f.root, "unused-" + action + ".json")];
    await assert.rejects(execute(process.execPath, args), error => {
      assert.match(JSON.parse(error.stderr).error, /runtime recovery requires --current-index/); return true;
    });
    await assert.rejects(execute(process.execPath, [...args, "--current-index", f.currentIndexPath, "--archive-only", "true"]), error => {
      assert.match(JSON.parse(error.stderr).error, /mutually exclusive/); return true;
    });
  }
});
