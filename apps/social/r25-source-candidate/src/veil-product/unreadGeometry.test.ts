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
function screen(width = 1000, customize: (view: any) => any = value => value, loginOriginal: unknown = {version: 1, scope: 'PROCESS', originalState: 'ABSENT', originalCase: null, status: 'UNAVAILABLE', deviceAuthorization: 'REQUIRED'}, languageTag = 'en', autoViewStored = false, loginOutcome = 'AWAIT_CALLBACK') {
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
  let timerSequence = 0, reads = 0;
  let back: (() => boolean) | null = null;
  let failNextRead = false;
  let holdRead = false, completeRead: (() => void) | null = null, rejectRead: (() => void) | null = null;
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
    beginAccountLogin: async () => ({status: loginOutcome, deviceAuthorization: 'REQUIRED'}),
    observeAccountLogin: async () => ({status: 'AWAIT_CALLBACK', deviceAuthorization: 'REQUIRED'}),
    cancelAccountLogin: async () => ({status: 'CANCELLED', deviceAuthorization: 'REQUIRED'}),
  }));
  let realDeactivation = false;
  let preparations = 0;
  let setupUncertain = false;
  let ownerClosing = false;
  let sendReply: ((reply: unknown) => void) | null = null, rejectExecute: (() => void) | null = null;
  let holdOpen = false;
  const commands: any[] = [];
  const consumer = {
    readAccountEntryCapabilities: () => accountEntryCapabilities, readAccountBindingInput: () => ({status: 'UNAVAILABLE_AUTH_PRODUCER'}),
    advanceAccountBindingContext: async () => {}, subscribeInvalidation: () => () => {},
    readSnapshot: async (context: any) => {
      reads++;
      if (failNextRead) { failNextRead = false; throw new Error('controlled read failure'); }
      const reply = {context, snapshot: actualView};
      if (holdRead) return new Promise((resolve,reject) => {completeRead = () => resolve(reply); rejectRead = () => reject(new Error('controlled read failure'));});
      return reply;
    },
    execute: async (command: any, context: any) => {
      commands.push(command);
      if (command.type === 'markConversationRead') {
        actualView = {...actualView, viewRevision: `public-read-${commands.length}`,
          conversations: actualView.conversations.map((row: any) => row.id === command.conversationId ? {...row, unreadCount: 0} : row)};
        return {context, result: {kind: 'snapshot', completion: 'read', originalOperationRef: null, snapshot: actualView}};
      }
      if (command.type === 'viewStoredMessage' && autoViewStored && !holdOpen) {
        const current = snapshot(context.accountViewRef, command.conversationId);
        const rows = current.messages.filter((item:any)=>item.conversationId===command.conversationId);
        const end = rows.findIndex((item:any)=>item.id===command.messageId); assert.ok(end>=0);
        actualView = {...current,messages:rows.slice(0,end+1),actions:current.actions.filter((action:string)=>action!=='markConversationRead'),messageWindow:{mode:'anchored',anchorMessageId:command.messageId,hasEarlier:false}};
        return {context,result:{kind:'snapshot',completion:'read',originalOperationRef:null,snapshot:actualView}};
      }
      if (command.type === 'openConversation' && !holdOpen) {
        actualView = snapshot(context.accountViewRef, command.conversationId);
        return {context, result: {kind: 'snapshot', completion: 'read', originalOperationRef: null, snapshot: actualView}};
      }
      return new Promise((resolve,reject) => {rejectExecute = () => reject(new Error('controlled execute failure')); sendReply = (result: any) => {
        if (result.kind === 'snapshot') actualView = result.snapshot;
        resolve({context, result});
      };});
    },
  };
  let fontScale = 1, height = 800;
  const native = new Proxy({Platform: {OS: 'android'}, useWindowDimensions: () => ({width, height, fontScale}), Dimensions: {get: () => ({width, height, fontScale})},
    BackHandler: {addEventListener: (_event: string, callback: () => boolean) => {back = callback; return {remove() {if (back === callback) back = null;}};}},
    AppState: {currentState: 'active', addEventListener: () => ({remove() {}})}, Keyboard: {dismiss() {}, addListener: () => ({remove() {}})}},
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
    if (id.endsWith('/useProductTheme')) return {useProductTheme: () => ({colors: {}, styles: {}, mode: 'light', preference: 'system', selectAppearance: async () => {}})};
    if (id.endsWith('/productController')) return {veilProductController: new Proxy(controller, {get(target, key) {
      if (key === 'activate') return () => {};
      if (key === 'deactivate') return () => {if (realDeactivation) target.deactivate();};
      const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
    }})};
    if (id.endsWith('/nativeConsumer')) return {veilProductNativeConsumer: consumer};
    if (id.endsWith('/ownerLifecycle')) return {ownerLifecycleGate: {...idle, getSnapshot: () => ({...idle.getSnapshot(), selected: ownerClosing})}};
    if (id.endsWith('/accountLogin')) return {accountLoginGate: loginGate};
    if (id.endsWith('/localDeviceSetup')) return {localDeviceSetupGate: {...idle, isRecoveryRequired: () => setupUncertain, observe: async () => {preparations++; return {status: 'UNAVAILABLE', nativeBoundary: 'REQUIRED', deviceAuthorization: 'REQUIRED'};}}, localAuthenticationGate: idle};
    if (id.endsWith('Panel')) return new Proxy({}, {get: (_, key) => key});
    return require(id.replace('./veil-product/', './'));
  };
  new Function('require', 'module', 'exports', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', compiled)(imports, module, module.exports,
    (callback: () => void, milliseconds: number) => {assert.ok(milliseconds >= 1000); const id = ++timerSequence; intervals.set(id, callback); return id;},
    (id: number) => {intervals.delete(id);},
    (callback: () => void, milliseconds: number) => {assert.ok(milliseconds >= 250); const id = ++timerSequence; timeouts.set(id, callback); return id;},
    (id: number) => {timeouts.delete(id);});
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
    async flushAutosave() {for (const [id, callback] of [...timeouts]) {timeouts.delete(id);callback();} await tick();},
    loginGate,
    preparations: () => preparations,
    enableDeactivation: () => {realDeactivation = true;},
    setSetupUncertain: (value: boolean) => {setupUncertain = value; render();},
    closeOwner: () => {ownerClosing = true; render();},
    nextSnapshot: (value: any) => {actualView = value;},
    holdOpens: () => {holdOpen = true;},
    reads: () => reads,
    sample: () => {for (const callback of [...intervals.values()]) callback();},
    timers: () => intervals.size,
    failNextRead: () => {failNextRead = true;},
    holdReads: () => {holdRead = true;},
    resolveRead: () => {assert.ok(completeRead); completeRead();},
    rejectRead: () => {assert.ok(rejectRead); rejectRead();},
    setFontScale: (value: number) => {fontScale = value;},
    setWindowHeight: (value: number) => {height = value;},
    background: () => {native.AppState.currentState = 'background';},
    foreground: () => {native.AppState.currentState = 'active';},
    back: () => {assert.ok(back); const consumed = back(); render(); return consumed;},
    finish(result: unknown) {assert.ok(sendReply); sendReply(result);},
    rejectExecute() {assert.ok(rejectExecute); rejectExecute();},
    input() {return all(node => node.type === 'TextInput' && node.props.multiline)[0];},
    type(body: string) {all(node => node.type === 'TextInput' && node.props.multiline)[0].props.onChangeText(body); render();},
    async open(label: string) {control(label).props.onPress(); await tick();},
  };
}

