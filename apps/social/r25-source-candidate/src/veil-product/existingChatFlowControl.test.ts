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

test('PUBLIC original login observation and existing contact message recovery flow',async()=>{
 const ui=screen(390,v=>({...v,contacts:[{id:'public-contact-a',peerAccountId:'public-peer-a',displayName:'Public contact',publicIdentifier:'public-peer',conversationId:'room-a'}],actions:[...v.actions,'loadDraft','saveDraft']}));
 const login=await ui.loginGate.execute('begin','newIdentityFirstDevice',1000);assert.equal(login.status,'AWAIT_CALLBACK');assert.equal(login.deviceAuthorization,'REQUIRED');
 await ui.open('Friends');await ui.open('View contact: Public contact');await ui.open('Chat with Public contact');assert.equal(ui.commands[0]?.type,'openConversation');assert.equal(ui.commands[0]?.conversationId,'room-a');assert.equal(ui.commands[1]?.type,'loadDraft');ui.finish(readResult('','7'));await ui.tick();
 ui.type('PUBLIC unsent original');await ui.flushAutosave();assert.equal(ui.commands.at(-1)?.type,'saveDraft');assert.equal(ui.commands.at(-1)?.draftRevision,'7');ui.finish(stored('PUBLIC unsent original','8'));await ui.tick();assert.equal(ui.input().props.value,'PUBLIC unsent original');await ui.open('Send');assert.equal(ui.commands.filter(x=>x.type==='sendMessage').length,1);ui.finish({kind:'pending',disposition:'unknown',originalOperationRef:'PUBLIC-original-event'});await ui.tick();assert.equal(ui.input().props.value,'PUBLIC unsent original');
 ui.nextSnapshot({...ui.snapshot(),actions:['openConversation','sendMessage','reviewRecovery','loadDraft','saveDraft'],recoveries:[{originalOperationRef:'PUBLIC-original-event',label:'Original',state:'unknown'}]});await ui.open('Check send status');assert.equal(ui.commands.at(-1)?.type,'reviewRecovery');assert.equal(ui.commands.at(-1)?.originalOperationRef,'PUBLIC-original-event');ui.finish({kind:'originalReview',originalOperationRef:'PUBLIC-original-event',resolution:'unresolved',nextStep:'review-only',eventObservation:'present'});await ui.tick();assert.equal(ui.input().props.value,'PUBLIC unsent original');assert.equal(ui.commands.filter(x=>x.type==='sendMessage').length,1);assert.equal(ui.controller.getSnapshot().pending[0]?.originalOperationRef,'PUBLIC-original-event');
 const current=ui.snapshot();ui.publishSnapshot({...current,viewRevision:'PUBLIC-received',messages:[...current.messages,{id:'PUBLIC-received-id',conversationId:'room-a',senderLabel:'Public peer',body:'PUBLIC incoming',direction:'incoming',submission:'confirmed',delivery:'unconfirmed',attachments:[]}]});await ui.tick();assert.ok(ui.all(n=>n.type==='Text'&&n.props?.children?.includes('PUBLIC incoming')).length);assert.equal(ui.input().props.value,'PUBLIC unsent original');assert.equal(ui.commands.filter(x=>x.type==='sendMessage').length,1);assert.equal(ui.controller.getSnapshot().pending[0]?.originalOperationRef,'PUBLIC-original-event');
});
