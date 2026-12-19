import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import test from "node:test";

test("Desktop brand uses the exact original YNX graphic, preserving its wide aspect ratio", async () => {
  const bytes = await readFile(new URL("../src/ynx-logo.png", import.meta.url));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), "df071f540f21d54e92286fd709df5293187c269058850820adb11e7c5087c12d");
  assert.equal(bytes.readUInt32BE(16), 798);
  assert.equal(bytes.readUInt32BE(20), 420);
  const css = await readFile(new URL("../src/styles.css", import.meta.url), "utf8");
  for (const selector of [".brand img", ".dialog-brand img"]) {
    const rules = css.slice(css.indexOf(selector + "{")).split("}")[0];
    assert.match(rules, /height:auto/);
    assert.match(rules, /aspect-ratio:798\/420/);
    assert.match(rules, /object-fit:contain/);
    assert.match(rules, /flex-shrink:0/);
  }
});

test("Sidebar and every business or custody dialog retain the original YNX logo and Yank name", async () => {
  const html = await readFile(new URL("../src/index.html", import.meta.url), "utf8");
  const sidebar = html.match(/<[^>]+class="brand"[^>]*>[\s\S]*?<\/div>/)?.[0];
  assert.ok(sidebar);
  assert.match(sidebar, /src="ynx-logo\.png"/);
  assert.match(sidebar, /<span>Yank<\/span>/);
  const dialogs = [...html.matchAll(/<dialog\b[^>]*>([\s\S]*?)<\/dialog>/g)];
  assert.ok(dialogs.length >= 10);
  for (const [whole, content] of dialogs) {
    assert.match(content, /^<div class="dialog-brand"><img src="ynx-logo\.png" width="798" height="420" alt="Original YNX logo"><span>Yank<\/span><\/div>/, whole.slice(0, 90));
  }
});

test('Yank display strings keep the old lookup keys, protocol, raw details and merchant name intact',async()=>{
  const {WALLET_COPY,renderWalletCopy}=await import('../src/wallet-locale.mjs');
  for(const [language,copy] of Object.entries(WALLET_COPY)){
    assert.ok(copy['Unlock Wallet'],language);
    assert.ok(copy['Create Wallet with recovery phrase'],language);
    for(const label of Object.values(copy))assert.doesNotMatch(label,/\b(?:YNX )?Wallet\b/,language);
  }
  assert.equal(WALLET_COPY['zh-Hans']['Lock Wallet'],'锁定 Yank');
  assert.equal(WALLET_COPY.en['Unlock Wallet'],'Unlock Yank');
  const node={textContent:''};
  renderWalletCopy(node,'{name} · {hash}',{name:'YNX Wallet for WalletConnect',hash:'0xWallet'});
  assert.equal(node.textContent,'YNX Wallet for WalletConnect · 0xWallet');
  const html=await readFile(new URL('../src/index.html',import.meta.url),'utf8');
  assert.match(html,/<title>Yank<\/title>/);
  assert.match(html,/WalletConnect QR image/);
  assert.doesNotMatch(html.replace(/data-wallet-copy="[^"]*"/g,''),/\b(?:YNX )?Wallet\b/);
});
