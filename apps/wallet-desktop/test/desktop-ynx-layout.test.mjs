import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {selectedAccountNumber} from '../src/approved-desktop-ui.mjs';

const source=name=>readFileSync(new URL('../src/'+name,import.meta.url),'utf8');
const html=source('index.html');
const panels=new Map([...html.matchAll(/<section class="view-panel" data-panel="([^"]+)"[^>]*>([\s\S]*?)(?=<section class="view-panel"|<\/main>)/g)].map(m=>[m[1],m[2]]));

test('account label follows the selected native and canonical pair, with no inferred number',()=>{
  const one={account:'0x'+'1'.repeat(40),ynxAccount:'ynx1'+'q'.repeat(38)};
  const two={account:'0x'+'2'.repeat(40),ynxAccount:'ynx1'+'p'.repeat(38)};
  const status={initialized:true,...one,accounts:[one,two]};
  assert.equal(selectedAccountNumber(status),1);
  assert.equal(selectedAccountNumber({...status,...two}),2);
  for(const next of [null,{...status,initialized:false},{...status,accounts:[two]},
    {...status,accounts:[one,one]}, {...status,accounts:[one,{...two,ynxAccount:one.ynxAccount}]},
    {...status,ynxAccount:two.ynxAccount}, {...status,account:[one.account]}]){
    assert.equal(selectedAccountNumber(next),null);
  }
});

test('primary navigation has six destinations and keeps advanced and recovery controls on the owning page',()=>{
  const ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);
  assert.equal(ids.length,new Set(ids).size);
  const nav=html.match(/<nav\b[\s\S]*?<\/nav>/)[0];
  assert.deepEqual([...nav.matchAll(/data-view="([^"]+)"/g)].map(m=>m[1]),
    ['overview','history','accounts','connections','security','settings']);
  for(const [,target] of html.matchAll(/data-view="([^"]+)"/g))assert.ok(panels.has(target),target);
  for(const [panel,names] of Object.entries({
    overview:['selected-account-name','selected-account-address','open-receive','open-send','open-native-pay','asset-balance','balance-value'],
    history:['transaction-history','legacy-records','original-transfer-recovery','open-invoice'],
    accounts:['account-list','backup-section','create-account','open-import'],
    security:['desktop-pq-tools','desktop-lock-policy'],
    connections:['walletconnect','open-contracts','ecosystem-tools'],
    settings:['open-appearance','network']
  }))for(const name of names)assert.ok(panels.get(panel).includes('id="'+name+'"'),name);
  assert.match(panels.get('history'),/id="legacy-records"[^>]* hidden/);
  for(const [,refs] of html.matchAll(/(?:aria-labelledby|aria-controls|aria-describedby|for)="([^"]+)"/g)){
    for(const id of refs.split(/\s+/))assert.ok(ids.includes(id),id);
  }
});

test('the desktop shell has neither other-network execution controls nor listeners that can add them',()=>{
  for(const name of ['index.html','styles.css','desktop-approved-layout.css','approved-desktop-ui.mjs']){
    assert.doesNotMatch(source(name),/\bcross[- ]?chain\b|openCrossChain|openNetworks|open-family|family-sheet|multichain|\b(?:BTC|TRON|Bitcoin)\b|跨链|data-desktop-action="(?:family|networks)"/i);
  }
});
