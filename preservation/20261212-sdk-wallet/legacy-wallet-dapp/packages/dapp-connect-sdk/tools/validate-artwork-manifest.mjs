import {readFileSync} from "node:fs";

const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const isNonemptyString = value => typeof value === "string" && value.trim().length > 0;

function validate(manifest) {
  if (!isObject(manifest)) return {code: "ARTWORK_VALIDATION_FAILED", missing: [], platformMissing: [], invalid: ["ARTWORK_MANIFEST_NOT_OBJECT"]};

  const strings = ["productId", "artworkVersion", "sourceVector", "appIcon", "launchSplash", "downloadCover", "assetManifest", "sha256"];
  const missing = [...strings, "screenshots"].filter(key => !manifest[key] || (Array.isArray(manifest[key]) && !manifest[key].length));
  const invalid = strings.filter(key => !isNonemptyString(manifest[key])).map(key => `ARTWORK_FIELD_INVALID:${key}`);
  if (!Array.isArray(manifest.screenshots) || !manifest.screenshots.length || !manifest.screenshots.every(isNonemptyString)) invalid.push("SCREENSHOTS_INVALID");

  const platform = isObject(manifest.platformIcons) ? manifest.platformIcons : {};
  if (!isObject(manifest.platformIcons)) invalid.push("PLATFORM_ICONS_NOT_OBJECT");
  const platformMissing = ["androidAdaptive", "androidMonochrome", "iosAppIcon", "macosIcon", "windowsIcon", "pwaIcon"].filter(key => !isNonemptyString(platform[key]));
  if (typeof manifest.sourceVector !== "string" || !/\.svg$/i.test(manifest.sourceVector)) invalid.push("SOURCE_VECTOR_NOT_SVG");
  if (typeof manifest.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(manifest.sha256)) invalid.push("ARTWORK_SHA256_INVALID");
  const assets = [manifest.appIcon, manifest.launchSplash, manifest.downloadCover, ...(Array.isArray(manifest.screenshots) ? manifest.screenshots : [])];
  for (const asset of assets) if (typeof asset === "string" && /(?:default|vite|react|placeholder|framework)/i.test(asset)) invalid.push("DEFAULT_OR_PLACEHOLDER_ASSET");

  if (missing.length || platformMissing.length || invalid.length) return {code: "ARTWORK_VALIDATION_FAILED", missing, platformMissing, invalid};
  return {valid: true, productId: manifest.productId, artworkVersion: manifest.artworkVersion, sha256: manifest.sha256};
}

function main() {
  const input = process.argv[2];
  if (!input) { process.stdout.write("ARTWORK_MANIFEST_PATH_REQUIRED\n"); process.exitCode = 2; return; }
  let manifest;
  try { manifest = JSON.parse(readFileSync(input, "utf8")); }
  catch { process.stdout.write("ARTWORK_MANIFEST_INVALID_JSON\n"); process.exitCode = 2; return; }
  const report = validate(manifest);
  process.stdout.write(`${JSON.stringify(report)}\n`);
  if (report.code) process.exitCode = 2;
}

main();
