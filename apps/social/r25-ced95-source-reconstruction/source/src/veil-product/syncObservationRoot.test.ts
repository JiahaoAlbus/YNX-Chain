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
function screen(width = 1000, customize: (view: any) => any = value => value, loginOriginal: unknown = {version: 1, scope: 'PROCESS', originalState: 'ABSENT', originalCase: null, status: 'UNAVAILABLE', deviceAuthorization: 'REQUIRED'}, languageTag = 'en', platform = 'android', realLifecycle = false) {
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
  const timeouts = new Map<number, () => void>();
  let timerSequence = 0, reads = 0, keyboardDismisses = 0;
  let back: (() => boolean) | null = null; let appChange: ((state:string)=>void)|null=null;
  let holdRead = false, completeRead: (() => void) | null = null, failRead: (() => void) | null = null;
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
      if (holdRead) return new Promise((resolve, reject) => {completeRead = () => resolve(reply); failRead = () => reject(new Error('PUBLIC read failure'));});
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
  const native = new Proxy({Platform: {OS: platform}, useWindowDimensions: () => ({width, fontScale: 1}), Dimensions: {get: () => ({width, fontScale: 1})},
    BackHandler: {addEventListener: (_event: string, callback: () => boolean) => {back = callback; return {remove() {if (back === callback) back = null;}};}},
    AppState: {currentState: 'active', addEventListener: (_event:string,cb:(state:string)=>void) => {appChange=cb;return {remove(){appChange=null;}};}}, Keyboard: {addListener: () => ({remove() {}}), dismiss: () => {keyboardDismisses++;}}},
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
      if ((key === 'activate' || key === 'deactivate') && !realLifecycle) return () => {};
      const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
    }})};
    if (id.endsWith('/nativeConsumer')) return {veilProductNativeConsumer: consumer};
    if (id.endsWith('/ownerLifecycle')) return {ownerLifecycleGate: {...idle, getSnapshot: () => ({...idle.getSnapshot(), selected: ownerClosing})}};
    if (id.endsWith('/accountLogin')) return {accountLoginGate: loginGate};
    if (id.endsWith('/localDeviceSetup')) return {localDeviceSetupGate: {...idle, isRecoveryRequired: () => false, observe: async () => {preparations++; return {status: 'UNAVAILABLE', nativeBoundary: 'REQUIRED', deviceAuthorization: 'REQUIRED'};}}, localAuthenticationGate: idle};
    if (id.endsWith('Panel')) return new Proxy({}, {get: (_, key) => key});
    return require(id.replace('./veil-product/', './'));
  };
  const documentListeners = new Map<string, (event: any) => void>();
  const fakeDocument = {addEventListener: (name: string, callback: (event: any) => void) => documentListeners.set(name, callback), removeEventListener: (name: string, callback: (event: any) => void) => {if (documentListeners.get(name) === callback) documentListeners.delete(name);}};
  let focused = false, searchFocusCount = 0;
  new Function('require', 'module', 'exports', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'document', compiled)(imports, module, module.exports,
    (callback: () => void, milliseconds: number) => {assert.ok(milliseconds >= 1000); const id = ++timerSequence; intervals.set(id, callback); return id;},
    (id: number) => {intervals.delete(id);},
    (callback: () => void, milliseconds: number) => {assert.ok(milliseconds >= 250); const id = ++timerSequence; timeouts.set(id, callback); return id;},
    (id: number) => {timeouts.delete(id);}, fakeDocument);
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
    focusReadQuery() {focused = false; control('Local message query').props.ref.current = {isFocused: () => true};},
    focusComposer(value = true) {focused = value; const input = all(node => node.type === 'TextInput' && node.props.multiline)[0]; assert.ok(input?.props.ref); input.props.ref.current = {isFocused: () => focused};},
    attachSearchFocus() {control('Search conversations and messages').props.ref.current = {focus: () => {searchFocusCount++;}};},
    searchFocusCount: () => searchFocusCount,
    keyboardDismisses: () => keyboardDismisses,
    composition(active: boolean) {documentListeners.get(active ? 'compositionstart' : 'compositionend')?.({});},
    keydown(patch: Record<string, unknown> = {}) {const event = {key: 'Enter', keyCode: 13, repeat: false, isComposing: false, defaultPrevented: false, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false, ...patch, preventDefault() {this.defaultPrevented = true;}}; documentListeners.get('keydown')?.(event); render(); return event.defaultPrevented;},
    async flushAutosave() {for(const [id, callback] of [...timeouts]) {timeouts.delete(id);callback();}await tick();},
    autosaveTimers: () => timeouts.size,
    loginGate,
    preparations: () => preparations,
    closeOwner: () => {ownerClosing = true; render();},
    nextSnapshot: (value: any) => {actualView = value;},
    holdOpens: () => {holdOpen = true;},
    reads: () => reads,
    sample: () => {for (const callback of [...intervals.values()]) callback();},
    timers: () => intervals.size,
    holdReads: () => {holdRead = true;},
    resumeReads: () => {holdRead = false;},
    rejectRead: () => {assert.ok(failRead); failRead();},
    resolveRead: () => {assert.ok(completeRead); completeRead();},
    transition: (state:string) => {native.AppState.currentState=state;appChange?.(state);render();},
    background: () => {native.AppState.currentState = 'background';},
    foreground: () => {native.AppState.currentState = 'active'; render();},
    back: () => {assert.ok(back); const consumed = back(); render(); return consumed;},
    finish(result: unknown) {assert.ok(sendReply); sendReply(result);},
    input() {return all(node => node.type === 'TextInput' && node.props.multiline)[0];},
    type(body: string) {all(node => node.type === 'TextInput' && node.props.multiline)[0].props.onChangeText(body); render();},
    async open(label: string) {control(label).props.onPress(); await tick();},
  };
}


