import { readFile } from "node:fs/promises";
import { SearchStore } from "../src/store.js";

export async function writeBundledIndex(destination) {
  const doc = JSON.parse(await readFile(new URL("../local/python-doc.json", import.meta.url), "utf8"));
  const store = new SearchStore(destination);
  const source = await store.registerSource({
    id: "python-stdlib-zoneinfo",
    url: doc.url,
    label: "Python standard library",
    sourceType: "authorized-public",
    owner: doc.rightsHolder,
    jurisdiction: "US",
    authorizationEvidence: `PSF License Version 2. Public documentation title and link only. ${doc.licenseUrl}`,
    robotsPolicy: "respect",
    permittedScope: [doc.url],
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
    termsUrl: doc.licenseUrl,
    correctionUrl: "https://docs.python.org/3/bugs.html",
    removalUrl: "https://www.python.org/psf/contact/",
  });
  await store.indexDocument(source.id, {
    url: doc.url,
    title: doc.title,
    text: "",
    fetchedAt: doc.fetchedAt,
    contentType: "text/html",
    dataClass: "public-docs",
  }, source);
}
