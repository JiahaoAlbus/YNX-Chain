import assert from "node:assert/strict";
import test from "node:test";
import QRCode from "qrcode";
import jsQR from "jsqr";
import {PNG} from "pngjs";
import {drawReceiveCode, createReceiveCodeUI} from "../src/receive-code-ui.mjs";

// Public fixture only: no account-status, wallet-auth, custody or signing provider.
const account = "ynx1sj7g39cewyrc63g2clxrrkdywawkuvr9fmrvvt";
const uri = `ynx:${account}?chainId=ynx_6423-1&asset=YNXT`;
function code() {
  const {modules} = QRCode.create(uri, {errorCorrectionLevel: "M"});
  return {account, chainId: "ynx_6423-1", asset: "YNXT", uri,
    size: modules.size, modules: Array.from(modules.data)};
}
function pixelsCanvas(beforeContext = () => {}) {
  let pixels;
  const context = {fillStyle: "", fillRect(x, y, width, height) {
    pixels ??= new Uint8ClampedArray(canvas.width * canvas.height * 4);
    const color = this.fillStyle === "#002FA7" ? [0, 47, 167, 255] : [255, 255, 255, 255];
    for (let row = y; row < y + height; row++) for (let column = x; column < x + width; column++) {
      pixels.set(color, (row * canvas.width + column) * 4);
    }
  }};
  const canvas = {getContext() {beforeContext(); return context;},toDataURL(type){
    assert.equal(type,"image/png");
    return `data:image/png;base64,${PNG.sync.write({width:this.width,height:this.height,data:Buffer.from(pixels)}).toString("base64")}`;
  }};
  return {canvas, decode: () => jsQR(pixels, canvas.width, canvas.height)?.data};
}