const draftScreen=(width=1000)=>screen(width,v=>({...v,actions:[...v.actions,'loadDraft','saveDraft']}));
const readResult=(body='Protected original',revision='7')=>({kind:'draft',conversationId:'room-a',draftRevision:revision,body,replyToMessageId:null,completion:'read',originalOperationRef:null});
const stored=(body:string,revision='8')=>({...readResult(body,revision),completion:'stored'});
async function loaded(body='Protected original'){const ui=draftScreen();assert.equal(ui.commands[0]?.type,'loadDraft');ui.finish(readResult(body));await ui.tick();return ui;}

test('actual root shows last temporary sync and later completed observation without dispatching a command',async()=>{const ui=screen(1000,v=>({...v,lastSyncObservation:'TEMPORARY_FAILURE'}));const initialReads=ui.reads();assert.ok(ui.all(n=>n.type==='Text'&&n.props.children.includes('The last sync was temporarily unavailable. Saved messages remain; a later refresh can check again.')).length);ui.publishSnapshot({...ui.snapshot(),lastSyncObservation:'COMPLETED'});await ui.tick();assert.ok(ui.all(n=>n.type==='Text'&&n.props.children.includes('The last sync response was received. This does not confirm current service connectivity or delivery.')).length);assert.equal(ui.commands.length,0);assert.equal(ui.reads(),initialReads);});
test('missing legacy sync observation is unknown, not success',async()=>{const ui=screen(1000);const value=ui.controller.getSnapshot().snapshot;assert.equal(value?.kind,'AUTHORIZED');if(value?.kind==='AUTHORIZED')assert.equal(value.lastSyncObservation,'UNKNOWN');assert.ok(ui.all(n=>n.type==='Text'&&n.props.children.includes('The latest sync result is not known in this session.')).length);assert.equal(ui.commands.length,0);});

test('sync observation boundary rejects invalid value and accessor without evaluating it',async()=>{const ui=screen(1000);const {decodeSnapshotReply,ownCallContext}=await import('./productBoundary');const context=ownCallContext({callId:9,epoch:1,action:'readSnapshot',accountViewRef:null,viewRevision:null});const snapshot=ui.snapshot();for(const value of ['ONLINE',null,1])assert.throws(()=>decodeSnapshotReply({context,snapshot:{...snapshot,lastSyncObservation:value}},context));let touched=false;assert.throws(()=>decodeSnapshotReply({context,snapshot:{...snapshot,get lastSyncObservation(){touched=true;return 'COMPLETED'}}},context));assert.equal(touched,false);});

