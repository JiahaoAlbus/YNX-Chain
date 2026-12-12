const assert=require('node:assert/strict');const fs=require('node:fs');const vm=require('node:vm');const test=require('node:test');const path=require('node:path');
const root=process.env.SOCIAL_ROOT||path.resolve(__dirname,'..');const ts=require(path.join(root,'node_modules/typescript'));
function moduleFrom(file,load){const js=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.React,esModuleInterop:true,target:ts.ScriptTarget.ES2022}}).outputText;const mod={exports:{}};vm.runInNewContext(js,{require:load,module:mod,exports:mod.exports,Promise,Object,Array,BigInt,Error});return mod.exports;}
const {OwnDirectoryGate}=moduleFrom(process.env.GATE_SOURCE||path.join(root,'src/veil-product/ownDirectory.ts'),()=>{throw Error('unexpected import')});
const flush=async()=>{for(let i=0;i<16;i++)await Promise.resolve();await new Promise(resolve=>setImmediate(resolve));};
function fixture(options={}){const calls=[];const owner={selected:false,result:null,subscribe(){return ()=>{}},getSnapshot:()=>({selected:owner.selected,result:owner.result})};let releaseRead,releaseObserve,releaseLoad,heldLoad=false;const listeners=new Set(),ever=[];let heldObserve=false;const native={currentState:options.initialState||'active',addEventListener(_event,fn){listeners.add(fn);ever.push(fn);return {remove(){listeners.delete(fn)}}},transition(state){this.currentState=state;for(const fn of [...listeners])fn(state)},late(state){this.currentState=state;for(const fn of ever)fn(state)}};const gate=new OwnDirectoryGate(async()=>{if(options.holdLoad&&!heldLoad){heldLoad=true;await new Promise(resolve=>{releaseLoad=resolve});}return {observeOwnDeviceDirectory:async action=>{calls.push(action);if(action==='observe'&&options.holdObserve&&!heldObserve){heldObserve=true;await new Promise(resolve=>{releaseObserve=resolve});}if(action==='read'&&options.holdRead)await new Promise(resolve=>{releaseRead=resolve});return {version:1,state:action==='close'?'CLOSING':action==='observe'&&options.observeState?options.observeState:action==='observe'&&options.unavailable?'UNAVAILABLE':'RETAINED',accountViewRef:'public-account',data:null,firstFailureRetained:action!=='observe'||!options.unavailable};}}});
 let activeReact;const proxyReact={createElement:(...a)=>activeReact.createElement(...a),useSyncExternalStore:(...a)=>activeReact.useSyncExternalStore(...a),useRef:(...a)=>activeReact.useRef(...a),useMemo:(...a)=>activeReact.useMemo(...a),useEffect:(...a)=>activeReact.useEffect(...a)};const rn={AppState:native,Pressable:'Pressable',Text:'Text',View:'View'};const component=moduleFrom(process.env.PANEL_SOURCE||path.join(root,'src/veil-product/OwnDirectoryPanel.tsx'),name=>name==='react'?proxyReact:name==='react-native'?rn:name==='./ownDirectory'?{ownDirectoryGate:gate}:name==='./ownerLifecycle'?{ownerLifecycleGate:owner}:name==='./useProductTheme'?{useProductTheme:()=>({styles:{}})}:(()=>{throw Error(name)})());function mount(){const refs=[];let cursor=0,cleanup,effectRun=false;const react={createElement(type,props,...children){return {type,props:props||{},children}},useSyncExternalStore(_s,get){return get()},useRef(v){return refs[cursor++]||=( {current:v})},useMemo(fn){const i=cursor++;return refs[i]||=(fn())},useEffect(fn){if(!effectRun){effectRun=true;cleanup=fn();}}};function render(){activeReact=react;cursor=0;return component.OwnDirectoryPanel({account:'public-account',scope:'public-account:1',locale:'en'});}return {render,unmount(){cleanup?.();}};}
 function find(node,label){if(!node||typeof node!=='object')return null;if(node.type==='Pressable'&&node.props.accessibilityLabel===label)return node;for(const child of node.children||[]){const result=find(child,label);if(result)return result}return null;}return {gate,calls,native,owner,mount,find,releaseRead:()=>{assert.ok(releaseRead);releaseRead();},releaseObserve:()=>{assert.ok(releaseObserve);releaseObserve();},releaseLoad:()=>{assert.ok(releaseLoad);releaseLoad();}};}
