import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import type {VeilDevice} from './productModel';
import type {VeilProductController} from './productController';
import {decodeExecuteReply} from './productBoundary';
import {deviceReviewReference} from './productModel';

// Reuse the root's existing host driver without importing its entire test suite.
// Only its imports and screen declaration run here. No provider enters the app.
function rootDriver() {
  const file = new URL('./conversationDrafts.test.ts', import.meta.url);
  const source = ts.createSourceFile(file.pathname, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022);
  const driver = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'screen');
  assert.ok(driver, 'missing normal root driver');
  const imports = source.statements.filter(ts.isImportDeclaration).map(node => node.getText(source));
  const program = [...imports, 'export ' + driver.getText(source)].join('\n').replaceAll('import.meta.url', JSON.stringify(file.href));
  const code = ts.transpileModule(program, {compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
  }}).outputText;
  const host: {screen?: (width: number, customize: (view: any) => any) => Screen} = {};
  new Function('require', 'exports', code)(createRequire(file), host);
  assert.ok(host.screen);
  return host.screen;
}
type Screen = {
  controller: VeilProductController;
  snapshot(account?: string): any;
  publishSnapshot(snapshot: unknown): void;
  nextSnapshot(snapshot: unknown): void;
  tick(): Promise<void>;
  open(label: string): Promise<void>;
  all(filter: (node: any) => boolean): any[];
  control(label: string): any;
  commands: unknown[];
  finish(result: unknown): void;
  background(): void;
  enableDeactivation(): void;
  foreground(): void;
  closeOwner(): void;
  back(): boolean;
  holdReads(): void;
  resolveRead(): void;
  reads(): number;
};
const screen = rootDriver();
const original: VeilDevice = {id: 'public-device-a', label: 'Test tablet', state: 'approved'};
const reference = 'f06.00000000-0000-4000-8000-000000000001';
const originalReview = {type: 'reviewRecovery', originalOperationRef: reference} as const;
const check = 'Review original operation';
const viewOriginal = 'View original device request';
const noAccess = 'Devices & recovery';
const button = (ui: Screen, label: string) => ui.all(n => n.type === 'Pressable' && n.props.accessibilityLabel === label).length;
const rendered = (ui: Screen) => ui.all(n => n.type === 'Text').map(n => n.props.children.join('')).join('\n');
const nativeRow = {originalOperationRef: reference, label: 'Device request', state: 'unknown'};

async function openPage(source: 'retained'|'projected'|'missing'|'removed'|'no-action'|'collision'|'scoped'='retained') {
  const ui = screen(390, view => ({...view, devices: [original], actions: [...view.actions, 'reviewDevice'],
    recoveries: source==='projected' ? [nativeRow] : []}));
  if (source==='scoped') ui.publishSnapshot({...ui.snapshot(), actions:['reviewDevice']});
  if (source !== 'projected' && source !== 'missing') {
    // Reconstruct an already returned pending reply, without dispatching a write.
    const lease = ui.controller.beginExecute(source === 'collision' ?
      {type:'sendMessage', viewRevision:'public-view', conversationId:'room-a', body:'retained', replyToMessageId:null} :
      {type:'reviewDevice', viewRevision:'public-view',deviceId: original.id});
    assert.ok(lease);
    ui.controller.completeExecute(lease, {context:lease.context, result:{kind:'pending',disposition:'unknown',originalOperationRef:reference,
      ...(source==='scoped' && {nextStep:'review-only'})}});
    ui.controller.release(lease);
    await ui.tick();
  }
  if (source === 'removed') ui.publishSnapshot({...ui.snapshot(), devices: []});
  if (source === 'no-action') ui.publishSnapshot({...ui.snapshot(), actions:['reviewDevice']});
  await ui.tick();
  await ui.open('Profile');
  await ui.open('Personal devices');
  return ui;
}

async function detail(ui: Screen) {
  await ui.open('View device: Test tablet');
  await ui.open(check);
}
for (const [resolution,nextStep,expected] of [
  ['confirmed','none',/recorded in the device directory/i],
  ['aborted','new-draft',/stopped before submission/i],
  ['unresolved','review-only',/device request is still unconfirmed/i],
] as const) {
  test('original device result from the selected device: '+resolution,async()=>{
    const ui = await openPage();
    await detail(ui);
    const query = ui.control(check).props.onPress;
    query(); query(); await ui.tick();
    assert.deepEqual(ui.commands,[originalReview]);
    ui.finish({kind:'originalReview',originalOperationRef:reference,resolution,nextStep});
    await ui.tick(); await ui.tick();
    assert.match(rendered(ui),expected);
    if(resolution==='confirmed')assert.match(rendered(ui),/sessions and relays/i);
    assert.doesNotMatch(rendered(ui),/new draft|no longer visible|f06\./i);
    assert.equal(button(ui,check),resolution==='unresolved'?1:0);
    assert.equal(ui.controller.getSnapshot().pending[0]?.resolution,resolution);
    assert.equal(button(ui,noAccess),0);
    assert.deepEqual(ui.commands,[originalReview]);
  });
}

test('without review capability a device check must not read the inbox or dispatch',async()=>{
  const ui = await openPage('no-action');
  await detail(ui);
  const before = ui.reads();
  ui.control(check).props.onPress();await ui.tick();
  assert.equal(ui.reads(),before);
  assert.equal(ui.control(check).props.disabled,true);
  assert.deepEqual(ui.commands,[]);
  assert.equal(ui.controller.getSnapshot().pending[0]?.resolution,'unresolved');
});

