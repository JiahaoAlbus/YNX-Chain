import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import {VeilProductController} from './productController';
const source=fs.readFileSync(new URL('../VeilSocialApp.tsx',import.meta.url),'utf8');
const sf=ts.createSourceFile('VeilSocialApp.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
function initializer(name:string){let found:string|undefined;function visit(node:any){if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.name.text===name&&node.initializer)found=node.initializer.getText(sf);ts.forEachChild(node,visit);}visit(sf);return found;}
// Structural DTOs exercise the real JS controller and actual production JSX;
// they are not a provider, account enrollment, Source grant or native execution.
function retained(disposition:'unknown'|'queued'='unknown',ref:string|null='public-original'){
 const c=new VeilProductController();c.activate();let read=c.beginRead()!;
 const view={kind:'AUTHORIZED',messageWindow:{mode:'latest',anchorMessageId:null,hasEarlier:false},accountViewRef:'public-account',viewRevision:'public-view',profile:{displayName:'Public',publicIdentifier:'public'},conversations:[{id:'public-room',title:'Public',preview:'',unreadCount:0}],messages:[],activeConversationId:'public-room',contacts:[],contactRequests:[],blockedContacts:[],moments:[],devices:[],audiences:[],recoveries:[],actions:['sendMessage','reviewRecovery'],localAi:'unsupported'};
 c.completeRead(read,{context:read.context,snapshot:view});c.release(read);
 const send={type:'sendMessage' as const,viewRevision:'public-view',conversationId:'public-room',body:'PUBLIC unsent draft',replyToMessageId:null};const lease=c.beginExecute(send,7)!;assert.ok(lease);
 if(ref)c.completeExecute(lease,{context:lease.context,result:{kind:'pending',disposition,originalOperationRef:ref}});else c.fail(lease);c.release(lease);
 read=c.beginRead()!;c.completeRead(read,{context:read.context,snapshot:{kind:'RECOVERY_REQUIRED',accountViewRef:'public-account',viewRevision:'public-recovery',items:[]}});c.release(read);
 assert.equal(c.getSnapshot().pending.length,1);assert.equal(c.canExecute('sendMessage'),false);
 return c;
}
function render(c:VeilProductController,items:any[]=[],account='public-account'){
 const state=c.getSnapshot();let reviewCalls=0,mutationCalls=0;const snapshot={kind:'RECOVERY_REQUIRED',accountViewRef:account,items};
 const context:any={React:{createElement:(type:any,props:any,...children:any[])=>({type,props:props??{},children:children.flat(Infinity).filter((x:any)=>x!==null&&x!==undefined&&x!==false)})},ScrollView:'ScrollView',View:'View',Text:'Text',Pressable:'Pressable',styles:{},locale:'en',busy:false,flow:state,ready:null,snapshot,currentScope:account,t:(key:string)=>key,blocked:(action:string)=>action!=='reviewRecovery',pendingReviewButton:(a:string,ref:string,label:string)=>({type:'OriginalReview',props:{account:a,reference:ref,onPress:()=>{reviewCalls++;}},children:[label]}),run:()=>{mutationCalls++;},refresh:()=>{}};
 const ctx=vm.createContext(context);
 for(const name of ['pendingOriginals','recoveryItems','additionalRecoveryOriginals']){const value=initializer(name);if(value)vm.runInContext(ts.transpile('var '+name+' = ('+value+');',{target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React},'render.tsx'),ctx);}
 const js=ts.transpile('var rendered = ('+initializer('recoveryHome')+');',{target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React},'render.tsx');vm.runInContext(js,ctx);
 const nodes:any[]=[];function walk(x:any){if(x&&typeof x==='object'){nodes.push(x);for(const v of x.children??[])walk(v);}}walk(context.rendered);
 const text=JSON.stringify(context.rendered,(_key,value)=>typeof value==='function'?undefined:value);
 return {nodes,text,review:()=>reviewCalls,mutations:()=>mutationCalls};
}
test('retained UNKNOWN is visible on actual recovery JSX when native list is empty; review never resends',()=>{const c=retained();const r=render(c);assert.match(r.text,/unknown/);assert.doesNotMatch(r.text,/No reviewable record/);assert.doesNotMatch(r.text,/PUBLIC unsent draft/);const buttons=r.nodes.filter(x=>x.type==='OriginalReview');assert.equal(buttons.length,1);buttons[0].props.onPress();assert.equal(r.review(),1);assert.equal(r.mutations(),0);assert.equal(c.canExecute('sendMessage'),false);assert.equal(c.getSnapshot().pending[0]?.resolution,'unresolved');});
test('queued and aborted HOLD remain displayed without resend',()=>{const c=retained('queued');let r=render(c);assert.match(r.text,/queued/);const state=c.getSnapshot();const original=state.pending[0]!;const held=Object.freeze({...original,resolution:'aborted',nextStep:'review-only'});const get=c.getSnapshot;c.getSnapshot=()=>({...get(),pending:[held]}) as any;r=render(c);assert.match(r.text,/aborted/);assert.match(r.text,/reviewRequired/);assert.doesNotMatch(r.text,/No reviewable record/);assert.equal(r.nodes.filter(x=>x.type==='OriginalReview').length,1);assert.equal(r.mutations(),0);});
test('missing original ref has no review or send action; unrelated account hides retained metadata',()=>{const c=retained('unknown',null);let r=render(c);assert.match(r.text,/unknown/);assert.match(r.text,/reviewRequired/);assert.equal(r.nodes.filter(x=>x.type==='OriginalReview').length,0);r=render(c,[],'other-public-account');assert.doesNotMatch(r.text,/unknown/);assert.match(r.text,/No reviewable record/);assert.equal(r.mutations(),0);});
test('native unresolved row replaces duplicate local row while resolved native row does not hide local HOLD',()=>{const c=retained();const native={originalOperationRef:'public-original',label:'Native retained record',state:'unknown'};let r=render(c,[native]);assert.match(r.text,/Native retained record/);assert.equal(r.nodes.filter(x=>x.type==='OriginalReview').length,0);r=render(c,[{...native,state:'resolved'}]);assert.equal(r.nodes.filter(x=>x.type==='OriginalReview').length,1);assert.doesNotMatch(r.text,/No reviewable record/);});
