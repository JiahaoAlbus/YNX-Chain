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
test('a loaded search result opens that original instead of the latest room window',async()=>{const ui=searchScreen();ui.type('Keep draft');const button=await find(ui);button.props.onPress();await ui.tick();assert.deepEqual(ui.commands.at(-1),{type:'viewStoredMessage',viewRevision:'public-view',conversationId:'room-a',messageId:'message-a'});ui.finish(targetReply(ui));await ui.tick();assert.equal(ui.input().props.value,'Keep draft');assert.ok(ui.control('Return to latest messages'));assert.equal(ui.commands.filter(x=>['sendMessage','markConversationRead','openConversation'].includes(x.type)).length,0);});
test('loaded search requires the real original-read capability',async()=>{const ui=searchScreen(1000,false);const button=await find(ui);assert.equal(button.props.disabled,true);button.props.onPress();await ui.tick();assert.equal(ui.commands.length,0);});
test('ordinary room entry still uses its ordinary latest-window command',async()=>{const ui=searchScreen();await ui.open('Room A');assert.deepEqual(ui.commands.at(-1),{type:'openConversation',viewRevision:'public-view',conversationId:'room-a'});});
test('phone loaded search opens the original in the conversation pane',async()=>{const ui=searchScreen(400);const button=await find(ui);button.props.onPress();await ui.tick();assert.equal(ui.commands.at(-1)?.type,'viewStoredMessage');ui.finish(targetReply(ui));await ui.tick();assert.ok(ui.input());assert.ok(ui.control('Return to latest messages'));});
test('old loaded-result callbacks cannot read after leaving or losing their original view',async()=>{for(const change of ['navigation','background','closing','account','view']as const){const ui=searchScreen();const old=await find(ui);if(change==='navigation')await ui.open('Friends');if(change==='background')ui.background();if(change==='closing')ui.closeOwner();if(change==='account')ui.publish('other-public-account');if(change==='view')ui.publishSnapshot({...ui.snapshot(),viewRevision:'another-view'});ui.render();old.props.onPress();await ui.tick();assert.equal(ui.commands.length,0,change);}});
test('a loaded-result read cannot be duplicated while pending',async()=>{const ui=searchScreen();const button=await find(ui);button.props.onPress();button.props.onPress();await ui.tick();assert.equal(ui.commands.length,1);assert.equal(ui.commands[0].type,'viewStoredMessage');ui.finish(targetReply(ui));await ui.tick();});
test('a late original result never takes the user back from Friends',async()=>{const ui=searchScreen();const button=await find(ui);button.props.onPress();await ui.tick();assert.equal(ui.commands[0].type,'viewStoredMessage');await ui.open('Friends');ui.finish(targetReply(ui));await ui.tick();assert.equal(ui.input(),undefined);assert.equal(ui.controller.getSnapshot().pending.length,0);});
test('an unavailable loaded original keeps the unsent draft and performs no write',async()=>{const ui=searchScreen();ui.type('Keep after failed lookup');const button=await find(ui);button.props.onPress();await ui.tick();assert.equal(ui.commands[0].type,'viewStoredMessage');ui.finish({kind:'error',code:'UNAVAILABLE'});await ui.tick();assert.equal(ui.input().props.value,'Keep after failed lookup');assert.equal(ui.commands.filter(x=>['sendMessage','markConversationRead'].includes(x.type)).length,0);});

test('an old search-hit callback cannot reopen a result after the query changes',async()=>{const ui=searchScreen();const old=await find(ui);ui.control('Search conversations and messages').props.onChangeText('different query');await ui.tick();old.props.onPress();await ui.tick();assert.equal(ui.commands.length,0);});
test('a result finishing after a new search does not force phone navigation',async()=>{const ui=searchScreen(400);const button=await find(ui);button.props.onPress();await ui.tick();assert.equal(ui.commands[0].type,'viewStoredMessage');ui.control('Search conversations and messages').props.onChangeText('different query');await ui.tick();ui.finish(targetReply(ui));await ui.tick();assert.equal(ui.input(),undefined);assert.equal(ui.control('Search conversations and messages').props.value,'different query');});
test('a latest-window response cannot be presented as the selected original',async()=>{const ui=searchScreen(400);const button=await find(ui);button.props.onPress();await ui.tick();assert.equal(ui.commands[0].type,'viewStoredMessage');ui.finish({kind:'snapshot',completion:'read',originalOperationRef:null,snapshot:{...ui.snapshot(),viewRevision:'PUBLIC-wrong-latest',messages:[ui.snapshot().messages[1]]}});await ui.tick();assert.equal(ui.input(),undefined);assert.equal(ui.commands.length,1);});