test("dense public matrix renders an independently decodable exact Testnet URI", () => {
  const h = pixelsCanvas(); drawReceiveCode(h.canvas, code(), account);
  assert.equal(h.decode(), uri);
});
test("normal public QR export bytes decode back to the exact current receiving URI", async()=>{
  const h=pixelsCanvas(),context={open:true,account,keyRevision:5},saved=[];
  const ui=createReceiveCodeUI({canvas:h.canvas,status:{textContent:""},requestCode:async()=>({ok:true,value:code()}),getContext:()=>context,savePNG:(...args)=>saved.push(args)});
  await ui.refresh(account);ui.exportPNG();assert.equal(saved.length,1);
  const png=PNG.sync.read(Buffer.from(saved[0][0].split(",")[1],"base64"));
  assert.equal(jsQR(new Uint8ClampedArray(png.data),png.width,png.height)?.data,uri);
  assert.equal(saved[0][1],`YNX-Testnet-receive-${account}.png`);
});
for(const [name,data] of [['wrong type','data:text/plain;base64,QQ=='],['empty PNG','data:image/png;base64,'],['oversized PNG','data:image/png;base64,'+'A'.repeat(8*1024*1024)]])test(`invalid ${name} export reports failure without downloading`,async()=>{
 const h=pixelsCanvas(),context={open:true,account,keyRevision:5},saved=[],status={textContent:''};const ui=createReceiveCodeUI({canvas:h.canvas,status,requestCode:async()=>({ok:true,value:code()}),getContext:()=>context,savePNG:(...args)=>saved.push(args)});
 await ui.refresh(account);h.canvas.toDataURL=()=>data;ui.exportPNG();assert.equal(saved.length,0);assert.match(status.textContent,/download could not start/i);
});
for(const change of ['close','account','revision'])test(`retired receiving ${change} does not show a PNG export error or save`,async()=>{
 const h=pixelsCanvas(),context={open:true,account,keyRevision:5},saved=[],status={textContent:''};const ui=createReceiveCodeUI({canvas:h.canvas,status,requestCode:async()=>({ok:true,value:code()}),getContext:()=>context,savePNG:(...args)=>saved.push(args)});
 await ui.refresh(account);const prior=status.textContent;h.canvas.toDataURL=()=>{if(change==='close')context.open=false;else if(change==='account')context.account='ynx1public-other';else context.keyRevision++;return 'data:text/plain;base64,QQ=='};ui.exportPNG();assert.equal(saved.length,0);assert.equal(status.textContent,prior);
});
for (const sparse of ["all holes", "one missing module", "inherited module"]) {
  test(`rejects ${sparse} before changing canvas dimensions`, () => {
    const value = code();
    if (sparse === "all holes") value.modules = new Array(value.size ** 2);
    else {
      delete value.modules[0];
      if (sparse === "inherited module") {
        const inherited = Object.create(Array.prototype); inherited[0] = 1;
        Object.setPrototypeOf(value.modules, inherited);
      }
    }
    const canvas = {getContext() {throw new Error("must not allocate pixels");}};
    assert.throws(() => drawReceiveCode(canvas, value, account), /Invalid receiving code/);
    assert.equal(canvas.width, undefined);
  });
}
for (const field of ["account", "size", "modules"]) {
  test(`rejects accessor ${field} without invoking it`, () => {
    const value = code(), saved = value[field]; let reads = 0;
    Object.defineProperty(value, field, {get() {reads++; return saved;}});
    assert.throws(() => drawReceiveCode({}, value, account), /Invalid receiving code/);
    assert.equal(reads, 0);
  });
}
test("rejects accessor modules without invoking them", () => {
  const value = code(); let reads = 0;
  Object.defineProperty(value.modules, "0", {get() {reads++; return 1;}});
  assert.throws(() => drawReceiveCode({}, value, account), /Invalid receiving code/);
  assert.equal(reads, 0);
});
test("painting uses the validated snapshot even if the source changes during canvas setup", () => {
  const value = code();
  const h = pixelsCanvas(() => {value.modules.fill(0); value.size = 21; value.uri = "other";});
  drawReceiveCode(h.canvas, value, account);
  assert.equal(h.decode(), uri);
});
test("a truthy non-boolean IPC success cannot display a receiving code", async () => {
  let draws = 0;
  const canvas = {}, status = {textContent: ""};
  const ui = createReceiveCodeUI({canvas, status, requestCode: async () => ({ok: "true", value: code()}), draw() {draws++;}});
  await ui.refresh(account);
  assert.equal(draws, 0); assert.equal(canvas.hidden, true);
  assert.match(status.textContent, /unavailable/);
});
for (const field of ["ok", "value"]) test(`receive response accessor ${field} is rejected without execution or drawing`, async () => {
  let reads=0,draws=0;const response={ok:true,value:code()},saved=response[field];
  Object.defineProperty(response,field,{get(){reads++;return saved;},enumerable:true});
  const canvas={},status={textContent:""};
  const ui=createReceiveCodeUI({canvas,status,requestCode:async()=>response,draw(){draws++;}});
  await ui.refresh(account);assert.equal(reads,0);assert.equal(draws,0);assert.equal(canvas.hidden,true);assert.match(status.textContent,/unavailable/);
});
test("clear during rendering cannot resurrect a closed receiving code or its success feedback",async()=>{
  const canvas={},status={textContent:""};let ui;
  ui=createReceiveCodeUI({canvas,status,requestCode:async()=>({ok:true,value:code()}),draw(){ui.clear();}});
  await ui.refresh(account);assert.equal(canvas.hidden,true);assert.equal(canvas.width,1);assert.equal(status.textContent,"");
});
test("invalid matrix remains hidden and reopening retries through the original request adapter", async () => {
  let calls = 0; const canvas = {}, status = {textContent: ""};
  const ui = createReceiveCodeUI({canvas, status, requestCode: async expected => {
    assert.equal(expected, account); calls++;
    const value = code(); if (calls === 1) value.modules = new Array(value.size ** 2);
    return {ok: true, value};
  }});
  canvas.getContext = () => ({fillRect() {}});
  await ui.refresh(account); assert.equal(canvas.hidden, true);
  await ui.refresh(account); assert.equal(canvas.hidden, false); assert.equal(calls, 2);
});
test("closing Receive discards a late valid public matrix without painting or feedback", async () => {
  let resolve, draws = 0;
  const pending = new Promise(done => {resolve = done;});
  const canvas = {}, status = {textContent: ""};
  const ui = createReceiveCodeUI({canvas, status, requestCode: () => pending, draw() {draws++;}});
  const job = ui.refresh(account); ui.clear(); resolve({ok: true, value: code()}); await job;
  assert.equal(draws, 0); assert.equal(canvas.hidden, true); assert.equal(status.textContent, "");
});
test('timed out receive reads keep their physical slot without blocking a different account',async()=>{
  const timers=[],pending=[],canvas={},status={textContent:''},context={open:true,account,canonicalAccount:'0x'+'11'.repeat(20),keyRevision:1};let draws=0,calls=0;
  const ui=createReceiveCodeUI({canvas,status,getContext:()=>context,requestCode:selected=>{calls++;return new Promise(resolve=>pending.push({selected,resolve}))},draw(_canvas,value,expected){assert.equal(value.account,expected);draws++},schedule:fn=>{timers.push(fn);return fn},cancel:()=>{}});
  const first=ui.refresh(account);timers.at(-1)();await first;assert.match(status.textContent,/still.*running/i);const waiting=ui.refresh(account);timers.at(-1)();await waiting;assert.equal(calls,1);assert.match(status.textContent,/still.*running/i);
  const next='ynx1publicsecondaccount';context.account=next;context.canonicalAccount='0x'+'22'.repeat(20);context.keyRevision++;const fresh=ui.refresh(next);assert.equal(calls,2);pending[1].resolve({ok:true,value:{account:next}});await fresh;assert.equal(draws,1);assert.equal(canvas.hidden,false);
  pending[0].resolve({ok:true,value:code()});await Promise.resolve();await Promise.resolve();assert.equal(draws,1);assert.equal(canvas.hidden,false);
});
test("reopening the same account retires both late success and late failure from the old request", async () => {
  for (const oldResult of [{ok: true, value: code()}, {ok: false}]) {
    let resolve, calls = 0, draws = 0;
    const pending = new Promise(done => {resolve = done;});
    const canvas = {}, status = {textContent: ""};
    const ui = createReceiveCodeUI({canvas, status, requestCode: () => ++calls === 1 ? pending : Promise.resolve({ok: true, value: code()}), draw() {draws++;}});
    const old = ui.refresh(account); ui.clear(); const fresh=ui.refresh(account); assert.equal(calls,1); resolve(oldResult); await old; await fresh;
    const feedback = status.textContent;
    assert.equal(draws, 1); assert.equal(canvas.hidden, false); assert.equal(status.textContent, feedback);
  }
});
test('same-account reopen waits for physical settlement without blocking a different account',async()=>{
 const pending=[],canvas={},status={textContent:''},context={open:true,account,keyRevision:1};let draws=0;const ui=createReceiveCodeUI({canvas,status,getContext:()=>context,requestCode:selected=>new Promise(resolve=>pending.push({selected,resolve})),draw(_canvas,value,expected){assert.equal(value.account,expected);draws++}});
 const first=ui.refresh(account),second=ui.refresh(account);assert.equal(pending.length,1);context.account='ynx1publicsecondaccount';context.keyRevision++;const third=ui.refresh(context.account);assert.equal(pending.length,2);pending[1].resolve({ok:true,value:{account:context.account}});await third;pending[0].resolve({ok:true,value:code()});await Promise.all([first,second]);assert.equal(pending.length,2);assert.equal(draws,1);assert.equal(canvas.hidden,false);
});
test('queued QR reopen does not enter a read after the key generation changes',async()=>{
 const pending=[],canvas={},status={textContent:''},context={open:true,account,keyRevision:1};let draws=0;const ui=createReceiveCodeUI({canvas,status,getContext:()=>context,requestCode:()=>new Promise(resolve=>pending.push(resolve)),draw(){draws++}});
 const first=ui.refresh(account),second=ui.refresh(account);assert.equal(pending.length,1);context.keyRevision++;pending[0]({ok:true,value:code()});await Promise.all([first,second]);assert.equal(pending.length,1);assert.equal(draws,0);assert.equal(canvas.hidden,true);
 const fresh=ui.refresh(account);assert.equal(pending.length,2);pending[1]({ok:true,value:code()});await fresh;assert.equal(draws,1);assert.equal(canvas.hidden,false);
});
test('same-account QR reopen starts a fresh read after the prior physical rejection',async()=>{
 let reject,calls=0,draws=0;const canvas={},status={textContent:''},ui=createReceiveCodeUI({canvas,status,requestCode:()=>++calls===1?new Promise((_,fail)=>{reject=fail;}):Promise.resolve({ok:true,value:code()}),draw(){draws++}});const first=ui.refresh(account),second=ui.refresh(account);assert.equal(calls,1);reject(Error('PUBLIC old read failure'));await Promise.all([first,second]);assert.equal(calls,2);assert.equal(draws,1);assert.equal(canvas.hidden,false);
});