test('old directory close from prior page cannot close same-scope new page',async()=>{const x=fixture();const a=x.mount();a.render();await flush();const old=x.find(a.render(),'Close directory read').props.onPress;a.unmount();const b=x.mount();b.render();await flush();const before=x.calls.filter(a=>a==='close').length;old();await flush();assert.equal(x.calls.filter(a=>a==='close').length,before);x.find(b.render(),'Close directory read').props.onPress();await flush();assert.equal(x.calls.filter(a=>a==='close').length,before+1);assert.equal(x.gate.getSnapshot().result?.state,'CLOSING');});
test('current original observe and close remain available',async()=>{const x=fixture();const page=x.mount();page.render();await flush();const before=x.calls.length;x.find(page.render(),'Check original directory read').props.onPress();await flush();assert.deepEqual(x.calls.slice(before),['observe']);x.find(page.render(),'Close directory read').props.onPress();await flush();assert.deepEqual(x.calls.slice(before),['observe','close']);});
test('unmounted and background callbacks do not start directory reads',async()=>{for(const mode of ['unmounted','background']){const x=fixture();const page=x.mount();page.render();await flush();const old=x.find(page.render(),'Check original directory read').props.onPress;if(mode==='unmounted')page.unmount();else x.native.currentState='background';const before=x.calls.length;old();await flush();assert.equal(x.calls.length,before,mode);}});


test('all old page controls are rejected after reentry and current controls still work',async()=>{
 const x=fixture({unavailable:true});const a=x.mount();a.render();await flush();const tree=a.render();const old=['Read device directory','Check original directory read','Close directory read'].map(label=>x.find(tree,label).props.onPress);a.unmount();const b=x.mount();b.render();await flush();const before=x.calls.length;for(const fn of old)fn();await flush();assert.equal(x.calls.length,before);x.find(b.render(),'Read device directory').props.onPress();await flush();assert.equal(x.calls.filter(v=>v==='read').length,1);x.find(b.render(),'Check original directory read').props.onPress();await flush();assert.equal(x.calls.filter(v=>v==='observe').length,3);x.find(b.render(),'Close directory read').props.onPress();await flush();assert.equal(x.calls.filter(v=>v==='close').length,1);
});

test('late cleanup from old page cannot deselect the new same-scope page',async()=>{
 const x=fixture();const a=x.mount();a.render();await flush();const b=x.mount();b.render();await flush();a.unmount();assert.equal(x.gate.getSnapshot().scope,'public-account:1');const before=x.calls.length;x.find(b.render(),'Check original directory read').props.onPress();await flush();assert.deepEqual(x.calls.slice(before),['observe']);
});

test('reentry retains an in-flight original without another read or close',async()=>{
 const x=fixture({unavailable:true,holdRead:true});const a=x.mount();a.render();await flush();x.find(a.render(),'Read device directory').props.onPress();await flush();assert.equal(x.gate.getSnapshot().pending,true);a.unmount();const b=x.mount();b.render();await flush();assert.equal(x.calls.filter(v=>v==='read').length,1);assert.equal(x.calls.filter(v=>v==='close').length,0);x.releaseRead();await flush();assert.equal(x.calls.filter(v=>v==='read').length,1);assert.equal(x.calls.filter(v=>v==='close').length,0);assert.equal(x.gate.getSnapshot().pending,false);
});


test('foreground re-observes the same current directory original after background',async()=>{
 const options={observeState:'RETAINED'};const x=fixture(options);const page=x.mount();page.render();await flush();assert.equal(x.gate.getSnapshot().result.state,'RETAINED');
 x.native.transition('background');options.observeState='CLOSING';x.native.transition('active');await flush();assert.deepEqual(x.calls,['observe','observe']);assert.equal(x.gate.getSnapshot().result.state,'CLOSING');assert.equal(x.gate.getSnapshot().result.firstFailureRetained,true);assert.equal(x.calls.filter(v=>v==='read'||v==='close').length,0);
});

test('foreground during an unfinished read observes only after the original completes',async()=>{
 const x=fixture({unavailable:true,holdRead:true});const page=x.mount();page.render();await flush();x.find(page.render(),'Read device directory').props.onPress();await flush();assert.equal(x.gate.getSnapshot().pending,true);x.native.transition('background');x.native.transition('active');await flush();assert.deepEqual(x.calls,['observe','read']);x.releaseRead();await flush();assert.deepEqual(x.calls,['observe','read','observe']);assert.equal(x.gate.getSnapshot().pending,false);assert.equal(x.calls.filter(v=>v==='close').length,0);
});
test('superseded or unmounted directory page cannot observe on foreground',async()=>{
 const x=fixture();const old=x.mount();old.render();await flush();const current=x.mount();current.render();await flush();const before=x.calls.length;x.native.transition('background');x.native.transition('active');await flush();assert.deepEqual(x.calls.slice(before),['observe']);old.unmount();current.unmount();const done=x.calls.length;x.native.transition('background');x.native.transition('active');await flush();assert.equal(x.calls.length,done);
});
test('duplicate active notifications do not start a new observation',async()=>{
 const x=fixture();const page=x.mount();page.render();await flush();x.native.transition('active');x.native.transition('active');await flush();assert.deepEqual(x.calls,['observe']);
});


test('a page whose scope is no longer current cannot observe after foreground',async()=>{
 const x=fixture();const page=x.mount();page.render();await flush();x.gate.select('other-account:2','other-account');const before=x.calls.length;x.native.transition('background');x.native.transition('active');await flush();assert.equal(x.calls.length,before);assert.equal(x.gate.getSnapshot().scope,'other-account:2');
});