for(const source of ['removed','projected'] as const) {
  test('personal devices locates only the original account request: '+source, async()=>{
    const ui = await openPage(source);
    await ui.open(viewOriginal);
    await ui.open(check);
    assert.deepEqual(ui.commands,[originalReview]);
    ui.finish({kind:'originalReview',originalOperationRef:reference,resolution:'confirmed',nextStep:'none'});
    await ui.tick();await ui.tick();
    assert.match(rendered(ui),/recorded in the device directory/i);
    assert.equal(button(ui,check),0);
    assert.equal(button(ui,noAccess),0);
  });
}

test('an Android pending reply offers only its original query when the inbox has no recovery action',async()=>{
  const ui = await openPage('scoped');
  assert.equal(ui.controller.canExecute('reviewRecovery'),false);
  assert.equal(ui.controller.beginExecute({type:'reviewRecovery',originalOperationRef:reference.slice(0,-1)+'2'}),null);
  await detail(ui);
  const before=ui.reads();
  await ui.open(check);
  assert.deepEqual(ui.commands,[originalReview]);
  ui.finish({kind:'originalReview',originalOperationRef:reference,resolution:'aborted',nextStep:'new-draft'});
  await ui.tick();await ui.tick();
  assert.match(rendered(ui),/stopped before submission/i);
  assert.equal(ui.reads(),before);
  assert.equal(ui.controller.getSnapshot().needsRead,true);
  assert.equal(button(ui,check),0);
});

test('an action hint and device list alone offer no original or device submission',async()=>{
  const ui=await openPage('missing');
  assert.equal(button(ui,viewOriginal),0);
  assert.equal(ui.controller.beginExecute(originalReview),null);
  await ui.open('View device: Test tablet');
  assert.equal(button(ui,check),0);
  assert.equal(button(ui,noAccess),0);
  assert.deepEqual(ui.commands,[]);
});
test('a reserved reference attached to a send cannot route to device recovery or settle a draft',async()=>{
  const ui=await openPage('collision');
  assert.equal(button(ui,viewOriginal),0);
  assert.equal(ui.controller.beginExecute(originalReview),null);
  assert.equal(ui.controller.getSnapshot().pending[0]?.action,'sendMessage');
  assert.equal(ui.controller.getSnapshot().pending[0]?.resolution,'unresolved');
  assert.deepEqual(ui.commands,[]);
});
for(const mode of ['background','owner','different-account','removed','revoked','replaced','back','epoch','view']) {
  test('an exact Android read offer cannot revive a stale detail after '+mode,async()=>{
    const ui=await openPage('scoped');
    await detail(ui);
    const stale=ui.control(check).props.onPress;
    if(mode==='background')ui.background();
    if(mode==='owner')ui.closeOwner();
    if(mode==='back')ui.back();
    if(mode==='different-account'||mode==='epoch')ui.publishSnapshot(ui.snapshot('public-B'));
    if(mode==='epoch')ui.publishSnapshot({...ui.snapshot(),actions:['reviewDevice']});
    if(mode==='removed')ui.publishSnapshot({...ui.snapshot(),actions:['reviewDevice'],devices:[]});
    if(mode==='revoked')ui.publishSnapshot({...ui.snapshot(),actions:['reviewDevice'],devices:[{...original,state:'revoked'}]});
    if(mode==='replaced')ui.publishSnapshot({...ui.snapshot(),actions:['reviewDevice'],devices:[{...original,label:'Replacement'}]});
    if(mode==='view')ui.publishSnapshot({...ui.snapshot(),actions:['reviewDevice'],viewRevision:'later'});
    stale();await ui.tick();
    assert.deepEqual(ui.commands,[]);
    assert.equal(ui.controller.getSnapshot().pending[0]?.resolution,'unresolved');
    if(!['background','owner','back'].includes(mode))assert.equal(ui.controller.beginExecute(originalReview),null);
    if(mode==='different-account')assert.equal(button(ui,viewOriginal),0);
  });
}
test('reentrant owner invalidation at admission cannot dispatch the read',async()=>{
  const ui=await openPage('scoped');
  await detail(ui);
  const stop=ui.controller.subscribe(()=>{
    if(ui.controller.getSnapshot().busy){stop();ui.controller.deactivate();}
  });
  await ui.open(check);
  assert.deepEqual(ui.commands,[]);
  assert.equal(ui.controller.getSnapshot().busy,false);
  assert.equal(ui.controller.getSnapshot().pending[0]?.resolution,'unresolved');
});
for(const mode of ['owner','background','bad-reference','message-event','unknown','no-holder','wrong-stop','snapshot']) {
  test('uncertain or invalid device observation keeps the same original: '+mode,async()=>{
    const ui=await openPage('scoped');
    // The old driver otherwise replaces the real deactivate method with a no-op.
    ui.enableDeactivation();
    await detail(ui);
    await ui.open(check);
    const settled={kind:'originalReview',originalOperationRef:reference,resolution:'confirmed',nextStep:'none'};
    if(mode==='background')ui.background();
    if(mode==='owner')ui.closeOwner();
    ui.finish(mode==='unknown'?{kind:'error',code:'OUTCOME_UNKNOWN'}:
      mode==='no-holder'?{kind:'error',code:'REVIEW_REQUIRED'}:
      mode==='bad-reference'?{...settled,originalOperationRef:reference.slice(0,-1)+'2'}:
      mode==='message-event'?{...settled,resolution:'unresolved',nextStep:'review-only',eventObservation:'present'}:
      mode==='wrong-stop'?{...settled,resolution:'aborted'}:
      mode==='snapshot'?{kind:'snapshot',snapshot:ui.snapshot(),completion:'read',originalOperationRef:null}:settled);
    await ui.tick();
    assert.deepEqual(ui.commands,[originalReview]);
    assert.equal(ui.controller.getSnapshot().pending[0]?.resolution,'unresolved');
    assert.equal(ui.controller.getSnapshot().pending[0]?.originalOperationRef,reference);
    assert.doesNotMatch(rendered(ui),/recorded in the device directory|new draft|f06\./i);
  });
}