async function initProtected(ui: ReturnType<typeof screen>) {
  assert.equal(ui.commands.at(-1)?.type,'loadDraft');
  ui.finish({kind:'draft',conversationId:'room-a',draftRevision:'0',body:'',replyToMessageId:null,completion:'read',originalOperationRef:null}); await ui.tick();
}
async function saveSelected(ui: ReturnType<typeof screen>) {
  await ui.flushAutosave();const cmd=ui.commands.at(-1);assert.equal(cmd?.type,'saveDraft');assert.ok(cmd.attachmentSelectionReference);
  ui.finish({kind:'draft',conversationId:cmd.conversationId,draftRevision:String(Number(cmd.draftRevision)+1),body:cmd.body,replyToMessageId:cmd.replyToMessageId,completion:'stored',originalOperationRef:null});await ui.tick();
}

const unpreparedDevice = () => ({kind: 'UNAVAILABLE', gaps: ['AUTHORIZED_PRODUCT_PROJECTION_UNAVAILABLE'], localOwner: decodeNativeLocalOwner({
  ownerState: 'LOCAL_PENDING', queued: 0, pendingTickets: 0, reopenedPendingRows: 0, pendingStoreState: 'FRESH', failureRetained: false, nativeBoundary: 'REQUIRED', localGenesisAttempted: false, localGenesisStatus: null,
})});