test('foreground during an unfinished observe keeps the original and schedules only its observation',async()=>{
 const x=fixture({holdObserve:true});const page=x.mount();page.render();await flush();assert.deepEqual(x.calls,['observe']);x.native.transition('background');x.native.transition('active');await flush();assert.deepEqual(x.calls,['observe']);assert.equal(x.gate.getSnapshot().pending,true);x.releaseObserve();await flush();assert.deepEqual(x.calls,['observe','observe']);assert.equal(x.gate.getSnapshot().result.firstFailureRetained,true);assert.equal(x.calls.filter(v=>v==='read'||v==='close').length,0);
});

test('late removed listeners cannot observe for an old page',async()=>{
 const x=fixture();const old=x.mount();old.render();await flush();old.unmount();const current=x.mount();current.render();await flush();const before=x.calls.length;x.native.late('background');x.native.late('active');await flush();assert.deepEqual(x.calls.slice(before),['observe']);current.unmount();const done=x.calls.length;x.native.late('background');x.native.late('active');await flush();assert.equal(x.calls.length,done);
});


test('owner closing blocks foreground observation and stale explicit controls',async()=>{
 const x=fixture();const page=x.mount();page.render();await flush();const old=x.find(page.render(),'Check original directory read').props.onPress;x.native.transition('background');x.owner.selected=true;const before=x.calls.length;x.native.transition('active');old();await flush();assert.equal(x.calls.length,before);
});

test('closing owner during an unfinished read never causes a new read or close',async()=>{
 const x=fixture({unavailable:true,holdRead:true});const page=x.mount();page.render();await flush();x.find(page.render(),'Read device directory').props.onPress();await flush();x.native.transition('background');x.owner.selected=true;x.native.transition('active');await flush();assert.deepEqual(x.calls,['observe','read']);x.releaseRead();await flush();assert.deepEqual(x.calls,['observe','read']);assert.equal(x.gate.getSnapshot().result.firstFailureRetained,true);
});


test('queued foreground observation waits when app returns to background before original completion',async()=>{
 const x=fixture({unavailable:true,holdRead:true});const page=x.mount();page.render();await flush();x.find(page.render(),'Read device directory').props.onPress();await flush();x.native.transition('background');x.native.transition('active');await flush();x.native.transition('background');x.releaseRead();await flush();assert.deepEqual(x.calls,['observe','read']);assert.equal(x.gate.getSnapshot().result.state,'RETAINED');assert.equal(x.gate.getSnapshot().result.firstFailureRetained,true);x.native.transition('active');await flush();assert.deepEqual(x.calls,['observe','read','observe']);assert.equal(x.calls.filter(v=>v==='read').length,1);assert.equal(x.calls.filter(v=>v==='close').length,0);
});

test('bridge loading that finishes in background does not start observation until foreground',async()=>{
 const x=fixture({holdLoad:true});const page=x.mount();page.render();await flush();assert.deepEqual(x.calls,[]);x.native.transition('background');x.releaseLoad();await flush();assert.deepEqual(x.calls,[]);x.native.transition('active');await flush();assert.deepEqual(x.calls,['observe']);assert.equal(x.calls.filter(v=>v==='read'||v==='close').length,0);
});

test('queued observation is not dispatched after owner selection closes',async()=>{
 const x=fixture({unavailable:true,holdRead:true});const page=x.mount();page.render();await flush();x.find(page.render(),'Read device directory').props.onPress();await flush();x.native.transition('background');x.native.transition('active');await flush();x.owner.selected=true;x.releaseRead();await flush();assert.deepEqual(x.calls,['observe','read']);assert.equal(x.gate.getSnapshot().result.firstFailureRetained,true);
});


test('mount in background waits for the first foreground before observing',async()=>{
 const x=fixture({initialState:'background'});const page=x.mount();page.render();await flush();assert.deepEqual(x.calls,[]);x.native.transition('active');await flush();assert.deepEqual(x.calls,['observe']);assert.equal(x.calls.filter(v=>v==='read'||v==='close').length,0);
});
test('owner close selection disables directory actions and explains why',async()=>{const x=fixture({unavailable:true});const page=x.mount();page.render();await flush();const initial=x.find(page.render(),'Read device directory');assert.equal(initial.props.disabled,false);const old=initial.props.onPress;x.owner.selected=true;const tree=page.render();for(const label of ['Read device directory','Check original directory read','Close directory read'])assert.equal(x.find(tree,label).props.disabled,true,label);old();await flush();assert.equal(x.calls.filter(v=>v==='read'||v==='close').length,0);});

test('observed close receipt disables controls without selecting again',async()=>{const x=fixture({unavailable:true});const page=x.mount();page.render();await flush();x.owner.result={closeStatus:'CLOSED_LOCAL_ONLY'};const tree=page.render();for(const label of ['Read device directory','Check original directory read','Close directory read'])assert.equal(x.find(tree,label).props.disabled,true,label);assert.equal(x.calls.filter(v=>v==='read'||v==='close').length,0);});
