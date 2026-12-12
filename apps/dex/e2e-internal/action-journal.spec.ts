import { expect, test } from "@playwright/test";
import { centralDeviceBinding, createDexActionCallback, createProductDeviceIdentity, evmAddressFromYNX, signDexAction, walletIdentity } from "@ynx-chain/wallet-auth";

test("native preview mismatch leaves no pending request; matching original is prepared once", async ({page, context}) => {
  // Entirely synthetic local session and intercepted read-only responses.
  const identity=walletIdentity("0000000000000000000000000000000000000000000000000000000000000065");
  const device=createProductDeviceIdentity(), now=new Date();
  const session={verifierVersion:"wallet-auth-v1",sessionBinding:"a".repeat(64),chainId:"ynx_6423-1",requestingProduct:"dex",productClientId:"ynx-dex-web-v1",bundleId:"com.ynxweb4.dex.web",callback:"https://dex.ynxweb4.com/wallet-auth/callback",productDeviceAlgorithm:"p256-sha256",productDeviceKey:device.productDeviceKey,deviceBinding:"",account:identity.account,accountPublicKey:identity.accountPublicKey,scopes:["account:read","dex:positions:read","dex:transaction:request"],nonce:"a".repeat(32),purpose:"synthetic local test",requestDigest:"b".repeat(64),approvalDigest:"c".repeat(64),issuedAt:now.toISOString(),expiresAt:new Date(now.getTime()+120_000).toISOString()};
  session.deviceBinding=centralDeviceBinding(session,session.account);
  const pool={id:"dex_test",asset0:"YNXT",asset1:"test-asset",reserve0:10000,reserve1:20000,feeBps:30,totalShares:10000,blockHeight:12,updatedAt:now.toISOString()};
  const input={poolId:pool.id,reserve0:pool.reserve0,reserve1:pool.reserve1,poolBlockHeight:pool.blockHeight,poolUpdatedAt:pool.updatedAt,asset0:pool.asset0,asset1:pool.asset1,feeBps:pool.feeBps,assetIn:"YNXT",amountIn:1000,minAmountOut:1803,expectedAmount:1813};
  let posts=0;
  await context.route("**/v1/**",route=>route.fulfill({status:503,contentType:"application/json",body:'{"error":"fixture unavailable"}'}));
  await context.route("**/fixture-chain/**",route=>{
    if(route.request().method()!=="GET"){posts++;return route.abort()}
    const path=new URL(route.request().url()).pathname;
    return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify(path.includes("/accounts/")?{address:evmAddressFromYNX(identity.account),nonce:0}:{pool})});
  });
  await page.goto("/");
  await page.evaluate(async ({device,session})=>{
    await new Promise<void>((resolve,reject)=>{
      const open=indexedDB.open("ynx-dex-wallet-v1",1);
      open.onupgradeneeded=()=>open.result.createObjectStore("auth");
      open.onerror=()=>reject(open.error);
      open.onsuccess=()=>{const db=open.result,tx=db.transaction("auth","readwrite");tx.objectStore("auth").put(device,"device");tx.objectStore("auth").put(session,"session");tx.oncomplete=()=>{db.close();resolve()};tx.onabort=()=>reject(tx.error)};
    });
  },{device,session});
  const result=await page.evaluate(async input=>{
    const path="/src/wallet.ts",wallet=await import(/* @vite-ignore */ path);
    let error="";
    try{await wallet.beginExactInputSwap({...input,expectedAmount:1814})}catch(reason){error=reason instanceof Error?reason.message:"unknown"}
    const before=await new Promise<unknown>((resolve,reject)=>{const open=indexedDB.open("ynx-dex-wallet-v1",1);open.onerror=()=>reject(open.error);open.onsuccess=()=>{const db=open.result,tx=db.transaction("auth","readonly"),get=tx.objectStore("auth").get("pendingDexAction");tx.oncomplete=()=>{db.close();resolve(get.result??null)};tx.onabort=()=>reject(tx.error)}});
    const link=await wallet.beginExactInputSwap(input);
    const after=await new Promise<unknown>((resolve,reject)=>{const open=indexedDB.open("ynx-dex-wallet-v1",1);open.onerror=()=>reject(open.error);open.onsuccess=()=>{const db=open.result,tx=db.transaction("auth","readonly"),get=tx.objectStore("auth").get("pendingDexAction");tx.oncomplete=()=>{db.close();resolve(get.result??null)};tx.onabort=()=>reject(tx.error)}});
    let duplicate="";
    try{await wallet.beginExactInputSwap(input)}catch(reason){duplicate=reason instanceof Error?reason.message:"unknown"}
    const preserved=await new Promise<unknown>((resolve,reject)=>{const open=indexedDB.open("ynx-dex-wallet-v1",1);open.onerror=()=>reject(open.error);open.onsuccess=()=>{const db=open.result,tx=db.transaction("auth","readonly"),get=tx.objectStore("auth").get("pendingDexAction");tx.oncomplete=()=>{db.close();resolve(get.result??null)};tx.onabort=()=>reject(tx.error)}});
    return {error,before,after,link,duplicate,preserved};
  },input);
  expect(result.error).toMatch(/differs from the original pool/);
  expect(result.before).toBeNull();
  expect(result.after).toMatchObject({action:"dex_swap_exact_input",quote:{expectedAmount:1813},payload:{minAmountOut:1803}});
  expect(result.duplicate).toBeTruthy();
  expect(result.preserved).toEqual(result.after);
  expect(result.link).toBeTruthy();
  expect(posts).toBe(0);
});