test('device-only recovery home keeps the exact status until an explicit recovery refresh',async()=>{
  const ui=screen(390, view=>({kind:'RECOVERY_REQUIRED',accountViewRef:view.accountViewRef,
    viewRevision:view.viewRevision,items:[nativeRow]}));
  await ui.open('Check previous operation');
  ui.finish({kind:'originalReview',originalOperationRef:reference,resolution:'unresolved',nextStep:'review-only'});
  await ui.tick();
  assert.match(rendered(ui),/device request is still unconfirmed/i);
  await ui.open('Check previous operation');
  ui.finish({kind:'originalReview',originalOperationRef:reference,resolution:'confirmed',nextStep:'none'});
  await ui.tick();await ui.tick();
  assert.equal(ui.reads(),0);
  assert.match(rendered(ui),/recorded in the device directory/i);
  assert.equal(button(ui,'Check previous operation'),0);
  assert.equal(ui.controller.getSnapshot().needsRead,true);
  await ui.open('Check recovery again');
  assert.equal(ui.reads(),1);
  assert.equal(ui.controller.getSnapshot().snapshot?.kind,'RECOVERY_REQUIRED');
  assert.deepEqual(ui.commands,[originalReview,originalReview]);
});
test('a view round trip cannot reactivate an old scoped-only offer',async()=>{
  const ui=await openPage('scoped');
  await detail(ui);
  const current=ui.snapshot();
  ui.publishSnapshot({...current,viewRevision:'changed',actions:['reviewDevice']});
  ui.publishSnapshot({...current,actions:['reviewDevice']});
  await ui.tick();
  ui.control(check).props.onPress();await ui.tick();
  assert.equal(ui.controller.beginExecute(originalReview),null);
  assert.deepEqual(ui.commands,[]);
  assert.equal(ui.controller.getSnapshot().pending[0]?.resolution,'unresolved');
});

test('an older device result cannot suspend a different original recovery refresh',async()=>{
  const other = {originalOperationRef:'other-original',label:'Unrelated operation',state:'unknown'};
  let reached=false;
  const ui=screen(390, view=>reached?view:{kind:'RECOVERY_REQUIRED',accountViewRef:view.accountViewRef,
    viewRevision:view.viewRevision,items:[nativeRow,other]});
  await ui.open('Check previous operation');
  ui.finish({kind:'originalReview',originalOperationRef:reference,resolution:'unresolved',nextStep:'review-only'});
  await ui.tick();
  const next = ui.all(n=>n.props?.accessibilityLabel==='Check previous operation')[1];
  assert.ok(next);
  next.props.onPress();await ui.tick();
  reached=true;ui.nextSnapshot(ui.snapshot());
  ui.finish({kind:'originalReview',originalOperationRef:other.originalOperationRef,resolution:'confirmed',nextStep:'none'});
  await ui.tick();await ui.tick();
  assert.equal(ui.reads(),1);
  assert.equal(ui.controller.getSnapshot().snapshot?.kind,'AUTHORIZED');
});

test('read offer is a closed field accepted only on a canonical F06 device pending reply',()=>{
  const context={action:'reviewDevice',callId:1,epoch:1,accountViewRef:'test-a',viewRevision:'view'} as const;
  const command={type:'reviewDevice',viewRevision:'view',deviceId:'tablet'} as const;
  const result={kind:'pending',disposition:'queued',originalOperationRef:reference,nextStep:'review-only'};
  assert.deepEqual(decodeExecuteReply({context,result},context,command),result);
  for(const wrong of [reference+'\n',reference.slice(0,-1),reference.replace('-4000','-5000'),
    reference.replace('-8000','-7000'),reference.toUpperCase(),'f06.some-message']){
    assert.equal(deviceReviewReference(wrong),false);
    assert.throws(()=>decodeExecuteReply({context,result:{...result,originalOperationRef:wrong}},context,command));
  }
  for(const wrong of ['new-draft','none',true,null,undefined]) {
    assert.throws(()=>decodeExecuteReply({context,result:{...result,nextStep:wrong}},context,command));
  }
  const other={...context,action:'sendMessage'} as const;
  assert.throws(()=>decodeExecuteReply({context:other,result},other,
    {type:'sendMessage',viewRevision:'view',conversationId:'room',body:'public text',replyToMessageId:null}));
});
test('no review is started on failure or by revisiting the retained request',async()=>{
  const ui=await openPage('scoped');
  await detail(ui);
  const before=ui.reads();
  await ui.open(check);
  ui.finish({kind:'error',code:'REVIEW_REQUIRED'});await ui.tick();
  ui.back();await ui.tick();
  await ui.open(check);
  assert.deepEqual(ui.commands,[originalReview]);
  assert.equal(ui.reads(),before);
  await ui.open(check);
  ui.finish({kind:'originalReview',originalOperationRef:reference,resolution:'confirmed',nextStep:'none'});
  await ui.tick();await ui.tick();
  assert.deepEqual(ui.commands,[originalReview,originalReview]);
  assert.equal(ui.reads(),before);
  assert.equal(ui.controller.getSnapshot().needsRead,true);
  assert.equal(ui.controller.canExecute('reviewDevice'),false);
  ui.back();await ui.tick();await ui.tick();
  assert.equal(ui.reads(),before+1);
  assert.equal(button(ui,noAccess),0);
});

