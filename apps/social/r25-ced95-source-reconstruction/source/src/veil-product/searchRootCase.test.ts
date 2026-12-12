import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import {VeilProductController} from './productController';
import {ConversationDrafts} from './conversationDrafts';
import {AccountLoginGate} from './accountLogin';
import {accountEntryCapabilities} from './accountEntry';
import {decodeNativeLocalOwner} from './localOwner';

// Render the real normal root and invoke its real controls. This small hook
// driver replaces native rendering only; public DTOs are test data, never a
// runtime provider or evidence of account/device/message authorization.
function screen(width = 1000, customize: (view: any) => any = value => value, loginOriginal: unknown = {version: 1, scope: 'PROCESS', originalState: 'ABSENT', originalCase: null, status: 'UNAVAILABLE', deviceAuthorization: 'REQUIRED'}, languageTag = 'en') {
  const require = createRequire(import.meta.url);
  const controller = new VeilProductController();
  controller.activate();
  const snapshot = (account = 'public-account', conversation = 'room-a') => customize({
    kind: 'AUTHORIZED', accountViewRef: account, viewRevision: 'public-view',
    profile: {displayName: 'Public test', publicIdentifier: 'public-user'},
    conversations: [{id: 'room-a', title: 'Room A', preview: '', unreadCount: 7}, {id: 'room-b', title: 'Room B', preview: '', unreadCount: 0}],
    messages: [
      {id: 'message-a', conversationId: 'room-a', senderLabel: 'Sender A', body: 'A needle in loaded history', direction: 'incoming', submission: 'confirmed', delivery: 'unconfirmed', attachments: []},
      {id: 'message-a2', conversationId: 'room-a', senderLabel: 'Sender A', body: 'Another loaded A message', direction: 'incoming', submission: 'confirmed', delivery: 'unconfirmed', attachments: []},
      {id: 'message-b', conversationId: 'room-b', senderLabel: 'Sender B', body: 'Only a B message', direction: 'incoming', submission: 'confirmed', delivery: 'unconfirmed', attachments: []},
    ], activeConversationId: conversation, messageWindow: {mode: 'latest', anchorMessageId: null, hasEarlier: false}, contacts: [], contactRequests: [],
    blockedContacts: [], moments: [], devices: [], audiences: [], recoveries: [],
    actions: ['openConversation', 'sendMessage', 'reviewRecovery'], localAi: 'unsupported',
  });
  let actualView = snapshot();
  const publishSnapshot = (value: ReturnType<typeof snapshot>) => {
    actualView = value;
    const read = controller.beginRead(); assert.ok(read);
    controller.completeRead(read, {context: read.context, snapshot: actualView});
    controller.release(read);
  };
  const publish = (account = 'public-account', conversation = 'room-a') => publishSnapshot(snapshot(account, conversation));
  publish();
  const slots: any[] = [], effects: Array<() => void> = [];
  const intervals = new Map<number, () => void>();
  let timerSequence = 0, reads = 0;
  let back: (() => boolean) | null = null;
  let holdRead = false, completeRead: (() => void) | null = null;
  let cursor = 0, dirty = false;
  const react = {
    createElement(type: any, props: any, ...children: any[]) {return {type, props: {...props, children}};},
    useState(initial: any) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
      return [slots[index], (next: any) => {slots[index] = typeof next === 'function' ? next(slots[index]) : next; dirty = true;}];
    },
    useRef(initial: any) {const index = cursor++; return slots[index] ??= {current: initial};},
    useSyncExternalStore(_subscribe: any, read: any) {return read();},
    useEffect(effect: () => void, deps: any[]) {
      const index = cursor++, previous = slots[index];
      if (!previous || deps.some((value, i) => !Object.is(value, previous.deps[i]))) {
        const entry = {deps, cleanup: undefined as unknown}; slots[index] = entry;
        effects.push(() => {if (typeof previous?.cleanup === 'function') previous.cleanup(); entry.cleanup = effect();});
      }
    },
  };
  const idle = {subscribe() {return () => {};}, getSnapshot() {return {pending: false, selected: false, result: null, intent: null};}, isPending() {return false;}};
  const loginGate = new AccountLoginGate(async () => ({
    readAccountLoginOriginal: async () => loginOriginal,
    beginAccountLogin: async () => ({status: 'AWAIT_CALLBACK', deviceAuthorization: 'REQUIRED'}),
    observeAccountLogin: async () => ({status: 'AWAIT_CALLBACK', deviceAuthorization: 'REQUIRED'}),
    cancelAccountLogin: async () => ({status: 'CANCELLED', deviceAuthorization: 'REQUIRED'}),
  }));
  let preparations = 0;
  let ownerClosing = false;
  let sendReply: ((reply: unknown) => void) | null = null;
  let holdOpen = false;
  const commands: any[] = [];
  const consumer = {
    readAccountEntryCapabilities: () => accountEntryCapabilities, readAccountBindingInput: () => ({status: 'UNAVAILABLE_AUTH_PRODUCER'}),
    advanceAccountBindingContext: async () => {}, subscribeInvalidation: () => () => {},
    readSnapshot: async (context: any) => {
      reads++;
      const reply = {context, snapshot: actualView};
      if (holdRead) return new Promise(resolve => {completeRead = () => resolve(reply);});
      return reply;
    },
    execute: async (command: any, context: any) => {
      commands.push(command);
      if (command.type === 'markConversationRead') {
        actualView = {...actualView, viewRevision: `public-read-${commands.length}`,
          conversations: actualView.conversations.map((row: any) => row.id === command.conversationId ? {...row, unreadCount: 0} : row)};
        return {context, result: {kind: 'snapshot', completion: 'read', originalOperationRef: null, snapshot: actualView}};
      }
      if (command.type === 'openConversation' && !holdOpen) {
        actualView = snapshot(context.accountViewRef, command.conversationId);
        return {context, result: {kind: 'snapshot', completion: 'read', originalOperationRef: null, snapshot: actualView}};
      }
      return new Promise(resolve => {sendReply = (result: any) => {
        if (result.kind === 'snapshot') actualView = result.snapshot;
        resolve({context, result});
      };});
    },
  };
  const native = new Proxy({Platform: {OS: 'android'}, useWindowDimensions: () => ({width, fontScale: 1}), Dimensions: {get: () => ({width, fontScale: 1})},
    BackHandler: {addEventListener: (_event: string, callback: () => boolean) => {back = callback; return {remove() {if (back === callback) back = null;}};}},
    AppState: {currentState: 'active', addEventListener: () => ({remove() {}})}, Keyboard: {addListener: () => ({remove() {}})}},
    {get: (value: any, name: string) => value[name] ?? name});
  const compiled = ts.transpileModule(readFileSync(process.env.VEIL_PUBLIC_ROOT_SOURCE ?? new URL('../VeilSocialApp.tsx', import.meta.url), 'utf8'),
    {compilerOptions: {module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true, target: ts.ScriptTarget.ES2022}}).outputText;
  const module = {exports: {} as any};
  const imports = (id: string): any => {
    if (id === 'react') return react;
    if (id === 'react-native') return native;
    if (id === 'react-native-safe-area-context' || id === 'lucide-react-native') return new Proxy({}, {get: (_, key) => key});
    if (id.endsWith('/desktop/DesktopShell')) {
      const nested = {exports: {} as any};
      const source = readFileSync(new URL('./desktop/DesktopShell.tsx', import.meta.url), 'utf8');
      const code = ts.transpileModule(source, {compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.React,esModuleInterop:true,target:ts.ScriptTarget.ES2022}}).outputText;
      new Function('require','module','exports',code)((name:string) => name === 'react-native' ? {...native, StyleSheet:{create:(value:unknown)=>value,hairlineWidth:1}} : imports(name),nested,nested.exports);
      return nested.exports;
    }
    if (id.includes('/desktop/')) return new Proxy({}, {get: (_, key) => String(key).endsWith('Styles') ? {} : key});
    if (id === 'expo-localization') return {getLocales: () => [{languageTag}]};
    if (id === 'expo-secure-store') return {getItemAsync: async () => null, setItemAsync: async () => {}};
    if (id.endsWith('.png')) return id;
    if (id.endsWith('/theme')) return {colors: {}, styles: {}};
    if (id.endsWith('/useProductTheme')) return {useProductTheme: () => ({colors: {}, styles: {}, mode: 'light', preference: 'system', selectAppearance: async () => {}, saveFailed: false})};
    if (id.endsWith('/productController')) return {veilProductController: new Proxy(controller, {get(target, key) {
      if (key === 'activate' || key === 'deactivate') return () => {};
      const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
    }})};
    if (id.endsWith('/nativeConsumer')) return {veilProductNativeConsumer: consumer};
    if (id.endsWith('/ownerLifecycle')) return {ownerLifecycleGate: {...idle, getSnapshot: () => ({...idle.getSnapshot(), selected: ownerClosing})}};
    if (id.endsWith('/accountLogin')) return {accountLoginGate: loginGate};
    if (id.endsWith('/localDeviceSetup')) return {localDeviceSetupGate: {...idle, isRecoveryRequired: () => false, observe: async () => {preparations++; return {status: 'UNAVAILABLE', nativeBoundary: 'REQUIRED', deviceAuthorization: 'REQUIRED'};}}, localAuthenticationGate: idle};
    if (id.endsWith('Panel')) return new Proxy({}, {get: (_, key) => key});
    return require(id.replace('./veil-product/', './'));
  };
  new Function('require', 'module', 'exports', 'setInterval', 'clearInterval', compiled)(imports, module, module.exports,
    (callback: () => void, milliseconds: number) => {assert.ok(milliseconds >= 1000); const id = ++timerSequence; intervals.set(id, callback); return id;},
    (id: number) => {intervals.delete(id);});
  let tree: any;
  const render = () => {
    for (let pass = 0; pass < 8; pass++) {
      dirty = false; cursor = 0; tree = module.exports.default();
      for (const effect of effects.splice(0)) effect();
      if (!dirty) break;
    }
    return tree;
  };
  const all = (predicate: (node: any) => boolean, root = tree): any[] => {
    if (Array.isArray(root)) return root.flatMap(node => all(predicate, node ?? null));
    if (!root || typeof root !== 'object') return [];
    if (typeof root.type === 'function' && root.type.name === 'DesktopRail') return all(predicate, root.type(root.props));
    return [...(predicate(root) ? [root] : []), ...all(predicate, root.props?.children ?? [])];
  };
  const control = (label: string) => {const value = all(node => node.props?.accessibilityLabel === label)[0]; assert.ok(value, label); return value;};
  const tick = async () => {for (let i = 0; i < 8; i++) await Promise.resolve(); render();};
  render();
  return {render, publish, publishSnapshot, all, control, tick, controller, snapshot, commands,
    loginGate,
    preparations: () => preparations,
    closeOwner: () => {ownerClosing = true; render();},
    nextSnapshot: (value: any) => {actualView = value;},
    holdOpens: () => {holdOpen = true;},
    reads: () => reads,
    sample: () => {for (const callback of [...intervals.values()]) callback();},
    timers: () => intervals.size,
    holdReads: () => {holdRead = true;},
    resolveRead: () => {assert.ok(completeRead); completeRead();},
    background: () => {native.AppState.currentState = 'background';},
    foreground: () => {native.AppState.currentState = 'active';},
    back: () => {assert.ok(back); const consumed = back(); render(); return consumed;},
    finish(result: unknown) {assert.ok(sendReply); sendReply(result);},
    input() {return all(node => node.type === 'TextInput' && node.props.multiline)[0];},
    type(body: string) {all(node => node.type === 'TextInput' && node.props.multiline)[0].props.onChangeText(body); render();},
    async open(label: string) {control(label).props.onPress(); await tick();},
  };
}


