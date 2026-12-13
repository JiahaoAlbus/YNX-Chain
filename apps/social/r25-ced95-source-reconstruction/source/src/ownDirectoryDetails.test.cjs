const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

function load(file, dependencies) {
  const code = ts.transpileModule(readFileSync(path.join(__dirname,'veil-product',file),'utf8'), {
    compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.React,esModuleInterop:true,target:ts.ScriptTarget.ES2022},
  }).outputText;
  const result = {};
  new Function('require','exports',code)(name => {
    if (!Object.hasOwn(dependencies,name)) throw Error('unexpected dependency');
    return dependencies[name];
  }, result);
  return result;
}
const {OwnDirectoryGate} = load('ownDirectory.ts',{});
const flush = () => new Promise(resolve=>setImmediate(resolve));
const device = {device:'public-tablet',generation:'9007199254740993',registrationSHA256:'d'.repeat(64),state:'committed'};
const directory = {realm:'public-realm',epoch:'23',sequence:'18446744073709551615',
  headSHA256:'a'.repeat(64),rootSHA256:'b'.repeat(64),devices:[device]};
const observed = (data=directory) => ({version:1,state:'OBSERVED',accountViewRef:'public-account',
  firstFailureRetained:false,data:JSON.stringify(data)});
const view = 'View directory record: public-tablet #9007199254740993';
const check = 'Check original directory read';
function rows(node) {
  if (Array.isArray(node)) return node.flatMap(rows);
  return node && typeof node==='object' ? [node,...rows(node.children)] : [node];
}

async function panel() {
  const calls = [];
  const state = {reply:observed(), valid:true};
  const gate = new OwnDirectoryGate(async()=>({observeOwnDeviceDirectory:async action=>{
    calls.push(action);
    return state.reply;
  }}));
  let cleanup, identity, transition;
  const react = {
    createElement:(type,props,...children)=>({type,props:props||{},children}),
    useMemo:fn=>identity??=fn(),
    useEffect:fn=>cleanup??=fn(),
    useSyncExternalStore:(_,read)=>read(),
  };
  const owner = {selected:false,getSnapshot:()=>owner};
  const AppState = {currentState:'active',addEventListener:(_,fn)=>{transition=fn;return {remove(){}};}};
  const {OwnDirectoryPanel} = load('OwnDirectoryPanel.tsx',{
    react,'react-native':{AppState,Pressable:'Pressable',Text:'Text',View:'View'},
    './ownDirectory':{ownDirectoryGate:gate},'./ownerLifecycle':{ownerLifecycleGate:owner},
    './useProductTheme':{useProductTheme:()=>({styles:{}})},
  });
  const render = ()=>rows(OwnDirectoryPanel({scope:'public-account:1',account:'public-account',locale:'en',isCurrent:()=>state.valid}));
  render();await flush();
  function press(label) {
    const node = render().find(item=>item?.props?.accessibilityLabel===label);
    assert.ok(node,label);
    return node.props.onPress;
  }
  return {calls,owner,state,gate,press,unmount:()=>cleanup(),change(value){AppState.currentState=value;transition(value);},
    text:()=>render().filter(item=>typeof item==='string').join('')};
}
test('real directory view shows exact decimal generation and checks only the original read',async()=>{
  const p=await panel();
  const expand = p.press(view);
  expand();expand();
  assert.match(p.text(),/Generation 9007199254740993/);
  assert.match(p.text(),/Directory epoch 23/);
  assert.match(p.text(),/Sequence 18446744073709551615/);
  assert.ok(!p.text().includes(device.registrationSHA256));
  assert.deepEqual(p.calls,['observe']);
  const read = p.press(check);
  read();read();await flush();
  assert.deepEqual(p.calls,['observe','observe']);
  assert.match(p.text(),/Generation 9007199254740993/);
  p.press(view)();
  assert.doesNotMatch(p.text(),/Directory epoch/);
});
for(const [change,delta] of Object.entries({
  'registration':{devices:[{...device,registrationSHA256:'c'.repeat(64)}]},
  'generation':{devices:[{...device,generation:'9007199254740994'}]},
  'removal':{devices:[{...device,state:'revoked'}]},
  'realm':{realm:'other-realm'},
  'expiry':{devices:[{...device,device:'new-tablet'}]},
}))test('revalidation drops the old detail on '+change,async()=>{
  const p=await panel();
  p.press(view)();
  const toggle=p.press(view);
  p.state.reply=observed({...directory,...delta});
  p.press(check)();await flush();
  toggle();
  assert.doesNotMatch(p.text(),/Directory epoch/);
  assert.match(p.text(),/directory record changed/i);
  if(change==='removal') {
    assert.match(p.text(),/Removed/);
    p.press(view)();
    assert.match(p.text(),/Directory epoch/);
  }
  assert.deepEqual(p.calls,['observe','observe']);
});
for(const mode of ['background','owner','scope','route','unmount'])test('directory late callbacks refused after '+mode,async()=>{
  const p=await panel();
  p.press(view)();
  const read=p.press(check);
  if(mode==='background')p.change('background');
  if(mode==='owner')p.owner.selected=true;
  if(mode==='scope')p.gate.select('public-B:2','public-B');
  if(mode==='route')p.state.valid=false;
  if(mode==='unmount')p.unmount();
  read();await flush();
  assert.deepEqual(p.calls,['observe']);
  assert.doesNotMatch(p.text(),/Directory epoch|public-tablet/);
  if(mode==='background') {
    p.change('active');await flush();
    read();await flush();
    assert.deepEqual(p.calls,['observe','observe']);
    assert.doesNotMatch(p.text(),/Directory epoch/);
  }
});
test('wrong account re-observation preserves uncertainty and hides every row',async()=>{
  const p=await panel();
  p.press(view)();
  p.state.reply={...observed(),accountViewRef:'public-B'};
  p.press(check)();await flush();
  assert.equal(p.gate.getSnapshot().result.state,'RETAINED');
  assert.doesNotMatch(p.text(),/Directory epoch|public-tablet/);
  assert.deepEqual(p.calls,['observe','observe']);
});