// Controlled bridge replies only. The Kotlin controls exercise the native
// selection and actual dialog coordinator independently of this UI driver.
const inspectTitle = 'Check device removal availability';
const launchTitle = 'Review device removal';
const inspection = {type:'inspectDeviceReview',deviceId:original.id,viewRevision:'public-view'} as const;
const checked = {kind:'deviceReviewCheck',id:original.id,reference} as const;
const queued = {kind:'pending',originalOperationRef:reference,disposition:'queued',nextStep:'review-only'} as const;
async function inspectPage() {
  const ui = await openPage('missing');
  await ui.open('View device: Test tablet');
  assert.equal(button(ui,launchTitle),0);
  assert.equal(ui.controller.canExecute('reviewDevice'),false);
  assert.deepEqual(ui.commands,[]);
  await ui.open(inspectTitle);
  assert.deepEqual(ui.commands,[inspection]);
  assert.equal(button(ui,launchTitle),0);
  return ui;
}
async function checkedPage() {
  const ui = await inspectPage();
  ui.finish(checked);
  await ui.tick();
  assert.equal(button(ui,launchTitle),1);
  assert.equal(ui.controller.canExecute('reviewDevice'),true);
  const selection = ui.controller.getSnapshot().deviceCheck;
  assert.ok(selection);
  assert.equal(ui.controller.getSnapshot().pending.length,0);
  return {ui, launch:{type:'reviewDevice',viewRevision:'public-view',deviceId:original.id,
    inspectionId:selection.inspectionId,reviewReference:reference} as const};
}
for (const [resolution,nextStep,summary] of [
  ['confirmed','none',/recorded in the device directory/i],
  ['aborted','new-draft',/stopped before submission/i],
  ['unresolved','review-only',/still unconfirmed/i],
] as const) {
  test('device inspection: explicit launch and original read '+resolution,async()=>{
    const {ui,launch}=await checkedPage();
    const invoke=ui.control(launchTitle).props.onPress;
    invoke();invoke();await ui.tick();
    assert.deepEqual(ui.commands,[inspection,launch]);
    ui.finish(queued);await ui.tick();
    assert.equal(button(ui,launchTitle)+button(ui,inspectTitle),0);
    await ui.open(check);
    await ui.open(check);
    assert.deepEqual(ui.commands,[inspection,launch,originalReview]);
    ui.finish({kind:'originalReview',originalOperationRef:reference,resolution,nextStep});
    await ui.tick();await ui.tick();
    assert.match(rendered(ui),summary);
    assert.doesNotMatch(rendered(ui),/f06\./);
    assert.equal(ui.controller.getSnapshot().pending[0]?.resolution,resolution);
    ui.back();await ui.tick();await ui.tick();
    invoke();await ui.tick();
    assert.deepEqual(ui.commands,[inspection,launch,originalReview]);
    if (resolution !== 'unresolved') assert.match(rendered(ui),summary);
    if (resolution === 'confirmed') assert.equal(button(ui,inspectTitle),0);
  });
}
for(const mode of ['account','epoch','revoked','relabel','refresh','back','background','closing','during-admission']) {
  test('device inspection: stale launch blocked after '+mode,async()=>{
    const {ui}=await checkedPage();
    const old=ui.control(launchTitle).props.onPress;
    const current={...ui.snapshot(),actions:['reviewDevice'],devices:[original]};
    if(mode==='account'||mode==='epoch')ui.publishSnapshot(ui.snapshot('public-B'));
    if(mode==='epoch'||mode==='refresh')ui.publishSnapshot(current);
    if(mode==='revoked')ui.publishSnapshot({...current,devices:[{...original,state:'revoked'}]});
    if(mode==='relabel')ui.publishSnapshot({...current,devices:[{...original,label:'Replacement'}]});
    if(mode==='back'){ui.back();await ui.tick();await ui.open('View device: Test tablet');}
    if(mode==='background')ui.background();
    if(mode==='closing')ui.closeOwner();
    if(mode==='during-admission'){
      ui.enableDeactivation();
      const stop=ui.controller.subscribe(()=>{if(ui.controller.getSnapshot().busy){stop();ui.controller.deactivate();}});
    }
    old();await ui.tick();
    assert.deepEqual(ui.commands,[inspection]);
    assert.equal(ui.controller.getSnapshot().busy,false);
    if(mode==='revoked')assert.match(rendered(ui),/This device is revoked/);
    if(mode==='back'||mode==='epoch'||mode==='refresh')assert.equal(button(ui,launchTitle),0);
  });
}
test('device inspection: late reply after back cannot follow a reopened detail',async()=>{
  const ui=await inspectPage();
  ui.back();await ui.tick();
  await ui.open('View device: Test tablet');
  ui.finish(checked);await ui.tick();
  assert.equal(button(ui,launchTitle),0);
  assert.deepEqual(ui.commands,[inspection]);
});
test('device inspection: no owner, unknown or malformed data never enables removal',async()=>{
  for(const result of [{kind:'error',code:'UNAVAILABLE'},{kind:'error',code:'OUTCOME_UNKNOWN'},
    {...checked,id:'other'},{...checked,reference:'ordinary'},{...checked,extra:true},queued]){
    const ui=await inspectPage();
    ui.finish(result);await ui.tick();
    assert.equal(button(ui,launchTitle),0);
    assert.deepEqual(ui.commands,[inspection]);
    assert.equal(ui.controller.getSnapshot().pending.length,0);
  }
});
test('device inspection: a checked launch cannot attach the result of a different request',async()=>{
  const {ui,launch}=await checkedPage();
  assert.equal(ui.controller.beginExecute({...launch,reviewReference:reference.slice(0,-1)+'2'}),null);
  assert.equal(ui.controller.beginExecute({...launch,inspectionId:'987'}),null);
  await ui.open(launchTitle);
  ui.finish({...queued,originalOperationRef:reference.slice(0,-1)+'2'});await ui.tick();
  const pending=ui.controller.getSnapshot().pending[0];
  assert.equal(pending?.disposition,'unknown');
  assert.equal(pending?.originalOperationRef,null);
  assert.deepEqual(ui.commands,[inspection,launch]);
});
test('device inspection: unscoped historical DTO never leaves normal product ports',async()=>{
  const {NormalProductCalls}=await import('./nativeProductPorts');
  let calls=0;
  const port=new NormalProductCalls(async()=>({
    readNativeProductState:async()=>null,subscribeNativeProductInvalidation:async()=>null,
    unsubscribeNativeProductInvalidation:async()=>null, readNativeProductSnapshot:async()=>null,
    executeNativeProductCommand:async()=>{calls++;throw new Error('unexpected dispatch');},
  }));
  const context={action:'reviewDevice',callId:2,epoch:1,accountViewRef:'test-a',viewRevision:'view'} as const;
  const reply=await port.execute({type:'reviewDevice',viewRevision:'view',deviceId:'tablet'},context);
  assert.deepEqual(reply.result,{kind:'error',code:'UNAVAILABLE'});
  assert.equal(calls,0);
});

