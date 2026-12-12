import { test, expect } from "@playwright/test";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// An independent original service with newly authored owned text. No shared
// fixture is mutated and no external provider or public admin is contacted.
async function ownedService({ port = 0, title = "Amberresponse owned sample" } = {}) {
  const root = await mkdtemp(join(tmpdir(), "ynx-response-order-"));
  const token = randomBytes(32).toString("hex");
  const script = `
    const {server,store}=await import('./src/server.js');
    const url='https://owned-local-sample.example/response-order';
    const registration={url,label:'Owned response-order sample',sourceType:'authorized-public',
      owner:'Local sample author',jurisdiction:'Isolated local verification only',
      authorizationEvidence:'direct-task-authorized newly authored local samples only',authorizationReviewedAt:'2026-11-21T00:00:00.000Z',
      robotsPolicy:'respect',permittedScope:['owned local sample only'],termsUrl:'https://owned-local-sample.example/terms',
      permittedUse:'index-snippet-link',storageRight:true,snippetRight:true,aiRetrievalRight:false,retentionDays:1,languages:['en'],
      freshnessSloSeconds:60,maxRequestsPerMinute:30,backoffSeconds:30,allowedDataClasses:['public-docs'],defaultDataClass:'public-docs',
      removalUrl:'https://owned-local-sample.example/removal',correctionUrl:'https://owned-local-sample.example/correction'};
    const source=await store.registerSource(registration);
    await store.indexDocument(source.id,{url,title:${JSON.stringify(title)},text:'Amberresponse is newly authored harmless local QA text.'});
    server.listen(${JSON.stringify(port)},'127.0.0.1',()=>process.send({origin:'http://127.0.0.1:'+server.address().port,url,registration:{...registration,id:source.id}}));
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

async function clickUnavailableResult(page, resultUrl) {
  const failedRequest = page.waitForEvent("requestfailed", req =>
    req.isNavigationRequest() && req.frame() === page.mainFrame() && req.url() === resultUrl);
  const navigation = page.waitForNavigation({ waitUntil: "domcontentloaded" }).catch(error => error);
  await page.locator("#results .result h3 a").click();
  const [failure, request] = await Promise.all([navigation, failedRequest]);
  expect(failure).toBeInstanceOf(Error);
  // Hosts can report DNS failure or close the connection to this reserved name.
  expect(request.failure().errorText).toMatch(/^net::ERR_(NAME_NOT_RESOLVED|CONNECTION_CLOSED)$/);
  expect(failure.message).toContain(request.failure().errorText);
}

for (const withdrawn of [false, true]) {
  test(`result navigation failure and Back restore controls and requery ${withdrawn ? "withdrawn" : "current"} results`, async ({ page, request }) => {
    const service = await ownedService();
    try {
      await page.goto(service.origin);
      await expect(page.locator("#source option")).toHaveCount(2);
      const sourceId = await page.locator("#source option").nth(1).getAttribute("value");
      await page.locator("#source").selectOption(sourceId);
      await page.locator("#freshness").selectOption("7");
      await page.locator("#type").selectOption("text/html");
      await page.locator("#query").fill("amberresponse");
      await page.locator("#query").press("Enter");
      await expect(page.locator("#results .result")).toHaveCount(1);
      await clickUnavailableResult(page, service.url);
      if (withdrawn) {
        const submission = await request.post(service.origin + "/api/removal", { data: { sourceUrl: service.url, reason: "Local author withdraws owned sample while away" } });
        const item = await submission.json();
        const decision = await request.post(`${service.origin}/api/admin/cases/${item.case.id}/decision`, {
          headers: { authorization: "Bearer " + service.token }, data: { status: "removed", note: "Approved local sample only" },
        });
        expect(decision.status()).toBe(200);
      }
      const refreshed = page.waitForResponse(response => response.url().startsWith(service.origin + "/api/search?"));
      await page.goBack({ waitUntil: "domcontentloaded" });
      expect((await refreshed).status()).toBe(200);
      await expect(page.locator("#query")).toHaveValue("amberresponse");
      await expect(page.locator("#source")).toHaveValue(sourceId);
      await expect(page.locator("#freshness")).toHaveValue("7");
      await expect(page.locator("#type")).toHaveValue("text/html");
      await expect(page.locator("#external-opt-in")).not.toBeChecked();
      await expect(page.locator("#results .result")).toHaveCount(withdrawn ? 0 : 1);
      if (withdrawn) await expect(page.locator("#state h3")).toHaveText("No indexed match");
      expect((await (await request.get(service.origin + "/api/search?q=amberresponse")).json()).total).toBe(withdrawn ? 0 : 1);
    } finally { await service.close(); }
  });
}

test("a failed return refresh retains the submitted query and retries the original service", async ({ page }) => {
  const service = await ownedService();
  try {
    await page.goto(service.origin);
    await page.locator("#query").fill("amberresponse");
    await page.locator("#query").press("Enter");
    await expect(page.locator("#results .result")).toHaveCount(1);
    await clickUnavailableResult(page, service.url);
    let refreshRequests = 0;
    // A controlled one-request transport failure. Retry uses the unchanged
    // actual service; no successful or empty search response is fabricated.
    await page.route("**/api/search?**", async route => {
      if (++refreshRequests === 1) return route.abort("failed");
      return route.continue();
    });
    await page.goBack({ waitUntil: "domcontentloaded" });
    await expect(page.locator("#query")).toHaveValue("amberresponse");
    await expect(page.locator("#state h3")).toHaveText("Search is unavailable");
    await expect(page.locator("#results .result")).toHaveCount(0);
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(page.locator("#results .result h3")).toHaveText("Amberresponse owned sample");
    expect(refreshRequests).toBe(2);
  } finally { await service.close(); }
});

test("an open page removes a withdrawn result without submitting the user's draft", async ({ page, request }) => {
  const service = await ownedService();
  try {
    await page.clock.install();
    const queries = [], externalQueries = [];
    page.on("request", req => {
      const url = new URL(req.url());
      if (url.pathname === "/api/search") queries.push(url.searchParams.get("q"));
      if (url.pathname === "/api/external/search") externalQueries.push(req.url());
    });
    await page.goto(service.origin);
    await page.locator("#query").fill("amberresponse");
    await page.locator("#query").press("Enter");
    await expect(page.locator("#results h3")).toHaveText("Amberresponse owned sample");
    const queryCount = queries.length;
    const unchanged = page.waitForResponse(r => r.url().endsWith("/api/index/status?view=revision"));
    await page.clock.fastForward(16_000);
    const marker = await (await unchanged).json();
    expect(Object.keys(marker).sort()).toEqual(["indexInstance", "revision"]);
    expect(Number.isSafeInteger(marker.revision)).toBe(true);
    expect(queries).toHaveLength(queryCount);

    await page.locator("#query").fill("unfinished private draft");
    // Keep the external opt-in selected without configuring a real provider.
    await page.locator("#external-opt-in").evaluate(input => { input.checked = true; });
    const submission = await request.post(service.origin + "/api/removal", { data: { sourceUrl: service.url, reason: "Owner withdraws the displayed QA sample" } });
    const { case: item } = await submission.json();
    const decision = await request.post(service.origin + "/api/admin/cases/" + item.id + "/decision", {
      headers: { authorization: "Bearer " + service.token }, data: { status: "removed", note: "Approved local withdrawal" },
    });
    expect(decision.status()).toBe(200);
    await page.clock.fastForward(16_000);
    await expect(page.locator("#state h3")).toHaveText("No indexed match");
    await expect(page.locator("#results .result")).toHaveCount(0);
    await expect(page.locator("#query")).toHaveValue("unfinished private draft");
    expect(queries).toEqual(["amberresponse", "amberresponse"]);
    expect(externalQueries).toEqual([]);
  } finally { await service.close(); }
});

test("losing contact with the index clears visible rows and Retry uses the submitted query", async ({ page }) => {
  const service = await ownedService();
  try {
    await page.clock.install();
    await page.goto(service.origin);
    await page.locator("#query").fill("amberresponse");
    await page.locator("#query").press("Enter");
    await expect(page.locator("#results h3")).toHaveText("Amberresponse owned sample");
    await page.locator("#query").fill("still typing");
    await page.route("**/api/index/status?view=revision", route => route.abort("failed"));
    await page.clock.fastForward(16_000);
    await expect(page.locator("#state h3")).toHaveText("Search is unavailable");
    await expect(page.locator("#results .result")).toHaveCount(0);
    await expect(page.locator("#ai-entry")).toBeEmpty();
    await page.unroute("**/api/index/status?view=revision");
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(page.locator("#results h3")).toHaveText("Amberresponse owned sample");
    await expect(page.locator("#query")).toHaveValue("still typing");
  } finally { await service.close(); }
});

test("disabling a whole source clears an open result page without a second submission", async ({ page, request }) => {
  const service = await ownedService();
  try {
    await page.goto(service.origin);
    await page.locator("#query").fill("amberresponse");
    await page.locator("#query").press("Enter");
    await expect(page.locator("#results h3")).toHaveText("Amberresponse owned sample");
    const withdrawal = await request.post(service.origin + "/api/sources", {
      headers: { authorization: "Bearer " + service.token }, data: { ...service.registration, enabled: false },
    });
    expect(withdrawal.status()).toBe(201);
    // Exercise the production interval in wall-clock time at least once.
    await expect(page.locator("#state h3")).toHaveText("No indexed match", { timeout: 25_000 });
    await expect(page.locator("#results")).toBeEmpty();
    await expect(page.locator("#query")).toHaveValue("amberresponse");
  } finally { await service.close(); }
});

test("restarting the service at the same numeric revision refreshes the visible page", async ({ page, request }) => {
  let service = await ownedService();
  try {
    await page.clock.install();
    await page.goto(service.origin + "/?q=amberresponse");
    await expect(page.locator("#results h3")).toHaveText("Amberresponse owned sample");
    const statusUrl = service.origin + "/api/index/status?view=revision";
    const before = await (await request.get(statusUrl)).json();
    const port = Number(new URL(service.origin).port);
    await service.close();
    service = null;
    service = await ownedService({ port, title: "Amberresponse replacement sample" });
    const after = await (await request.get(statusUrl)).json();
    expect(after.revision).toBe(before.revision);
    expect(after.indexInstance).not.toBe(before.indexInstance);
    await page.clock.fastForward(16_000);
    await expect(page.locator("#results h3")).toHaveText("Amberresponse replacement sample");
  } finally { await service?.close(); }
});

for (const action of ["submission", "source filter"]) {
  test(`a stalled ${action} becomes retryable and cannot revive a withdrawn result`, async ({ page, request }) => {
    const service = await ownedService();
    const queries = [], external = [], blocked = [], failed = [];
    let resume, deliveryDone, deliveryStarted = false;
    const release = new Promise(resolve => { resume = resolve; });
    try {
      await page.route("**/*", route => {
        if (new URL(route.request().url()).origin === service.origin) return route.continue();
        blocked.push(route.request().url());
        return route.abort("blockedbyclient");
      });
      page.on("request", req => {
        const url = new URL(req.url());
        if (url.pathname === "/api/search") queries.push({ query: url.searchParams.get("q"), source: url.searchParams.get("source") });
        if (url.pathname === "/api/external/search") external.push(req.url());
      });
      page.on("requestfailed", req => { if (new URL(req.url()).pathname === "/api/search") failed.push(req.failure()); });
      await page.goto(service.origin + (action === "source filter" ? "/?q=amberresponse" : ""));
      if (action === "source filter") await expect(page.locator("#results .result")).toHaveCount(1);

      let notify, finish;
      const held = new Promise(resolve => { notify = resolve; });
      deliveryDone = new Promise(resolve => { finish = resolve; });
      await page.route("**/api/search?**", async route => {
        deliveryStarted = true;
        try {
          // Fetch the original service snapshot, then delay only its delivery.
          // No fabricated successful/empty results or real external requests.
          const response = await route.fetch();
          const data = await response.json();
          await page.unroute("**/api/search?**");
          notify(data);
          await release;
          try { await route.fulfill({ response, json: data }); }
          catch { /* The production timeout may already have aborted this request. */ }
        } finally { finish(); }
      });
      if (action === "source filter") await page.locator("#source").selectOption(service.registration.id);
      else {
        await page.locator("#query").fill("amberresponse");
        await page.locator("#query").press("Enter");
      }
      expect((await held).total).toBe(1);
      await expect(page.locator("#state h3")).toHaveText("Search is unavailable", { timeout: 12_500 });
      await expect(page.locator("#results")).toBeEmpty();
      await expect.poll(() => failed.length).toBe(1);
      await page.locator("#query").fill("UNSUBMITTED_AFTER_TIMEOUT");

      const submission = await request.post(service.origin + "/api/removal", {
        data: { sourceUrl: service.url, reason: "Owner withdraws local sample during stalled query" },
      });
      const { case: item } = await submission.json();
      const decision = await request.post(`${service.origin}/api/admin/cases/${item.id}/decision`, {
        headers: { authorization: "Bearer " + service.token }, data: { status: "removed", note: "Approved owned local sample only" },
      });
      expect(decision.status()).toBe(200);
      resume(); await deliveryDone;
      await page.waitForTimeout(100);
      await expect(page.locator("#state h3")).toHaveText("Search is unavailable");
      await expect(page.locator("#results")).toBeEmpty();
      await page.getByRole("button", { name: "Retry", exact: true }).click();
      await expect(page.locator("#state h3")).toHaveText("No indexed match");
      await expect(page.locator("#query")).toHaveValue("UNSUBMITTED_AFTER_TIMEOUT");
      expect(queries.every(row => row.query === "amberresponse")).toBe(true);
      if (action === "source filter") expect(queries.slice(1).every(row => row.source === service.registration.id)).toBe(true);
      expect(external).toEqual([]); expect(blocked).toEqual([]);
    } finally {
      resume?.(); if (deliveryStarted) await deliveryDone;
      await service.close();
    }
  });
}
