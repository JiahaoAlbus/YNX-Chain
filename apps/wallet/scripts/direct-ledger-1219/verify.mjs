import assert from "node:assert/strict";
import {constants, closeSync, fstatSync, openSync, readFileSync, realpathSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {X509Certificate} from "node:crypto";
import {directBinding, emulatorTLS} from "../prepare-direct-ledger.mjs";

export const labAssets = Object.freeze([
  "assets/isolated-leaf.der", "assets/isolated-leaf.sha256", "assets/isolated-ledger.txt"
]);

function readBounded(path, limit) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    assert(stat.isFile() && stat.size > 0 && stat.size <= limit, "Expected bounded public input");
    const bytes = readFileSync(fd);
    assert.equal(bytes.length, stat.size, "Public input changed during measurement");
    return bytes;
  } finally { closeSync(fd); }
}

// Require external, independently pinned files even if Gradle reuses every
// staged asset. No private key, user account or network access is needed.
export function labInputs(args) {
  const [config, configSHA256, der, leafSHA256] = args;
  assert(args.length === 4 && args.every(Boolean), "Expected config configSHA256 leafDER leafSHA256");
  for (const pin of [configSHA256, leafSHA256]) assert.match(pin, /^[0-9a-f]{64}$/);
  const ledger = directBinding(readBounded(config, 1024), configSHA256);
  const [port, , coreSHA256] = ledger.split("\n");
  const gateway = Number(port);
  assert(gateway >= 38012 && gateway < 47992, "Port outside android-ledger-tls range");
  const leaf = readBounded(der, 4096);
  const spki = emulatorTLS(leaf, leafSHA256);
  const expires = new X509Certificate(leaf).validTo;
  const receipt = {configSHA256, leafSHA256, spki, expires, port: gateway + 1, coreSHA256,
    emulatorOnly: true, endpointContacted: false, deviceApprovalVerified: false};
  return {receipt, expected: [leaf, Buffer.from(spki), Buffer.from(ledger)]};
}

export function verifyLabAssets(args, entries, extract) {
  const {receipt, expected} = labInputs(args);
  assert.deepEqual(entries.filter(n => n.startsWith("assets/isolated-")).sort(), labAssets);
  for (const [i, path] of labAssets.entries()) {
    assert(expected[i].equals(extract(path)), "APK differs from independent input at " + path);
  }
  return receipt;
}

// Check the merged manifest and packaged JS, not the launcher overlay or
// Gradle version alone. This catches a stale bundle, not malicious code.
export function verifyLabEntry(entries, info, manifest, bundle) {
  assert.match(info, /^package: name='com\.ynxweb4\.wallet' versionCode='68' versionName='1\.0\.62-testnet-preview-custody-lab'/m);
  return verifyReadonlyEntry(entries, info, manifest, bundle, ["1.0.62-testnet-preview-custody-lab","tlsLab"]);
}

export function verifyPhoneEntry(entries, info, manifest, bundle) {
  assert.match(info, /^package: name='com\.ynxweb4\.wallet' versionCode='69' versionName='1\.0\.63-testnet-preview-device-lab'/m);
  assert.match(info, /uses-permission: name='android\.permission\.ACCESS_NETWORK_STATE'/);
  return verifyReadonlyEntry(entries, info, manifest, bundle, ["1.0.63-testnet-preview-device-lab","tlsPhoneLab","deviceLab"]);
}

function verifyReadonlyEntry(entries, info, manifest, bundle, markers) {
  assert.match(info, /uses-permission: name='android\.permission\.INTERNET'/);
  assert.doesNotMatch(info, /^application-debuggable$/m);
  assert(!entries.some(name => /\.(key|pem|pkcs8|p12|jks|keystore)$/i.test(name)), "Unexpected credential file");
  assert.equal(entries.filter(n => n === "assets/index.android.bundle").length, 1);
  const application = manifest.indexOf("E: application ");
  assert(application >= 0);
  const app = manifest.slice(application);
  for (const attr of ["usesCleartextTraffic", "allowBackup"]) {
    assert.match(app, new RegExp("android:" + attr + "\\([^)]+\\)=\\(type 0x12\\)0x0\\b"));
  }
  assert.match(app, /"com\.ynxweb4\.wallet\.CustodyLabLauncher"/);
  assert.doesNotMatch(app, /android\.intent\.action\.VIEW|android\.intent\.category\.BROWSABLE|android:scheme|ApprovalEnrollmentActivity/);
  const js = bundle();
  for (const literal of [...markers,"YNXApprovalInspection","YNXIsolatedLedger"]) {
    assert(js.includes(literal), "Packaged JS missing " + literal);
  }
}

if (process.argv[1] && process.argv[1] !== "-" && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  console.log(JSON.stringify(labInputs(process.argv.slice(2)).receipt));
}