test("same-origin tabs select one original broadcast and preserve it after reload", async ({ page, context }) => {
  await context.route("**/v1/**", route => route.fulfill({ status: 503, contentType: "application/json", body: '{"error":"fixture unavailable"}' }));
  await page.goto("/");
  await page.evaluate(async () => {
    const path = "/src/wallet.ts";
    const wallet = await import(/* @vite-ignore */ path);
    await wallet.createPendingDexAction({ id: "fixture-original", amount: 1 });
    try {
      await wallet.enterDexBroadcast({ id: "different-fixture", amount: 1 }, "0x"+"1".repeat(64));
      throw new Error("different original was accepted");
    } catch (error) {
      if (error instanceof Error && error.message === "different original was accepted") throw error;
    }
  });
  const other = await context.newPage();
  await other.goto("/");
  const attempt = (p: typeof page) => p.evaluate(async () => {
    const path = "/src/wallet.ts";
    const wallet = await import(/* @vite-ignore */ path);
    await wallet.enterDexBroadcast({ id: "fixture-original", amount: 1 }, "0x"+"1".repeat(64));
  });
  const selected = await Promise.allSettled([attempt(page), attempt(other)]);
  expect(selected.filter(item => item.status === "fulfilled")).toHaveLength(1);
  expect(selected.filter(item => item.status === "rejected")).toHaveLength(1);
  const winningPage = selected[0].status === "fulfilled" ? page : other;
  await expect(winningPage.getByText(/local DEX operation has an UNKNOWN outcome/i)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/local DEX operation has an UNKNOWN outcome/i)).toBeVisible();
  await expect(page.getByText("0x"+"1".repeat(64))).toBeVisible();
  await expect(page.getByText(/Local unverified transaction hash/i)).toBeVisible();
  const marker = await page.evaluate(async () => await new Promise<unknown>((resolve, reject) => {
    const open = indexedDB.open("ynx-dex-wallet-v1", 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result, tx = db.transaction("auth", "readonly");
      const read = tx.objectStore("auth").get("pendingDexActionPhase");
      tx.oncomplete = () => { db.close(); resolve(read.result); };
      tx.onabort = () => reject(tx.error);
    };
  }));
  expect(marker).toEqual({ state: "entered", transactionHash: "0x"+"1".repeat(64) });
  await expect(attempt(page)).rejects.toThrow();
  await expect(page.evaluate(async () => {
    const path = "/src/wallet.ts";
    const wallet = await import(/* @vite-ignore */ path);
    await wallet.createPendingDexAction({ id: "fixture-replacement", amount: 2 });
  })).rejects.toThrow();
});

for (const mode of ["lost", "matching-public-response"] as const) {
test(`${mode} broadcast response keeps UNKNOWN and repeated callback does not resend`, async ({ page, context }) => {
  // Public, synthetic test-only key; the network request is intercepted and never sent.
  const fixtureKey = "0000000000000000000000000000000000000000000000000000000000000065";
  const now = new Date(), expiresAt = new Date(now.getTime()+120_000).toISOString();
  const request = {
    version: "1", chainId: 6423, productClientId: "ynx-dex-web-v1", bundleId: "com.ynxweb4.dex.web",
    callback: "https://dex.ynxweb4.com/wallet-action/callback", sessionBinding: "a".repeat(64),
    account: walletIdentity(fixtureKey).account, nonce: 1, action: "dex_swap_exact_input",
    payload: { poolId: "dex_ynxt_yusd", assetIn: "YNXT", amountIn: 1000, minAmountOut: 1900, deadlineUnix: Math.floor(now.getTime()/1000)+120 },
    quote: { poolId: "dex_ynxt_yusd", poolBlockHeight: 12, poolUpdatedAt: now.toISOString(), asset0: "YNXT", asset1: "yusd-test", reserve0: 1_000_000, reserve1: 2_000_000, feeBps: 30, expectedAmount: 1974 },
    issuedAt: now.toISOString(), expiresAt,
  };
  const signed = signDexAction(request, { accountSecret: fixtureKey }, now);
  const callback = createDexActionCallback(signed, request, now);
  let posts = 0;
  await context.route("**/v1/**", route => route.fulfill({ status: 503, contentType: "application/json", body: '{"error":"fixture unavailable"}' }));
  await context.route("**/fixture-chain/dex/pools/**", async route => {
    posts++;
    if(mode==="lost")await route.abort("connectionfailed");
    else await route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({event:{txHash:signed.transactionHash,type:request.action}})});
  });
  await page.goto("/");
  const setup = await page.evaluate(async ({ original, url }) => {
    const path = "/src/wallet.ts", wallet = await import(/* @vite-ignore */ path);
    await wallet.createPendingDexAction(original);
    try { await wallet.completeDexAction(url); return "unexpected success"; }
    catch (error) { return error instanceof Error ? error.message : "unknown error"; }
  }, { original: request, url: callback });
  expect(setup).toMatch(/UNKNOWN/);
  expect(posts, setup).toBe(1);
  await page.reload();
  const again = await page.evaluate(async url => {
    const path = "/src/wallet.ts", wallet = await import(/* @vite-ignore */ path);
    try { await wallet.completeDexAction(url); return "unexpected success"; }
    catch (error) { return error instanceof Error ? error.message : "unknown error"; }
  }, callback);
  expect(again).toMatch(/UNKNOWN/);
  expect(posts).toBe(1);
  await expect(page.getByText(/local DEX operation has an UNKNOWN outcome/i)).toBeVisible();
});
}
