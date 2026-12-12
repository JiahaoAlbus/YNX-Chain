import test from 'node:test';
import assert from 'node:assert/strict';
import {approvedURL,browserArguments,classifyPage} from './headless_ddg_flow.mjs';
test('DDG documents/assets only, no downgrade, local files or suffix confusion',()=>{
  assert(approvedURL('https://links.duckduckgo.com/d.js?q=test'));
  for(const u of ['http://duckduckgo.com','file:///private/x','https://duckduckgo.com.evil.test','https://127.0.0.1'])assert(!approvedURL(u));
});
test('one SOCKS5 hop with no implicit bypass, no direct/UA/TLS-bypass flags',()=>{
  const args=browserArguments('/Volumes/test/qa',1088).join(' ');
  assert(args.includes('--proxy-server=socks5://127.0.0.1:1088'));assert(args.includes('--proxy-bypass-list=<-loopback>'));assert(args.includes('MAP * ~NOTFOUND'));
  assert(!/direct:\/\/|user-agent=|ignore-certificate|no-sandbox/.test(args));
});
test('CAPTCHA dominates any links, a titled shell is not results',()=>{
  assert.equal(classifyPage({text:'DuckDuckGo',resultLinks:0}),'no_results_observed');
  assert.equal(classifyPage({text:'challenge',challengeForm:true,resultLinks:3}),'captcha');
  assert.equal(classifyPage({text:'请完成以下挑战，以确认这项搜索由真人进行。选择所有包含鸭子的正方形',resultLinks:0}),'captcha');
  assert.equal(classifyPage({text:'',challengeElement:true,resultLinks:0}),'captcha');
  assert.equal(classifyPage({text:'results',resultLinks:2}),'results_visible');
  assert.equal(classifyPage({text:'',errorPage:true}),'network_error');
});
