import test from 'node:test';
import assert from 'node:assert/strict';
import {SUPPORTED_LOCALES} from '../i18n/i18n';
import {accountAuditCopy,accountAuditActionCopy,originalQueryNotice,originalQueryNoticeCopy} from './accountRecordPresentation';

test('only explicit passive missing issuer metadata describes build configuration; no claim of empty operation inventory',()=>{
  assert.equal(originalQueryNotice({issuer:'missing',enrollmentRecords:'not-observed'}),'issuer-missing');
  for(const facts of [null,{},true,{issuer:'present'},{issuer:'invalid'},{issuer:'legacy'},{enrollmentRecords:'not-observed'}])assert.equal(originalQueryNotice(facts),'unavailable');
  const text=originalQueryNoticeCopy('zh-Hans','issuer-missing');assert.match(text,/当前包未包含/);assert.match(text,/不代表从未登记或没有原操作/);assert.match(text,/请勿重复签名或付款/);
  assert.doesNotMatch(text,/可以重新付款|未发生交易|没有原交易记录/);
});
test('audit title, body, empty and action fields use Chinese; offline copy does not route to unavailable Connected Apps',()=>{
  for(const key of ['title','body','empty'] as const){assert.ok(accountAuditCopy('zh-Hans',key,true));assert.doesNotMatch(accountAuditCopy('zh-Hans',key,true),/History|Connected Apps|No authorization/)}
  assert.match(accountAuditCopy('zh-Hans','body',true),/未开放已连接应用/);assert.doesNotMatch(accountAuditCopy('zh-Hans','body',true),/请到/);
  assert.match(accountAuditCopy('zh-Hans','body',false),/请到“已连接应用”/);assert.match(accountAuditCopy('en','body',false),/in Connected Apps/);
  for(const action of ['intent-approved','approval-returned','request-rejected','approval-revoked'] as const)assert.doesNotMatch(accountAuditActionCopy('zh-Hans',action),/[a-z]/);
});
test('every existing language selection has nonempty safe copy and an English fallback for non-Chinese locales',()=>{
  for(const locale of SUPPORTED_LOCALES){
    for(const key of ['title','body','empty'] as const)assert.ok(accountAuditCopy(locale,key,true));
    for(const notice of ['unavailable','issuer-missing'] as const)assert.ok(originalQueryNoticeCopy(locale,notice));
    assert.ok(accountAuditActionCopy(locale,'approval-revoked'));
  }
  assert.equal(accountAuditCopy('ja','title',true),accountAuditCopy('en','title',true));
});
