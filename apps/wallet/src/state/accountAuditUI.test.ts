import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {accountAuditCopy,accountAuditActionCopy} from './accountRecordPresentation';
import {translate} from '../i18n/i18n';
const source=readFileSync(new URL('../../App.tsx',import.meta.url),'utf8');
const start=source.indexOf('function AccountAuditPanel('),end=source.indexOf('function LedgerObservation(',start);
const code=ts.transpileModule(source.slice(start,end)+'\nreturn AccountAuditPanel;',{fileName:'App.tsx',compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None,jsx:ts.JsxEmit.React}}).outputText;
function actualAudit(locale:string,offlineQA:boolean,records:unknown[]=[]){
  const context={locale,offlineQA,records,auditOpen:true,auditError:null,setAuditOpen:()=>{},accountAuditCopy,accountAuditActionCopy,translate,
    styles:{},MODAL_ANIMATION:'none',Modal:'Modal',Sheet:'Sheet',InfoCard:'InfoCard',Text:'Text',View:'View',short:(v:string)=>v,
    formatDateTime:(_locale:string,v:string)=>v,React:{createElement:(type:unknown,props:unknown,...children:unknown[])=>({type,props,children})}};
  const panel=new Function(...Object.keys(context),code)(...Object.values(context));
  return JSON.stringify(panel({visible:true,locale,offline:offlineQA,records,error:null,close:()=>{}}));
}
test('actual audit empty JSX is Chinese and local only in the lab, with no nonexistent Connected Apps route',()=>{
  const text=actualAudit('zh-Hans',true);assert.match(text,/本机审核记录/);assert.match(text,/未开放已连接应用/);assert.match(text,/未找到已保存的授权决定记录/);
  assert.doesNotMatch(text,/History on this device|These records show|No authorization decisions|View and revoke|请到/);
});
test('actual normal audit keeps Connected Apps advice while the lab shows no claim of remote revoke',()=>{
  assert.match(actualAudit('zh-Hans',false),/请到“已连接应用”/);assert.match(actualAudit('en',false),/in Connected Apps/);
  assert.match(actualAudit('en',true),/cannot revoke remote permissions/);
  const dashboard=source.slice(source.indexOf('function Dashboard('),source.indexOf('function SetupModal('));
  assert.match(dashboard,/!offlineQA\?<\>[\s\S]*?<WalletCenter/);
});
test('actual saved action rows are localized without translating account, client or scope identifiers into authority',()=>{
  const record={hash:'public-digest',action:'approval-revoked',productClientId:'public.client',at:'2026-01-01T00:00:00.000Z',account:'original-account',scopes:['public_scope_id']};
  const text=actualAudit('zh-Hans',true,[record]);assert.match(text,/本机批准记录已停用/);assert.ok(text.includes('public.client'));assert.ok(text.includes('original-account'));assert.ok(text.includes('public_scope_id'));
  assert.doesNotMatch(text,/Local approval record disabled/);
});