const searchScreen = (width=1000, available=true) => screen(width, view=>({...view,actions:[...view.actions,...(available?['viewStoredMessage']:[])]}));
const resultLabel='Open message result: A needle in loaded history';
async function find(ui:ReturnType<typeof screen>){ui.control('Search conversations and messages').props.onChangeText('needle');await ui.tick();return ui.control(resultLabel);}
const targetReply=(ui:ReturnType<typeof screen>)=>({kind:'snapshot',completion:'read',originalOperationRef:null,snapshot:{...ui.snapshot(),viewRevision:'PUBLIC-original-read',activeConversationId:'room-a',messageWindow:{mode:'anchored',anchorMessageId:'message-a',hasEarlier:true},messages:[ui.snapshot().messages[0]],actions:['openConversation','viewStoredMessage','sendMessage','reviewRecovery']}});
test('loaded search uses locale-independent case for current query and original navigation',async()=>{
 const prior=String.prototype.toLocaleLowerCase;
 String.prototype.toLocaleLowerCase=function(...args){return prior.call(this,...(args.length?args:['tr']));};
 try {const ui=searchScreen();ui.control('Search conversations and messages').props.onChangeText('I');await ui.tick();
 const hit=ui.control(resultLabel);hit.props.onPress();await ui.tick();assert.equal(ui.commands.at(-1)?.type,'viewStoredMessage');assert.equal(ui.commands.at(-1)?.messageId,'message-a');}
 finally {String.prototype.toLocaleLowerCase=prior;}
});
test('contact directory matches ASCII names under Turkish default locale',async()=>{
 const prior=String.prototype.toLocaleLowerCase;
 String.prototype.toLocaleLowerCase=function(...args){return prior.call(this,...(args.length?args:['tr']));};
 try {
  const ui=screen(1000,v=>({...v,contacts:[{id:'public-c1',peerAccountId:'public-peer-1',displayName:'ISTANBUL',publicIdentifier:'PUBLIC-ID',conversationId:null},{id:'public-c2',peerAccountId:'public-peer-2',displayName:'中文联系人',publicIdentifier:'ISTANBUL-IDENTIFIER',conversationId:null}]}));
  await ui.open('Friends');ui.control('Search friends').props.onChangeText('istanbul');ui.render();
  assert.equal(ui.all(n=>n.props?.accessibilityLabel==='View contact: ISTANBUL').length,1);
  assert.equal(ui.all(n=>n.props?.accessibilityLabel==='View contact: 中文联系人').length,1);
  assert.equal(ui.reads(),0);assert.equal(ui.commands.length,0);
 } finally {String.prototype.toLocaleLowerCase=prior;}
});
test('contact local filter preserves Chinese and rejects a stale account callback',async()=>{
 const ui=screen(1000,v=>({...v,contacts:[{id:'public-c1',peerAccountId:'public-peer-1',displayName:'中文联系人',publicIdentifier:'public-id',conversationId:null}]}));
 await ui.open('Friends');const old=ui.control('Search friends');old.props.onChangeText('中文');ui.render();
 assert.equal(ui.all(n=>n.props?.accessibilityLabel==='View contact: 中文联系人').length,1);
 ui.publish('other-public-account');ui.render();old.props.onChangeText('stale-search');ui.render();
 assert.notEqual(ui.control('Search friends').props.value,'stale-search');assert.equal(ui.reads(),0);assert.equal(ui.commands.length,0);
});
test('a stale contact search callback after leaving the page cannot overwrite the query',async()=>{
 const ui=screen(1000,v=>({...v,contacts:[{id:'public-c1',peerAccountId:'public-peer-1',displayName:'中文联系人',publicIdentifier:'public-id',conversationId:null}]}));
 await ui.open('Friends');const old=ui.control('Search friends');old.props.onChangeText('中文');ui.render();await ui.open('Chats');
 old.props.onChangeText('stale-search');ui.render();await ui.open('Friends');
 assert.notEqual(ui.control('Search friends').props.value,'stale-search');assert.equal(ui.reads(),0);assert.equal(ui.commands.length,0);
});
test('request list offers a local search without starting a native request',async()=>{
 const ui=screen(1000,v=>({...v,contactRequests:[{id:'public-r1',peerAccountId:'public-p1',displayName:'ISTANBUL',publicIdentifier:'public-one',direction:'incoming'},{id:'public-r2',peerAccountId:'public-p2',displayName:'中文请求',publicIdentifier:'PUBLIC-TWO',direction:'outgoing'}]}));
 await ui.open('Friends');await ui.open('Friend requests');assert.ok(ui.control('Search friend requests'));assert.equal(ui.reads(),0);assert.equal(ui.commands.length,0);
});
test('request search filters both directions by name or public identifier and distinguishes empty results',async()=>{
 const prior=String.prototype.toLocaleLowerCase;String.prototype.toLocaleLowerCase=function(...args){return prior.call(this,...(args.length?args:['tr']));};
 try {
  const ui=screen(1000,v=>({...v,contactRequests:[{id:'public-r1',peerAccountId:'public-p1',displayName:'ISTANBUL',publicIdentifier:'first',direction:'incoming'},{id:'public-r2',peerAccountId:'public-p2',displayName:'中文请求',publicIdentifier:'ISTANBUL-IDENTIFIER',direction:'outgoing'}]}));
  await ui.open('Friends');await ui.open('Friend requests');const input=ui.control('Search friend requests');
  assert.ok(ui.control('View request: ISTANBUL'));assert.ok(ui.control('View request: 中文请求'));
  input.props.onChangeText('istanbul');ui.render();assert.ok(ui.control('View request: ISTANBUL'));assert.ok(ui.control('View request: 中文请求'));
  ui.control('Search friend requests').props.onChangeText('中文');ui.render();assert.equal(ui.all(n=>n.props?.accessibilityLabel==='View request: ISTANBUL').length,0);assert.ok(ui.control('View request: 中文请求'));
  ui.control('Search friend requests').props.onChangeText('no-such');ui.render();assert.ok(ui.all(n=>n.type==='Text'&&n.props?.children?.includes('No requests match this search.')).length);assert.equal(ui.reads(),0);assert.equal(ui.commands.length,0);
 }finally{String.prototype.toLocaleLowerCase=prior;}
});
test('empty requests remain distinct from a query with no matches',async()=>{
 const ui=screen();await ui.open('Friends');await ui.open('Friend requests');ui.control('Search friend requests').props.onChangeText('x');ui.render();
 assert.ok(ui.all(n=>n.type==='Text'&&n.props?.children?.includes('No friend requests.')).length);assert.equal(ui.all(n=>n.type==='Text'&&n.props?.children?.includes('No requests match this search.')).length,0);assert.equal(ui.reads(),0);assert.equal(ui.commands.length,0);
});
test('request search rejects stale page and account callbacks',async()=>{
 for(const boundary of ['page','account'] as const){const ui=screen(1000,v=>({...v,contactRequests:[{id:'public-r1',peerAccountId:'public-p1',displayName:'Public request',publicIdentifier:null,direction:'incoming'}]}));await ui.open('Friends');await ui.open('Friend requests');const old=ui.control('Search friend requests');old.props.onChangeText('Public');ui.render();
  if(boundary==='page'){await ui.open('Back');old.props.onChangeText('stale');ui.render();await ui.open('Friend requests');assert.notEqual(ui.control('Search friend requests').props.value,'stale');}
  else {ui.publish('other-account');ui.render();old.props.onChangeText('stale');ui.render();if (!ui.all(n=>n.props?.accessibilityLabel==='Search friend requests').length) await ui.open('Friend requests');assert.notEqual(ui.control('Search friend requests').props.value,'stale');}
  assert.equal(ui.reads(),0);assert.equal(ui.commands.length,0);
 }
});
test('request search exposes localized accessible names',async()=>{
 for(const [tag,requests,label] of [['zh','好友请求','搜索好友请求'],['zh-TW','好友請求','搜尋好友請求']] as const){
  const ui=screen(1000,v=>v,undefined,tag);await ui.open('好友');await ui.open(requests);assert.ok(ui.control(label));assert.equal(ui.reads(),0);assert.equal(ui.commands.length,0);
 }
});
test('request search keeps a text event across a same-account view refresh',async()=>{
 const ui=screen(1000,v=>({...v,contactRequests:[{id:'public-r1',peerAccountId:'public-p1',displayName:'Public request',publicIdentifier:null,direction:'incoming'}]}));
 await ui.open('Friends');await ui.open('Friend requests');const input=ui.control('Search friend requests');input.props.onChangeText('Pub');ui.render();
 const old=ui.control('Search friend requests');const view=ui.snapshot();ui.publishSnapshot({...view,viewRevision:'public-refreshed',contactRequests:[...view.contactRequests,{id:'public-r2',peerAccountId:'public-p2',displayName:'Another request',publicIdentifier:null,direction:'incoming'}]});
 old.props.onChangeText('Public');ui.render();assert.equal(ui.control('Search friend requests').props.value,'Public');assert.equal(ui.reads(),0);assert.equal(ui.commands.length,0);
});
test('request search rejects delayed input in background or request details',async()=>{
 for(const boundary of ['background','details'] as const){
  const ui=screen(1000,v=>({...v,contactRequests:[{id:'public-r1',peerAccountId:'public-p1',displayName:'Public request',publicIdentifier:null,direction:'incoming'}]}));
  await ui.open('Friends');await ui.open('Friend requests');const old=ui.control('Search friend requests');old.props.onChangeText('Public');ui.render();
  if(boundary==='background'){ui.background();old.props.onChangeText('stale');ui.foreground();ui.render();}
  else {await ui.open('View request: Public request');old.props.onChangeText('stale');ui.render();await ui.open('Back');}
  assert.equal(ui.control('Search friend requests').props.value,'Public');assert.equal(ui.reads(),0);assert.equal(ui.commands.length,0);
 }
});