test('history page observation is distinct from sync and does not dispatch extra work',async()=>{const ui=screen(1000,v=>({...v,lastSyncObservation:'COMPLETED',lastHistoryObservation:'TEMPORARY_FAILURE'}));const reads=ui.reads();assert.ok(ui.all(n=>n.type==='Text'&&n.props.children.includes('An account history page is temporarily unavailable. It may belong to another conversation; a later refresh can check it.')).length);assert.ok(ui.all(n=>n.type==='Text'&&n.props.children.includes('The last sync response was received. This does not confirm current service connectivity or delivery.')).length);ui.publishSnapshot({...ui.snapshot(),lastSyncObservation:'COMPLETED',lastHistoryObservation:'RESPONSE_RECEIVED'});await ui.tick();assert.ok(ui.all(n=>n.type==='Text'&&n.props.children.includes('An account history page response was received; its history boundary may still be incomplete.')).length);assert.equal(ui.commands.length,0);assert.equal(ui.reads(),reads);});
test('legacy history observation is unknown and invalid values are rejected',async()=>{const ui=screen(1000);const {decodeSnapshotReply,ownCallContext}=await import('./productBoundary');const context=ownCallContext({callId:9,epoch:1,action:'readSnapshot',accountViewRef:null,viewRevision:null});const snapshot=ui.snapshot();const parsed=decodeSnapshotReply({context,snapshot},context);assert.equal(parsed.kind,'AUTHORIZED');if(parsed.kind==='AUTHORIZED')assert.equal(parsed.lastHistoryObservation,'UNKNOWN');assert.ok(ui.all(n=>n.type==='Text'&&n.props.children.includes('The account history page status is unknown in this session.')).length);for(const value of ['COMPLETED','ONLINE',null,1])assert.throws(()=>decodeSnapshotReply({context,snapshot:{...snapshot,lastHistoryObservation:value}},context));let touched=false;assert.throws(()=>decodeSnapshotReply({context,snapshot:{...snapshot,get lastHistoryObservation(){touched=true;return 'RESPONSE_RECEIVED'}}},context));assert.equal(touched,false);});

test('history page message is account scoped when another conversation is displayed',async()=>{const ui=screen(1000,v=>({...v,lastSyncObservation:'COMPLETED',lastHistoryObservation:'TEMPORARY_FAILURE'}));const reads=ui.reads();ui.publish('public-account','room-b');await ui.tick();const current=ui.controller.getSnapshot().snapshot;assert.equal(current?.kind,'AUTHORIZED');if(current?.kind==='AUTHORIZED')assert.equal(current.activeConversationId,'room-b');assert.ok(ui.all(n=>n.type==='Text'&&n.props.children.includes('An account history page is temporarily unavailable. It may belong to another conversation; a later refresh can check it.')).length);assert.equal(ui.commands.length,0);assert.equal(ui.reads(),reads);});

test('account switch replaces the previous account history observation without new work',async()=>{const ui=screen(1000,v=>({...v,lastHistoryObservation:'TEMPORARY_FAILURE'}));const reads=ui.reads();const next={...ui.snapshot('public-account-b','room-b'),lastHistoryObservation:'UNKNOWN'};ui.publishSnapshot(next);await ui.tick();assert.ok(ui.all(n=>n.type==='Text'&&n.props.children.includes('The account history page status is unknown in this session.')).length);assert.equal(ui.all(n=>n.type==='Text'&&n.props.children.includes('An account history page is temporarily unavailable. It may belong to another conversation; a later refresh can check it.')).length,0);assert.equal(ui.commands.length,0);assert.equal(ui.reads(),reads);});
test('late history observation from a backgrounded read does not replace the next conversation',async()=>{const ui=screen(1000,v=>({...v,lastHistoryObservation:'TEMPORARY_FAILURE'}),undefined,'en','android',true);await ui.tick();const initial=ui.reads();ui.nextSnapshot({...ui.snapshot(),lastHistoryObservation:'RESPONSE_RECEIVED'});ui.holdReads();ui.sample();await ui.tick();assert.equal(ui.reads(),initial+1);ui.transition('background');ui.resumeReads();ui.resolveRead();await ui.tick();const held=ui.controller.getSnapshot().snapshot;if(held?.kind==='AUTHORIZED')assert.notEqual(held.lastHistoryObservation,'RESPONSE_RECEIVED');ui.nextSnapshot({...ui.snapshot('public-account','room-b'),lastHistoryObservation:'UNKNOWN'});ui.transition('active');await ui.tick();const current=ui.controller.getSnapshot().snapshot;assert.equal(current?.kind,'AUTHORIZED');if(current?.kind==='AUTHORIZED'){assert.equal(current.activeConversationId,'room-b');assert.equal(current.lastHistoryObservation,'UNKNOWN');}assert.equal(ui.commands.length,0);});

