import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { environment, settle, appSource, A, record } from './test-support.mjs';

const source = readFileSync(new URL('./i18n.js', import.meta.url), 'utf8');
const locales = ['en', 'zh-Hans', 'zh-Hant', 'ja', 'ko', 'es', 'fr', 'de', 'pt', 'ru', 'ar', 'id'];
const storageKey = 'ynxNetworkLocale';
class Element {
  constructor(attrs = {}, value = '') { this.attrs = new Map(Object.entries(attrs)); this.value = value; this.textContent = ''; }
  getAttribute(key) { return this.attrs.get(key) ?? null; }
  setAttribute(key, value) { this.attrs.set(key, String(value)); }
  set innerHTML(_) { throw new Error('Translations must never use HTML insertion'); }
}
function load({ saved, storageError = false, nodes = [], loading = false } = {}) {
  const writes = [], callbacks = new Map(), values = new Map([[storageKey, saved], ['unrelated', 'preserve']]);
  const localStorage = {
    getItem(key) { if (storageError) throw new Error('blocked'); return values.get(key) ?? null; },
    setItem(key, value) { if (storageError) throw new Error('blocked'); writes.push([key, value]); values.set(key, value); },
  };
  const document = {
    documentElement: {}, readyState: loading ? 'loading' : 'complete',
    querySelectorAll(selector) { const attr = selector.slice(1, -1); return nodes.filter(node => node.attrs.has(attr)); },
    addEventListener(type, listener) { callbacks.set(type, listener); },
  };
  const window = { localStorage, document };
  // Catalog capture is test-only; the shipped API exposes no dictionary mutation surface.
  runInNewContext(source.replace('  // CATALOG_END', '  root.__testCatalog = catalog;\n  // CATALOG_END'), { window });
  return { I: window.NetworkI18n, catalog: window.__testCatalog, document, writes, values, callbacks };
}
function placeholderNames(value) { return [...String(value).matchAll(/\{([A-Za-z][A-Za-z0-9_]*)\}/g)].map(match => match[1]).sort(); }
function decodeLiteral(quote, body) {
  return runInNewContext(quote + body + quote, Object.create(null), { timeout: 100 });
}
function sourceKeys(name) {
  const value = readFileSync(new URL('./' + name, import.meta.url), 'utf8');
  if (name.endsWith('.html')) return [...value.matchAll(/data-i18n(?:-[a-z-]+)?="([^"]+)"/g)].map(match => match[1]);
  return [...value.matchAll(/(['"])((?:\\.|(?!\1)[^\\\r\n])*?)\1/g)]
    .map(match => decodeLiteral(match[1], match[2]))
    .filter(key => /[\u3400-\u9fff]/u.test(key));
}

test('i18n exposes exactly the twelve approved locales and defaults to Simplified Chinese', () => {
  const { I, writes } = load();
  assert.deepEqual(Array.from(I.locales), locales);
  assert.equal(I.locale, 'zh-Hans');
  assert.equal(I.t('未配对'), '未配对');
  assert.equal(Object.isFrozen(I), true);
  assert.equal(Object.isFrozen(I.locales), true);
  assert.deepEqual(writes, []);
  for (const invalid of ['en-US', 'zh-CN', 'AR', 'ar-SA', '', null, undefined, {}, ['en'], '__proto__']) {
    assert.equal(I.setLocale(invalid), false);
    assert.equal(I.locale, 'zh-Hans');
  }
  assert.deepEqual(writes, []);
  assert.throws(() => { I.locale = 'en'; }, TypeError);
  assert.throws(() => { I.locales.push('xx'); }, error => error.name === 'TypeError');
});

test('i18n persists only the language preference and tolerates unavailable storage', () => {
  const persisted = load({ saved: 'fr' });
  assert.equal(persisted.I.locale, 'fr');
  assert.equal(persisted.I.setLocale('ar'), true);
  assert.deepEqual(persisted.writes, [[storageKey, 'ar']]);
  assert.equal(persisted.values.get('unrelated'), 'preserve');
  assert.equal(load({ saved: persisted.values.get(storageKey) }).I.locale, 'ar');
  for (const invalid of ['zh-CN', '<script>', 'ar-SA']) assert.equal(load({ saved: invalid }).I.locale, 'zh-Hans');
  const blocked = load({ storageError: true });
  assert.equal(blocked.I.locale, 'zh-Hans');
  assert.equal(blocked.I.setLocale('id'), true);
  assert.equal(blocked.I.t('未配对'), 'Belum dipasangkan');
});

test('i18n updates document language, Arabic RTL and accessible static labels using text only', () => {
  const label = new Element({ 'data-i18n': '未配对' });
  const aria = new Element({ 'data-i18n-aria-label': '主导航', 'aria-label': '主导航' });
  const title = new Element({ 'data-i18n-title': '设置', title: '设置' });
  const input = new Element({ 'data-i18n-placeholder': '一次性配对码' }, '001122-not-a-language-preference');
  const alt = new Element({ 'data-i18n-alt': '网络状态', alt: '网络状态' });
  const raw = new Element({}, '{"amount":9007199254740993,"status":"RPC_ONLY"}');
  raw.textContent = raw.value;
  const { I, document, callbacks } = load({ nodes: [label, aria, title, input, alt, raw], loading: true });
  assert.equal(document.documentElement.lang, 'zh-Hans');
  assert.equal(document.documentElement.dir, 'ltr');
  I.setLocale('ar');
  assert.equal(document.documentElement.lang, 'ar');
  assert.equal(document.documentElement.dir, 'rtl');
  assert.equal(label.textContent, 'غير مقترن');
  assert.equal(aria.getAttribute('aria-label'), I.t('主导航'));
  assert.equal(title.getAttribute('title'), I.t('设置'));
  assert.equal(input.getAttribute('placeholder'), I.t('一次性配对码'));
  assert.equal(alt.getAttribute('alt'), I.t('网络状态'));
  assert.equal(input.value, '001122-not-a-language-preference');
  assert.equal(raw.textContent, '{"amount":9007199254740993,"status":"RPC_ONLY"}');
  assert.equal(callbacks.has('DOMContentLoaded'), true);
  callbacks.get('DOMContentLoaded')();
  assert.equal(document.documentElement.dir, 'rtl');
  I.setLocale('ja');
  assert.equal(document.documentElement.lang, 'ja');
  assert.equal(document.documentElement.dir, 'ltr');
  assert.equal(label.textContent, '未ペアリング');
});

test('i18n subscriptions report actual locale changes and can be removed', () => {
  const { I } = load(), changes = [];
  const unsubscribe = I.subscribe(locale => changes.push(locale));
  I.subscribe(() => { throw new Error('listener failure must not block the next listener'); });
  const afterFailure = [];
  I.subscribe(locale => afterFailure.push(locale));
  assert.equal(I.setLocale('zh-Hans'), true);
  assert.equal(I.setLocale('xx'), false);
  assert.equal(I.setLocale('ko'), true);
  assert.equal(I.setLocale('ko'), true);
  unsubscribe();
  I.setLocale('ru');
  assert.deepEqual(changes, ['ko']);
  assert.deepEqual(afterFailure, ['ko', 'ru']);
  assert.throws(() => I.subscribe('not a function'), /function/);
});

test('all visible HTML and client-controller messages have explicit translations in every locale', () => {
  const { I, catalog } = load();
  const keys = new Set(['index.html', 'app.js', 'shell.js'].flatMap(sourceKeys));
  assert.ok(keys.size > 250, 'coverage must include the full static and dynamic client');
  const missing = [...keys].filter(key => !Object.hasOwn(catalog, key));
  assert.deepEqual(missing, [], 'missing visible message keys');
  for (const [key, entry] of Object.entries(catalog)) {
    assert.deepEqual(Object.keys(entry).sort(), [...locales].sort(), key);
    for (const locale of locales) {
      assert.equal(typeof entry[locale], 'string', locale + ': ' + key);
      assert.ok(entry[locale].length > 0, locale + ': empty ' + key);
      assert.deepEqual(placeholderNames(entry[locale]), placeholderNames(key), locale + ': placeholders ' + key);
      I.setLocale(locale);
      assert.equal(I.t(key), entry[locale], locale + ': explicit catalog lookup ' + key);
      // Non-CJK locales must not silently use Chinese source strings as a fallback.
      if (!['zh-Hans', 'zh-Hant', 'ja'].includes(locale)) assert.equal(/[\u3400-\u9fff]/u.test(entry[locale]), false, locale + ': untranslated Chinese ' + key);
    }
  }
  const warningKeys = [
    '未配对', '尚未配置', '不可用', '资源默认关闭', 'Wallet 尚未连接',
    '历史不是当前授权', '当前为 Testnet。Network 不保管私钥，资产操作须在 Wallet 中批准。',
    '网页配对不证明浏览器的 OS 身份，也不授予节点管理或 Wallet 权限。',
    '资金、账户与发票状态尚未验证；ABCI 成功不等于到账证明',
  ];
  for (const locale of ['zh-Hant', 'ja', 'ko', 'es', 'fr', 'de', 'pt', 'ru', 'ar', 'id']) {
    I.setLocale(locale);
    for (const key of warningKeys) assert.notEqual(I.t(key), catalog[key].en, locale + ': no English fallback for ' + key);
  }
});

test('i18n interpolates data verbatim without translating hashes, status codes or large numeric lexemes', () => {
  const { I } = load();
  const hash = '0x5469bfc2a41b76150b765122e4dc5e02c3bbe66886c24f46efe0dfd60edea5ac';
  const height = '9007199254740993';
  const raw = '{"amount":9007199254740993,"hash":"' + hash + '","literal":"{height}"}';
  for (const locale of locales) {
    I.setLocale(locale);
    assert.ok(I.t('独立检查点 · {source} · 高度 {height} · 信任期至 {until}', { source: hash, height, until: '2026-11-01T10:00:00Z' }).includes(height));
    assert.ok(I.t('历史记录 · {level}', { level: 'RPC_ONLY' }).endsWith('RPC_ONLY'));
    assert.ok(I.t('已解析的来源对象（不等同于原始字节）：\n{report}', { report: raw }).endsWith('\n' + raw));
    assert.equal(I.t(hash), hash);
    assert.equal(I.t(raw), raw);
    assert.equal(I.t('UNKNOWN_RPC_CODE'), 'UNKNOWN_RPC_CODE');
    assert.equal(I.t('{hash}/{height}', { hash, height }), hash + '/' + height);
    assert.equal(I.t('{known}/{missing}', { known: '<b>未配对</b>' }), '<b>未配对</b>/{missing}');
    assert.equal(I.t('{inherited}', Object.create({ inherited: 'do not use' })), '{inherited}');
    assert.equal(I.t('{missing}', null), '{missing}');
  }
});

test('actual receipt client rerenders locale without refetching or changing raw evidence and permissions', { timeout: 5000 }, async () => {
  const wiredSource = source + '\n' + appSource +
    '\ndocument.getElementById("lookup-button").addEventListener("test-locale",()=>{window.NetworkI18n.setLocale("ar");window.NetworkClient.rerenderLocale();});';
  class Clock extends Date { static now(){return Date.parse('2026-11-29T00:00:00Z');} }
  const env = environment({ source: wiredSource,clockDate:Clock });
  await settle();
  const lookup = env.emit('lookup-form', 'submit');
  const request = env.take('/api/client-receipt');
  const raw = '{ "amount": 9007199254740993, "hash": "' + A + '", "state":"RPC_ONLY" }';
  request.resolve(record(A, 'RPC_ONLY', { reportText: raw,reportCollection:{status:'reported',source:'https://rpc.example/tx',observedAt:'2026-10-31T10:00:00Z'},proofCollection:{status:'unavailable',source:'https://rpc.example/proof'} }));
  await lookup;
  await settle();
  assert.equal(env.node('raw-report').textContent, raw);
  assert.equal(env.node('level-tag').textContent, 'RPC_ONLY');
  assert.equal(env.node('meta-tx').textContent, A);
  assert.equal(env.node('native-state').textContent, '不可用');
  const nativeDiagnostic = env.node('native-raw').textContent;
  const diagnostic = JSON.parse(nativeDiagnostic);
  assert.equal(diagnostic.code, 'NATIVE_UNAVAILABLE');
  assert.equal(diagnostic.native, null);
  assert.equal(diagnostic.browserIdentityVerified, false);
  const requestsBefore = env.requests.length;
  env.emit('lookup-button', 'test-locale');
  assert.equal(env.requests.length, requestsBefore, 'language change must not query or submit anything');
  assert.equal(env.node('raw-report').textContent, raw);
  assert.equal(env.node('level-tag').textContent, 'RPC_ONLY');
  assert.equal(env.node('meta-tx').textContent, A);
  assert.equal(env.node('tx-id').value, A);
  assert.match(env.node('funds-result').textContent, /[\u0600-\u06ff]/u);
  assert.equal(env.node('revoke').hidden, false);
  assert.equal(env.rows.some(row => row.classList.contains('reached')), false);
  assert.equal(env.node('evidence-meta').hidden, false);
  assert.equal(env.node('native-state').textContent, env.window.NetworkI18n.t('不可用'));
  assert.match(env.node('native-state').textContent, /[\u0600-\u06ff]/u);
  assert.equal(env.node('native-raw').textContent, nativeDiagnostic);
  assert.match(env.node('collection-report').textContent,/rpc\.example\/tx/);
  assert.ok(env.node('collection-report').textContent.includes(env.window.NetworkI18n.t('读取时间')));
  assert.equal(env.node('receipt-source-freshness').textContent,env.window.NetworkI18n.t('来源报告已超过 45 秒；请重新查询，当前状态可能已变化。'));
});

test('owned synchronization and node lifecycle messages are explicit in all twelve locales without translating observed data',()=>{
 const {I,document}=load();const keys=['本机隔离进程报告','同步观测已过期','同步观测不可用','本机节点未运行','隔离进程报告不证明生产同步、网络域、最终确认或批准。','本机节点能力详情','尚未安装','正式节点模式（未开放）'];
 for(const locale of locales){I.setLocale(locale);for(const key of keys){const value=I.t(key);assert.equal(typeof value,'string');assert.ok(value.length>0);if(!locale.startsWith('zh-'))assert.notEqual(value,key,locale+':'+key);if(!locale.startsWith('zh-')&&locale!=='ja')assert.doesNotMatch(value,/[\u3400-\u9fff]/u,locale+':'+key);}assert.equal(document.documentElement.dir,locale==='ar'?'rtl':'ltr');assert.equal(I.t('owned-process-unix-comet'),'owned-process-unix-comet');assert.equal(I.t('9007199254740993'),'9007199254740993');}
});

test('checkpoint guidance uses the exact Cocoa title across all twelve locales and RTL',()=>{
 const title='独立证明材料…';
 const setupInside='在本窗口顶部选择「{button}」，使用这笔交易对应的 CORE 公开上下文和从独立可信渠道取得的 SHA-256。';
 const setupOutside='请在 macOS 的 Network App 中配置。在窗口顶部选择「{button}」，使用这笔交易对应的 CORE 公开上下文和从独立可信渠道取得的 SHA-256。';
 const nativeCopy=readFileSync(new URL('../qa/native_chrome_copy.m',import.meta.url),'utf8');
 const titleRow=nativeCopy.match(/@"configureProof":@\[([^\]]+)\]/u)?.[1];
 assert.ok(titleRow);
 const nativeTitles=Array.from(titleRow.matchAll(/@"([^"]+)"/gu),m=>m[1]);
 const html=readFileSync(new URL('./index.html',import.meta.url),'utf8');
 assert.match(html,/<input id="proof-file"[^>]+aria-describedby="proof-file-purpose"/u);
 assert.match(html,/<p id="proof-file-purpose"[^>]+>这里仅导入待核验的交易证明。独立信任材料在 macOS App 中另行配置。<\/p>/u);
 const {I,document}=load();
 assert.equal(nativeTitles.length,locales.length);
 for(const [index,locale] of locales.entries()){
  assert.ok(I.setLocale(locale));
  const button=I.t(title);
  assert.equal(button,nativeTitles[index]);
  assert.equal(document.documentElement.dir,locale==='ar'?'rtl':'ltr');
  for(const key of [setupInside,setupOutside]){
   const rendered=I.t(key,{button});
   assert.ok(rendered.includes(button)&&rendered.includes('CORE')&&rendered.includes('SHA-256'));
   assert.ok(!rendered.includes('{button}'));
   if(locale!=='zh-Hans')assert.notEqual(I.t(key),key);
  }
 }
});

test('proof retrieval feedback is actionable in all twelve locales for current and historical receipts', async () => {
  const messages = {
    PROOF_PENDING: '证明来源仍在等待后继区块。请稍后重新查询同一笔交易。',
    PROOF_NOT_SUPPLIED: '证明来源未提供这笔交易的原始证明。如已取得与交易匹配的原始证明，可手动导入。',
    RPC_HTTP_ERROR: '证明来源返回 HTTP 错误。请稍后重新查询。',
    RPC_UNAVAILABLE: '无法连接证明来源。请检查网络后重新查询。',
    RPC_RESPONSE_LIMIT: '证明来源响应超出限制或未完整返回。请稍后重新查询。',
    RPC_INVALID_JSON: '证明来源响应格式无法读取。请联系来源提供方。',
    TARGET_NOT_CONFIGURED: '当前证明配置无法处理这笔交易。请检查本机证明配置后重新查询。',
    INVALID_PROOF_SOURCE_RESPONSE: '证明来源返回无法读取的证明。请重新获取与这笔交易匹配的原始证明。',
    NOT_SUPPLIED: '独立证明或信任材料尚未提供。',
  };
  const env = environment({ source: source + '\n' + appSource });
  await settle();
  const i18n = env.window.NetworkI18n;
  for (const [reason, message] of Object.entries(messages)) {
    const snapshot = record(A, 'RPC_ONLY', {
      view: { txId: A, level: 'RPC_ONLY', reason, detail: '证明来源的原始中文详情。' },
      proofCollection: { status: 'unavailable', code: reason, source: 'https://proof.invalid/original' },
    });
    const lookup = env.emit('lookup-form', 'submit');
    env.take('/api/client-receipt').resolve(snapshot);
    await lookup;
    const assertLocalized = historical => {
      const requests = env.requests.length;
      for (const locale of locales) {
        assert.equal(i18n.setLocale(locale), true);
        env.client.rerenderLocale();
        const translated = i18n.t(message);
        if (locale !== 'zh-Hans') assert.notEqual(translated, message, locale + ' ' + reason);
        assert.ok(env.node('meta-reason').textContent.includes(translated), locale + ' ' + reason);
        assert.doesNotMatch(env.node('meta-reason').textContent, /原始中文详情/);
        if (reason !== 'NOT_SUPPLIED') assert.ok(env.node('collection-proof').textContent.includes(translated));
        if (!historical) assert.equal(env.node('notice').textContent, translated);
        assert.match(env.node('level-tag').textContent, /RPC_ONLY/);
        assert.equal(env.rows.some(row => row.classList.contains('reached')), false);
        assert.equal(env.storage.get('ynxNetworkTicket'), 'ticket');
        assert.equal(env.requests.length, requests);
      }
    };
    assertLocalized(false);
    env.node('receipt-id').value = snapshot.receiptId;
    const history = env.emit('history-form', 'submit');
    env.take('/api/receipt').resolve({ historical: true, authority: false, receipt: snapshot });
    await history;
    assertLocalized(true);
  }
});

test('manual proof import shows actionable localized failures and retains pairing', async () => {
  const rejected = '导入证明未通过：请选择与当前交易匹配的完整原始证明 JSON 文件。';
  const malformed = '导入证明未通过：请选择一个使用 UTF-8 编码的有效 JSON 证明文件。';
  const env = environment({ source: source + '\n' + appSource });
  await settle();
  const i18n = env.window.NetworkI18n;
  assert.ok(i18n.setLocale('en'));
  env.client.rerenderLocale();
  for (const error of ['INVALID_PROOF', 'INVALID_JSON']) {
    const lookup = env.emit('lookup-form', 'submit');
    env.take('/api/client-receipt').resolve(record());
    await lookup;
    assert.equal(env.node('level-tag').textContent, 'INCLUSION_VERIFIED');
    env.node('proof-file').files = [new File(['{"version":"unknown-proof/v1"}'], 'rejected.json')];
    const job = env.emit('proof-file', 'change');
    await settle();
    env.take('/api/verify').resolve({ error }, 400);
    await job;
    for (const locale of locales) {
      assert.ok(i18n.setLocale(locale));
      env.client.rerenderLocale();
      const message = i18n.t(rejected);
      if (locale !== 'zh-Hans') assert.notEqual(message, rejected);
      assert.equal(env.node('notice').textContent, message);
      assert.doesNotMatch(message, /INVALID_PROOF|INVALID_JSON/);
    }
    assert.equal(env.node('evidence-meta').hidden, true);
    assert.equal(env.rows.some(row => row.classList.contains('reached')), false);
    assert.equal(env.node('raw-report').textContent, '');
    assert.equal(env.storage.get('ynxNetworkTicket'), 'ticket');
    assert.equal(env.node('proof-file').disabled, false);
  }
  env.node('proof-file').files = [new File(['{} {}'], 'malformed.json')];
  await env.emit('proof-file', 'change');
  assert.equal(env.requests.some(request => request.path === '/api/verify'), false);
  for (const locale of locales) {
    assert.ok(i18n.setLocale(locale));
    env.client.rerenderLocale();
    const message = i18n.t(malformed);
    if (locale !== 'zh-Hans') assert.notEqual(message, malformed);
    assert.equal(env.node('notice').textContent, message);
    assert.doesNotMatch(message, /Unexpected token|Unexpected non-whitespace|SyntaxError/);
  }
  assert.equal(env.storage.get('ynxNetworkTicket'), 'ticket');

  env.node('proof-file').files = [new File(['{"proof":"fixture"}'], 'retry.json')];
  const retry = env.emit('proof-file', 'change');
  await settle();
  env.take('/api/verify').resolve({
    txId: A, level: 'RPC_ONLY', reason: 'NOT_SUPPLIED',
    memberVerified: false, executionVerified: false,
  });
  await retry;
  assert.equal(env.node('level-tag').textContent, 'RPC_ONLY');
  assert.equal(env.node('notice').textContent, i18n.t('独立证明或信任材料尚未提供。'));
  assert.equal(env.rows.some(row => row.classList.contains('reached')), false);
  env.node('proof-file').files = [new File(['{"proof":"fixture"}'], 'expired-session.json')];
  const expired = env.emit('proof-file', 'change');
  await settle();
  env.take('/api/verify').resolve({ error: 'PAIRING_REQUIRED' }, 401);
  await expired;
  assert.equal(env.storage.has('ynxNetworkTicket'), false);
  assert.equal(env.node('evidence-meta').hidden, true);
  assert.equal(env.node('proof-file').disabled, true);
});

test('checkpoint clock and expiry guidance is translated across all requested locales',()=>{
 const {I}=load();
 for(const locale of locales){I.setLocale(locale);for(const key of ['独立信任材料已过期。请通过可信渠道获取新的对应材料及独立 SHA-256，再重新配置并核验。','本机核验时间不可用或早于可信检查点。请检查系统时间后重试。']){
  const text=I.t(key);assert.equal(typeof text,'string');assert.ok(text.length>0);if(locale!=='zh-Hans')assert.notEqual(text,key);
 }}
});

test('proof timeout guidance is available in all supported languages',()=>{
 const {I}=load(),key='本次核验超时，未收到结果。请先查看本机历史。';
 for(const locale of locales){I.setLocale(locale);const result=I.t(key);assert.ok(result.length>0);if(locale!=='zh-Hans')assert.notEqual(result,key);}
});
test('unconfirmed proof and history storage guidance is available in all supported languages',()=>{
 const {I}=load(),keys=['本次核验未收到结果：{error}','本机历史保存未确认，未收到核验结果。请检查本机历史和存储。'];
 for(const locale of locales){I.setLocale(locale);for(const key of keys){const result=I.t(key,{error:'SOURCE_ERROR'});assert.ok(result.length>0);if(locale!=='zh-Hans')assert.notEqual(result,key);}}
});
test('participation input correction guidance is available in all supported languages',()=>{
 const {I}=load(),key='请检查请求字段后重试。';
 for(const locale of locales){I.setLocale(locale);const result=I.t(key);assert.ok(result.length>0);if(locale!=='zh-Hans')assert.notEqual(result,key);}
});
test('transaction source freshness guidance is available in all supported languages',()=>{
 const {I}=load(),keys=['来源观察时间不可用，无法确认报告新鲜度。','来源报告已超过 45 秒；请重新查询，当前状态可能已变化。','网络报告时间超前，请检查设备时钟。'];
 for(const locale of locales){I.setLocale(locale);for(const key of keys){const result=I.t(key);assert.ok(result.length>0);if(locale!=='zh-Hans')assert.notEqual(result,key);}}
});

test('proof file read timeout guidance is available in all supported languages',()=>{
 const {I}=load(),key='读取证明文件超时；尚未发送核验。请检查文件后重试。';
 for(const locale of locales){I.setLocale(locale);const result=I.t(key);assert.ok(result.length>0);if(locale!=='zh-Hans')assert.notEqual(result,key);}
});

test('history timeout guidance is available in all supported languages',()=>{
 const {I}=load(),keys=['历史读取超时；继续显示本次会话上次记录，请刷新重试。','读取历史回执超时；请重试。'];
 for(const locale of locales){I.setLocale(locale);for(const key of keys){const result=I.t(key);assert.ok(result.length>0);if(locale!=='zh-Hans')assert.notEqual(result,key);}}
});

test('governance read timeout guidance is available in all supported languages',()=>{
 const {I}=load(),key='治理读取超时，请刷新重试。';
 for(const locale of locales){I.setLocale(locale);const result=I.t(key);assert.ok(result.length>0);if(locale!=='zh-Hans')assert.notEqual(result,key);}
});
test('historical observation controls and boundaries have twelve locale translations',()=>{
 const {I,catalog}=load();const keys=['本机核验观测','读取核验观测','历史观测','仅为历史观测，不含原证明或完整回执；不代表当前信任、授权或到账。','配对后可读取本机核验观测。','正在读取核验观测','手动重新核验','显示前 {shown} / {total} 条历史观测。','本机历史观测 {count} 条。','核验观测读取超时，请重试。','核验观测不可用，请重试。'];
 for(const key of keys)for(const locale of locales){I.setLocale(locale);assert.ok(catalog[key]?.[locale],`${locale}: ${key}`);assert.deepEqual(placeholderNames(I.t(key)),placeholderNames(key));}
});
