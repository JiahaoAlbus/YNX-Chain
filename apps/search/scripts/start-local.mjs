import { copyFile, link, mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    port: { type: "string" },
    "data-root": { type: "string" },
    seed: { type: "string" },
    "bundled-docs": { type: "boolean", default: false },
  },
});
const portText = values.port ?? (values["bundled-docs"] ? "4315" : "4313");
const port = Number(portText);
if (!/^\d+$/.test(portText) || port < 1 || port > 65535) {
  throw new Error("Choose a TCP port from 1 to 65535.");
}
const defaultRoot = process.platform === "darwin"
  ? join(homedir(), "Library", "Application Support", "YNX Search Local")
  : join(homedir(), ".ynx-search-local");
const profile = join(resolve(values["data-root"] ?? defaultRoot), String(port));
const index = join(profile, "index.json");
process.umask(0o077);
await mkdir(profile, { recursive: true, mode: 0o700 });
if (values.seed && values["bundled-docs"]) throw new Error("Select one initial index.");
let shouldSeed = Boolean(values.seed);
if (values["bundled-docs"]) {
  try {
    if (!(await stat(index)).isFile()) throw new Error("The profile index must be a regular file.");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    shouldSeed = true;
  }
}
if (shouldSeed) {
  const staging = await mkdtemp(join(profile, ".seed-"));
  try {
    const copy = join(staging, "index.json");
    if (values.seed) {
      await copyFile(resolve(values.seed), copy);
    } else {
      const { writeBundledIndex } = await import("./seed-local-doc.mjs");
      await writeBundledIndex(copy);
    }
    // Publish the complete copy only if this profile has no existing index.
    await link(copy, index);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    if (values.seed) throw new Error("This profile already has an index. Restart without --seed to keep using it.");
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

// This entry serves local searches independently of any operator or gateway environment.
for (const name of Object.keys(process.env)) {
  if (name.startsWith("YNX_")) delete process.env[name];
}
const origin = `http://127.0.0.1:${port}`;
process.env.YNX_SEARCH_DATA_PATH = index;
process.env.YNX_PUBLIC_ORIGIN = origin;
process.env.YNX_SEARCH_STRUCTURED_LOGS = "off";
process.env.YNX_RELEASE_CHANNEL = "local";
const { server } = await import("../src/server.js");
server.once("error", error => {
  console.error(error.code === "EADDRINUSE" ? `Port ${port} is already in use.` : error.message);
  process.exitCode = 1;
});
server.listen(port, "127.0.0.1", () => console.log(`YNX Search: ${origin}/\nIndex: ${index}`));
