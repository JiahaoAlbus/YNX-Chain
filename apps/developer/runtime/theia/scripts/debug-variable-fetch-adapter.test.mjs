import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import adapter from '../../ynx-workbench/lib/debug-variable-fetch-adapter.js';
const require = createRequire(new URL('../package.json', import.meta.url));
require('reflect-metadata');
const tree = { ...require('@theia/core/lib/browser/tree/tree'), ...require('@theia/core/lib/browser/tree/tree-selection'), ...require('@theia/core/lib/browser/tree/tree-expansion') };
const { TopDownTreeIterator } = require('@theia/core/lib/browser/tree/tree-iterator');
function loadSourceTree() {
  const path = require.resolve('@theia/core/lib/browser/source-tree/source-tree'), localRequire = createRequire(path), exports = {};
  vm.runInNewContext(readFileSync(path, 'utf8'), { exports, require: id => id === '../tree' ? tree : localRequire(id) });
  return exports.SourceTree;
}
function loadExpressions(overrides = {}) {
  const path = require.resolve('@theia/debug/lib/browser/console/debug-console-items'), localRequire = createRequire(path), exports = {};
  // Only browser rendering imports are stubbed; execute the installed upstream
  // DAP resolution and actual ExpressionContainer/DebugVariable/Scope classes.
  vm.runInNewContext(readFileSync(path, 'utf8'), { exports, require: id => {
    if (Object.hasOwn(overrides,id)) return overrides[id];
    if (id === '@theia/core') return { nls: { localizeByDefault: value => value, localize: (_key,value,...args) => value.replace(/\{(\d+)\}/g,(_,index)=>args[index]) } };
    if (['@theia/core/lib/browser', '@theia/console/lib/browser/console-session', '../debug-session', '@theia/monaco-editor-core'].includes(id)) return {};
    return localRequire(id);
  } });
  return exports;
}
// Recorded LLDB scope metadata and Locals response: both named and indexed
// filters return [{name:'value',value:'41',variablesReference:0}].
const metadata = [
  { name: 'Locals', namedVariables: 1, variablesReference: 1, presentationHint: 'locals' },
  { name: 'Globals', namedVariables: 58, variablesReference: 2 },
  { name: 'Registers', namedVariables: 5, variablesReference: 3, presentationHint: 'registers' },
];
async function refreshScenario(fixed) {
  const { ExpressionContainer, DebugScope } = loadExpressions();
  if (fixed) adapter.fixNamedVariableFetch(ExpressionContainer.prototype);
  let value = '41'; const requests = [];
  const session = { async sendRequest(command, args) {
    requests.push({ command, ...args });
    return { body: { variables: [{ name: 'value', value, variablesReference: 0 }] } };
  } };
  const SourceTree = loadSourceTree(), source = new SourceTree();
  source.logger = { error: assert.fail };
  const root = { id: 'root', name: 'root', visible: false, children: [] };
  source._root = root; source.addNode(root);
  for (let iteration = 0; iteration < 2; iteration++) {
    value = String(41 + iteration);
    const scopes = metadata.map((raw, index) => new DebugScope(raw, () => session, index));
    await source.setChildren(root, scopes.map((scope, index) => source.toNode(scope, index, root)));
    for (const scope of root.children) await source.setChildren(scope, await source.resolveChildren(scope));
  }
  const iter = new TopDownTreeIterator(root, { pruneSiblings: true });
  const nodes = [], seen = new Set(); let cycle = false;
  for (let limit = 0; limit < 20; limit++) {
    const item = iter.next(); if (item.done) break;
    if (seen.has(item.value)) { cycle = true; break; }
    seen.add(item.value); nodes.push(item.value);
  }
  return { cycle, root, nodes, requests };
}

test('actual upstream duplicate filter fetch causes second-refresh object cycle; fix keeps all three scopes', async () => {
  const before = await refreshScenario(false);
  assert.equal(before.cycle, true);
  assert.equal(before.root.children[0].children.length, 2);
  const after = await refreshScenario(true);
  assert.equal(after.cycle, false);
  assert.equal(after.nodes.length, 7);
  assert.deepEqual(after.root.children.map(node => node.element.name), ['Locals', 'Globals', 'Registers']);
  assert.equal(after.root.children[0].children[0].element.value, '42');
  assert.equal(after.requests.length, 6);
  assert.ok(after.requests.every(request => request.filter === undefined));
});

