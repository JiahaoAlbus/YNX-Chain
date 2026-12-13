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