const savedTitle = 'Check saved device request';
const savedRead = {type:'readRetainedDeviceReview',viewRevision:'public-view'};
const savedStatus = {kind:'retainedDeviceStatus',originalOperationRef:reference,id:original.id,resolution:'confirmed'};
test('device status: an unrelated receipt cannot release a lost launch',async()=>{
  const {ui,launch}=await checkedPage();
  await ui.open(launchTitle);
  ui.finish({kind:'error',code:'OUTCOME_UNKNOWN'});await ui.tick();
  const pending=ui.controller.getSnapshot().pending[0];
  assert.equal(pending?.disposition,'unknown');
  assert.equal(pending?.originalOperationRef,null);
  ui.back();await ui.tick();
  ui.publishSnapshot({...ui.snapshot(),devices:[],actions:[]});await ui.tick();
  await ui.open(savedTitle);
  ui.finish({...savedStatus,originalOperationRef:reference.slice(0,-1)+'2'});await ui.tick();
  assert.doesNotMatch(rendered(ui),/recorded in the device directory/);
  assert.equal(ui.controller.getSnapshot().pending[0],pending);
  await ui.open(savedTitle);
  ui.finish(savedStatus);await ui.tick();
  assert.match(rendered(ui),/recorded in the device directory/);
  assert.equal(ui.controller.getSnapshot().pending[0],pending);
  assert.equal(ui.controller.getSnapshot().pending[0]?.resolution,'unresolved');
  assert.deepEqual(ui.commands,[inspection,launch,savedRead,savedRead]);
});
async function emptyList() {
  const ui=screen(390,view=>({...view,devices:[],actions:[]}));
  ui.enableDeactivation();
  await ui.open('Profile'); await ui.open('Personal devices');
  assert.deepEqual(ui.commands,[]);
  assert.equal(button(ui,launchTitle),0);
  return ui;
}
for(const [resolution,summary] of [
  ['confirmed',/recorded in the device directory/i],
  ['aborted',/stopped before submission/i],
  ['unresolved',/still unconfirmed/i],
] as const) {
  test('device status: empty list reads exact original only '+resolution,async()=>{
    const ui=await emptyList();
    const press=ui.control(savedTitle).props.onPress;
    press(); press(); await ui.tick();
    assert.deepEqual(ui.commands,[savedRead]);
    ui.finish({...savedStatus,resolution});await ui.tick();
    assert.match(rendered(ui),summary);
    assert.match(rendered(ui),/public-device-a/);
    assert.doesNotMatch(rendered(ui),/f06\./);
    assert.equal(button(ui,launchTitle)+button(ui,inspectTitle),0);
    assert.equal(ui.controller.getSnapshot().pending.length,0);
    assert.equal(ui.controller.getSnapshot().needsRead,false);
    ui.publishSnapshot(ui.snapshot('public-B'));await ui.tick();
    assert.doesNotMatch(rendered(ui),summary);
    assert.doesNotMatch(rendered(ui),/public-device-a/);
    press();await ui.tick();
    assert.deepEqual(ui.commands,[savedRead]);
  });
}
for(const mode of ['back','background','owner','unavailable','unknown','wrong-kind','bad-ref','extra']) {
  test('device status: stays read-only after '+mode,async()=>{
    const ui=await emptyList();
    await ui.open(savedTitle);
    if(mode==='back')ui.back();
    if(mode==='owner')ui.closeOwner();
    if(mode==='background')ui.background();
    ui.finish(mode==='unavailable'?{kind:'error',code:'UNAVAILABLE'}:
      mode==='unknown'?{kind:'error',code:'OUTCOME_UNKNOWN'}:
      mode==='wrong-kind'?checked:mode==='bad-ref'?{...savedStatus,originalOperationRef:'other'}:
      mode==='extra'?{...savedStatus,grant:true}:savedStatus);
    await ui.tick();await ui.tick();
    assert.deepEqual(ui.commands,[savedRead]);
    assert.doesNotMatch(rendered(ui),/f06\.|public-device-a|recorded in the device directory/);
    if(mode==='unavailable'||mode==='unknown')assert.match(rendered(ui),/could not be verified/);
    assert.equal(ui.controller.getSnapshot().pending.length,0);
    assert.equal(button(ui,launchTitle),0);
  });
}

for (const exit of ['account','background','owner','back'] as const) {
  test('scoped directory panel: Profile to Personal devices without management actions, then '+exit, async()=>{
    const ui=await emptyList();
    const panels=ui.all(node=>node.type==='OwnDirectoryPanel');
    assert.equal(panels.length,1);
    const panel=panels[0].props;
    assert.equal(panel.account,'public-account');
    assert.equal(panel.scope,'public-account:'+ui.controller.getSnapshot().epoch);
    assert.equal(panel.isCurrent(),true);
    assert.equal(button(ui,noAccess),0);
    if(exit==='account')ui.publishSnapshot(ui.snapshot('public-other'));
    if(exit==='background')ui.background();
    if(exit==='owner')ui.closeOwner();
    if(exit==='back')assert.equal(ui.back(),true);
    await ui.tick();
    assert.equal(panel.isCurrent(),false);
    assert.deepEqual(ui.commands,[]);
  });
}

