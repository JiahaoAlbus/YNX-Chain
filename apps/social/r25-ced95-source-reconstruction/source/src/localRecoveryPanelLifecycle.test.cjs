const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const ts = require('typescript');
const source = fs.readFileSync(path.join(__dirname, 'veil-product/LocalRecoveryPanel.tsx'), 'utf8');
const js = ts.transpileModule(source, {compilerOptions:{module:ts.ModuleKind.CommonJS, jsx:ts.JsxEmit.React, esModuleInterop:true}}).outputText;
function setup(snapshot) {
  let calls = {inspect:0,reload:0}, refs = [], n = 0, cleanup = null;
  const state = {currentState:'active'};
  const gate = {subscribe(){return ()=>{}},getSnapshot(){return snapshot},inspect(){calls.inspect++;},retryFailedLoad(){calls.reload++;}};
  const react = {createElement(type,props,...children){return {type,props:props||{},children}}, useSyncExternalStore(s,get){return get()},useRef(value){return refs[n++] ||= {current:value}},useEffect(fn){cleanup = fn()}};
  const rn = {AppState:state,Pressable:'Pressable',Text:'Text',View:'View'};
  const mod={exports:{}};
  const localRequire=(name)=> name==='react' ? react : name==='react-native' ? rn : name==='./localRecovery' ? {localRecoveryGate:gate} : name==='./useProductTheme' ? {useProductTheme:()=>({styles:{},colors:{}})} : (()=>{throw Error(name)})();
  vm.runInNewContext(js, {require:localRequire,module:mod,exports:mod.exports});
  function render(disabled=false){n=0; return mod.exports.LocalRecoveryPanel({locale:'zh',disabled});}
  function find(node,label){if (!node || typeof node!=='object')return null;if(node.type==='Pressable' && JSON.stringify(node.children).includes(label))return node;for(const child of node.children||[]){const found=find(child,label);if(found)return found}return null;}
  return {calls,state,render,find,unmount(){cleanup?.()},snapshot};
}
function run(label,fn){try{fn();console.log('PASS',label)}catch(e){console.error('FAIL',label,e.message);process.exitCode=1}}
const initial=()=>({started:false,pending:false,result:null,canRetryLoad:false});
run('active inspect',()=>{const x=setup(initial());x.find(x.render(),'检查原本机操作').props.onPress();assert.equal(x.calls.inspect,1)});
run('background stale inspect',()=>{const x=setup(initial()), b=x.find(x.render(),'检查原本机操作');x.state.currentState='background';b.props.onPress();assert.equal(x.calls.inspect,0)});
run('unmounted stale inspect',()=>{const x=setup(initial()), b=x.find(x.render(),'检查原本机操作');x.unmount();b.props.onPress();assert.equal(x.calls.inspect,0)});
run('disabled stale inspect',()=>{const x=setup(initial()), b=x.find(x.render(),'检查原本机操作');x.render(true);b.props.onPress();assert.equal(x.calls.inspect,0)});
run('pending stale inspect',()=>{const x=setup(initial()), b=x.find(x.render(),'检查原本机操作');x.snapshot.pending=true;b.props.onPress();assert.equal(x.calls.inspect,0)});
run('terminal stale inspect',()=>{const x=setup(initial()), b=x.find(x.render(),'检查原本机操作');x.snapshot.result={status:'UNKNOWN_RETAINED'};b.props.onPress();assert.equal(x.calls.inspect,0)});
run('active reload',()=>{const x=setup({...initial(),canRetryLoad:true});x.find(x.render(),'重新加载恢复检查').props.onPress();assert.equal(x.calls.reload,1)});
run('background stale reload',()=>{const x=setup({...initial(),canRetryLoad:true}),b=x.find(x.render(),'重新加载恢复检查');x.state.currentState='background';b.props.onPress();assert.equal(x.calls.reload,0)});
run('removed reload',()=>{const x=setup({...initial(),canRetryLoad:true}),b=x.find(x.render(),'重新加载恢复检查');x.snapshot.canRetryLoad=false;b.props.onPress();assert.equal(x.calls.reload,0)});
run('unmounted stale reload',()=>{const x=setup({...initial(),canRetryLoad:true}),b=x.find(x.render(),'重新加载恢复检查');x.unmount();b.props.onPress();assert.equal(x.calls.reload,0)});
run('disabled stale reload',()=>{const x=setup({...initial(),canRetryLoad:true}),b=x.find(x.render(),'重新加载恢复检查');x.render(true);b.props.onPress();assert.equal(x.calls.reload,0)});
run('pending stale reload',()=>{const x=setup({...initial(),canRetryLoad:true}),b=x.find(x.render(),'重新加载恢复检查');x.snapshot.pending=true;b.props.onPress();assert.equal(x.calls.reload,0)});
run('pending original observation stays available',()=>{const x=setup({...initial(),started:true,result:{status:'OBSERVATION_PENDING'}});x.find(x.render(),'观察原检查').props.onPress();assert.equal(x.calls.inspect,1)});
run('no ciphertext observation does not deny a prior original or invite a new setup',()=>{const x=setup({...initial(),started:true,result:{status:'NO_ORIGINAL_OPERATION'}});const tree=JSON.stringify(x.render());assert.ok(tree.includes('本次检查未发现可供恢复的本机密文'));assert.ok(tree.includes('不能确认先前的设置结果或设备授权'));assert.ok(!tree.includes('首次设置请使用设备初始化入口'));assert.equal(x.calls.inspect,0)});
run('prepared original is shown as unverified without retry or authorization',()=>{const x=setup({...initial(),started:true,result:{status:'PREPARED_LOCAL_UNVERIFIED'}});const tree=JSON.stringify(x.render());assert.ok(tree.includes('已保留先前的本机设置记录'));assert.ok(tree.includes('无法确认当时系统提示的结果'));assert.ok(tree.includes('设备尚未获得授权'));assert.equal(x.find(x.render(),'观察原检查').props.disabled,true);assert.equal(x.calls.inspect,0)});