const localUnreadScreen = (width = 1000) => screen(width, value => ({...value, actions: [...value.actions, 'markConversationRead']}));
function unreadMeasurements(ui: ReturnType<typeof screen>) {
  const scroll = ui.control('Conversation messages');
  const row = ui.all(node => node.type === 'View' && node.props?.children?.some((child: any) =>
    child?.type === 'Text' && child.props?.children?.includes('Another loaded A message')))[0];
  assert.ok(row, 'actual latest message row');
  assert.equal(typeof scroll.props.onLayout, 'function', 'native viewport measurement handler');
  assert.equal(typeof row.props.onLayout, 'function', 'actual latest-row layout handler');
  return {scroll, row};
}
test('resized viewport rejects old geometry until a new scroll measurement',async()=>{const ui=localUnreadScreen();const old=unreadMeasurements(ui);old.scroll.props.onLayout({nativeEvent:{layout:{height:500}}});ui.setWindowHeight(400);ui.render();const fresh=unreadMeasurements(ui);old.scroll.props.onLayout({nativeEvent:{layout:{height:500}}});fresh.row.props.onLayout({nativeEvent:{layout:{y:300,height:50}}});await ui.tick();assert.equal(ui.commands.filter(c=>c.type==='markConversationRead').length,0);fresh.scroll.props.onScroll({nativeEvent:{contentOffset:{y:0},contentSize:{height:350},layoutMeasurement:{height:100}}});await ui.tick();assert.equal(ui.commands.filter(c=>c.type==='markConversationRead').length,0);fresh.scroll.props.onScroll({nativeEvent:{contentOffset:{y:250},contentSize:{height:350},layoutMeasurement:{height:100}}});await ui.tick();assert.equal(ui.commands.filter(c=>c.type==='markConversationRead').length,1);});
test('new latest message at unchanged size reuses current viewport geometry',async()=>{const ui=localUnreadScreen();const old=unreadMeasurements(ui);old.scroll.props.onLayout({nativeEvent:{layout:{height:500}}});const view=ui.snapshot();ui.publishSnapshot({...view,viewRevision:'new-message-view',messages:[...view.messages,{...view.messages[1],id:'message-a3',body:'New message'}]});ui.render();const row=ui.all(n=>n.type==='View'&&n.props?.children?.some((c:any)=>c?.type==='Text'&&c.props?.children?.includes('New message')))[0];assert.ok(row);row.props.onLayout({nativeEvent:{layout:{y:200,height:80}}});await ui.tick();assert.equal(ui.commands.filter(c=>c.type==='markConversationRead').length,1);assert.equal(ui.commands.at(-1)?.throughMessageId,'message-a3');});
