import { test, expect } from "@playwright/test";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// An independent original service with newly authored owned text. No shared
// fixture is mutated and no external provider or public admin is contacted.
async function ownedService() {
  const root = await mkdtemp(join(tmpdir(), "ynx-response-order-"));
  const token = randomBytes(32).toString("hex");
  const script = `
    const {server,store}=await import('./src/server.js');
    const url='https://owned-local-sample.example/response-order';
    const source=await store.registerSource({url,label:'Owned response-order sample',sourceType:'authorized-public',
      owner:'Local sample author',jurisdiction:'Isolated local verification only',
      authorizationEvidence:'direct-task-authorized newly authored local samples only',authorizationReviewedAt:'2026-11-21T00:00:00.000Z',
      robotsPolicy:'respect',permittedScope:['owned local sample only'],termsUrl:'https://owned-local-sample.example/terms',
      permittedUse:'index-snippet-link',storageRight:true,snippetRight:true,aiRetrievalRight:false,retentionDays:1,languages:['en'],
      freshnessSloSeconds:60,maxRequestsPerMinute:30,backoffSeconds:30,allowedDataClasses:['public-docs'],defaultDataClass:'public-docs',
      removalUrl:'https://owned-local-sample.example/removal',correctionUrl:'https://owned-local-sample.example/correction'});
    await store.indexDocument(source.id,{url,title:'Amberresponse owned sample',text:'Amberresponse is newly authored harmless local QA text.'});
    server.listen(0,'127.0.0.1',()=>process.send({origin:'http://127.0.0.1:'+server.address().port,url}));
    process.on('SIGTERM',()=>{server.closeAllConnections();server.close(async()=>{await store.queue;process.exit(0)});});
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    cwd: process.cwd(), stdio: ["ignore", "ignore", "pipe", "ipc"],
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR,
      YNX_SEARCH_DATA_PATH: join(root, "index.json"), YNX_SEARCH_ADMIN_TOKEN: token, YNX_SEARCH_STRUCTURED_LOGS: "off" },
  });
  let stderr = "";
  child.stderr.on("data", chunk => { stderr += chunk; });
  const stopped = new Promise(resolve => child.once("exit", code => resolve(code)));
  try {
    const ready = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("owned service startup timeout")), 10_000);
      child.once("message", message => { clearTimeout(timeout); resolve(message); });
      child.once("exit", code => { clearTimeout(timeout); reject(new Error(`owned service exited ${code}: ${stderr}`)); });
    });
    return { ...ready, token, async close() { child.kill("SIGTERM"); expect(await stopped).toBe(0); await rm(root, { recursive: true, force: true }); } };
  } catch (error) {
    child.kill("SIGTERM"); await stopped; await rm(root, { recursive: true, force: true }); throw error;
  }
}

async function holdFirstSearch(page) {
  let notify, release, finished;
  const held = new Promise(resolve => { notify = resolve; });
  const resume = new Promise(resolve => { release = resolve; });
  const done = new Promise(resolve => { finished = resolve; });
  let count = 0;
  await page.route("**/api/search?**", async route => {
    if (++count !== 1) return route.continue();
    const response = await route.fetch();
    const data = await response.json();
    notify(data);
    const failure = await resume;
    try {
      await route.fulfill(failure ? { status: 503, contentType: "application/json", json: { error: "controlled delayed transport failure" } } : { response, json: data });
    } finally { finished(); }
  });
  return { held, done, release };
}

test("an older real search response cannot resurrect a row after a newer withdrawn result", async ({ page, request }) => {
  const service = await ownedService();
  let pending;
  try {
    await page.goto(service.origin);
    pending = await holdFirstSearch(page);
    await page.locator("#query").fill("amberresponse");
    await page.locator("#query").press("Enter");
    expect((await pending.held).total).toBe(1);
    const submission = await request.post(service.origin + "/api/removal", { data: { sourceUrl: service.url, reason: "Local author removes this owned sample" } });
    const item = await submission.json();
    const decision = await request.post(`${service.origin}/api/admin/cases/${item.case.id}/decision`, {
      headers: { authorization: "Bearer " + service.token }, data: { status: "removed", note: "Approved local sample only" },
    });
    expect(decision.status()).toBe(200);
    await page.locator("#query").press("Enter");
    await expect(page.locator("#state h3")).toHaveText("No indexed match");
    pending.release(false); await pending.done;
    // Round-trip through the page after the old response is delivered.
    await page.waitForTimeout(100);
    await expect(page.locator("#results .result")).toHaveCount(0);
    await expect(page.locator("#state h3")).toHaveText("No indexed match");
    expect((await (await request.get(service.origin + "/api/search?q=amberresponse")).json()).total).toBe(0);
  } finally { pending?.release(false); await service.close(); }
});

test("an older failure cannot overwrite a newer successful query", async ({ page }) => {
  const service = await ownedService();
  let pending;
  try {
    await page.goto(service.origin);
    pending = await holdFirstSearch(page);
    await page.locator("#query").fill("older-unmatched-query");
    await page.locator("#query").press("Enter");
    await pending.held;
    await page.locator("#query").fill("amberresponse");
    await page.locator("#query").press("Enter");
    await expect(page.locator("#results .result")).toHaveCount(1);
    pending.release(true); await pending.done;
    await page.waitForTimeout(100);
    await expect(page.locator("#state")).toBeHidden();
    await expect(page.locator("#results .result h3")).toHaveText("Amberresponse owned sample");
  } finally { pending?.release(false); await service.close(); }
});