test('named-only explicit zero uses one request and indexed JS/Python pagination stays upstream', async () => {
  const { ExpressionContainer } = loadExpressions();
  adapter.fixNamedVariableFetch(ExpressionContainer.prototype);
  for (const indexedVariables of [undefined, 0, 3, 1001]) {
    const calls = [];
    const session = { async sendRequest(command, args) { calls.push(args); return { body: { variables: [] } }; } };
    const container = new ExpressionContainer({ id: 'test', session: () => session, variablesReference: 1, namedVariables: 2, indexedVariables });
    const result = await container.doResolve();
    if (!indexedVariables) { assert.equal(calls.length, 1); assert.equal(calls[0].filter, undefined); }
    else if (indexedVariables === 3) { assert.deepEqual(calls.map(call => call.filter), ['named', 'indexed']); assert.equal(calls[1].count, 3); }
    else { assert.equal(calls.length, 1); assert.equal(calls[0].filter, 'named'); assert.equal(result.length, 11); }
  }
  const calls = [], session = { async sendRequest(command, args) { calls.push(args); return { body: { variables: [] } }; } };
  await new ExpressionContainer({ id: 'unknown', session: () => session, variablesReference: 1 }).doResolve();
  assert.equal(calls.length, 1); assert.equal(calls[0].filter, undefined);
});

