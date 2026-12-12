import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {after, test} from "node:test";

const directory = mkdtempSync(join(tmpdir(), "ynx-artwork-manifest-"));
const input = join(directory, "artwork.json");
const tool = fileURLToPath(new URL("../tools/validate-artwork-manifest.mjs", import.meta.url));
after(() => rmSync(directory, {recursive: true, force: true}));

function manifest() {
  return {
    productId: "wallet", artworkVersion: "1", sourceVector: "wallet-brand.svg",
    appIcon: "wallet-icon.png", launchSplash: "wallet-splash.png", downloadCover: "wallet-cover.png",
    screenshots: ["wallet-home.png"], assetManifest: "wallet-assets.json", sha256: "a".repeat(64),
    platformIcons: {
      androidAdaptive: "wallet-adaptive.png", androidMonochrome: "wallet-monochrome.png",
      iosAppIcon: "wallet-ios.png", macosIcon: "wallet-macos.png", windowsIcon: "wallet-windows.ico", pwaIcon: "wallet-pwa.png"
    }
  };
}

function runRaw(raw) {
  writeFileSync(input, raw);
  return spawnSync(process.execPath, [tool, input], {encoding: "utf8"});
}

function rejected(value) {
  const result = runRaw(JSON.stringify(value));
  assert.equal(result.signal, null);
  assert.equal(result.status, 2, `unexpected success for ${JSON.stringify(value)}`);
  assert.equal(result.stderr, "");
  const report = JSON.parse(result.stdout);
  assert.equal(report.code, "ARTWORK_VALIDATION_FAILED");
  assert.equal(report.valid, undefined);
  return report;
}

test("a complete artwork declaration succeeds without changing the input or reading assets", () => {
  const value = manifest(), raw = JSON.stringify(value);
  const result = runRaw(raw);
  assert.equal(result.status, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), {valid: true, productId: "wallet", artworkVersion: "1", sha256: value.sha256});
  assert.equal(readFileSync(input, "utf8"), raw);
});

test("extra metadata and platform entries remain compatible with uppercase SVG and SHA-256", () => {
  const value = manifest();
  value.sourceVector = "wallet-brand.SVG";
  value.sha256 = "B".repeat(64);
  value.notes = {review: "pending"};
  value.platformIcons.additionalPlatform = "wallet-extra.png";
  const result = runRaw(JSON.stringify(value));
  assert.equal(result.status, 0);
  assert.equal(JSON.parse(result.stdout).sha256, value.sha256);
});

test("JSON scalars and arrays always produce a nonzero validation result", () => {
  for (const value of [null, false, 0, "", true, 7, "wallet", [], [manifest()]]) rejected(value);
});

test("an empty object reports the missing declaration and platform fields", () => {
  const report = rejected({});
  assert.ok(report.missing.includes("productId"));
  assert.ok(report.missing.includes("screenshots"));
  assert.ok(report.platformMissing.includes("androidAdaptive"));
});

for (const field of ["productId", "artworkVersion", "sourceVector", "appIcon", "launchSplash", "downloadCover", "assetManifest", "sha256"]) {
  test(`${field} requires a nonempty string rather than a coerced value`, () => {
    for (const invalid of [null, false, 42, {}, [manifest()[field]], "", " \t\n"]) {
      rejected({...manifest(), [field]: invalid});
    }
    const value = manifest();
    delete value[field];
    assert.ok(rejected(value).missing.includes(field));
  });
}

test("screenshots requires a nonempty array of nonempty strings", () => {
  for (const screenshots of [null, false, "wallet-home.png", {}, [], [null], [42], [false], [{}], [[]], [""], [" \t"], ["wallet-home.png", ""]]) {
    rejected({...manifest(), screenshots});
  }
});

test("platformIcons requires an object and all six existing platform entries", () => {
  for (const platformIcons of [undefined, null, false, 42, "wallet-icons.png", [], {}]) {
    rejected({...manifest(), platformIcons});
  }
  for (const field of Object.keys(manifest().platformIcons)) {
    for (const invalid of [undefined, null, false, 42, {}, ["wallet-icon.png"], "", " \t"]) {
      const value = manifest();
      value.platformIcons[field] = invalid;
      assert.ok(rejected(value).platformMissing.includes(field));
    }
  }
});

test("existing SVG, hash and placeholder checks continue to reject invalid declarations", () => {
  assert.ok(rejected({...manifest(), sourceVector: "wallet.png"}).invalid.includes("SOURCE_VECTOR_NOT_SVG"));
  assert.ok(rejected({...manifest(), sha256: "z".repeat(64)}).invalid.includes("ARTWORK_SHA256_INVALID"));
  for (const field of ["appIcon", "launchSplash", "downloadCover"]) {
    assert.ok(rejected({...manifest(), [field]: "placeholder.png"}).invalid.includes("DEFAULT_OR_PLACEHOLDER_ASSET"));
  }
  assert.ok(rejected({...manifest(), screenshots: ["wallet-home.png", "default.png"]}).invalid.includes("DEFAULT_OR_PLACEHOLDER_ASSET"));
});

test("missing paths, unreadable files and malformed JSON retain explicit CLI failures", () => {
  const noPath = spawnSync(process.execPath, [tool], {encoding: "utf8"});
  assert.equal(noPath.status, 2);
  assert.equal(noPath.stdout, "ARTWORK_MANIFEST_PATH_REQUIRED\n");
  const missingFile = spawnSync(process.execPath, [tool, join(directory, "absent.json")], {encoding: "utf8"});
  assert.equal(missingFile.status, 2);
  assert.equal(missingFile.stdout, "ARTWORK_MANIFEST_INVALID_JSON\n");
  const invalidJson = runRaw("{\"productId\":");
  assert.equal(invalidJson.status, 2);
  assert.equal(invalidJson.stdout, "ARTWORK_MANIFEST_INVALID_JSON\n");
});