const receiptTitle='Check this removal request';
const lostRead={type:'readRetainedDeviceReview',viewRevision:savedRead.viewRevision,
  deviceId:original.id,reviewReference:reference} as const;
const recorded={id:original.id,directoryEpoch:'7',progress:'DIRECTORY_RECORDED',recordedDirectoryEpoch:'8'} as const;
async function lostLaunch(){
  const {ui,launch}=await checkedPage();
  await ui.open(launchTitle);
  ui.finish({kind:'error',code:'OUTCOME_UNKNOWN'});await ui.tick();
  const pending=ui.controller.getSnapshot().pending[0];
  assert.equal(pending?.originalOperationRef,null);
  assert.equal(pending?.disposition,'unknown');
  return {ui,launch,pending};
}
test('removal receipt: lost reply while the device is still visible reads only the original',async()=>{
  const {ui,launch,pending}=await lostLaunch();
  const read=ui.control(receiptTitle).props.onPress;
  read();read();await ui.tick();
  assert.deepEqual(ui.commands,[inspection,launch,lostRead]);
  ui.finish({...savedStatus,deviceReceipt:recorded});await ui.tick();
  assert.match(rendered(ui),/Original directory epoch 7/);
  assert.match(rendered(ui),/Recorded directory epoch 8/);
  assert.match(rendered(ui),/recorded in the device directory/);
  assert.doesNotMatch(rendered(ui),/f06\./);
  assert.equal(ui.controller.getSnapshot().pending[0],pending);
  assert.equal(pending?.resolution,'unresolved');
  assert.equal(button(ui,launchTitle)+button(ui,inspectTitle),0);
});

test('removal receipt: the read is narrowed by the launch and never selected by the list',async()=>{
  const {ui,launch,pending}=await lostLaunch();
  for(const bad of [
    {type:'readRetainedDeviceReview',viewRevision:'public-view'},
    {...lostRead,deviceId:'other'},
    {...lostRead,reviewReference:reference.slice(0,-1)+'2'},
    {...lostRead,reviewReference:undefined},
    {...lostRead,deviceId:undefined},
  ] as const) assert.equal(ui.controller.beginExecute(bad),null);
  await ui.tick();
  assert.deepEqual(ui.commands,[inspection,launch]);
  assert.equal(ui.controller.getSnapshot().pending[0],pending);
  assert.equal(ui.controller.getSnapshot().busy,false);
});

for(const mode of ['account','return','revision','revoked','relabel','back','background','closing','during-admission']){
  test('removal receipt: old status callback after '+mode, async()=>{
    const {ui,launch,pending}=await lostLaunch();
    const old=ui.control(receiptTitle).props.onPress;
    const current={...ui.snapshot(),devices:[original]};
    if(mode==='account'||mode==='return')ui.publishSnapshot(ui.snapshot('public-B'));
    if(mode==='return')ui.publishSnapshot(current);
    if(mode==='revision')ui.publishSnapshot({...current,viewRevision:'new-view'});
    if(mode==='revoked')ui.publishSnapshot({...current,devices:[{...original,state:'revoked'}]});
    if(mode==='relabel')ui.publishSnapshot({...current,devices:[{...original,label:'Replacement'}]});
    if(mode==='back')ui.back();
    if(mode==='background')ui.background();
    if(mode==='closing')ui.closeOwner();
    if(mode==='during-admission'){
      ui.enableDeactivation();
      const stop=ui.controller.subscribe(()=>{if(ui.controller.getSnapshot().busy){stop();ui.controller.deactivate();}});
    }
    old();await ui.tick();
    assert.deepEqual(ui.commands,[inspection,launch]);
    assert.equal(ui.controller.getSnapshot().pending[0],pending);
    assert.equal(ui.controller.getSnapshot().busy,false);
    if(['account','return','revision','revoked','relabel'].includes(mode))assert.equal(ui.controller.lostDeviceRead(),null);
  });
}
for(const mode of ['back','background','close','mismatch','unavailable','missing-receipt']){
  test('removal receipt: stale or invalid original response after '+mode,async()=>{
    const {ui,launch,pending}=await lostLaunch();
    await ui.open(receiptTitle);
    if(mode==='back'){ui.back();await ui.tick();await ui.open('View device: Test tablet');}
    if(mode==='background')ui.background();
    if(mode==='close')ui.closeOwner();
    ui.finish(mode==='missing-receipt'?savedStatus:mode==='unavailable'?{kind:'error',code:'UNAVAILABLE'}:
      {...savedStatus,deviceReceipt:mode==='mismatch'?{...recorded,id:'other'}:recorded});
    await ui.tick();await ui.tick();
    assert.deepEqual(ui.commands,[inspection,launch,lostRead]);
    assert.doesNotMatch(rendered(ui),/f06\.|Recorded directory epoch|recorded in the device directory/);
    assert.equal(ui.controller.getSnapshot().pending[0],pending);
    if(mode==='unavailable')assert.match(rendered(ui),/could not be verified/);
  });
}

