import { readFile } from "node:fs/promises";
import { SearchStore } from "../src/store.js";

export function publicPythonSource(url) {
  const match = /^https:\/\/docs\.python\.org\/3\/library\/([a-z][a-z0-9_.]*)\.html$/.exec(url);
  if (!match) throw new Error("Expected a Python standard-library documentation URL.");
  const licenseUrl = "https://docs.python.org/3/license.html";
  return {
    id: `python-stdlib-${match[1]}`,
    url,
    label: "Python standard library",
    sourceType: "authorized-public",
    owner: "Python Software Foundation",
    jurisdiction: "US",
    authorizationEvidence: `PSF License Version 2. Public documentation title and link only. ${licenseUrl}`,
    robotsPolicy: "respect",
    permittedScope: [url],
    languages: ["en"],
    defaultDataClass: "public-docs",
    allowedDataClasses: ["public-docs"],
    permittedUse: "metadata-only",
    storageRight: true,
    snippetRight: false,
    aiRetrievalRight: false,
    retentionDays: 365,
    freshnessSloSeconds: 86400,
    maxRequestsPerMinute: 4,
    backoffSeconds: 120,
    termsUrl: licenseUrl,
    correctionUrl: "https://docs.python.org/3/bugs.html",
    removalUrl: "https://www.python.org/psf/contact/",
  };
}

export async function writeBundledIndex(destination) {
  const catalog = JSON.parse(await readFile(new URL("../local/python-docs.json", import.meta.url), "utf8"));
  const store = new SearchStore(destination);
  for (const doc of catalog.documents) {
    const source = await store.registerSource(publicPythonSource(doc.url));
    await store.indexDocument(source.id, {
      url: doc.url,
      title: doc.title,
      text: "",
      fetchedAt: doc.fetchedAt,
      contentType: "text/html",
      dataClass: "public-docs",
    }, source);
  }
}
