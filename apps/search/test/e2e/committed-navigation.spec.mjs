import { test, expect } from "@playwright/test";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test.use({ serviceWorkers: "block" });

async function ownedService(count = 25) {
  const root = await mkdtemp(join(tmpdir(), "ynx-committed-nav-")), token = randomUUID();
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    const {server,store}=await import('./src/server.js');
    const registration={id:'owned-nav-a',url:'https://owned-nav.example/',label:'Owned navigation A',sourceType:'authorized-public',
      owner:'Local sample author',jurisdiction:'Synthetic local test only',authorizationEvidence:'newly authored local test samples only',
      authorizationReviewedAt:'2026-11-29T00:00:00.000Z',robotsPolicy:'respect',permittedScope:['owned synthetic documents'],
      termsUrl:'https://owned-nav.example/terms',permittedUse:'index-snippet-link',storageRight:true,snippetRight:true,aiRetrievalRight:false,
      retentionDays:1,languages:['en'],freshnessSloSeconds:60,maxRequestsPerMinute:30,backoffSeconds:30,
      allowedDataClasses:['public-docs'],defaultDataClass:'public-docs',removalUrl:'https://owned-nav.example/remove',correctionUrl:'https://owned-nav.example/correct'};
    await store.registerSource(registration);
    await store.registerSource({...registration,id:'owned-nav-b',url:'https://owned-control.example/',label:'Owned control B'});
    for(let index=0;index<${count};index++) {
      const control=index>=${count}-4;
      await store.indexDocument(control?'owned-nav-b':'owned-nav-a',{url:(control?'https://owned-control.example/':'https://owned-nav.example/')+index,
        title:(control?'Cobaltcontrol':'Amberflow')+' owned record '+index,
        text:'Amberflow is newly authored harmless synthetic text for committed query navigation.'});
    }
    server.listen(0,'127.0.0.1',()=>process.send({origin:'http://127.0.0.1:'+server.address().port,registration}));
    process.on('SIGTERM',()=>{server.closeAllConnections();server.close(async()=>{await store.queue;process.exit(0)});});
  `], { cwd: process.cwd(), stdio: ["ignore", "ignore", "pipe", "ipc"],
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR,
      YNX_SEARCH_DATA_PATH: join(root, "index.json"), YNX_SEARCH_ADMIN_TOKEN: token, YNX_SEARCH_STRUCTURED_LOGS: "off" } });
  let stderr = "";
  child.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-65536); });
  const exited = new Promise(resolve => child.once("exit", code => resolve(code)));
  async function close() {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    const kill = setTimeout(() => child.kill("SIGKILL"), 3000);
    const code = await exited; clearTimeout(kill);
    await rm(root, { recursive: true, force: true });
    expect(code, "original owned service wait: " + stderr).toBe(0);
  }
  try {
    const ready = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("owned fixture startup timeout")), 20_000);
      child.once("message", value => { clearTimeout(timer); resolve(value); });
      child.once("exit", code => { clearTimeout(timer); reject(new Error("owned service early exit " + code + ": " + stderr)); });
    });
    return { ...ready, token, close };
  } catch (error) { await close(); throw error; }
}

async function observe(page, service, { holdExternal = false } = {}) {
  const local = [], external = [], blocked = [];
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  // Only the actual owned service can receive traffic. The external service
  // endpoints below terminate in Playwright and never reach a provider or proxy.
  await page.route("**/*", route => {
    if (new URL(route.request().url()).origin === service.origin) return route.continue();
    blocked.push(route.request().url()); return route.abort("blockedbyclient");
  });
  await page.route(service.origin + "/api/external/status", route => route.fulfill({ json: { status: "configured" } }));
  await page.route(service.origin + "/api/external/search", async route => {
    external.push(route.request().postDataJSON().query);
    if (holdExternal) await pending;
    try { await route.fulfill({ json: { provider: "Isolated transport fixture", asOf: new Date().toISOString(), results: [] } }); }
    catch { /* The production AbortController may close the intercepted request. */ }
  });
  page.on("request", req => {
    const url = new URL(req.url());
    if (url.pathname === "/api/search") local.push(Object.fromEntries(url.searchParams));
  });
  return { local, external, blocked, release };
}

test("pagination, filters, locale, explicit external choice and reload never submit the query draft", async ({ page }) => {
  const service = await ownedService(), io = await observe(page, service);
  try {
    await page.goto(service.origin);
    await expect(page.locator("#source option")).toHaveCount(3);
    await expect(page.locator("#external-opt-in")).toBeEnabled();
    await page.locator("#query").fill("amberflow"); await page.locator("#query").press("Enter");
    await expect(page.locator('#pages [aria-current="page"]')).toHaveText("1");
    await page.locator("#query").fill("UNSUBMITTED_PRIVATE_DRAFT");
    await page.getByRole("button", { name: "Page 2", exact: true }).click();
    await expect(page.locator('#pages [aria-current="page"]')).toHaveText("2");
    await page.locator("#source").selectOption("owned-nav-b");
    await expect(page.locator("#results .result")).toHaveCount(4);
    await page.locator("#locale").selectOption("zh-Hans");
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-Hans");
    await expect(page.locator("#results .result")).toHaveCount(4);
    await page.locator("#external-opt-in").check();
    await expect.poll(() => io.external.length).toBe(1);
    await page.locator("#freshness").selectOption("7");
    await expect(page.locator("#results .result")).toHaveCount(4);
    await expect(page.locator("#query")).toHaveValue("UNSUBMITTED_PRIVATE_DRAFT");
    expect(io.local.every(row => row.q === "amberflow")).toBe(true);
    expect(io.external).toEqual(["amberflow"]);
    await page.reload();
    await expect(page.locator("#results .result")).toHaveCount(4);
    await expect(page.locator("#query")).toHaveValue("amberflow");
    await expect(page.locator("#source")).toHaveValue("owned-nav-b");
    await expect(page.locator("#external-opt-in")).not.toBeChecked();
    expect(io.external).toEqual(["amberflow"]); expect(io.blocked).toEqual([]);
  } finally { io.release(); await service.close(); }
});

test("external opt-out fences a pending response without submitting or erasing the draft", async ({ page }) => {
  const service = await ownedService(), io = await observe(page, service, { holdExternal: true });
  try {
    await page.goto(service.origin + "/?q=amberflow");
    await expect(page.locator("#results .result")).toHaveCount(10);
    await expect(page.locator("#external-opt-in")).toBeEnabled();
    await page.locator("#query").fill("NOT_SUBMITTED");
    await page.locator("#external-opt-in").check();
    await expect.poll(() => io.external.length).toBe(1);
    await page.locator("#external-opt-in").uncheck(); io.release();
    await page.waitForTimeout(100);
    await expect(page.locator("#external-shell")).toBeHidden();
    await expect(page.locator("#query")).toHaveValue("NOT_SUBMITTED");
    expect(io.external).toEqual(["amberflow"]);
    expect(io.local.every(row => row.q === "amberflow")).toBe(true);
    expect(io.blocked).toEqual([]);
  } finally { io.release(); await service.close(); }
});

test("a real twenty-first results page remains reachable and restores without external consent", async ({ page }) => {
  const service = await ownedService(211), io = await observe(page, service);
  try {
    await page.goto(service.origin + "/?q=amberflow");
    await expect(page.locator('#pages [aria-current="page"]')).toHaveText("1");
    await page.getByRole("button", { name: "Page 20", exact: true }).click();
    await expect(page.locator('#pages [aria-current="page"]')).toHaveText("20");
    await page.getByRole("button", { name: "Next page", exact: true }).click();
    await expect(page.locator('#pages [aria-current="page"]')).toHaveText("21");
    await page.getByRole("button", { name: "Previous page", exact: true }).click();
    await expect(page.locator('#pages [aria-current="page"]')).toHaveText("20");
    await page.reload();
    await expect(page.locator('#pages [aria-current="page"]')).toHaveText("20");
    await expect(page.locator("#external-opt-in")).not.toBeChecked();
    expect(io.external).toEqual([]); expect(io.blocked).toEqual([]);
  } finally { io.release(); await service.close(); }
});

test("source withdrawal clamps a vanished page to current results without submitting the draft", async ({ page, request }) => {
  const service = await ownedService(), io = await observe(page, service);
  try {
    await page.clock.install();
    await page.goto(service.origin + "/?q=amberflow");
    await expect(page.locator('#pages [aria-current="page"]')).toHaveText("1");
    await page.getByRole("button", { name: "Page 3", exact: true }).click();
    await expect(page.locator('#pages [aria-current="page"]')).toHaveText("3");
    await page.locator("#query").fill("UNSUBMITTED_DURING_WITHDRAWAL");
    const response = await request.post(service.origin + "/api/sources", {
      headers: { authorization: "Bearer " + service.token }, data: { ...service.registration, enabled: false },
    });
    expect(response.status()).toBe(201);
    await page.clock.fastForward(16_000);
    await expect(page.locator("#results .result")).toHaveCount(4);
    await expect(page.locator('#pages [aria-current="page"]')).toHaveText("1");
    await expect(page.locator("#query")).toHaveValue("UNSUBMITTED_DURING_WITHDRAWAL");
    expect(await page.evaluate(() => history.state.ynxSearchNavigation.page)).toBe(1);
    expect(io.local.every(row => row.q === "amberflow")).toBe(true);
    expect(io.external).toEqual([]); expect(io.blocked).toEqual([]);
  } finally { io.release(); await service.close(); }
});

test("cached return retires the old input so its delayed reset cannot overwrite a new draft or choice", async ({ page }) => {
  const service = await ownedService(), io = await observe(page, service);
  let suspended;
  try {
    // Optional exact historical source for the independent RED control only.
    // Default CI executes the original current service's app.js without replacement.
    if (process.env.YNX_SEARCH_TEST_APP_JS) {
      const original = await readFile(process.env.YNX_SEARCH_TEST_APP_JS);
      await page.route(service.origin + "/app.js", route => route.fulfill({ contentType: "text/javascript", body: original }));
    }
    await page.goto(service.origin + "/?q=amberflow");
    await expect(page.locator("#results .result")).toHaveCount(10);
    await page.locator("#source").selectOption("owned-nav-b");
    await expect(page.locator("#results .result")).toHaveCount(4);
    await page.locator("#query").fill("PREVIOUS_DRAFT");
    suspended = await page.locator("#query").elementHandle();
    // This controls the exact WebKit source behavior: a queued reset holds the
    // suspended HTMLInputElement itself. It is not a claim of Chromium BFCache.
    await page.evaluate(() => dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    expect(await suspended.evaluate(input => input.isConnected)).toBe(false);
    await expect(page.locator("#query")).toHaveValue("amberflow");
    await expect(page.locator("#query")).toHaveAttribute("name", "q");
    await expect(page.locator("#query")).toHaveAttribute("maxlength", "256");
    await expect(page.locator("#query")).toHaveAttribute("autocomplete", "off");
    expect(await page.locator("#query").evaluate(input => input.defaultValue)).toBe("amberflow");
    await page.locator("#query").fill("NEW_RETURN_DRAFT");
    await page.locator("#external-opt-in").check();
    await expect.poll(() => io.external.length).toBe(1);
    await suspended.evaluate(input => { input.value = input.defaultValue; });
    await expect(page.locator("#query")).toHaveValue("NEW_RETURN_DRAFT");
    await expect(page.locator("#external-opt-in")).toBeChecked();
    await expect(page.locator("#results .result")).toHaveCount(4);
    expect(io.external).toEqual(["amberflow"]);
    expect(io.local.every(row => row.q === "amberflow")).toBe(true);
    expect(io.blocked).toEqual([]);
  } finally { await suspended?.dispose(); io.release(); await service.close(); }
});

test("leaving and returning to the actual service restores the committed query and preserves a subsequent draft", async ({ page }) => {
  const service = await ownedService(), io = await observe(page, service);
  try {
    await page.goto(service.origin + "/?q=amberflow");
    await expect(page.locator("#results .result")).toHaveCount(10);
    await page.locator("#source").selectOption("owned-nav-b");
    await expect(page.locator("#results .result")).toHaveCount(4);
    await page.locator("#query").fill("DRAFT_BEFORE_LEAVING");
    await page.goto(service.origin + "/api/health");
    await page.goBack();
    await expect(page.locator("#query")).toHaveValue("amberflow");
    await expect(page.locator("#source")).toHaveValue("owned-nav-b");
    await expect(page.locator("#results .result")).toHaveCount(4);
    await expect(page.locator("#external-opt-in")).not.toBeChecked();
    await page.locator("#query").fill("NEW_DRAFT_AFTER_RETURN");
    await page.waitForTimeout(120);
    await expect(page.locator("#query")).toHaveValue("NEW_DRAFT_AFTER_RETURN");
    expect(io.local.every(row => row.q === "amberflow")).toBe(true);
    expect(io.external).toEqual([]); expect(io.blocked).toEqual([]);
  } finally { io.release(); await service.close(); }
});