for(const [progress,summary] of [
  ['AWAITING_CONFIRMATION',/Waiting for confirmation in Android/],
  ['STOP_UNCONFIRMED',/A stop was requested/],
  ['SUBMISSION_UNCONFIRMED',/Submission has not been verified/],
  ['UNKNOWN',/still unconfirmed/],
  ['STOPPED_BEFORE_SUBMISSION',/stopped before submission/],
] as const){
  test('removal receipt: reads '+progress+' without granting a new request',async()=>{
    const {ui,launch,pending}=await lostLaunch();
    await ui.open(receiptTitle);
    ui.finish({...savedStatus,resolution:progress==='STOPPED_BEFORE_SUBMISSION'?'aborted':'unresolved',
      deviceReceipt:{id:original.id,directoryEpoch:'7',progress}});
    await ui.tick();
    assert.match(rendered(ui),summary);
    assert.doesNotMatch(rendered(ui),/f06\.|Recorded directory epoch|recorded in the device directory/);
    assert.equal(ui.controller.getSnapshot().pending[0],pending);
    assert.equal(button(ui,launchTitle)+button(ui,inspectTitle),0);
    assert.deepEqual(ui.commands,[inspection,launch,lostRead]);
  });
}
for(const mismatch of [false,true]){
  test('removal receipt: normal review checks target before settlement, mismatch='+mismatch,async()=>{
    const {ui,launch}=await checkedPage();
    await ui.open(launchTitle);
    ui.finish(queued);await ui.tick();
    await ui.open(check);await ui.open(check);
    ui.finish({kind:'originalReview',originalOperationRef:reference,resolution:'confirmed',nextStep:'none',
      deviceReceipt:mismatch?{...recorded,id:'other'}:recorded});
    await ui.tick();await ui.tick();
    const state=ui.controller.getSnapshot();
    assert.equal(state.pending[0]?.resolution,mismatch?'unresolved':'confirmed');
    if(mismatch){
      assert.equal(state.error,'REVIEW_REQUIRED');
      assert.doesNotMatch(rendered(ui),/Recorded directory epoch|recorded in the device directory/);
    }else{
      assert.match(rendered(ui),/Original directory epoch 7/);
      assert.match(rendered(ui),/Recorded directory epoch 8/);
      assert.match(rendered(ui),/recorded in the device directory/);
    }
    assert.doesNotMatch(rendered(ui),/f06\./);
    assert.deepEqual(ui.commands,[inspection,launch,originalReview]);
  });
}
test('removal receipt: closed schema, exact target, bounded decimal epochs and consistent terminal evidence',()=>{
  const context={callId:9,epoch:1,accountViewRef:'A',viewRevision:'public-view',action:'readRetainedDeviceReview'} as const;
  const command={...lostRead,type:context.action};
  const read=(result:unknown)=>decodeExecuteReply({context,result},context,command);
  const valid={...savedStatus,deviceReceipt:recorded};
  const large={...recorded,directoryEpoch:'18446744073709551614',recordedDirectoryEpoch:'18446744073709551615'};
  assert.deepEqual(read({...valid,deviceReceipt:large}),{...valid,deviceReceipt:large});
  for(const bad of [savedStatus,{...valid,originalOperationRef:reference.slice(0,-1)+'2'},
    {...valid,id:'other'},{...valid,resolution:'aborted'},{...valid,resolution:'unresolved'},
    ...[{...recorded,id:'other'},{...recorded,directoryEpoch:7},{...recorded,directoryEpoch:'07'},
      {...recorded,directoryEpoch:'0'},{...recorded,recordedDirectoryEpoch:'7'},
      {...large,recordedDirectoryEpoch:'18446744073709551616'},
      {...recorded,progress:'UNKNOWN'},{...recorded,grant:true}].map(deviceReceipt=>({...valid,deviceReceipt})),
  ])assert.throws(()=>read(bad));
  const normal={...context,action:'reviewRecovery'} as const;
  const ordinary={type:normal.action,originalOperationRef:'other-operation'};
  assert.throws(()=>decodeExecuteReply({context:normal,result:{kind:'originalReview',originalOperationRef:ordinary.originalOperationRef,
    resolution:'confirmed',nextStep:'none',deviceReceipt:recorded}},normal,ordinary));
});

for(const mode of ['back','late','owner'] as const) {
  test('review lifetime: leaving the detail discards the original selection '+mode, async()=>{
    const ui=await inspectPage();
    if(mode!=='late'){
      ui.finish(checked);await ui.tick();
      assert.equal(ui.controller.canExecute('reviewDevice'),true);
    }
    if(mode==='owner')ui.closeOwner();
    else{
      assert.equal(ui.back(),true);await ui.tick();
      await ui.open('View device: Test tablet');
    }
    if(mode==='late'){ui.finish(checked);await ui.tick();}
    assert.equal(ui.controller.getSnapshot().deviceCheck,undefined);
    assert.equal(ui.controller.canExecute('reviewDevice'),false);
    assert.equal(button(ui,launchTitle),0);
    assert.deepEqual(ui.commands,[inspection]);
    assert.equal(ui.controller.getSnapshot().pending.length,0);
  });
}

for(const mode of ['none','denied','account','epoch','target','view','check','reference','interrupted','reused','exact'] as const){
  test('review lifetime: normal bridge binds the last completed inspection '+mode,async()=>{
    const {NormalProductCalls}=await import('./nativeProductPorts');
    const calls:unknown[]=[];
    const unavailable={kind:'error',code:'UNAVAILABLE'};
    const ports=new NormalProductCalls(async()=>({
      readNativeProductState:async()=>null,subscribeNativeProductInvalidation:async()=>null,
      unsubscribeNativeProductInvalidation:async()=>null,readNativeProductSnapshot:async()=>null,
      executeNativeProductCommand:async(input,context)=>{
        const request=JSON.parse(input);
        calls.push(request);
        // No device authority or accepted submission in this test.
        return {context:JSON.parse(context),result:request.type==='inspectDeviceReview'&&mode!=='denied'?checked:unavailable};
      },
    }));
    const base={accountViewRef:'A',epoch:1,viewRevision:inspection.viewRevision};
    if(mode!=='none')await ports.execute(inspection,{...base,callId:2,action:inspection.type});
    if(mode==='interrupted')await ports.execute(originalReview,{...base,callId:3,action:originalReview.type});
    const context={...base,callId:4,action:'reviewDevice' as const,accountViewRef:mode==='account'?'B':'A',
      epoch:mode==='epoch'?2:1,viewRevision:mode==='view'?'other-view':base.viewRevision};
    const launch={type:context.action,viewRevision:context.viewRevision,deviceId:mode==='target'?'other':original.id,
      inspectionId:mode==='check'?'1':'2',reviewReference:mode==='reference'?reference.slice(0,-1)+'2':reference};
    const sent=ports.execute(launch,context);
    assert.equal(sent,ports.execute(launch,context));
    assert.deepEqual((await sent).result,unavailable);
    if(mode==='reused')await ports.execute(launch,{...context,callId:5});
    const expected:unknown[]=mode==='none'?[]:[inspection];
    if(mode==='interrupted')expected.push(originalReview);
    if(mode==='exact'||mode==='reused')expected.push(launch);
    assert.deepEqual(calls,expected);
  });
}

