import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./generate-selector-metadata.mjs", import.meta.url));
const prior = '{"retained":"prior selector index"}\n';
const artifactName = "artifacts/contracts/Counter.sol/Counter.json";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ynx-selector-metadata-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const output = path.join(root, "artifacts/ynx-selector-metadata.json");
  fs.mkdirSync(path.dirname(output));
  fs.writeFileSync(output, prior);
  const run = () => spawnSync(process.execPath, [script], { cwd: root, encoding: "utf8" });
  return { root, output, run };
}

test("missing, empty or malformed compiler output preserves the prior selector index", (t) => {
  const { root, output, run } = fixture(t);
  const missing = run();
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Compiled contract artifacts are missing/);
  assert.equal(fs.readFileSync(output, "utf8"), prior);

  const artifact = path.join(root, artifactName);
  fs.mkdirSync(path.dirname(artifact), { recursive: true });
  const empty = run();
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /No compiled contract artifacts found/);
  assert.equal(fs.readFileSync(output, "utf8"), prior);

  fs.writeFileSync(artifact, "{");
  assert.equal(run().status, 1);
  assert.equal(fs.readFileSync(output, "utf8"), prior);
});

test("a valid build replaces the prior selector index and clears staging", (t) => {
  const { root, output, run } = fixture(t);
  const artifact = path.join(root, artifactName);
  fs.mkdirSync(path.dirname(artifact), { recursive: true });
  fs.writeFileSync(artifact, JSON.stringify({
    contractName: "Counter",
    sourceName: "contracts/Counter.sol",
    abi: ["function count() view returns (uint256)"],
    deployedBytecode: "0x6306661abd",
  }));

  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const index = JSON.parse(fs.readFileSync(output, "utf8"));
  assert.deepEqual(index.artifacts[artifactName].functions, [{
    name: "count",
    signature: "count()",
    selector: "0x06661abd",
    bytecodeSelectorMatched: true,
  }]);
  assert.deepEqual(fs.readdirSync(path.dirname(output)).sort(), ["contracts", "ynx-selector-metadata.json"]);
});