test('confirmed account read limit changes from waiting to elapsed without sending a command',async()=>{const ui=screen(1000,v=>({...v,lastSyncObservation:'RATE_WAITING',lastHistoryObservation:'RATE_WAITING'}));const reads=ui.reads();assert.ok(ui.all(n=>n.type==='Text'&&n.props.children.includes('The server asked this session to wait before reading again.')).length);assert.ok(ui.all(n=>n.type==='Text'&&n.props.children.includes('An account history read is waiting after a server limit; it may concern another conversation.')).length);ui.publishSnapshot({...ui.snapshot(),lastSyncObservation:'RATE_READY',lastHistoryObservation:'RATE_READY'});await ui.tick();assert.ok(ui.all(n=>n.type==='Text'&&n.props.children.includes('The waiting period observed in this session has elapsed. A later refresh can check again.')).length);assert.ok(ui.all(n=>n.type==='Text'&&n.props.children.includes('The account history wait observed in this session has elapsed. A later refresh can check again.')).length);assert.equal(ui.commands.length,0);assert.equal(ui.reads(),reads);});
test('rate-limit notices are localized and an unknown next snapshot clears them',async()=>{for(const [locale,waiting] of [['zh-Hans','服务器要求此会话在再次读取前等待。'],['zh-Hant','伺服器要求此工作階段在再次讀取前等待。']] as const){const ui=screen(1000,v=>({...v,lastSyncObservation:'RATE_WAITING'}),undefined,locale);assert.ok(ui.all(n=>n.type==='Text'&&n.props.children.includes(waiting)).length);ui.publishSnapshot({...ui.snapshot(),lastSyncObservation:'UNKNOWN'});await ui.tick();assert.equal(ui.all(n=>n.type==='Text'&&n.props.children.includes(waiting)).length,0);assert.equal(ui.commands.length,0);}});


test('a partial sync reports remaining history without starting a read or claiming completion',async()=>{const ui=screen(1000,v=>({...v,lastSyncObservation:'PARTIAL'}));const reads=ui.reads();assert.ok(ui.all(n=>n.type==='Text'&&n.props.children.includes('A sync response was received; some history remains to be filled or processed.')).length);assert.equal(ui.commands.length,0);assert.equal(ui.reads(),reads);});

test('account switch keeps both unknown captions readable without announcing placeholder results',async()=>{
  const ui=screen();
  const before=ui.reads();
  const sync='The latest sync result is not known in this session.';
  const history='The account history page status is unknown in this session.';
  for(const value of [undefined,'NOT_OBSERVED','UNKNOWN']){
    const defaults=ui.snapshot('public-b','room-b');
    ui.publishSnapshot(value===undefined?defaults:{...defaults,lastSyncObservation:value,lastHistoryObservation:value});
    await ui.tick();
    const captions=ui.all(n=>n.type==='Text'&&(n.props.children.includes(sync)||n.props.children.includes(history)));
    assert.equal(captions.length,2);
    assert.deepEqual(captions.filter(n=>n.props.accessibilityLiveRegion==='polite').map(n=>n.props.children[0]),[]);
    const view=ui.controller.getSnapshot().snapshot;
    assert.ok(view?.kind==='AUTHORIZED');
    assert.equal(view.lastSyncObservation,value??'UNKNOWN');
    assert.equal(view.lastHistoryObservation,value??'UNKNOWN');
  }
  assert.equal(ui.reads(),before);
  assert.deepEqual(ui.commands,[]);
});

test('only actual sync and history observations announce, including independent changes',async()=>{
  const ui=screen();
  const before=ui.reads();
  for(const [sync,history] of [
    ['TEMPORARY_FAILURE','UNKNOWN'],['UNKNOWN','RESPONSE_RECEIVED'],['RATE_WAITING','RATE_WAITING'],
    ['RATE_READY','RATE_READY'],['PARTIAL','TEMPORARY_FAILURE'],['COMPLETED','NOT_OBSERVED'],
  ] as const){
    ui.publishSnapshot({...ui.snapshot(),lastSyncObservation:sync,lastHistoryObservation:history});
    await ui.tick();
    const live=ui.all(n=>n.type==='Text'&&n.props.accessibilityLiveRegion==='polite');
    assert.equal(live.length,Number(sync!=='UNKNOWN')+Number(history!=='UNKNOWN'&&history!=='NOT_OBSERVED'));
    assert.ok(live.every(n=>!/(unknown in this session|not known in this session)/.test(n.props.children.join(''))));
  }
  assert.equal(ui.reads(),before);
  assert.deepEqual(ui.commands,[]);
});