test('directory only: no empty saved slot or review command, but original operation links survive', async()=>{
  const ui=screen(390,view=>({...view,devices:[],deviceDirectoryOnly:true,actions:[]}));
  await ui.open('Profile');await ui.open('Personal devices');
  const panel=ui.all(node=>node.type==='OwnDirectoryPanel')[0];
  assert.ok(panel);
  assert.equal(panel.props.viewRevision,'public-view');
  assert.equal(panel.props.account,'public-account');
  assert.equal(button(ui,savedTitle)+button(ui,inspectTitle)+button(ui,launchTitle),0);
  assert.equal(ui.controller.canExecute('readRetainedDeviceReview'),false);
  assert.match(rendered(ui),/cannot remove access here/i);
  ui.publishSnapshot({...ui.snapshot(),viewRevision:'later',actions:['reviewRecovery'],
    recoveries:[{originalOperationRef:reference,state:'unknown',label:'Original device request'}]});
  await ui.tick();
  assert.equal(panel.props.isCurrent(),false);
  await ui.open('View original device request');
  assert.deepEqual(ui.commands,[]);
  assert.equal(ui.control(check).props.disabled,true);
  ui.control(check).props.onPress();await ui.tick();
  assert.deepEqual(ui.commands,[]);
  assert.equal(ui.controller.beginExecute(originalReview),null);
  assert.match(rendered(ui),/device request is still unconfirmed/i);
  // With the normal recovery contract restored the original reference is
  // still required and only the user can request another observation.
  const {deviceDirectoryOnly:absent,...view}=ui.snapshot();
  assert.equal(absent,true);
  ui.publishSnapshot({...view,viewRevision:'available',actions:['reviewRecovery'],
    recoveries:[{originalOperationRef:reference,state:'unknown',label:'Original device request'}]});
  await ui.tick();
  assert.deepEqual(ui.commands,[]);
  await ui.open(check);
  assert.deepEqual(ui.commands,[originalReview]);
  ui.finish({kind:'error',code:'REVIEW_REQUIRED'});await ui.tick();
  assert.doesNotMatch(rendered(ui),/recorded in the device directory|f06\./);
  assert.deepEqual(ui.commands,[originalReview]);
});

test('directory only: a command hint cannot restore an absent device handler',async()=>{
  const ui=screen(390,view=>({...view,deviceDirectoryOnly:true,devices:[original],actions:['reviewDevice']}));
  await ui.open('Profile');await ui.open('Personal devices');
  await ui.open('View device: '+original.label);
  assert.equal(button(ui,inspectTitle)+button(ui,launchTitle),0);
  assert.equal(ui.controller.canExecute('inspectDeviceReview'),false);
  assert.equal(ui.controller.beginExecute(inspection),null);
  assert.deepEqual(ui.commands,[]);
});

test('directory only: expired callback cannot survive batched account or revision round trips',async()=>{
  const ui=await emptyList();
  for(const other of [ui.snapshot('public-B'),{...ui.snapshot(),viewRevision:'other'},
    {...ui.snapshot(),deviceDirectoryOnly:true}]){
    const panel=ui.all(node=>node.type==='OwnDirectoryPanel')[0].props;
    assert.ok(panel.isCurrent());
    ui.publishSnapshot(other);ui.publishSnapshot(ui.snapshot());
    assert.equal(panel.isCurrent(),false);
    await ui.tick();
    assert.equal(ui.all(node=>node.type==='OwnDirectoryPanel')[0].props.isCurrent(),true);
  }
  assert.deepEqual(ui.commands,[]);
});

test('directory only: closed removal record after restart reports no implied outcome or query',async()=>{
  const ui=screen(390,view=>({...view,deviceDirectoryOnly:true,devices:[],
    recoveries:[{originalOperationRef:reference,state:'resolved',label:'Device record'}]}));
  await ui.open('Profile');await ui.open('Personal devices');
  await ui.open('View original device request');
  assert.match(rendered(ui),/record is closed/i);
  assert.doesNotMatch(rendered(ui),/recorded in the device directory|delivery or read|f06\./i);
  assert.equal(button(ui,check)+button(ui,inspectTitle)+button(ui,launchTitle),0);
  assert.equal(ui.controller.beginExecute(originalReview),null);
  assert.deepEqual(ui.commands,[]);
});

test('directory only: invalid negative marker cannot make an actionable snapshot',async()=>{
  const ui=await emptyList();
  for(const bad of [false,1,null,{},'true']) {
    ui.publishSnapshot({...ui.snapshot(),deviceDirectoryOnly:bad,actions:['reviewDevice']});
    assert.notEqual(ui.controller.getSnapshot().snapshot?.kind,'AUTHORIZED');
    assert.equal(ui.controller.canExecute('reviewDevice'),false);
    assert.equal(ui.controller.canExecute('readRetainedDeviceReview'),false);
  }
  assert.deepEqual(ui.commands,[]);
});