test('a protocol-compliant adapter with omitted counts exposes both named and indexed variables', async () => {
  const { ExpressionContainer } = loadExpressions();adapter.fixNamedVariableFetch(ExpressionContainer.prototype);
  const requests=[], named={name:'answer',value:'42',variablesReference:0}, indexed={name:'[0]',value:'7',variablesReference:0};
  for(const indexedVariables of [undefined,0]) {
    const session={async sendRequest(command,args){requests.push(args);const indexedRows=indexedVariables===0?[]:[indexed];return {body:{variables:args.filter==='indexed'?indexedRows:args.filter==='named'?[named]:[named,...indexedRows]}};}};
    const container=new ExpressionContainer({id:'scope',session:()=>session,variablesReference:1,indexedVariables});
    const result=await container.doResolve();assert.deepEqual(Array.from(result,value=>value.name),indexedVariables===0?['answer']:['answer','[0]']);
  }
  assert.equal(requests.length,2);assert.ok(requests.every(value=>value.filter===undefined));
});
test('unknown named count still includes named children while preserving indexed pagination', async () => {
  const {ExpressionContainer}=loadExpressions();adapter.fixNamedVariableFetch(ExpressionContainer.prototype);const requests=[];
  const named={name:'answer',value:'42',variablesReference:0};
  const session={async sendRequest(_command,args){requests.push(args);return{body:{variables:args.filter==='named'?[named]:[]}};}};
  const container=new ExpressionContainer({id:'scope',session:()=>session,variablesReference:1,indexedVariables:1001});
  const result=await container.doResolve();assert.equal(result[0].name,'answer');assert.equal(result.length,12);assert.equal(requests.length,1);assert.equal(requests[0].filter,'named');
});
test('a debug adapter ignoring both filters does not create duplicate variable IDs', async () => {
  const {ExpressionContainer}=loadExpressions();adapter.fixNamedVariableFetch(ExpressionContainer.prototype);const requests=[];
  const session={async sendRequest(_command,args){requests.push(args);return{body:{variables:[{name:'value',value:'42',variablesReference:0}]}};}};
  const result=await new ExpressionContainer({id:'scope',session:()=>session,variablesReference:1,namedVariables:1,indexedVariables:1}).doResolve();
  assert.equal(requests.length,2);assert.equal(result.length,1);assert.equal(result[0].name,'value');
});
test('a successful setVariable response can replace the old display with an empty string', async () => {
 const {ExpressionContainer,DebugVariable}=loadExpressions();adapter.fixVariableValue(DebugVariable.prototype);adapter.fixVariableValue(DebugVariable.prototype);
 let changes=0;const requests=[],session={capabilities:{supportsSetVariable:true},async sendRequest(command,args){requests.push({command,args});return {body:{value:'',variablesReference:0}};},fireDidChange(){changes++;}};
 const parent=new ExpressionContainer({id:'scope',session:()=>session,variablesReference:3});
 const variable=new DebugVariable(()=>session,{name:'text',value:'old',variablesReference:0},parent);
 assert.equal(variable.value,'old');await variable.setValue('""');assert.equal(variable.value,'');assert.equal(changes,1);
 assert.equal(requests.length,1);assert.equal(requests[0].command,'setVariable');assert.equal(requests[0].args.variablesReference,3);
});
test('the production adapter install wires empty values and variable resolution together', async () => {
 const classes=loadExpressions(),module={exports:{}};
 const source=readFileSync(new URL('../../ynx-workbench/lib/debug-variable-fetch-adapter.js',import.meta.url),'utf8');
 vm.runInNewContext(source,{module,require:id=>id==='@theia/debug/lib/browser/console/debug-console-items'?classes:id==='@theia/core/lib/browser'?{SingleTextInputDialog:class{}}:id==='@theia/core'?{nls:{localize:(_key,value)=>value,localizeByDefault:value=>value}}:{formatMessage:value=>value}});
 module.exports.install();module.exports.install();
 const session={async sendRequest(command){return command==='variables'?{body:{variables:[{name:'text',value:'old',variablesReference:0}]}}:{body:{value:'',variablesReference:0}};},fireDidChange(){}};
 const parent=new classes.ExpressionContainer({id:'scope',session:()=>session,variablesReference:1,namedVariables:1});
 const variables=await parent.doResolve();assert.equal(variables.length,1);assert.equal(variables[0].value,'old');
 await variables[0].setValue('""');assert.equal(variables[0].value,'');
});
test('edits to the same debug variable are dispatched in user order', async () => {
 const classes=loadExpressions(),{ExpressionContainer,DebugVariable}=classes,module={exports:{}};
 const source=readFileSync(new URL('../../ynx-workbench/lib/debug-variable-fetch-adapter.js',import.meta.url),'utf8');vm.runInNewContext(source,{module,require:id=>id==='@theia/debug/lib/browser/console/debug-console-items'?classes:id==='@theia/core/lib/browser'?{SingleTextInputDialog:class{}}:id==='@theia/core'?{nls:{localize:(_key,value)=>value,localizeByDefault:value=>value}}:{formatMessage:value=>value}});module.exports.install();module.exports.install();
 let release;const requests=[],session={capabilities:{supportsSetVariable:true},async sendRequest(command,args){requests.push(args.value);if(args.value==='first')await new Promise(resolve=>{release=resolve;});return{body:{value:args.value,variablesReference:0}};},fireDidChange(){}};
 const parent=new ExpressionContainer({id:'scope',session:()=>session,variablesReference:3}),variable=new DebugVariable(()=>session,{name:'text',value:'old',variablesReference:0},parent);
 const first=variable.setValue('first'),second=variable.setValue('second');
 try {await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(requests,['first']);release();await Promise.all([first,second]);assert.deepEqual(requests,['first','second']);assert.equal(variable.value,'second');} finally {release?.();await Promise.allSettled([first,second]);}
});
test('a failed original debug edit blocks queued and later edits', async () => {
 const {ExpressionContainer,DebugVariable}=loadExpressions();adapter.fixVariableSet(DebugVariable.prototype);const error=Error('original edit outcome unknown'),requests=[];let reject;
 const session={async sendRequest(_command,args){requests.push(args.value);return new Promise((_,fail)=>{reject=fail;});},fireDidChange(){assert.fail('failed edit cannot update display');}};
 const parent=new ExpressionContainer({id:'scope',session:()=>session,variablesReference:3}),variable=new DebugVariable(()=>session,{name:'text',value:'old',variablesReference:0},parent);
 const first=variable.setValue('first'),second=variable.setValue('second');const results=Promise.allSettled([first,second]);
 await new Promise(resolve=>setImmediate(resolve));reject(error);const settled=await results;assert.deepEqual(requests,['first']);assert.ok(settled.every(result=>result.status==='rejected'&&result.reason===error));await assert.rejects(variable.setValue('third'),value=>value===error);assert.equal(variable.value,'old');
});
for(const body of [{},{value:3},{value:'new',variablesReference:-1},{value:'new',namedVariables:-1},{value:'new',indexedVariables:1.5},{value:'new',type:3}])test(`an invalid setVariable acknowledgement preserves the displayed value: ${JSON.stringify(body)}`,async()=>{
 const {ExpressionContainer,DebugVariable}=loadExpressions();adapter.fixVariableSet(DebugVariable.prototype);let calls=0,changes=0;
 const session={async sendRequest(){calls++;return{body};},fireDidChange(){changes++;}},parent=new ExpressionContainer({id:'scope',session:()=>session,variablesReference:3}),variable=new DebugVariable(()=>session,{name:'text',value:'old',variablesReference:0},parent);
 await assert.rejects(variable.setValue('new'),/invalid.*acknowledgement/i);assert.equal(variable.value,'old');assert.equal(changes,0);
 await assert.rejects(variable.setValue('another'),/invalid.*acknowledgement/i);assert.equal(calls,1);assert.equal(variable.value,'old');
});
test('the variable dialog reports an invalid acknowledgement as unknown and does not resend',async()=>{
 let props,calls=0;class Dialog{constructor(value){props=value;}async open(){}}
 const {ExpressionContainer,DebugVariable}=loadExpressions(),nls={localize:(_key,value)=>value,localizeByDefault:value=>value};adapter.fixVariableSet(DebugVariable.prototype);adapter.fixVariableDialog(DebugVariable.prototype,{SingleTextInputDialog:Dialog,nls,formatMessage:value=>value});
 const session={capabilities:{supportsSetVariable:true},async sendRequest(){calls++;return{body:{}};},fireDidChange(){assert.fail('invalid acknowledgement cannot update the display');}},parent=new ExpressionContainer({id:'scope',session:()=>session,variablesReference:3}),variable=new DebugVariable(()=>session,{name:'text',value:'old',variablesReference:0},parent);
 await variable.open();assert.match(await props.validate('new','open'),/may have been applied/i);assert.match(await props.validate('another','open'),/may have been applied/i);assert.equal(calls,1);assert.equal(variable.value,'old');
});
test('a queued debug edit never switches to another session or parent reference', async () => {
 for(const change of ['session','reference','parent']) {
  const {ExpressionContainer,DebugVariable}=loadExpressions();adapter.fixVariableSet(DebugVariable.prototype);let release,current;const requests=[];
  const original={async sendRequest(_command,args){requests.push(args.value);await new Promise(resolve=>{release=resolve;});return{body:{value:args.value,variablesReference:0}};},fireDidChange(){}};
  current=original;const parent=new ExpressionContainer({id:'scope',session:()=>current,variablesReference:3}),variable=new DebugVariable(()=>current,{name:'text',value:'old',variablesReference:0},parent);
  const first=variable.setValue('first'),second=variable.setValue('second'),firstResult=first.then(()=>undefined,error=>error),secondResult=second.then(()=>undefined,error=>error);await new Promise(resolve=>setImmediate(resolve));
  if(change==='session')current={async sendRequest(){assert.fail('replacement session received an old edit');},fireDidChange(){}};else if(change==='reference')parent.variablesReference=4;else variable.parent=new ExpressionContainer({id:'new-scope',session:()=>current,variablesReference:3});
  release();const error=await firstResult;assert.match(error.message,/changed while its edit was in flight/);assert.equal(await secondResult,error);assert.deepEqual(requests,['first']);assert.equal(variable.value,'old');
 }
});
test('a refreshed variable cannot dispatch while the original snapshot edit is pending',async()=>{
 const {ExpressionContainer,DebugVariable}=loadExpressions();adapter.fixVariableSet(DebugVariable.prototype);let release;const requests=[];
 const session={async sendRequest(_command,args){requests.push(args.value);if(args.value==='first')await new Promise(resolve=>{release=resolve;});return{body:{value:args.value,variablesReference:0}};},fireDidChange(){}};
 const scope=()=>new ExpressionContainer({id:'scope',session:()=>session,variablesReference:3}),variable=()=>new DebugVariable(()=>session,{name:'text',value:'old',variablesReference:0},scope());
 const first=variable().setValue('first');try{await new Promise(resolve=>setImmediate(resolve));await assert.rejects(variable().setValue('second'),/earlier edit is pending/);assert.deepEqual(requests,['first']);release();await first;await variable().setValue('second');assert.deepEqual(requests,['first','second']);}finally{release?.();await Promise.allSettled([first]);}
});
test('a failed edit remains unknown across refreshed objects without blocking independent targets',async()=>{
 const {ExpressionContainer,DebugVariable}=loadExpressions();adapter.fixVariableSet(DebugVariable.prototype);const failure=Error('original result unknown'),requests=[];let reject;
 const session={async sendRequest(_command,args){requests.push([args.variablesReference,args.name,args.value]);if(args.name==='text')return new Promise((_,fail)=>{reject=fail;});return{body:{value:args.value,variablesReference:0}};},fireDidChange(){}};
 const variable=(name,reference=3,owner=session)=>new DebugVariable(()=>owner,{name,value:'old',variablesReference:0},new ExpressionContainer({id:'scope',session:()=>owner,variablesReference:reference}));
 const first=variable('text').setValue('first'),firstResult=first.catch(error=>error);await new Promise(resolve=>setImmediate(resolve));reject(failure);assert.equal(await firstResult,failure);
 await assert.rejects(variable('text').setValue('second'),error=>error===failure);await variable('other').setValue('independent');
 const replacement={async sendRequest(_command,args){requests.push([args.variablesReference,args.name,args.value]);return{body:{value:args.value,variablesReference:0}};},fireDidChange(){}};
 await variable('text',3,replacement).setValue('new session');assert.deepEqual(requests,[[3,'text','first'],[3,'other','independent'],[3,'text','new session']]);
});
test('a pending edit does not block the same variable name in another parent',async()=>{
 const {ExpressionContainer,DebugVariable}=loadExpressions();adapter.fixVariableSet(DebugVariable.prototype);let release;const requests=[];
 const session={async sendRequest(_command,args){requests.push(args.variablesReference);if(args.variablesReference===3)await new Promise(resolve=>{release=resolve;});return{body:{value:args.value,variablesReference:0}};},fireDidChange(){}};
 const variable=reference=>new DebugVariable(()=>session,{name:'text',value:'old',variablesReference:0},new ExpressionContainer({id:'scope',session:()=>session,variablesReference:reference}));
 const first=variable(3).setValue('first');try{await new Promise(resolve=>setImmediate(resolve));await variable(4).setValue('other');assert.deepEqual(requests,[3,4]);release();await first;}finally{release?.();await Promise.allSettled([first]);}
});
test('the variable dialog shows a pending original edit instead of accepting another',async()=>{
 const source=readFileSync(require.resolve('@theia/core/lib/browser/dialogs'),'utf8'),start=source.indexOf('    isValid(value, mode) {',source.indexOf('let SingleTextInputDialog =')),end=source.indexOf('\n    onAfterAttach',start);
 const isValid=vm.runInNewContext('({'+source.slice(start,end)+'})').isValid;let rendered;
 class Dialog {constructor(props){this.props=props;} async open(){assert.equal(await isValid.call(this,'second','preview'),true);rendered=await isValid.call(this,'second','open');}}
 const classes=loadExpressions({'@theia/core/lib/browser':{SingleTextInputDialog:Dialog}}),{ExpressionContainer,DebugVariable}=classes,module={exports:{}};
 const adapterSource=readFileSync(new URL('../../ynx-workbench/lib/debug-variable-fetch-adapter.js',import.meta.url),'utf8'),nls={localize:(_key,value,...args)=>value.replace(/\{(\d+)\}/g,(_,index)=>args[index]),localizeByDefault:value=>value};
 vm.runInNewContext(adapterSource,{module,require:id=>id==='@theia/debug/lib/browser/console/debug-console-items'?classes:id==='@theia/core/lib/browser'?{SingleTextInputDialog:Dialog}:id==='@theia/core'?{nls}:{formatMessage:value=>value}});module.exports.install();let release;const requests=[];
 const session={capabilities:{supportsSetVariable:true},async sendRequest(_command,args){requests.push(args.value);await new Promise(resolve=>{release=resolve;});return{body:{value:args.value,variablesReference:0}};},fireDidChange(){}};
 const variable=()=>new DebugVariable(()=>session,{name:'text',value:'old',variablesReference:0},new ExpressionContainer({id:'scope',session:()=>session,variablesReference:3}));
 const first=variable().setValue('first');try{await new Promise(resolve=>setImmediate(resolve));await variable().open();assert.equal(typeof rendered,'string');assert.match(rendered,/pending/i);assert.deepEqual(requests,['first']);}finally{release?.();await Promise.allSettled([first]);}
});
test('the edit dialog preserves an unknown adapter outcome and never retries it automatically',async()=>{
 let props,requests=0;class Dialog{constructor(value){props=value;}async open(){}}
 const {ExpressionContainer,DebugVariable}=loadExpressions(),nls={localize:(_key,value)=>value,localizeByDefault:value=>value};adapter.fixVariableSet(DebugVariable.prototype);adapter.fixVariableDialog(DebugVariable.prototype,{SingleTextInputDialog:Dialog,nls,formatMessage:(format,variables)=>format.replace('{reason}',variables.reason)});
 const session={capabilities:{supportsSetVariable:true},async sendRequest(){requests++;const error=Error('lost');error.body={error:{showUser:true,format:'Adapter: {reason}',variables:{reason:'response lost'}}};throw error;},fireDidChange(){assert.fail('unknown edit cannot update display');}};
 const parent=new ExpressionContainer({id:'scope',session:()=>session,variablesReference:3}),variable=new DebugVariable(()=>session,{name:'text',value:'old',variablesReference:0},parent);
 await variable.open();assert.equal(await props.validate('new','preview'),true);assert.equal(requests,0);const first=await props.validate('new','open');assert.match(first,/Adapter: response lost/);assert.match(first,/may have been applied/);assert.equal(requests,1);
 const second=await props.validate('different','open');assert.match(second,/may have been applied/);assert.equal(requests,1);assert.equal(variable.value,'old');
});
test('the edit dialog keeps normal successful edits and does not open for read-only variables',async()=>{
 let props,opens=0,requests=0;class Dialog{constructor(value){props=value;}async open(){opens++;}}
 const {ExpressionContainer,DebugVariable}=loadExpressions(),nls={localize:(_key,value)=>value,localizeByDefault:value=>value};adapter.fixVariableSet(DebugVariable.prototype);adapter.fixVariableDialog(DebugVariable.prototype,{SingleTextInputDialog:Dialog,nls,formatMessage:value=>value});
 const session={capabilities:{supportsSetVariable:true},async sendRequest(_command,args){requests++;return{body:{value:args.value,variablesReference:0}};},fireDidChange(){}};
 const parent=new ExpressionContainer({id:'scope',session:()=>session,variablesReference:3}),variable=new DebugVariable(()=>session,{name:'text',value:'old',variablesReference:0},parent);
 await variable.open();assert.equal(await props.validate('','preview'),false);assert.equal(await props.validate('new','preview'),true);assert.equal(requests,0);assert.equal(await props.validate('new','open'),true);assert.equal(variable.value,'new');assert.equal(requests,1);
 const readonly=new DebugVariable(()=>session,{name:'readonly',value:'old',variablesReference:0,presentationHint:{attributes:['readOnly']}},parent);await readonly.open();assert.equal(opens,1);
});
test('the variable dialog cannot report success when its original debug session has ended or changed',async()=>{
 let props;class Dialog{constructor(value){props=value;}async open(){}}
 const {ExpressionContainer,DebugVariable}=loadExpressions(),nls={localize:(_key,value)=>value,localizeByDefault:value=>value};adapter.fixVariableSet(DebugVariable.prototype);adapter.fixVariableDialog(DebugVariable.prototype,{SingleTextInputDialog:Dialog,nls,formatMessage:value=>value});
 for(const change of ['ended','replaced','frame']){
  let requests=0,current;const session={currentFrame:{id:1},capabilities:{supportsSetVariable:true},async sendRequest(_command,args){requests++;return{body:{value:args.value,variablesReference:0}};},fireDidChange(){}};current=session;
  const parent=new ExpressionContainer({id:'scope',session:()=>current,variablesReference:3}),variable=new DebugVariable(()=>current,{name:'text',value:'old',variablesReference:0},parent);await variable.open();
  if(change==='frame')session.currentFrame={id:2};else current=change==='ended'?undefined:{capabilities:{supportsSetVariable:true},async sendRequest(){requests++;return{body:{value:'new',variablesReference:0}};},fireDidChange(){}};
  const result=await props.validate('new','open');assert.equal(typeof result,'string');assert.match(result,/context changed/i);assert.equal(requests,0);assert.equal(variable.value,'old');
 }
});
test('the variable dialog retains an unknown original edit when its context changes during dispatch',async()=>{
 let props,release,requests=0,current,replacementNotifications=0;class Dialog{constructor(value){props=value;}async open(){}}
 const {ExpressionContainer,DebugVariable}=loadExpressions(),nls={localize:(_key,value)=>value,localizeByDefault:value=>value};adapter.fixVariableSet(DebugVariable.prototype);adapter.fixVariableDialog(DebugVariable.prototype,{SingleTextInputDialog:Dialog,nls,formatMessage:value=>value});
 const session={capabilities:{supportsSetVariable:true},async sendRequest(_command,args){requests++;await new Promise(resolve=>{release=resolve;});return{body:{value:args.value,variablesReference:0}};},fireDidChange(){}};current=session;
 const parent=new ExpressionContainer({id:'scope',session:()=>current,variablesReference:3}),variable=new DebugVariable(()=>current,{name:'text',value:'old',variablesReference:0},parent);await variable.open();
 const edit=props.validate('new','open');await new Promise(resolve=>setImmediate(resolve));current={capabilities:{supportsSetVariable:true},fireDidChange(){replacementNotifications++;}};release();const result=await edit;assert.equal(typeof result,'string');assert.match(result,/(?:outcome is unknown|may have been applied)/i);assert.equal(requests,1);assert.equal(replacementNotifications,0);assert.equal(variable.value,'old');
 const retry=await props.validate('another','open');assert.match(retry,/context changed/i);assert.equal(requests,1);
});
test('an in-flight debug edit cannot update its old variable after the stack frame changes',async()=>{
 const {ExpressionContainer,DebugVariable}=loadExpressions();adapter.fixVariableSet(DebugVariable.prototype);let release,requests=0,notifications=0;
 const session={currentFrame:{id:1},async sendRequest(_command,args){requests++;await new Promise(resolve=>{release=resolve;});return{body:{value:args.value,variablesReference:0}};},fireDidChange(){notifications++;}};
 const parent=new ExpressionContainer({id:'scope',session:()=>session,variablesReference:3}),variable=new DebugVariable(()=>session,{name:'text',value:'old',variablesReference:0},parent),edit=variable.setValue('new'),result=edit.then(()=>undefined,error=>error);
 await new Promise(resolve=>setImmediate(resolve));session.currentFrame={id:2};release();assert.match((await result).message,/in flight/);assert.equal(requests,1);assert.equal(notifications,0);assert.equal(variable.value,'old');
});
test('a confirmed variable edit succeeds when its change event refreshes the stack frame',async()=>{
 let props,notifications=0;class Dialog{constructor(value){props=value;}async open(){}}
 const {ExpressionContainer,DebugVariable}=loadExpressions(),nls={localize:(_key,value)=>value,localizeByDefault:value=>value};adapter.fixVariableSet(DebugVariable.prototype);adapter.fixVariableDialog(DebugVariable.prototype,{SingleTextInputDialog:Dialog,nls,formatMessage:value=>value});
 const session={currentFrame:{id:1},capabilities:{supportsSetVariable:true},async sendRequest(_command,args){return{body:{value:args.value,variablesReference:0}};},fireDidChange(){notifications++;this.currentFrame={id:1};}};
 const parent=new ExpressionContainer({id:'scope',session:()=>session,variablesReference:3}),variable=new DebugVariable(()=>session,{name:'text',value:'old',variablesReference:0},parent);await variable.open();
 assert.equal(await props.validate('new','open'),true);assert.equal(variable.value,'new');assert.equal(notifications,1);
});
test('the normal workbench frontend entry installs the debug variable edit adapter',async()=>{
 const frontend=readFileSync(new URL('../../ynx-workbench/lib/frontend-module.js',import.meta.url),'utf8'),end=frontend.indexOf('const debugStatePersistence');assert.ok(end>0);
 const classes=loadExpressions(),module={exports:{}},adapterSource=readFileSync(new URL('../../ynx-workbench/lib/debug-variable-fetch-adapter.js',import.meta.url),'utf8');
 const nls=require('@theia/core').nls;class Dialog{};vm.runInNewContext(adapterSource,{module,require:id=>id==='@theia/debug/lib/browser/console/debug-console-items'?classes:id==='@theia/core/lib/browser'?{SingleTextInputDialog:Dialog}:id==='@theia/core'?{nls}:{formatMessage:value=>value}});
 let installs=0;vm.runInNewContext(frontend.slice(0,end),{require:id=>{if(id==='./debug-variable-fetch-adapter')return{install(){installs++;module.exports.install();}};if(id==='@theia/core/shared/inversify')return{};return{install(){}};}});assert.equal(installs,1);
 const {ExpressionContainer,DebugVariable}=classes;let release;const requests=[],session={async sendRequest(_command,args){requests.push(args.value);if(args.value==='first')await new Promise(resolve=>{release=resolve;});return{body:{value:args.value,variablesReference:0}};},fireDidChange(){}};
 const parent=new ExpressionContainer({id:'scope',session:()=>session,variablesReference:3}),variable=new DebugVariable(()=>session,{name:'text',value:'old',variablesReference:0},parent),first=variable.setValue('first'),second=variable.setValue('second');
 try{await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(requests,['first']);release();await Promise.all([first,second]);assert.deepEqual(requests,['first','second']);}finally{release?.();await Promise.allSettled([first,second]);}
});
test('a debug edit remains unknown if its frame changes away and back while the request is in flight',async()=>{
 const {ExpressionContainer,DebugVariable}=loadExpressions();adapter.fixVariableSet(DebugVariable.prototype);let release,notifications=0;const listeners=new Set(),frame={id:1};
 const session={currentFrame:frame,onDidChange(listener){listeners.add(listener);return{dispose(){listeners.delete(listener);}};},async sendRequest(_command,args){await new Promise(resolve=>{release=resolve;});return{body:{value:args.value,variablesReference:0}};},fireDidChange(){notifications++;for(const listener of listeners)listener();}};
 const parent=new ExpressionContainer({id:'scope',session:()=>session,variablesReference:3}),variable=new DebugVariable(()=>session,{name:'text',value:'old',variablesReference:0},parent),edit=variable.setValue('new'),result=edit.then(()=>undefined,error=>error);
 await new Promise(resolve=>setImmediate(resolve));session.currentFrame={id:2};for(const listener of listeners)listener();session.currentFrame=frame;for(const listener of listeners)listener();release();
 const error=await result;assert.ok(error instanceof Error);assert.match(error.message,/in flight/);assert.equal(variable.value,'old');assert.equal(notifications,0);assert.equal(listeners.size,0);
});
test('a variable edit dialog rejects an away-and-back context change before confirmation',async()=>{
 let props,close,requests=0;const listeners=new Set(),frame={id:1};class Dialog{constructor(value){props=value;}async open(){await new Promise(resolve=>{close=resolve;});}}
 const {ExpressionContainer,DebugVariable}=loadExpressions(),nls={localize:(_key,value)=>value,localizeByDefault:value=>value};adapter.fixVariableSet(DebugVariable.prototype);adapter.fixVariableDialog(DebugVariable.prototype,{SingleTextInputDialog:Dialog,nls,formatMessage:value=>value});
 const session={currentFrame:frame,capabilities:{supportsSetVariable:true},onDidChange(listener){listeners.add(listener);return{dispose(){listeners.delete(listener);}};},async sendRequest(){requests++;return{body:{value:'new',variablesReference:0}};},fireDidChange(){}};
 const parent=new ExpressionContainer({id:'scope',session:()=>session,variablesReference:3}),variable=new DebugVariable(()=>session,{name:'text',value:'old',variablesReference:0},parent),opening=variable.open();
 try{await new Promise(resolve=>setImmediate(resolve));session.currentFrame={id:2};for(const listener of listeners)listener();session.currentFrame=frame;for(const listener of listeners)listener();const result=await props.validate('new','open');assert.equal(typeof result,'string');assert.match(result,/context changed/i);assert.equal(requests,0);}finally{close?.();await opening;}
 assert.equal(listeners.size,0);
});
test('a failed variable dialog construction releases its original session listener',async()=>{
 const failure=Error('dialog construction failed'),listeners=new Set();class Dialog{constructor(){throw failure;}}
 const {ExpressionContainer,DebugVariable}=loadExpressions(),nls={localize:(_key,value)=>value,localizeByDefault:value=>value};adapter.fixVariableDialog(DebugVariable.prototype,{SingleTextInputDialog:Dialog,nls,formatMessage:value=>value});
 const session={capabilities:{supportsSetVariable:true},onDidChange(listener){listeners.add(listener);return{dispose(){listeners.delete(listener);}};}};
 const parent=new ExpressionContainer({id:'scope',session:()=>session,variablesReference:3}),variable=new DebugVariable(()=>session,{name:'text',value:'old',variablesReference:0},parent);
 await assert.rejects(variable.open(),error=>error===failure);assert.equal(listeners.size,0);
});
