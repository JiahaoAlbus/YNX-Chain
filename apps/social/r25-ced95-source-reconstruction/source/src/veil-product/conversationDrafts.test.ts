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

test('the normal root does not offer first-device preparation before a successful original-case read', async () => {
  let finish!: (value: unknown) => void;
  const pending = new Promise(resolve => {finish = resolve;});
  const ui = screen(400, unpreparedDevice, pending);
  assert.equal(ui.controller.getSnapshot().snapshot?.kind, 'UNAVAILABLE');
  assert.equal(ui.all(node => node.props?.accessibilityLabel === 'Prepare this device').length, 0);
  await ui.loginGate.recoverOriginal(1); ui.render();
  assert.equal(ui.loginGate.getSnapshot().originalState, 'PENDING');
  assert.equal(ui.all(node => node.props?.accessibilityLabel === 'Prepare this device').length, 0);
  finish({version: 1, scope: 'PROCESS', originalState: 'UNAVAILABLE', originalCase: null, status: 'CLOSED', deviceAuthorization: 'REQUIRED'}); await ui.tick();
  assert.equal(ui.loginGate.getSnapshot().originalState, 'UNAVAILABLE');
  assert.equal(ui.all(node => node.props?.accessibilityLabel === 'Prepare this device').length, 0);
  assert.equal(ui.preparations(), 0);
});

test('observed first-device setup works and an old A control cannot run after a blocked B selection', async () => {
  const ui = screen(400, unpreparedDevice, undefined, 'en', false, 'ACCOUNT_OBSERVED'); await ui.loginGate.recoverOriginal(); ui.render();
  await ui.open('Continue'); await ui.loginGate.execute('begin', 'newIdentityFirstDevice'); ui.render();
  const oldPrepare = ui.control('Prepare this device');
  await ui.open('Back'); await ui.open('Back');
  const choice = ui.all(node => node.props?.accessibilityLabel === 'Existing account')[0]; assert.ok(choice);
  assert.equal(choice.props.disabled, true, 'An existing original prevents changing intent');
  choice.props.onPress(); ui.render(); oldPrepare.props.onPress(); await ui.tick();
  assert.equal(ui.preparations(), 0, 'A queued A control must not create keys after choosing B');
  assert.equal(ui.all(node => node.props?.accessibilityLabel === 'Prepare this device').length, 0);
  const fresh = screen(400, unpreparedDevice, undefined, 'en', false, 'ACCOUNT_OBSERVED'); await fresh.loginGate.recoverOriginal(); fresh.render();
  await fresh.open('Continue'); await fresh.loginGate.execute('begin', 'newIdentityFirstDevice'); fresh.render();
  assert.equal(fresh.control('Prepare this device').props.disabled, false, JSON.stringify({flow: fresh.controller.getSnapshot(), login: fresh.loginGate.getSnapshot()}));
  await fresh.open('Prepare this device');
  assert.equal(fresh.preparations(), 1, 'Confirmed absence still supports explicit normal A preparation');
});

test('normal root keeps each conversation draft when switching away and back', async () => {
  const ui = screen();
  const input = ui.all(node => node.type === 'TextInput' && node.props.multiline)[0];
  assert.ok(input);
  input.props.onChangeText('Only for Room A'); ui.render();
  await ui.open('Room B');
  assert.equal((ui.controller.getSnapshot().snapshot as any).activeConversationId, 'room-b');
  assert.equal(ui.all(node => node.type === 'TextInput' && node.props.multiline)[0].props.value, '', 'Room A draft must not enter Room B');
  ui.all(node => node.type === 'TextInput' && node.props.multiline)[0].props.onChangeText('Only for Room B'); ui.render();
  await ui.open('Room A');
  assert.equal(ui.all(node => node.type === 'TextInput' && node.props.multiline)[0].props.value, 'Only for Room A');
});

test('normal root samples the active authorized inbox without requiring another user action', async () => {
  const ui = screen();
  assert.equal(ui.timers(), 1, 'The native inbox is read only by normal snapshot calls, not inventory sampling');
  assert.equal(ui.reads(), 0);
  ui.sample(); await ui.tick();
  assert.equal(ui.reads(), 1);
  assert.equal(ui.controller.getSnapshot().busy, false);
  assert.equal(ui.controller.getSnapshot().pending.length, 0);
});

test('Android back returns to the list without closing the owner or losing the conversation draft', async () => {
  const ui = screen(400);
  assert.equal(ui.input(), undefined);
  await ui.open('Room A'); ui.type('Keep while navigating back');
  assert.equal(ui.back(), true);
  assert.equal(ui.input(), undefined);
  assert.equal(ui.controller.getSnapshot().snapshot?.kind, 'AUTHORIZED');
  assert.equal(ui.controller.getSnapshot().pending.length, 0);
  await ui.open('Room A');
  assert.equal(ui.input().props.value, 'Keep while navigating back');
  ui.back(); await ui.open('Friends');
  assert.equal(ui.back(), true);
  assert.equal(ui.back(), false, 'Only the root screen delegates back to Android');
});

test('normal inbox refresh never overlaps a pending read or publishes a late background reply', async () => {
  const ui = screen(); ui.holdReads();
  ui.sample(); ui.sample(); ui.sample();
  assert.equal(ui.reads(), 1);
  assert.equal(ui.controller.getSnapshot().busy, true);
  ui.background(); ui.controller.deactivate(); ui.render();
  assert.equal(ui.timers(), 0);
  ui.resolveRead(); await ui.tick();
  assert.equal(ui.controller.getSnapshot().snapshot, null);
  assert.equal(ui.controller.getSnapshot().active, false);
  assert.equal(ui.controller.getSnapshot().busy, false);
  ui.sample(); assert.equal(ui.reads(), 1);
});

test('normal inbox refresh observes background immediately and does not retry UNKNOWN sends', async () => {
  const background = screen(); background.background(); background.sample();
  assert.equal(background.reads(), 0, 'No dependency render is needed to stop a background sample');
  const ui = screen(); ui.type('Retain original send');
  ui.control('Send').props.onPress();
  ui.sample(); assert.equal(ui.reads(), 0, 'Send owns the only admission');
  ui.finish({kind: 'pending', disposition: 'unknown', originalOperationRef: 'public-unknown-send'});
  await ui.tick(); ui.sample(); ui.sample(); await ui.tick();
  assert.equal(ui.reads(), 0);
  assert.equal(ui.controller.getSnapshot().pending.length, 1);
  assert.equal(ui.controller.getSnapshot().pending[0]!.disposition, 'unknown');
  assert.equal(ui.controller.getSnapshot().pending[0]!.originalOperationRef, 'public-unknown-send');
  assert.equal(ui.input().props.value, 'Retain original send');
});

test('normal root searches actual loaded message bodies and opens their native conversation', async () => {
  const ui = screen(1000, v=>({...v,actions:[...v.actions,'viewStoredMessage']}), undefined, 'en', true);
  const search = ui.all(node => node.type === 'TextInput' && node.props.maxLength === 256)[0];
  search.props.onChangeText('needle'); ui.render();
  assert.equal(ui.all(node => node.props?.accessibilityLabel === 'Open message result: A needle in loaded history').length, 1);
  assert.equal(ui.all(node => node.props?.accessibilityLabel === 'Open message result: Only a B message').length, 0);
  await ui.open('Open message result: A needle in loaded history');
  assert.equal((ui.controller.getSnapshot().snapshot as any).activeConversationId, 'room-a');
  assert.equal(ui.all(node => node.type === 'Text' && node.props?.children?.includes('Another loaded A message')).length, 0);
  await ui.open('View full conversation');
  assert.equal(ui.all(node => node.type === 'Text' && node.props?.children?.includes('Another loaded A message')).length, 1);
  ui.publish('public-account-b'); ui.render();
  assert.equal(ui.all(node => node.props?.accessibilityLabel === 'View full conversation').length, 0);
});

test('normal root reply preview and reply target remain with the selected conversation', async () => {
  const ui = screen();
  await ui.open('Reply');
  ui.type('Reply draft A');
  assert.equal(ui.all(node => node.props?.accessibilityLabel === 'Cancel reply').length, 1);
  assert.equal(ui.all(node => node.type === 'Text' && node.props?.numberOfLines === 2 && node.props.children.includes('A needle in loaded history')).length, 1);
  await ui.open('Room B');
  assert.equal(ui.all(node => node.props?.accessibilityLabel === 'Cancel reply').length, 0);
  await ui.open('Room A');
  assert.equal(ui.all(node => node.props?.accessibilityLabel === 'Cancel reply').length, 1);
  ui.control('Send').props.onPress();
  ui.finish({kind: 'pending', disposition: 'unknown', originalOperationRef: 'public-reply-original'});
  await ui.tick();
  const original = ui.controller.getSnapshot().pending[0]!;
  assert.equal(original.command.type === 'sendMessage' && original.command.replyToMessageId, 'message-a');
  assert.equal(original.command.type === 'sendMessage' && original.command.conversationId, 'room-a');
});

test('a reply target leaving loaded history cannot silently turn a reply draft into a plain send', async () => {
  const ui = screen();
  await ui.open('Reply'); ui.type('Keep this as a reply');
  const view = ui.snapshot(); view.messages = view.messages.filter((item: any) => item.id !== 'message-a');
  ui.publishSnapshot(view); ui.render();
  assert.equal(ui.control('Send').props.disabled, true);
  assert.equal(ui.all(node => node.props?.accessibilityLabel === 'Cancel reply').length, 1);
  ui.control('Send').props.onPress(); await ui.tick();
  assert.equal(ui.controller.getSnapshot().busy, false);
  assert.equal(ui.controller.getSnapshot().pending.length, 0);
  assert.equal(ui.input().props.value, 'Keep this as a reply');
  await ui.open('Cancel reply');
  assert.equal(ui.control('Send').props.disabled, false);
});

const withContacts = (view: any) => ({...view, contacts: [
  {id: 'contact-alias-b', peerAccountId: 'peer-b', displayName: 'Contact B', publicIdentifier: 'public-b', conversationId: 'room-b'},
  {id: 'room-a', peerAccountId: 'peer-no-route', displayName: 'No route', publicIdentifier: 'public-without-route', conversationId: null},
]});

test('a restarted native recovery opens the exact retained operation from home without a new login', async () => {
  let recovering = true;
  const ui = screen(400, view => recovering ? {kind: 'RECOVERY_REQUIRED', accountViewRef: view.accountViewRef, viewRevision: 'recovery-view', items: [
    {originalOperationRef: 'public-durable-original', label: 'Retained previous operation', state: 'unknown'},
  ]} : view);
  assert.equal(ui.controller.getSnapshot().pending.length, 0, 'A fresh JS session has no in-memory originals');
  assert.equal(ui.all(node => node.type === 'AccountLoginPanel').length, 0);
  await ui.open('Check previous operation');
  assert.deepEqual(ui.commands, [{type: 'reviewRecovery', originalOperationRef: 'public-durable-original'}]);
  ui.finish({kind: 'originalReview', originalOperationRef: 'public-durable-original', resolution: 'unresolved', nextStep: 'review-only'});
  await ui.tick();
  assert.equal(ui.controller.getSnapshot().snapshot?.kind, 'RECOVERY_REQUIRED');
  assert.equal(ui.controller.getSnapshot().pending.length, 0);
  assert.equal(ui.reads(), 0);
  recovering = false; ui.nextSnapshot(ui.snapshot());
  await ui.open('Check previous operation');
  ui.finish({kind: 'originalReview', originalOperationRef: 'public-durable-original', resolution: 'confirmed', nextStep: 'none'});
  await ui.tick(); await ui.tick();
  assert.equal(ui.controller.getSnapshot().snapshot?.kind, 'AUTHORIZED');
  assert.equal(ui.reads(), 1, 'Confirmed recovery triggers only the ordinary snapshot refresh');
  assert.equal(ui.commands.length, 2);
  assert.ok(ui.commands.every(command => command.type === 'reviewRecovery'));
});

test('recovery without a reviewable native reference offers read-only refresh and never a new login', async () => {
  const ui = screen(400, view => ({kind: 'RECOVERY_REQUIRED', accountViewRef: view.accountViewRef, viewRevision: 'recovery-view', items: []}));
  assert.equal(ui.all(node => node.type === 'AccountLoginPanel').length, 0);
  assert.equal(ui.all(node => node.props?.accessibilityLabel === 'Check previous operation').length, 0);
  await ui.open('Check recovery again');
  assert.equal(ui.reads(), 1);
  assert.equal(ui.commands.length, 0);
  assert.equal(ui.controller.getSnapshot().snapshot?.kind, 'RECOVERY_REQUIRED');
  await ui.open('Open settings');
  assert.equal(ui.all(node => node.type === 'AccountLoginPanel').length, 0);
});

test('an aborted original is described as stopped without clearing its draft or claiming confirmation', async () => {
  const ui = screen(); ui.type('Retained original text');
  ui.control('Send').props.onPress();
  ui.finish({kind: 'pending', disposition: 'unknown', originalOperationRef: 'public-aborted-original'}); await ui.tick();
  await ui.open('Check send status');
  ui.finish({kind: 'originalReview', originalOperationRef: 'public-aborted-original', resolution: 'aborted', nextStep: 'new-draft'});
  await ui.tick(); await ui.tick();
  const notice = ui.all(node => node.props?.accessibilityLiveRegion === 'polite')[0];
  assert.ok(JSON.stringify(notice).includes('The previous operation was stopped.'));
  assert.equal(JSON.stringify(notice).includes('Confirmed'), false);
  assert.equal(ui.input().props.value, 'Retained original text');
  assert.equal(ui.controller.getSnapshot().pending[0]?.resolution, 'aborted');
  assert.deepEqual(ui.commands.map(command => command.type), ['sendMessage', 'reviewRecovery']);
  ui.publish('public-account-b'); ui.render();
  assert.equal(ui.all(node => node.props?.accessibilityLiveRegion === 'polite').length, 0);
});

test('contact chat uses the explicit native conversation route and opens it on a phone', async () => {
  const ui = screen(400, withContacts);
  await ui.open('Friends');
  await ui.open('View contact: No route');
  assert.equal(ui.control('Chat with No route').props.disabled, true);
  ui.control('Chat with No route').props.onPress(); await ui.tick();
  assert.equal(ui.commands.length, 0, 'A contact id that matches a room is still not a route');
  await ui.open('Back'); await ui.open('View contact: Contact B');
  await ui.open('Chat with Contact B');
  assert.deepEqual(ui.commands, [{type: 'openConversation', viewRevision: 'public-view', conversationId: 'room-b'}]);
  assert.equal((ui.controller.getSnapshot().snapshot as any).activeConversationId, 'room-b');
  assert.ok(ui.input(), 'The successful native result opens the phone conversation pane');
  assert.equal(ui.all(node => node.props?.accessibilityLabel === 'Chat with Contact B').length, 0);
});

test('contact open failure remains in contacts and a stale account control cannot dispatch', async () => {
  const ui = screen(400, withContacts);
  await ui.open('Friends'); await ui.open('View contact: Contact B'); ui.holdOpens();
  const oldControl = ui.control('Chat with Contact B');
  oldControl.props.onPress();
  assert.equal(ui.input(), undefined, 'Do not expose a previous conversation before native accepts the route');
  ui.finish({kind: 'error', code: 'STALE_VIEW'}); await ui.tick();
  assert.equal(ui.input(), undefined);
  assert.equal(ui.all(node => node.props?.accessibilityLabel === 'Friends').length, 0);
  assert.equal(ui.controller.getSnapshot().snapshot?.kind, 'LOCKED');
  assert.equal(ui.all(node => node.props?.accessibilityLabel === 'Chat with Contact B').length, 0, 'A stale native view hides the revoked route');
  ui.publish('public-account-b'); ui.render(); oldControl.props.onPress(); await ui.tick();
  assert.equal(ui.commands.length, 1);
  assert.equal(ui.controller.getSnapshot().busy, false);
});

test('a delayed contact response does not navigate over a later Settings selection', async () => {
  const ui = screen(400, withContacts);
  await ui.open('Friends'); await ui.open('View contact: Contact B'); ui.holdOpens();
  ui.control('Chat with Contact B').props.onPress();
  await ui.open('Back'); await ui.open('Profile');
  ui.finish({kind: 'snapshot', completion: 'read', originalOperationRef: null, snapshot: ui.snapshot('public-account', 'room-b')});
  await ui.tick();
  assert.equal(ui.input(), undefined);
  assert.equal(ui.control('Profile').props.accessibilityState.selected, true);
});

const withReplies = (view: any) => ({...view, messages: [...view.messages,
  {...view.messages[1], id: 'reply-a', body: 'A real quoted reply', direction: 'outgoing', replyToMessageId: 'message-a'},
  {...view.messages[1], id: 'reply-missing', body: 'Reply with unloaded original', replyToMessageId: 'not-loaded'},
]});

test('authenticated snapshot reply references display the loaded original and open it without resending', async () => {
  const ui = screen(1000, withReplies);
  const quotes = ui.all(node => node.props?.accessibilityLabel === 'View replied message');
  assert.equal(quotes.length, 2);
  assert.equal(quotes[0].props.disabled, false);
  assert.equal(quotes[1].props.disabled, true);
  assert.equal(ui.all(node => node.type === 'Text' && node.props?.children?.includes('The original message is not in loaded history.')).length, 1);
  await ui.open('View replied message');
  assert.equal(ui.all(node => node.props?.accessibilityLabel === 'View full conversation').length, 1);
  assert.equal(ui.all(node => node.type === 'Text' && node.props?.children?.includes('A real quoted reply')).length, 0);
  assert.equal(ui.commands.length, 0);
  await ui.open('View full conversation');
  assert.equal(ui.all(node => node.type === 'Text' && node.props?.children?.includes('A real quoted reply')).length, 1);
});

test('normal root hides another account immediately and rejects a stale editor callback', async () => {
  const ui = screen(); ui.type('Private account A draft');
  const staleInput = ui.input();
  ui.publish('public-account-b'); ui.render();
  assert.equal(ui.input().props.value, '');
  staleInput.props.onChangeText('Late A change'); ui.render();
  assert.equal(ui.input().props.value, '');
  ui.type('Private account B draft');
  ui.publish(); ui.render();
  assert.equal(ui.input().props.value, '', 'Switching back must not restore a signed-out account draft');
  staleInput.props.onChangeText('Late A after account round-trip'); ui.render();
  assert.equal(ui.input().props.value, '');
});

test('normal root confirmed send clears its original draft but keeps later edits', async () => {
  const ui = screen(); ui.type('Original send');
  ui.control('Send').props.onPress();
  assert.equal(ui.controller.getSnapshot().busy, true);
  ui.type('Written while sending');
  ui.finish({kind: 'snapshot', completion: 'confirmed', originalOperationRef: 'public-send-1', snapshot: ui.snapshot()});
  await ui.tick();
  assert.equal(ui.input().props.value, 'Written while sending');
  assert.equal(ui.controller.getSnapshot().busy, false);
  ui.control('Send').props.onPress();
  ui.finish({kind: 'snapshot', completion: 'confirmed', originalOperationRef: 'public-send-2', snapshot: ui.snapshot()});
  await ui.tick();
  assert.equal(ui.input().props.value, '');
});

test('normal root rejects old send controls after an edit or account switch', () => {
  const ui = screen(); ui.type('Old text');
  const oldSend = ui.control('Send');
  ui.type('New text'); oldSend.props.onPress();
  assert.equal(ui.controller.getSnapshot().busy, false);
  assert.equal(ui.input().props.value, 'New text');
  const accountASend = ui.control('Send');
  ui.publish('public-account-b'); ui.render(); ui.type('New text');
  accountASend.props.onPress();
  assert.equal(ui.controller.getSnapshot().busy, false);
  assert.equal(ui.controller.getSnapshot().pending.length, 0);
});

test('normal root refresh hides then restores the same account draft', async () => {
  const ui = screen(); ui.type('Unsaved text before refresh');
  ui.controller.invalidate(); ui.render();
  assert.equal(ui.input(), undefined);
  await ui.tick();
  assert.equal(ui.input().props.value, 'Unsaved text before refresh');
});

test('a failed status read hides plaintext but preserves its draft until the same native account recovers', async () => {
  const ui = screen(); ui.type('Keep the draft across a failed read');
  const read = ui.controller.beginRead(); assert.ok(read); ui.controller.fail(read); ui.controller.release(read); ui.render();
  assert.equal(ui.controller.getSnapshot().error, 'OUTCOME_UNKNOWN');
  assert.equal(ui.controller.getSnapshot().snapshot?.kind, 'LOCKED');
  assert.equal(ui.input(), undefined);
  assert.equal(ui.all(node => node.type === 'AccountLoginPanel').length, 0);
  ui.holdReads();
  await ui.open('Check current status');
  assert.equal(ui.controller.getSnapshot().busy, true);
  assert.equal(ui.input(), undefined);
  ui.resolveRead(); await ui.tick();
  assert.equal(ui.controller.getSnapshot().snapshot?.kind, 'AUTHORIZED');
  assert.equal(ui.input().props.value, 'Keep the draft across a failed read');
  assert.equal(ui.reads(), 1);
  assert.equal(ui.commands.length, 0, 'Recovery only reads the current native state');
});

test('native explicit lock discards the old draft while a recovered different account cannot expose it', async () => {
  const ui = screen(); ui.type('Only for account A');
  const read = ui.controller.beginRead(); assert.ok(read);
  ui.controller.completeRead(read, {context: read.context, snapshot: {kind: 'LOCKED'}}); ui.controller.release(read); ui.render();
  ui.publish(); ui.render(); assert.equal(ui.input().props.value, '');
  ui.type('Private A after unlock');
  const failed = ui.controller.beginRead(); assert.ok(failed); ui.controller.fail(failed); ui.controller.release(failed); ui.render();
  ui.nextSnapshot(ui.snapshot('public-account-b')); await ui.open('Check current status');
  assert.equal(ui.input().props.value, '');
  assert.equal((ui.controller.getSnapshot().snapshot as any).accountViewRef, 'public-account-b');
});

test('closing the local owner hides a still-cached authorized view and rejects stale friend and send controls', async () => {
  const ui = screen(1000, view => ({...view, actions: [...view.actions, 'requestContact']}));
  ui.type('Private pending draft'); const oldSend = ui.control('Send');
  await ui.open('Friends'); await ui.open('Add a friend');
  const identifier = ui.all(node => node.type === 'TextInput' && node.props.maxLength === 512)[0];
  identifier.props.onChangeText('public-peer'); ui.render(); const oldRequest = ui.control('Send request');
  ui.closeOwner(); oldRequest.props.onPress(); oldSend.props.onPress(); await ui.tick();
  assert.equal(ui.controller.getSnapshot().snapshot?.kind, 'AUTHORIZED', 'The UI must hide even before native inventory invalidation arrives');
  assert.equal(ui.input(), undefined);
  assert.equal(ui.all(node => node.type === 'Text' && node.props?.children?.includes('A needle in loaded history')).length, 0);
  assert.equal(ui.all(node => node.type === 'AccountLoginPanel').length, 0);
  assert.equal(ui.commands.length, 0);
  assert.equal(ui.reads(), 0);
});

test('normal root reviews original send in A without clearing B or replaying the send', async () => {
  const ui = screen(); ui.type('Original room A send');
  ui.control('Send').props.onPress();
  ui.finish({kind: 'pending', disposition: 'unknown', originalOperationRef: 'public-send-original'});
  await ui.tick();
  assert.equal(ui.controller.getSnapshot().pending.length, 1);
  assert.equal(ui.input().props.value, 'Original room A send');
  assert.equal(ui.control('Send').props.disabled, true);
  await ui.open('Room B'); ui.type('Keep room B draft');
  await ui.open('Profile'); await ui.open('Account & device recovery');
  await ui.open('View retained operation: Send');
  ui.control('Review original operation').props.onPress();
  ui.finish({kind: 'originalReview', originalOperationRef: 'public-send-original', resolution: 'confirmed', nextStep: 'none'});
  await ui.tick();
  const original = ui.controller.getSnapshot().pending[0]!;
  assert.equal(original.resolution, 'confirmed');
  assert.equal(original.command.type, 'sendMessage');
  assert.equal(original.command.type === 'sendMessage' && original.command.body, 'Original room A send');
  await ui.open('Chats');
  assert.equal(ui.input().props.value, 'Keep room B draft');
  await ui.open('Room A');
  assert.equal(ui.input().props.value, '');
});

test('UNKNOWN send can refresh an old native capability view then review only its exact original', async () => {
  const ui = screen(1000, view => ({...view, actions: ['openConversation', 'sendMessage']}));
  ui.type('Original text'); ui.control('Send').props.onPress();
  ui.finish({kind: 'pending', disposition: 'unknown', originalOperationRef: 'public-send-recovery'}); await ui.tick();
  assert.equal(ui.controller.canExecute('reviewRecovery'), false, 'Main normal projection has no review action before the original exists');
  assert.equal(ui.control('Check send status').props.disabled, false);
  ui.nextSnapshot({...ui.snapshot(), actions: ['openConversation', 'reviewRecovery'], recoveries: [
    {originalOperationRef: 'public-send-recovery', label: 'Original send', state: 'unknown'},
  ]});
  await ui.open('Check send status');
  assert.equal(ui.reads(), 1);
  assert.deepEqual(ui.commands.map(command => command.type), ['sendMessage', 'reviewRecovery']);
  assert.equal(ui.commands[1].originalOperationRef, 'public-send-recovery');
  ui.finish({kind: 'originalReview', originalOperationRef: 'public-send-recovery', resolution: 'confirmed', nextStep: 'none'});
  await ui.tick(); await ui.tick();
  assert.equal(ui.controller.getSnapshot().pending[0]?.resolution, 'confirmed');
  assert.equal(ui.commands.filter(command => command.type === 'sendMessage').length, 1);
});

test('an explicit original check keeps UNKNOWN when native does not expose review and does not cross accounts', async () => {
  for (const otherAccount of [false, true]) {
    const ui = screen(1000, view => ({...view, actions: ['openConversation', 'sendMessage']}));
    ui.type('Keep unknown original'); ui.control('Send').props.onPress();
    ui.finish({kind: 'pending', disposition: 'unknown', originalOperationRef: 'public-send-no-admission'}); await ui.tick();
    if (otherAccount) ui.nextSnapshot({...ui.snapshot('public-account-b'), actions: ['openConversation', 'reviewRecovery']});
    await ui.open('Check send status');
    assert.equal(ui.reads(), 1);
    assert.deepEqual(ui.commands.map(command => command.type), ['sendMessage']);
    assert.equal(ui.controller.getSnapshot().pending[0]?.resolution, 'unresolved');
    assert.equal(ui.controller.getSnapshot().pending[0]?.accountViewRef, 'public-account');
    if (!otherAccount) assert.equal(ui.input().props.value, 'Keep unknown original');
  }
});

test('a status refresh finishing after backgrounding cannot dispatch the original review', async () => {
  const ui = screen(1000, view => ({...view, actions: ['openConversation', 'sendMessage']}));
  ui.type('Retain while away'); ui.control('Send').props.onPress();
  ui.finish({kind: 'pending', disposition: 'unknown', originalOperationRef: 'public-background-original'}); await ui.tick();
  ui.nextSnapshot({...ui.snapshot(), actions: ['openConversation', 'reviewRecovery']}); ui.holdReads();
  await ui.open('Check send status');
  assert.equal(ui.reads(), 1);
  ui.background(); ui.resolveRead(); await ui.tick();
  assert.deepEqual(ui.commands.map(command => command.type), ['sendMessage']);
  assert.equal(ui.controller.getSnapshot().pending[0]?.resolution, 'unresolved');
  assert.equal(ui.input().props.value, 'Retain while away');
});

test('a pending friend request has a direct original review without creating another request', async () => {
  const ui = screen(400, view => ({...view, actions: ['requestContact', 'openConversation']}));
  await ui.open('Friends'); await ui.open('Add a friend');
  const identifier = ui.all(node => node.type === 'TextInput' && node.props.maxLength === 512)[0];
  identifier.props.onChangeText('public-peer-b'); ui.render();
  const request = ui.all(node => node.type === 'Pressable' && node.props.onPress && node.props.accessibilityLabel === 'Send request')[0];
  assert.ok(request); request.props.onPress();
  ui.finish({kind: 'pending', disposition: 'unknown', originalOperationRef: 'public-friend-original'}); await ui.tick();
  ui.nextSnapshot({...ui.snapshot(), actions: ['openConversation', 'reviewRecovery'], recoveries: [
    {originalOperationRef: 'public-friend-original', label: 'Original friend request', state: 'unknown'},
  ]});
  await ui.open('Close');
  await ui.open('Check change');
  assert.deepEqual(ui.commands.map(command => command.type), ['requestContact', 'reviewRecovery']);
  assert.equal(ui.commands[1].originalOperationRef, 'public-friend-original');
  assert.equal(ui.reads(), 1);
  ui.finish({kind: 'originalReview', originalOperationRef: 'public-friend-original', resolution: 'unresolved', nextStep: 'review-only'}); await ui.tick();
  assert.equal(ui.controller.getSnapshot().pending[0]?.resolution, 'unresolved');
});

test('normal conversation offers exact original status review and keeps UNKNOWN send disabled', async () => {
  const ui = screen(); ui.type('Original pending in A');
  ui.control('Send').props.onPress();
  ui.finish({kind: 'pending', disposition: 'unknown', originalOperationRef: 'public-inline-original'});
  await ui.tick();
  assert.equal(ui.control('Send').props.disabled, true);
  await ui.open('Room B');
  assert.equal(ui.all(node => node.props?.accessibilityLabel === 'Check send status').length, 0);
  await ui.open('Room A');
  ui.control('Check send status').props.onPress();
  ui.finish({kind: 'originalReview', originalOperationRef: 'public-inline-original', resolution: 'confirmed', nextStep: 'none'});
  await ui.tick();
  assert.equal(ui.controller.getSnapshot().pending[0]!.resolution, 'confirmed');
  assert.equal(ui.all(node => node.props?.accessibilityLabel === 'Check send status').length, 0);
  assert.equal(ui.input().props.value, '');
});

test('normal root renders exact native unread count without inventing a read receipt', async () => {
  const ui = screen();
  assert.equal(ui.all(node => node.props?.accessibilityLabel === '7 unread messages').length, 1);
  assert.equal(ui.all(node => node.props?.accessibilityLabel === '0 unread messages').length, 0);
  await ui.open('Room B');
  assert.equal(ui.all(node => node.props?.accessibilityLabel === '7 unread messages').length, 1);
  assert.equal((ui.controller.getSnapshot().snapshot as any).conversations[0].unreadCount, 7);
});

test('conversation follows new content only at the bottom and offers an explicit return from older history', async () => {
  const ui = screen();
  const history = ui.control('Conversation messages');
  const scrolls: unknown[] = [];
  history.props.ref.current = {scrollToEnd: (options: unknown) => scrolls.push(options)};
  history.props.onContentSizeChange();
  assert.equal(scrolls.length, 1);
  history.props.onScroll({nativeEvent: {contentOffset: {y: 100}, contentSize: {height: 2000}, layoutMeasurement: {height: 500}}}); ui.render();
  ui.control('Conversation messages').props.onContentSizeChange();
  assert.equal(scrolls.length, 1, 'New content must not interrupt reading older history');
  await ui.open('Jump to latest messages');
  assert.equal(scrolls.length, 2);
  assert.equal(ui.all(node => node.props?.accessibilityLabel === 'Jump to latest messages').length, 0);
  ui.control('Conversation messages').props.onContentSizeChange();
  assert.equal(scrolls.length, 3);
  assert.equal(ui.commands.length, 0, 'Viewport changes are neither sends nor read receipts');
  assert.equal((ui.controller.getSnapshot().snapshot as any).conversations[0].unreadCount, 7);
});

test('old conversation scroll callbacks cannot alter the next account or search result viewport', async () => {
  const ui = screen(1000, v=>({...v,actions:[...v.actions,'viewStoredMessage']}), undefined, 'en', true);
  const oldHistory = ui.control('Conversation messages');
  const scrolls: unknown[] = [];
  oldHistory.props.ref.current = {scrollToEnd: (options: unknown) => scrolls.push(options)};
  await ui.open('Room B');
  oldHistory.props.onScroll({nativeEvent: {contentOffset: {y: 0}, contentSize: {height: 2000}, layoutMeasurement: {height: 500}}});
  oldHistory.props.onContentSizeChange(); ui.render();
  assert.equal(scrolls.length, 0);
  assert.equal(ui.all(node => node.props?.accessibilityLabel === 'Jump to latest messages').length, 0);
  const bHistory = ui.control('Conversation messages');
  ui.publish('public-account-b', 'room-b'); ui.render();
  bHistory.props.onContentSizeChange();
  assert.equal(scrolls.length, 0);
  await ui.open('Room A');
  const search = ui.all(node => node.type === 'TextInput' && node.props.maxLength === 256)[0];
  search.props.onChangeText('needle'); ui.render();
  await ui.open('Open message result: A needle in loaded history');
  ui.control('Conversation messages').props.onContentSizeChange();
  assert.equal(scrolls.length, 0, 'A selected history result must stay visible');
});

test('draft state protects conversation, account generation, replies and monotone receipt revisions', () => {
  const drafts = new ConversationDrafts(); drafts.selectAccount('account-a');
  const generation = drafts.read('account-a', 'room-a').generation;
  drafts.edit('account-a', 'room-a', generation, {body: 'A', replyToMessageId: 'message-a'});
  const sent = drafts.read('account-a', 'room-a');
  drafts.edit('account-a', 'room-b', generation, {body: 'B'});
  assert.equal(drafts.read('account-a', 'room-b').replyToMessageId, null);
  assert.equal(drafts.read(null, null).body, '');
  assert.equal(drafts.read('account-a', 'room-a').body, 'A', 'Hidden reads retain the original draft');
  assert.equal(drafts.confirm('account-b', 'room-a', sent.revision), false);
  assert.equal(drafts.confirm('account-a', 'room-b', sent.revision), false);
  drafts.edit('account-a', 'room-a', generation, {replyToMessageId: null});
  assert.equal(drafts.confirm('account-a', 'room-a', sent.revision), false, 'Editing a reply is also a new draft');
  assert.equal(drafts.read('account-a', 'room-a').body, 'A');
  drafts.selectAccount('account-b'); drafts.selectAccount('account-a');
  assert.equal(drafts.edit('account-a', 'room-a', generation, {body: 'Stale edit'}), false);
  drafts.edit('account-a', 'room-a', drafts.read('account-a', 'room-a').generation, {body: 'New A'});
  assert.ok(drafts.read('account-a', 'room-a').revision > sent.revision);
  assert.equal(drafts.confirm('account-a', 'room-a', sent.revision), false);
  drafts.selectAccount(null);
  assert.equal(drafts.read('account-a', 'room-a').body, '');
});


test('phone room selection waits for the actual opened conversation and keeps the list on failure', async () => {
  const ui = screen(400); ui.holdOpens();
  ui.control('Room B').props.onPress(); ui.render();
  assert.equal(ui.input(), undefined, 'A pending open must not expose the previous room composer');
  assert.ok(ui.control('Room B'));
  ui.finish({kind: 'error', code: 'UNAVAILABLE'}); await ui.tick();
  assert.equal(ui.input(), undefined, 'A failed open must leave the conversation list visible');
  assert.ok(ui.control('Room B'));
});

test('a delayed contact open cannot override leaving and returning to Friends', async () => {
  const ui = screen(400, withContacts); await ui.open('Friends'); await ui.open('View contact: Contact B'); ui.holdOpens();
  ui.control('Chat with Contact B').props.onPress();
  await ui.open('Back'); await ui.open('Profile'); await ui.open('Friends');
  ui.finish({kind: 'snapshot', completion: 'read', originalOperationRef: null, snapshot: ui.snapshot('public-account', 'room-b')}); await ui.tick();
  assert.equal(ui.control('Friends').props.accessibilityState.selected, true);
  assert.equal(ui.input(), undefined);
});


test('a phone search result remains in the results list until its native room opens', async () => {
  const ui = screen(400, v=>({...v,actions:[...v.actions,'viewStoredMessage']})); ui.holdOpens();
  ui.all(node => node.type === 'TextInput' && node.props.maxLength === 256)[0].props.onChangeText('needle'); ui.render();
  ui.control('Open message result: A needle in loaded history').props.onPress(); ui.render();
  assert.equal(ui.input(), undefined);
  ui.finish({kind: 'error', code: 'UNAVAILABLE'}); await ui.tick();
  assert.equal(ui.input(), undefined);
  assert.equal(ui.all(node => node.props?.accessibilityLabel === 'View full conversation').length, 0);
  assert.ok(ui.control('Open message result: A needle in loaded history'));
});

test('a native open result naming another active room cannot expose that room as the requested chat', async () => {
  const ui = screen(400); ui.holdOpens();
  ui.control('Room B').props.onPress();
  ui.finish({kind: 'snapshot', completion: 'read', originalOperationRef: null, snapshot: ui.snapshot('public-account', 'room-a')}); await ui.tick();
  assert.equal(ui.input(), undefined);
  assert.equal(ui.controller.getSnapshot().snapshot?.kind, 'LOCKED', 'The strict native boundary rejects the mismatched result');
});


test('sending an attachment cannot silently discard a selected reply target', async () => {
  const ui = screen(1000, view => ({...view, actions: [...view.actions, 'selectAttachment', 'sendAttachment', 'loadDraft', 'saveDraft']}));await initProtected(ui);
  ui.control('Attach a file').props.onPress();
  ui.finish({kind: 'attachmentSelection', selectionReference: 'public-attachment-selection', displayName: 'photo.png'}); await ui.tick();
  await ui.open('Reply'); ui.type('Keep this reply');
  ui.control('Send attachment').props.onPress(); await ui.tick();
  assert.equal(ui.commands.filter(command => command.type === 'sendAttachment').length, 0, 'No ordinary attachment may be dispatched while a reply is selected');
  assert.equal(ui.control('Send attachment').props.disabled, true, 'Current native attachment command has no reply field');
  assert.equal(ui.input().props.value, 'Keep this reply');
  assert.ok(ui.control('Cancel reply'));
  await ui.open('Cancel reply');await saveSelected(ui);
  assert.equal(ui.control('Send attachment').props.disabled, false);
});

const localUnreadScreen = (width = 1000) => screen(width, value => ({...value, actions: [...value.actions, 'markConversationRead']}));
// Fabric may retain the same ScrollView across navigation or a typography
// change. Let the visible row expose real window coordinates independently
// of any older position or unmounted viewport.
function attachChatWindow({scroll, row}: ReturnType<typeof unreadMeasurements>, height: number) {
  const bubble = {
    isConnected: true,
    getBoundingClientRect: () => ({left: 22, right: 312, top: 220, bottom: 220 + height}),
  };
  const viewport = {
    isConnected: true,
    contains: (target: unknown) => target === bubble,
    getBoundingClientRect: () => ({left: 0, right: 370, top: 20, bottom: 520}),
  };
  scroll.props.ref.current = {getNativeScrollRef: () => viewport};
  row.props.ref.current = bubble;
}
function unreadMeasurements(ui: ReturnType<typeof screen>) {
  const scroll = ui.control('Conversation messages');
  const row = ui.all(node => node.type === 'View' && node.props?.children?.some((child: any) =>
    child?.type === 'Text' && child.props?.children?.includes('Another loaded A message')))[0];
  assert.ok(row, 'actual latest message row');
  assert.equal(typeof scroll.props.onLayout, 'function', 'native viewport measurement handler');
  assert.equal(typeof row.props.onLayout, 'function', 'actual latest-row layout handler');
  return {scroll, row};
}
test('local unread only acknowledges the current latest message after real viewport and row layout', async () => {
  const ui = localUnreadScreen();ui.type('Draft retained');
  assert.equal(ui.commands.length, 0);
  const {scroll,row} = unreadMeasurements(ui);
  scroll.props.onLayout({nativeEvent:{layout:{height:500}}});
  assert.equal(ui.commands.length, 0);
  row.props.onLayout({nativeEvent:{layout:{y:200,height:80}}});
  await ui.tick();
  const marks=ui.commands.filter(x=>x.type==='markConversationRead');
  assert.equal(marks.length,1);assert.equal(marks[0]?.throughMessageId,'message-a2');
  assert.equal(marks[0]?.conversationId,'room-a');assert.equal(marks[0]?.viewRevision,'public-view');
  assert.equal(ui.input().props.value,'Draft retained');assert.equal(ui.controller.getSnapshot().pending.length,0);
  row.props.onLayout({nativeEvent:{layout:{y:200,height:80}}});await ui.tick();
  assert.equal(ui.commands.filter(x=>x.type==='markConversationRead').length,1);
});
test('local unread does not clear while latest history is outside the viewport', async () => {
  const ui=localUnreadScreen();const {scroll,row}=unreadMeasurements(ui);
  scroll.props.onLayout({nativeEvent:{layout:{height:500}}});
  scroll.props.onScroll({nativeEvent:{contentOffset:{y:0},contentSize:{height:2000},layoutMeasurement:{height:500}}});
  row.props.onLayout({nativeEvent:{layout:{y:1900,height:80}}});await ui.tick();
  assert.equal(ui.commands.length,0);
  const current=unreadMeasurements(ui);
  current.scroll.props.onScroll({nativeEvent:{contentOffset:{y:1500},contentSize:{height:2000},layoutMeasurement:{height:500}}});
  await ui.tick();assert.equal(ui.commands.filter(x=>x.type==='markConversationRead').length,1);
});
test('local unread refuses background and explicitly closing owners', async () => {
  for(const closing of [false,true]) {
    const ui=localUnreadScreen();const measured=unreadMeasurements(ui);
    if(closing)ui.closeOwner();else ui.background();
    measured.scroll.props.onLayout({nativeEvent:{layout:{height:500}}});
    measured.row.props.onLayout({nativeEvent:{layout:{y:200,height:80}}});await ui.tick();
    assert.equal(ui.commands.filter(x=>x.type==='markConversationRead').length,0);
  }
});
test('local unread drops stale native-view layout callbacks', async () => {
  const ui=localUnreadScreen();const old=unreadMeasurements(ui);
  ui.publishSnapshot({...ui.snapshot(),viewRevision:'new-native-view'});ui.render();
  old.scroll.props.onLayout({nativeEvent:{layout:{height:500}}});
  old.row.props.onLayout({nativeEvent:{layout:{y:200,height:80}}});await ui.tick();
  assert.equal(ui.commands.length,0);
  const fresh=unreadMeasurements(ui);fresh.scroll.props.onLayout({nativeEvent:{layout:{height:500}}});
  fresh.row.props.onLayout({nativeEvent:{layout:{y:200,height:80}}});await ui.tick();
  assert.equal(ui.commands.filter(x=>x.type==='markConversationRead').length,1);
  assert.equal(ui.commands.at(-1)?.viewRevision,'new-native-view');
});
test('local unread drops a delayed mobile row callback after leaving the conversation', async () => {
  const ui=localUnreadScreen(400);await ui.open('Room A');
  const old=unreadMeasurements(ui);assert.equal(ui.back(),true);
  old.scroll.props.onLayout({nativeEvent:{layout:{height:500}}});
  old.row.props.onLayout({nativeEvent:{layout:{y:200,height:80}}});await ui.tick();
  assert.equal(ui.commands.filter(x=>x.type==='markConversationRead').length,0);
});

test('local unread never uses a search result or stale full-history layout as visible latest', async () => {
  const ui=screen(1000, v=>({...v,actions:[...v.actions,'markConversationRead','viewStoredMessage']}), undefined, 'en', true);const old=unreadMeasurements(ui);
  ui.control('Search conversations and messages').props.onChangeText('needle');ui.render();
  await ui.open('Open message result: A needle in loaded history');
  const history=ui.control('Conversation messages');
  history.props.onLayout({nativeEvent:{layout:{height:500}}});
  history.props.onScroll({nativeEvent:{contentOffset:{y:0},contentSize:{height:200},layoutMeasurement:{height:500}}});
  old.scroll.props.onLayout({nativeEvent:{layout:{height:500}}});
  old.row.props.onLayout({nativeEvent:{layout:{y:100,height:80}}});await ui.tick();
  assert.equal(ui.commands.filter(x=>x.type==='markConversationRead').length,0);
});
test('local unread needs measured viewport height even when latest-row layout arrives first', async () => {
  const ui=localUnreadScreen();const {scroll,row}=unreadMeasurements(ui);
  row.props.onLayout({nativeEvent:{layout:{y:200,height:80}}});await ui.tick();
  assert.equal(ui.commands.length,0);
  scroll.props.onLayout({nativeEvent:{layout:{height:Number.NaN}}});await ui.tick();
  assert.equal(ui.commands.length,0);
  scroll.props.onLayout({nativeEvent:{layout:{height:500}}});await ui.tick();
  assert.equal(ui.commands.filter(x=>x.type==='markConversationRead').length,1);
});

test('local unread rejects an old same-account same-view callback after an account epoch round trip', async () => {
  const ui=localUnreadScreen();const old=unreadMeasurements(ui);
  ui.controller.invalidate();ui.publish('other-public-account');ui.render();
  ui.controller.invalidate();ui.publish('public-account');ui.render();
  old.scroll.props.onLayout({nativeEvent:{layout:{height:500}}});
  old.row.props.onLayout({nativeEvent:{layout:{y:200,height:80}}});await ui.tick();
  assert.equal(ui.commands.filter(x=>x.type==='markConversationRead').length,0);
});

test('old input and reply callbacks cannot overwrite the current draft after the same account revisits a room', async () => {
  const ui=screen();ui.type('Initial A');const oldInput=ui.input();const oldReply=ui.control('Reply');
  await ui.open('Room B');ui.type('Current B');await ui.open('Room A');ui.type('Current A');
  oldInput.props.onChangeText('Stale A event');ui.render();
  assert.equal(ui.input().props.value,'Current A');
  oldReply.props.onPress();ui.render();assert.equal(ui.all(node=>node.props?.accessibilityLabel==='Cancel reply').length,0);
  assert.equal(ui.commands.filter(x=>x.type==='sendMessage').length,0);
});
test('old phone editor callbacks cannot change a draft after Back removes the conversation pane', async () => {
  const ui=screen(400);await ui.open('Room A');ui.type('Retain on Back');const old=ui.input();
  assert.equal(ui.back(),true);old.props.onChangeText('Queued after Back');ui.render();
  await ui.open('Room A');assert.equal(ui.input().props.value,'Retain on Back');
});
test('a background input event cannot overwrite the retained foreground draft', async () => {
  const ui=screen();ui.type('Foreground text');const old=ui.input();ui.background();
  old.props.onChangeText('Queued background edit');ui.render();assert.equal(ui.input().props.value,'Foreground text');
});
test('a stale Send button cannot start a Native command after leaving and returning to the same pane', async () => {
  const ui=screen();ui.type('Keep until a fresh click');const oldSend=ui.control('Send');
  await ui.open('Friends');await ui.open('Chats');
  oldSend.props.onPress();await ui.tick();assert.equal(ui.commands.filter(x=>x.type==='sendMessage').length,0);
  assert.equal(ui.input().props.value,'Keep until a fresh click');assert.equal(ui.controller.getSnapshot().busy,false);
});
test('current editor callbacks accept batched typing and an ordinary same-room inbox update', () => {
  const ui=screen();const input=ui.input();
  input.props.onChangeText('T');input.props.onChangeText('Ty');input.props.onChangeText('Type');ui.render();
  assert.equal(ui.input().props.value,'Type');const queued=ui.input();
  ui.publishSnapshot({...ui.snapshot(),viewRevision:'ordinary-inbox-refresh'});ui.render();
  queued.props.onChangeText('Type with a queued keyboard event');ui.render();
  assert.equal(ui.input().props.value,'Type with a queued keyboard event');
});

const savedHistoryScreen = (width=1000) => screen(width, view=>({...view,actions:[...view.actions,'searchLocalMessages','viewStoredMessage','markConversationRead']}));
function savedQuery(ui:ReturnType<typeof screen>,query='needle') {
 const input=ui.all(node=>node.type==='TextInput'&&node.props.maxLength===256)[0];assert.ok(input);input.props.onChangeText(query);ui.render();
}
const savedMatch=(id:string,excerpt=`Saved needle ${id}`)=>({messageId:id,conversationId:'room-a',title:'Room A',excerpt});
const savedPage=(matches:any[],nextBeforeMessageId:string|null=null,query='needle')=>({kind:'messageSearch',query,matches,nextBeforeMessageId,completion:'read',originalOperationRef:null});
const anchoredHistory=(ui:ReturnType<typeof screen>,id:string)=>({...ui.snapshot(),viewRevision:'anchored-history-view',activeConversationId:'room-a',
 messageWindow:{mode:'anchored',anchorMessageId:id,hasEarlier:true},messages:[{...ui.snapshot().messages[0],id,body:'Saved original outside the latest window'}],
 actions:[...new Set([...ui.snapshot().actions,'viewStoredMessage','searchLocalMessages'])].filter(x=>x!=='markConversationRead')});

test('normal saved search submits the exact read-only query and keeps the editor and original queue intact',async()=>{
 const ui=savedHistoryScreen();ui.type('Keep my draft');savedQuery(ui,'  needle  ');await ui.open('Search saved messages');
 assert.deepEqual(ui.commands.at(-1),{type:'searchLocalMessages',viewRevision:'public-view',query:'needle',beforeMessageId:null});
 assert.equal(ui.controller.getSnapshot().pending.length,0);ui.finish(savedPage([savedMatch('older-a')]));await ui.tick();
 assert.ok(ui.control('Open saved message: Saved needle older-a'));assert.equal(ui.input().props.value,'Keep my draft');
 assert.equal(ui.controller.getSnapshot().pending.length,0);assert.equal(ui.commands.filter(x=>x.type==='sendMessage').length,0);
});
test('saved search paginates by exact native cursors and retains only the displayed page',async()=>{
 const ui=savedHistoryScreen();savedQuery(ui);await ui.open('Search saved messages');
 const first=Array.from({length:50},(_,n)=>savedMatch(`older-${n}`));ui.finish(savedPage(first,'older-49'));await ui.tick();
 await ui.open('Next saved results');assert.equal(ui.commands.at(-1)?.beforeMessageId,'older-49');
 ui.finish(savedPage([savedMatch('older-50')]));await ui.tick();
 assert.equal(ui.all(n=>n.props?.accessibilityLabel==='Open saved message: Saved needle older-0').length,0);
 assert.equal(ui.all(n=>n.props?.accessibilityLabel==='Next saved results').length,0);
 await ui.open('Previous saved results');assert.equal(ui.commands.at(-1)?.beforeMessageId,null);
 ui.finish(savedPage(first,'older-49'));await ui.tick();assert.ok(ui.control('Open saved message: Saved needle older-0'));
});
test('phone saved result waits for the actual protected original window and returns to latest through native open',async()=>{
 const ui=savedHistoryScreen(400);savedQuery(ui);await ui.open('Search saved messages');ui.finish(savedPage([savedMatch('older-a')]));await ui.tick();
 await ui.open('Open saved message: Saved needle older-a');assert.equal(ui.input(),undefined);
 assert.deepEqual(ui.commands.at(-1),{type:'viewStoredMessage',viewRevision:'public-view',conversationId:'room-a',messageId:'older-a'});
 ui.finish({kind:'snapshot',completion:'read',originalOperationRef:null,snapshot:anchoredHistory(ui,'older-a')});await ui.tick();
 assert.ok(ui.input());assert.ok(ui.control('Return to latest messages'));
 await ui.open('Return to latest messages');assert.equal(ui.commands.at(-1)?.type,'openConversation');assert.equal(ui.commands.at(-1)?.viewRevision,'anchored-history-view');
 assert.equal((ui.controller.getSnapshot().snapshot as any).messageWindow.mode,'latest');assert.equal(ui.controller.getSnapshot().pending.length,0);
});
test('a late saved query result cannot publish after the search text changes',async()=>{
 const ui=savedHistoryScreen();savedQuery(ui);await ui.open('Search saved messages');savedQuery(ui,'changed query');
 ui.finish(savedPage([savedMatch('older-secret')]));await ui.tick();
 assert.equal(ui.all(n=>n.props?.accessibilityLabel==='Open saved message: Saved needle older-secret').length,0);
 assert.equal(ui.controller.getSnapshot().pending.length,0);
});
test('a saved query response cannot publish after leaving and returning to Chats with the same account',async()=>{
 const ui=savedHistoryScreen();savedQuery(ui);await ui.open('Search saved messages');await ui.open('Friends');await ui.open('Chats');
 ui.finish(savedPage([savedMatch('older-secret')]));await ui.tick();
 assert.equal(ui.all(n=>n.props?.accessibilityLabel==='Open saved message: Saved needle older-secret').length,0);
 assert.equal(ui.commands.filter(x=>x.type==='searchLocalMessages').length,1);
});
test('a stale saved result control cannot open after a query edit or a changed native revision',async()=>{
 for(const changedView of [false,true]) {
  const ui=savedHistoryScreen();savedQuery(ui);await ui.open('Search saved messages');ui.finish(savedPage([savedMatch('older-a')]));await ui.tick();
  const old=ui.control('Open saved message: Saved needle older-a');
  if(changedView){ui.publishSnapshot({...ui.snapshot(),viewRevision:'new-incoming-view'});ui.render();}else savedQuery(ui,'other query');
  old.props.onPress();await ui.tick();assert.equal(ui.commands.filter(x=>x.type==='viewStoredMessage').length,0);
 }
});
test('restored anchored history displays its native mode and never marks a row read',async()=>{
 const ui=screen(1000,view=>({...view,messageWindow:{mode:'anchored',anchorMessageId:'message-a2',hasEarlier:true},
  messages:view.messages.filter((x:any)=>x.conversationId==='room-a'),actions:[...view.actions,'viewStoredMessage','searchLocalMessages']}));
 assert.ok(ui.control('Return to latest messages'));const {scroll,row}=unreadMeasurements(ui);
 scroll.props.onLayout({nativeEvent:{layout:{height:500}}});row.props.onLayout({nativeEvent:{layout:{y:200,height:80}}});await ui.tick();
 assert.equal(ui.commands.filter(x=>x.type==='markConversationRead').length,0);
});
test('saved query data is hidden after account invalidation and a late old response cannot restore it',async()=>{
 const ui=savedHistoryScreen();savedQuery(ui);await ui.open('Search saved messages');ui.controller.invalidate();ui.nextSnapshot(ui.snapshot('another-account'));ui.render();
 ui.finish(savedPage([savedMatch('private-old')]));await ui.tick();
 assert.equal(ui.all(n=>n.props?.accessibilityLabel==='Open saved message: Saved needle private-old').length,0);
 assert.equal(ui.controller.getSnapshot().pending.length,0);
});
test('backgrounding before a saved query finishes suppresses its presentation without resubmission',async()=>{
 const ui=savedHistoryScreen();savedQuery(ui);await ui.open('Search saved messages');ui.background();ui.finish(savedPage([savedMatch('private-old')]));await ui.tick();
 assert.equal(ui.all(n=>n.props?.accessibilityLabel==='Open saved message: Saved needle private-old').length,0);
 assert.equal(ui.commands.filter(x=>x.type==='searchLocalMessages').length,1);assert.equal(ui.controller.getSnapshot().pending.length,0);
});

test('reply preview can open its saved original outside the currently projected message window',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'viewStoredMessage'],messages:v.messages.map((m:any)=>m.id==='message-a2'?{...m,replyToMessageId:'older-reply-original'}:m)}));
 const button=ui.control('View replied message');assert.equal(button.props.disabled,false);
 await ui.open('View replied message');assert.equal(ui.commands.at(-1)?.type,'viewStoredMessage');assert.equal(ui.commands.at(-1)?.messageId,'older-reply-original');
 ui.finish({kind:'snapshot',completion:'read',originalOperationRef:null,snapshot:anchoredHistory(ui,'older-reply-original')});await ui.tick();
 assert.ok(ui.control('Return to latest messages'));assert.equal(ui.controller.getSnapshot().pending.length,0);
});
test('a local reply focus invalidates earlier full-window layout callbacks before they can mark read',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'markConversationRead'],messages:v.messages.map((m:any)=>m.id==='message-a2'?{...m,replyToMessageId:'message-a'}:m)}));
 const old=unreadMeasurements(ui);await ui.open('View replied message');
 old.scroll.props.onLayout({nativeEvent:{layout:{height:500}}});old.row.props.onLayout({nativeEvent:{layout:{y:200,height:80}}});await ui.tick();
 assert.equal(ui.commands.filter(x=>x.type==='markConversationRead').length,0);
});

test('an in-flight saved-original open cannot navigate after a query A to B to A round trip',async()=>{
 const ui=savedHistoryScreen(400);savedQuery(ui);await ui.open('Search saved messages');ui.finish(savedPage([savedMatch('older-a')]));await ui.tick();
 await ui.open('Open saved message: Saved needle older-a');savedQuery(ui,'different query');savedQuery(ui,'needle');
 ui.finish({kind:'snapshot',completion:'read',originalOperationRef:null,snapshot:anchoredHistory(ui,'older-a')});await ui.tick();
 assert.equal(ui.input(),undefined,'The old native state must not select a conversation pane for the newer query presentation');
 assert.equal(ui.commands.filter(x=>x.type==='viewStoredMessage').length,1);assert.equal(ui.controller.getSnapshot().pending.length,0);
});
test('a locally focused reply leaving the current native window restores the actual window rather than hiding every row',async()=>{
 const ui=screen(1000,v=>({...v,messages:v.messages.map((m:any)=>m.id==='message-a2'?{...m,replyToMessageId:'message-a'}:m)}));
 await ui.open('View replied message');assert.ok(ui.control('View full conversation'));
 const view=ui.snapshot();view.messages=view.messages.filter((m:any)=>m.id!=='message-a');view.viewRevision='latest-window-changed';ui.publishSnapshot(view);ui.render();
 assert.equal(ui.all(n=>n.props?.accessibilityLabel==='View full conversation').length,0);
 assert.ok(ui.all(n=>n.type==='Text'&&n.props?.children?.includes('Another loaded A message')).length>0);
 ui.publishSnapshot({...ui.snapshot(),viewRevision:'original-visible-again'});ui.render();
 assert.equal(ui.all(n=>n.props?.accessibilityLabel==='View full conversation').length,0,'A forgotten focus must not revive when its original returns');
 assert.equal(ui.commands.filter(x=>x.type==='sendMessage').length,0);
});

test('Traditional Chinese localizes normal controls without converting messages or the send command',async()=>{
 const untouched='服务器消息与账号保持简体 😀';
 const ui=screen(1000,v=>({...v,messages:v.messages.map((m:any)=>m.id==='message-a'?{...m,body:untouched}:m.id==='message-a2'?{...m,replyToMessageId:'message-a'}:m)}),undefined,'zh-TW');
 assert.ok(ui.control('查看回覆的原訊息'));
 assert.ok(ui.all(n=>n.type==='Text'&&n.props?.children?.includes(untouched)).length>0);
 const draft='发送给好友：服务器消息/账号仍保持简体 😀';ui.type(draft);await ui.open('傳送');
 const command=ui.commands.find(c=>c.type==='sendMessage');assert.ok(command);assert.equal(command.body,draft);
 assert.equal(command.conversationId,'room-a');assert.equal(command.replyToMessageId,null);
 ui.finish({kind:'error',code:'OUTCOME_UNKNOWN'});await ui.tick();assert.equal(ui.input().props.value,draft);
});

// F06 client compatibility: existing public DTOs only. No real device grant,
// revoke producer, native signer or network success is supplied by this driver.
const deviceBoundaryView = (view: any) => ({...view, blockedContacts: [],
  devices: [{id:'device-a',label:'Device A',state:'approved'}, {id:'device-b',label:'Device B',state:'revoked'}],
  actions:[...view.actions,'reviewDevice'],
});
async function openDeviceBoundary(ui: ReturnType<typeof screen>, label='Device A') {
  await ui.open('Profile'); await ui.open('Personal devices'); await ui.open('View device: '+label);
}
test('device boundary: local device details never dispatch an unimplemented management mutation', async()=>{
  const ui=screen(390,deviceBoundaryView);await openDeviceBoundary(ui);
  const legacy=ui.all(n=>n.type==='Pressable'&&n.props.accessibilityLabel==='Devices & recovery');
  if(legacy.length){legacy[0].props.onPress();await ui.tick();}
  assert.equal(ui.commands.length,0,'Local details must never submit the unimplemented reviewDevice write');
  assert.ok(ui.all(n=>n.type==='Text'&&JSON.stringify(n.props.children).includes('Device authorization and revocation are not connected')).length);
  assert.equal(ui.all(n=>n.type==='Pressable'&&n.props.accessibilityLabel==='Devices & recovery').length,0);
});
test('device boundary: revoked details are read only even when the native action hint contains reviewDevice', async()=>{
  const ui=screen(390,deviceBoundaryView);await openDeviceBoundary(ui,'Device B');
  assert.ok(ui.all(n=>n.type==='Text'&&JSON.stringify(n.props.children).includes('This device is revoked')).length);
  assert.equal(ui.commands.length,0);
  assert.equal(ui.controller.beginExecute({type:'reviewDevice',viewRevision:'public-view',deviceId:'device-b'}),null);
});
test('device boundary: retained original operation is visible on its own device and reviewed without resubmission', async()=>{
  const ui=screen(390,deviceBoundaryView);
  const lease=ui.controller.beginExecute({type:'reviewDevice',viewRevision:'public-view',deviceId:'device-a'});assert.ok(lease);
  ui.controller.completeExecute(lease,{context:lease.context,result:{kind:'pending',disposition:'unknown',originalOperationRef:'original-device-operation'}});ui.controller.release(lease);ui.render();
  await openDeviceBoundary(ui);
  assert.ok(ui.all(n=>n.type==='Text'&&JSON.stringify(n.props.children).includes('It will not be submitted again')).length);
  await ui.open('Review original operation');
  assert.equal(ui.commands.length,0,'Opening the operation is only local navigation');
  await ui.open('Review original operation');
  assert.deepEqual(ui.commands,[{type:'reviewRecovery',originalOperationRef:'original-device-operation'}]);
  ui.finish({kind:'originalReview',originalOperationRef:'original-device-operation',resolution:'unresolved',nextStep:'review-only'});await ui.tick();
  assert.equal(ui.controller.getSnapshot().pending[0]!.resolution,'unresolved');
  assert.equal(ui.controller.getSnapshot().snapshot?.kind,'AUTHORIZED');
});
test('device boundary: an original from device A does not appear on device B', async()=>{
  const ui=screen(390,deviceBoundaryView);const lease=ui.controller.beginExecute({type:'reviewDevice',viewRevision:'public-view',deviceId:'device-a'});assert.ok(lease);
  ui.controller.completeExecute(lease,{context:lease.context,result:{kind:'pending',disposition:'unknown',originalOperationRef:'original-device-a'}});ui.controller.release(lease);ui.render();
  await openDeviceBoundary(ui,'Device B');
  assert.equal(ui.all(n=>n.type==='Text'&&JSON.stringify(n.props.children).includes('It will not be submitted again')).length,0);
  assert.equal(ui.controller.getSnapshot().pending.length,1);
});
test('device boundary: changing accounts hides retained device operations without deleting their original', async()=>{
  const ui=screen(390,deviceBoundaryView);const lease=ui.controller.beginExecute({type:'reviewDevice',viewRevision:'public-view',deviceId:'device-a'});assert.ok(lease);
  ui.controller.completeExecute(lease,{context:lease.context,result:{kind:'pending',disposition:'unknown',originalOperationRef:'original-device-a'}});ui.controller.release(lease);ui.publish('different-account');ui.render();
  await openDeviceBoundary(ui);
  assert.equal(ui.all(n=>n.type==='Text'&&JSON.stringify(n.props.children).includes('It will not be submitted again')).length,0);
  assert.equal(ui.controller.getSnapshot().pending[0]!.accountViewRef,'public-account');
});
test('device boundary: a decoded LOCKED send reply hides messaging, retains original draft and never automatically resends', async()=>{
  const ui=screen(1000,deviceBoundaryView);ui.type('KEEP ORIGINAL DEVICE DRAFT');await ui.open('Send');
  ui.finish({kind:'error',code:'LOCKED'});await ui.tick();
  assert.equal(ui.controller.getSnapshot().snapshot?.kind,'LOCKED');assert.equal(ui.controller.getSnapshot().pending.length,1);
  assert.equal(ui.all(n=>n.type==='TextInput'&&n.props.multiline).length,0);assert.equal(ui.timers(),0);
  ui.publish();ui.render();assert.equal(ui.input().props.value,'KEEP ORIGINAL DEVICE DRAFT');assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,1);
  assert.equal(ui.control('Send').props.disabled,true);
});
test('device boundary: LOCKED inbox projection removes readable messages and scheduled inbox refresh', async()=>{
  const ui=screen(1000,deviceBoundaryView);assert.equal(ui.timers(),1);
  const oldSend=ui.control('Send');ui.publishSnapshot({kind:'LOCKED'} as any);ui.render();oldSend.props.onPress();await ui.tick();
  assert.equal(ui.timers(),0);assert.equal(ui.all(n=>n.type==='TextInput'&&n.props.multiline).length,0);
  assert.equal(ui.commands.length,0);
});
test('device boundary: a normal same-account read after LOCKED retains the draft without granting a resend', async()=>{
  const ui=screen(1000,deviceBoundaryView);ui.type('KEEP THROUGH CURRENT READ');await ui.open('Send');ui.finish({kind:'error',code:'LOCKED'});await ui.tick();
  ui.holdReads();await ui.open('Check current status');assert.equal(ui.all(n=>n.type==='TextInput'&&n.props.multiline).length,0);
  ui.resolveRead();await ui.tick();assert.equal(ui.input().props.value,'KEEP THROUGH CURRENT READ');assert.equal(ui.control('Send').props.disabled,true);assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,1);
});
test('device boundary: a different-account read after LOCKED cannot reveal the previous editor', async()=>{
  const ui=screen(1000,deviceBoundaryView);ui.type('PRIVATE ORIGINAL ACCOUNT');await ui.open('Send');ui.finish({kind:'error',code:'LOCKED'});await ui.tick();
  ui.nextSnapshot(ui.snapshot('another-account'));await ui.open('Check current status');assert.equal(ui.input().props.value,'');
  assert.equal(ui.controller.getSnapshot().pending[0]!.accountViewRef,'public-account');assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,1);
});

// Original UI lifecycle controls only: no Native grant, publication, account or
// transport is supplied by these public snapshots/results.
const entryDraftView=(v:any)=>({...v,audiences:[{id:'public-audience',label:'Public selected audience'}],actions:[...v.actions,'publishMoment','requestContact']});
const unavailableEntry=()=>({kind:'UNAVAILABLE',gaps:['AUTHORIZED_PRODUCT_PROJECTION_UNAVAILABLE']});
const momentInput=(ui:ReturnType<typeof screen>)=>{const n=ui.all(n=>n.type==='TextInput'&&n.props.maxLength===5000)[0];assert.ok(n);return n;};
const identifierInput=(ui:ReturnType<typeof screen>)=>{const n=ui.all(n=>n.type==='TextInput'&&n.props.maxLength===512)[0];assert.ok(n);return n;};
async function composeEntryMoment(ui:ReturnType<typeof screen>,body:string){
 await ui.open('Feed');await ui.open('Share with the people you choose');momentInput(ui).props.onChangeText(body);ui.render();
 await ui.open('Who can see this?');await ui.open('Public selected audience');await ui.open('Use selected audience');
}
test('entry draft lifetime: unavailable view hides moment editor and restores same-account unsent text',async()=>{
 const ui=screen(1000,entryDraftView);await composeEntryMoment(ui,'PUBLIC KEEP MOMENT');
 ui.publishSnapshot(unavailableEntry()as any);ui.render();assert.equal(ui.all(n=>n.type==='TextInput'&&n.props.maxLength===5000).length,0);
 ui.publish();ui.render();await ui.open('Share with the people you choose');assert.equal(momentInput(ui).props.value,'PUBLIC KEEP MOMENT');assert.equal(ui.commands.length,0);
});
test('entry draft lifetime: unavailable view hides friend input and preserves its same-account draft',async()=>{
 const ui=screen(1000,entryDraftView);await ui.open('Friends');await ui.open('Add a friend');identifierInput(ui).props.onChangeText('public-retained-person');ui.render();
 ui.publishSnapshot(unavailableEntry()as any);ui.render();assert.equal(ui.all(n=>n.type==='TextInput'&&n.props.maxLength===512).length,0);
 ui.publish();ui.render();await ui.open('Add a friend');assert.equal(identifierInput(ui).props.value,'public-retained-person');assert.equal(ui.commands.length,0);
});
test('entry draft lifetime: UNKNOWN moment retains text across missing view and cannot auto publish again',async()=>{
 const ui=screen(1000,entryDraftView);await composeEntryMoment(ui,'PUBLIC UNKNOWN MOMENT');await ui.open('Create a moment');
 ui.finish({kind:'pending',disposition:'unknown',originalOperationRef:'public-original-moment'});await ui.tick();ui.publishSnapshot(unavailableEntry()as any);ui.render();ui.publish();ui.render();await ui.open('Share with the people you choose');
 assert.equal(momentInput(ui).props.value,'PUBLIC UNKNOWN MOMENT');assert.equal(ui.control('Create a moment').props.disabled,true);assert.equal(ui.commands.filter(c=>c.type==='publishMoment').length,1);assert.equal(ui.controller.getSnapshot().pending[0]!.originalOperationRef,'public-original-moment');
});
test('entry draft lifetime: a pre-edit publish callback cannot submit an older moment body',async()=>{
 const ui=screen(1000,entryDraftView);await composeEntryMoment(ui,'PUBLIC EARLIER MOMENT');const old=ui.control('Create a moment');momentInput(ui).props.onChangeText('PUBLIC NEWER MOMENT');old.props.onPress();await ui.tick();
 assert.equal(ui.commands.filter(c=>c.type==='publishMoment').length,0);assert.equal(momentInput(ui).props.value,'PUBLIC NEWER MOMENT');
});
test('entry draft lifetime: confirmed moment clears its draft and rejects a retained publish callback',async()=>{
 const ui=screen(1000,entryDraftView);await composeEntryMoment(ui,'PUBLIC ONE MOMENT');const old=ui.control('Create a moment');old.props.onPress();await ui.tick();
 ui.finish({kind:'snapshot',snapshot:ui.snapshot(),completion:'confirmed',originalOperationRef:'public-confirmed-moment'});await ui.tick();assert.equal(momentInput(ui).props.value,'');old.props.onPress();await ui.tick();assert.equal(ui.commands.filter(c=>c.type==='publishMoment').length,1);
});
test('entry draft lifetime: another account cannot see prior moment text or selected audience',async()=>{
 const ui=screen(1000,entryDraftView);await composeEntryMoment(ui,'PUBLIC PRIVATE FIRST ACCOUNT');ui.publishSnapshot(unavailableEntry()as any);ui.render();ui.publish('another-account');ui.render();await ui.open('Share with the people you choose');assert.equal(momentInput(ui).props.value,'');assert.equal(ui.control('Create a moment').props.disabled,true);
});
test('entry draft lifetime: explicit lock keeps prior editor clearing semantics',async()=>{
 const ui=screen(1000,entryDraftView);await composeEntryMoment(ui,'PUBLIC CLEAR ON EXPLICIT LOCK');ui.publishSnapshot({kind:'LOCKED'}as any);ui.render();assert.equal(ui.all(n=>n.type==='TextInput'&&n.props.maxLength===5000).length,0);ui.publish();ui.render();await ui.open('Share with the people you choose');assert.equal(momentInput(ui).props.value,'');
});
test('entry draft lifetime: fresh explicit publication uses the current edited body',async()=>{
 const ui=screen(1000,entryDraftView);await composeEntryMoment(ui,'PUBLIC FIRST BODY');momentInput(ui).props.onChangeText('PUBLIC CURRENT BODY');ui.render();await ui.open('Create a moment');
 assert.deepEqual(ui.commands,[{type:'publishMoment',viewRevision:'public-view',body:'PUBLIC CURRENT BODY',audienceId:'public-audience'}]);
});
test('entry draft lifetime: confirming an earlier publication preserves later editor changes',async()=>{
 const ui=screen(1000,entryDraftView);await composeEntryMoment(ui,'PUBLIC SENT BODY');await ui.open('Create a moment');momentInput(ui).props.onChangeText('PUBLIC LATER UNSENT BODY');ui.render();
 ui.finish({kind:'snapshot',snapshot:ui.snapshot(),completion:'confirmed',originalOperationRef:'public-earlier-publish'});await ui.tick();assert.equal(momentInput(ui).props.value,'PUBLIC LATER UNSENT BODY');assert.equal(ui.commands.filter(c=>c.type==='publishMoment').length,1);
});
test('entry draft lifetime: restored friend draft still needs one fresh explicit request',async()=>{
 const ui=screen(1000,entryDraftView);await ui.open('Friends');await ui.open('Add a friend');identifierInput(ui).props.onChangeText('public-fresh-explicit');ui.render();ui.publishSnapshot(unavailableEntry()as any);ui.render();ui.publish();ui.render();await ui.open('Add a friend');assert.equal(ui.commands.length,0);await ui.open('Send request');assert.deepEqual(ui.commands,[{type:'requestContact',viewRevision:'public-view',identifier:'public-fresh-explicit'}]);
});

test('first-device setup follows observed account and never follows refused login',async()=>{
 for(const status of ['ACCOUNT_OBSERVED','REFUSED']) {
  const ui=screen(400,unpreparedDevice,undefined,'en',false,status);await ui.loginGate.recoverOriginal();ui.render();await ui.open('Continue');
  await ui.loginGate.execute('begin','newIdentityFirstDevice');ui.render();
  const prepare=ui.all((n:any)=>n.props?.accessibilityLabel==='Prepare this device')[0];
  if(status==='ACCOUNT_OBSERVED'){assert.ok(prepare);prepare.props.onPress();await ui.tick();assert.equal(ui.preparations(),1)}
  else {assert.equal(prepare,undefined);assert.equal(ui.preparations(),0)}
 }
});


test('offline read failure preserves UNKNOWN original and draft across explicit reconnect read', async () => {
  const ui = screen(1000, view => ({...view, actions: ['openConversation', 'sendMessage']}));
  ui.type('Original offline draft'); ui.control('Send').props.onPress();
  ui.finish({kind:'pending',disposition:'unknown',originalOperationRef:'public-offline-original'}); await ui.tick();
  ui.failNextRead(); await ui.open('Check send status');
  assert.equal(ui.controller.getSnapshot().snapshot?.kind,'LOCKED');
  assert.equal(ui.controller.getSnapshot().pending[0]?.originalOperationRef,'public-offline-original');
  assert.equal(ui.controller.getSnapshot().pending[0]?.resolution,'unresolved');
  assert.deepEqual(ui.commands.map(c=>c.type),['sendMessage']);
  ui.nextSnapshot({...ui.snapshot(),actions:['openConversation','sendMessage','reviewRecovery']});
  await ui.open('Check current status');
  assert.equal(ui.controller.getSnapshot().snapshot?.kind,'AUTHORIZED');
  assert.equal(ui.input().props.value,'Original offline draft');
  assert.equal(ui.control('Send').props.disabled,true);
  assert.equal(ui.controller.getSnapshot().pending[0]?.originalOperationRef,'public-offline-original');
  assert.deepEqual(ui.commands.map(c=>c.type),['sendMessage']);
});


test('selecting B before login invalidates a retained A selection without preparing a device', async () => {
 const ui=screen(400,unpreparedDevice); await ui.loginGate.recoverOriginal();ui.render();
 const oldA=ui.control('New account'), chooseB=ui.control('Existing account');
 assert.equal(oldA.props.disabled,false); assert.equal(chooseB.props.disabled,false);
 chooseB.props.onPress(); ui.render();
 const before=ui.all(n=>n.type==='AccountLoginPanel')[0]; assert.ok(before); assert.equal(before.props.intent,'existingIdentityAddDevice');
 oldA.props.onPress();await ui.tick();
 const after=ui.all(n=>n.type==='AccountLoginPanel')[0];assert.ok(after);assert.equal(after.props.intent,'existingIdentityAddDevice');
 assert.equal(ui.preparations(),0);assert.equal(ui.all(n=>n.props?.accessibilityLabel==='Prepare this device').length,0);
 assert.equal(ui.loginGate.getSnapshot().intent,null);
});


test('uncertain first-device setup is visibly held and old prepare callbacks cannot restart it',async()=>{
 const ui=screen(400,unpreparedDevice,undefined,'en',false,'ACCOUNT_OBSERVED');await ui.loginGate.recoverOriginal();ui.render();await ui.open('Continue');await ui.loginGate.execute('begin','newIdentityFirstDevice');ui.render();
 const old=ui.control('Prepare this device');assert.equal(old.props.disabled,false);ui.setSetupUncertain(true);assert.equal(ui.control('Prepare this device').props.disabled,true);
 old.props.onPress();await ui.tick();assert.equal(ui.preparations(),0);
 assert.ok(ui.all(n=>n.type==='Text' && JSON.stringify(n.props.children).includes('original device setup result is unknown')).length>0);
 assert.ok(ui.all(n=>n.type==='Text' && JSON.stringify(n.props.children).includes('do not start setup again')).length>0);
});


test('uncertain first-device guidance tells Chinese users the result cannot yet be checked',async()=>{
 for(const [lang,message] of [['zh','目前无法查看原操作结果'],['zh-Hant','目前無法查看原操作結果']] as const){
 const ui=screen(400,unpreparedDevice,undefined,lang,false,'ACCOUNT_OBSERVED');await ui.loginGate.recoverOriginal();ui.render();
 const next=ui.all(n=>n.props?.accessibilityLabel===(lang==='zh'?'继续':'繼續'))[0];assert.ok(next);next.props.onPress();await ui.tick();await ui.loginGate.execute('begin','newIdentityFirstDevice');ui.render();ui.setSetupUncertain(true);
 assert.ok(ui.all(n=>n.type==='Text'&&JSON.stringify(n.props.children).includes(message)).length>0);assert.equal(ui.preparations(),0);}
});

test('contact request identifier accepts queued typing after same-account refresh',async()=>{
 const ui=screen(1000,entryDraftView);await ui.open('Friends');await ui.open('Add a friend');
 const input=identifierInput(ui);input.props.onChangeText('public-');ui.render();
 const before=identifierInput(ui);ui.publishSnapshot({...ui.snapshot(),viewRevision:'contact-refresh'});before.props.onChangeText('public-person');ui.render();
 assert.equal(identifierInput(ui).props.value,'public-person');assert.equal(ui.commands.length,0);
 await ui.open('Send request');assert.deepEqual(ui.commands,[{type:'requestContact',viewRevision:'contact-refresh',identifier:'public-person'}]);
});


test('old contact identifier callbacks cannot alter a new account, closed dialog or background',async()=>{
 for(const boundary of ['account','dialog','background'] as const){
 const ui=screen(1000,entryDraftView);await ui.open('Friends');await ui.open('Add a friend');identifierInput(ui).props.onChangeText('public-original');ui.render();const old=identifierInput(ui);
 if(boundary==='account'){ui.publish('public-account-b');ui.render();}else if(boundary==='dialog'){await ui.open('Close');}else ui.background();
 old.props.onChangeText('public-stale');await ui.tick();assert.equal(ui.commands.length,0,boundary);
 if(boundary==='account'){await ui.open('Friends');await ui.open('Add a friend');assert.notEqual(identifierInput(ui).props.value,'public-stale');}
 else if(boundary==='dialog'){await ui.open('Add a friend');assert.equal(identifierInput(ui).props.value,'public-original');}
 else assert.equal(identifierInput(ui).props.value,'public-original');
 }
});

test('friend directory search accepts queued typing during same-account refresh',async()=>{
 const ui=screen(1000,withContacts);await ui.open('Friends');const input=ui.control('Search friends');input.props.onChangeText('Con');ui.render();const old=ui.control('Search friends');
 ui.publishSnapshot({...ui.snapshot(),viewRevision:'directory-refresh'});old.props.onChangeText('Contact B');ui.render();assert.equal(ui.control('Search friends').props.value,'Contact B');assert.equal(ui.commands.length,0);
});


test('old friend search cannot edit another account, section or background',async()=>{
 for(const boundary of ['account','section','background'] as const){const ui=screen(1000,withContacts);await ui.open('Friends');const old=ui.control('Search friends');old.props.onChangeText('Contact');ui.render();
 if(boundary==='account'){ui.publish('public-account-b');ui.render();await ui.open('Friends');}else if(boundary==='section')await ui.open('Chats');else ui.background();
 old.props.onChangeText('stale-search');await ui.tick();if(boundary==='section')await ui.open('Friends');assert.notEqual(ui.control('Search friends').props.value,'stale-search');assert.equal(ui.commands.length,0,boundary);}
});

test('accepting a projected incoming request can open its returned contact route and send once',async()=>{
 let accepted=false;
 const ui=screen(400,v=>({...v,actions:[...v.actions,'acceptContact'],contacts:accepted?withContacts(v).contacts:[],contactRequests:accepted?[]:[{id:'request-b',peerAccountId:'peer-b',displayName:'Contact B',publicIdentifier:'public-b',direction:'incoming'}]}));
 await ui.open('Friends');await ui.open('Friend requests');await ui.open('Accept request: Contact B');
 assert.equal(ui.commands.length,1);assert.deepEqual(ui.commands[0],{type:'acceptContact',viewRevision:'public-view',requestId:'request-b'});assert.equal((ui.controller.getSnapshot().snapshot as any).contacts.length,0);
 accepted=true;ui.finish({kind:'snapshot',completion:'confirmed',originalOperationRef:'accepted-original',snapshot:ui.snapshot()});await ui.tick();
 await ui.open('Back');await ui.open('View contact: Contact B');await ui.open('Chat with Contact B');assert.equal((ui.controller.getSnapshot().snapshot as any).activeConversationId,'room-b');
 ui.type('Hello B');await ui.open('Send');assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,1);assert.equal(ui.commands.at(-1).conversationId,'room-b');assert.equal(ui.commands.at(-1).body,'Hello B');
});

test('local message search keeps consecutive input events from the same visible field',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'searchLocalMessages']}));await ui.open('Open local search');
 const input=ui.control('Local message query');input.props.onChangeText('h');input.props.onChangeText('hello');ui.render();
 assert.equal(ui.control('Local message query').props.value,'hello');assert.equal(ui.commands.length,0);
});


test('old local search field cannot change a replacement panel or another account',async()=>{
 for(const boundary of ['reopen','account','background'] as const){const ui=screen(1000,v=>({...v,actions:[...v.actions,'searchLocalMessages']}));await ui.open('Open local search');const old=ui.control('Local message query');old.props.onChangeText('original');ui.render();
 if(boundary==='reopen'){await ui.open('Close search view');await ui.open('Open local search');}else if(boundary==='account'){ui.publish('public-account-b');ui.render();await ui.open('Open local search');}else ui.background();
 const before=ui.control('Local message query').props.value;old.props.onChangeText('old-stale');await ui.tick();assert.equal(ui.control('Local message query').props.value,before,boundary);assert.equal(ui.commands.length,0,boundary);}
});

test('local message search keeps queued input after same-account read refresh',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'searchLocalMessages']}));await ui.open('Open local search');const old=ui.control('Local message query');old.props.onChangeText('h');ui.render();const newer=ui.control('Local message query');
 ui.publishSnapshot({...ui.snapshot(),viewRevision:'search-refresh'});newer.props.onChangeText('hello');ui.render();assert.equal(ui.control('Local message query').props.value,'hello');assert.equal(ui.commands.length,0);
});

test('accepted contact route survives failed status read without resending an UNKNOWN message',async()=>{
 let accepted=false; const ui=screen(400,v=>({...v,actions:[...v.actions.filter((a:string)=>a!=='reviewRecovery'),'acceptContact'],contacts:accepted?withContacts(v).contacts:[],contactRequests:accepted?[]:[{id:'request-b',peerAccountId:'peer-b',displayName:'Contact B',publicIdentifier:'public-b',direction:'incoming'}]}));
 await ui.open('Friends');await ui.open('Friend requests');await ui.open('Accept request: Contact B');accepted=true;ui.finish({kind:'snapshot',completion:'confirmed',originalOperationRef:'accepted-original',snapshot:ui.snapshot()});await ui.tick();
 await ui.open('Back');await ui.open('View contact: Contact B');await ui.open('Chat with Contact B');ui.type('Retain B message');await ui.open('Send');ui.finish({kind:'pending',disposition:'unknown',originalOperationRef:'send-b-original'});await ui.tick();
 ui.failNextRead();await ui.open('Check send status');assert.equal(ui.controller.getSnapshot().snapshot?.kind,'LOCKED');assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,1);
 ui.nextSnapshot(ui.snapshot('public-account','room-b'));await ui.open('Check current status');assert.equal(ui.controller.getSnapshot().snapshot?.kind,'AUTHORIZED');assert.equal(ui.input().props.value,'Retain B message');assert.equal(ui.control('Send').props.disabled,true);assert.equal(ui.controller.getSnapshot().pending[0]?.originalOperationRef,'send-b-original');assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,1);
 ui.nextSnapshot({...ui.snapshot('public-account','room-b'),actions:[...ui.snapshot().actions,'reviewRecovery'],recoveries:[{originalOperationRef:'send-b-original',label:'Original B send',state:'unknown'}]});
 await ui.open('Check send status');assert.equal(ui.commands.at(-1)?.type,'reviewRecovery');assert.equal(ui.commands.at(-1)?.originalOperationRef,'send-b-original');assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,1);
 ui.finish({kind:'originalReview',originalOperationRef:'send-b-original',resolution:'unresolved',nextStep:'review-only'});await ui.tick();assert.equal(ui.controller.getSnapshot().pending[0]?.resolution,'unresolved');assert.equal(ui.input().props.value,'Retain B message');
});

test('unread refresh cannot mark a message using the previous view layout',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'markConversationRead'],conversations:v.conversations.map((c:any)=>c.id==='room-a'?{...c,unreadCount:0}:c)}));
 const old=unreadMeasurements(ui);old.scroll.props.onLayout({nativeEvent:{layout:{height:500}}});old.row.props.onLayout({nativeEvent:{layout:{y:200,height:80}}});await ui.tick();assert.equal(ui.commands.length,0);
 const view=ui.snapshot();const inserted={...view.messages[0],id:'message-before-latest',body:'New content changes the list height'};ui.publishSnapshot({...view,viewRevision:'fresh-unread-view',messages:[view.messages[0],inserted,...view.messages.slice(1)],conversations:view.conversations.map((c:any)=>c.id==='room-a'?{...c,unreadCount:7}:c)});ui.render();await ui.tick();
 assert.equal(ui.commands.filter(c=>c.type==='markConversationRead').length,0,'old geometry cannot acknowledge new snapshot');
 const fresh=unreadMeasurements(ui);assert.notEqual(fresh.row.props.key,old.row.props.key,'changed list remounts latest row for native layout');fresh.scroll.props.onLayout({nativeEvent:{layout:{height:500}}});fresh.row.props.onLayout({nativeEvent:{layout:{y:200,height:80}}});await ui.tick();assert.equal(ui.commands.filter(c=>c.type==='markConversationRead').length,1);
});

test('same revision with changed messages cannot accept an old latest-row layout callback',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'markConversationRead']}));const old=unreadMeasurements(ui);old.scroll.props.onLayout({nativeEvent:{layout:{height:500}}});
 const view=ui.snapshot();const inserted={...view.messages[0],id:'message-before-latest',body:'new height'};ui.publishSnapshot({...view,messages:[view.messages[0],inserted,...view.messages.slice(1)],conversations:view.conversations.map((c:any)=>c.id==='room-a'?{...c,unreadCount:7}:c)});
 old.row.props.onLayout({nativeEvent:{layout:{y:200,height:80}}});await ui.tick();assert.equal(ui.commands.filter(c=>c.type==='markConversationRead').length,0);
});

test('late inbox read cannot publish after app state becomes background before its listener runs',async()=>{
 const ui=screen();ui.enableDeactivation();ui.type('Retain on background');ui.holdReads();ui.nextSnapshot({...ui.snapshot(),viewRevision:'late-background-view'});ui.sample();assert.equal(ui.reads(),1);ui.background();ui.resolveRead();await ui.tick();
 assert.notEqual(ui.controller.getSnapshot().snapshot?.kind,'AUTHORIZED','background reply must not publish an authorized view');assert.equal(ui.controller.getSnapshot().active,false);assert.equal(ui.commands.length,0);
 ui.foreground();ui.controller.activate();ui.nextSnapshot(ui.snapshot());ui.render();assert.equal(ui.reads(),2);ui.resolveRead();await ui.tick();assert.equal(ui.controller.getSnapshot().snapshot?.kind,'AUTHORIZED');assert.equal(ui.input().props.value,'Retain on background');assert.equal(ui.commands.length,0);
});


test('failed background read retains the exact UNKNOWN send and restores its draft on foreground',async()=>{
 const ui=screen(1000,v=>({...v,actions:v.actions.filter((a:string)=>a!=='reviewRecovery')}));ui.enableDeactivation();ui.type('Original pending message');ui.control('Send').props.onPress();ui.finish({kind:'pending',disposition:'unknown',originalOperationRef:'background-send-original'});await ui.tick();
 ui.holdReads();await ui.open('Check send status');assert.equal(ui.reads(),1);ui.background();ui.rejectRead();await ui.tick();assert.equal(ui.controller.getSnapshot().active,false);assert.equal(ui.controller.getSnapshot().pending[0]?.originalOperationRef,'background-send-original');assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,1);
 ui.foreground();ui.controller.activate();ui.nextSnapshot(ui.snapshot());ui.render();ui.resolveRead();await ui.tick();assert.equal(ui.input().props.value,'Original pending message');assert.equal(ui.control('Send').props.disabled,true);assert.equal(ui.controller.getSnapshot().pending[0]?.resolution,'unresolved');assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,1);
});

test('late confirmed send while backgrounded retains original rather than publishing or clearing draft',async()=>{
 const ui=screen();ui.enableDeactivation();ui.type('Keep background send');ui.control('Send').props.onPress();assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,1);
 ui.background();ui.finish({kind:'snapshot',completion:'confirmed',originalOperationRef:'background-confirmed-original',snapshot:ui.snapshot()});await ui.tick();
 assert.equal(ui.controller.getSnapshot().active,false);assert.notEqual(ui.controller.getSnapshot().snapshot?.kind,'AUTHORIZED');assert.equal(ui.controller.getSnapshot().pending[0]?.originalOperationRef,'background-confirmed-original');assert.equal(ui.controller.getSnapshot().pending[0]?.resolution,'unresolved');
 ui.foreground();ui.controller.activate();ui.nextSnapshot(ui.snapshot());ui.render();await ui.tick();assert.equal(ui.input().props.value,'Keep background send');assert.equal(ui.control('Send').props.disabled,true);assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,1);
});


test('a rejected send while backgrounded retains UNKNOWN without a fabricated reference',async()=>{
 const ui=screen();ui.enableDeactivation();ui.type('Keep rejected send');ui.control('Send').props.onPress();ui.background();ui.rejectExecute();await ui.tick();
 const pending=ui.controller.getSnapshot().pending[0];assert.equal(ui.controller.getSnapshot().active,false);assert.equal(pending?.resolution,'unresolved');assert.equal(pending?.originalOperationRef,null);assert.equal(pending?.disposition,'unknown');
 ui.foreground();ui.controller.activate();ui.nextSnapshot(ui.snapshot());ui.render();await ui.tick();assert.equal(ui.input().props.value,'Keep rejected send');assert.equal(ui.control('Send').props.disabled,true);assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,1);
});


test('unread layout rejects a delayed row after system font scale changes',async()=>{
 const ui=localUnreadScreen();const old=unreadMeasurements(ui);old.scroll.props.onLayout({nativeEvent:{layout:{height:500}}});ui.setFontScale(1.8);
 old.row.props.onLayout({nativeEvent:{layout:{y:200,height:80}}});assert.equal(ui.commands.filter(c=>c.type==='markConversationRead').length,0,'old font geometry must not mark before rerender');
 ui.render();old.row.props.onLayout({nativeEvent:{layout:{y:200,height:80}}});await ui.tick();assert.equal(ui.commands.filter(c=>c.type==='markConversationRead').length,0,'old font geometry must not mark after rerender');
 const fresh=unreadMeasurements(ui);assert.notEqual(fresh.row.props.key,old.row.props.key);attachChatWindow(fresh, 120);fresh.scroll.props.onLayout({nativeEvent:{layout:{height:500}}});fresh.row.props.onLayout({nativeEvent:{layout:{y:200,height:120}}});await ui.tick();assert.equal(ui.commands.filter(c=>c.type==='markConversationRead').length,1);
});

test('unread layout rejects a delayed row after window height changes',async()=>{
 const ui=localUnreadScreen();const old=unreadMeasurements(ui);old.scroll.props.onLayout({nativeEvent:{layout:{height:500}}});ui.setWindowHeight(400);
 old.row.props.onLayout({nativeEvent:{layout:{y:420,height:60}}});assert.equal(ui.commands.filter(c=>c.type==='markConversationRead').length,0);
 ui.render();old.row.props.onLayout({nativeEvent:{layout:{y:420,height:60}}});await ui.tick();assert.equal(ui.commands.filter(c=>c.type==='markConversationRead').length,0);
 const fresh=unreadMeasurements(ui);assert.notEqual(fresh.row.props.key,old.row.props.key);fresh.scroll.props.onLayout({nativeEvent:{layout:{height:200}}});fresh.row.props.onLayout({nativeEvent:{layout:{y:420,height:60}}});await ui.tick();assert.equal(ui.commands.filter(c=>c.type==='markConversationRead').length,0);
});

test('unread count change without layout change keeps valid visible measurement',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'markConversationRead'],conversations:v.conversations.map((c:any)=>c.id==='room-a'?{...c,unreadCount:0}:c)}));const old=unreadMeasurements(ui);old.scroll.props.onLayout({nativeEvent:{layout:{height:500}}});old.row.props.onLayout({nativeEvent:{layout:{y:200,height:80}}});await ui.tick();assert.equal(ui.commands.length,0);
 const v=ui.snapshot();ui.publishSnapshot({...v,viewRevision:'unread-only-change',conversations:v.conversations.map((c:any)=>c.id==='room-a'?{...c,unreadCount:7}:c)});ui.render();await ui.tick();assert.equal(ui.commands.filter(c=>c.type==='markConversationRead').length,1);
});

test('returning to chats does not mark unread using a previous unmounted viewport',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'markConversationRead'],conversations:v.conversations.map((c:any)=>c.id==='room-a'?{...c,unreadCount:0}:c)}));
 const old=unreadMeasurements(ui);old.scroll.props.onLayout({nativeEvent:{layout:{height:500}}});old.row.props.onLayout({nativeEvent:{layout:{y:200,height:80}}});await ui.tick();assert.equal(ui.commands.length,0);
 await ui.open('Friends');const view=ui.snapshot();ui.publishSnapshot({...view,viewRevision:'return-view',conversations:view.conversations.map((c:any)=>c.id==='room-a'?{...c,unreadCount:7}:c)});ui.render();
 await ui.open('Chats');assert.equal(ui.commands.filter(c=>c.type==='markConversationRead').length,0,'previous viewport was unmounted');
 const fresh=unreadMeasurements(ui);attachChatWindow(fresh, 80);fresh.scroll.props.onLayout({nativeEvent:{layout:{height:500}}});fresh.row.props.onLayout({nativeEvent:{layout:{y:200,height:80}}});await ui.tick();assert.equal(ui.commands.filter(c=>c.type==='markConversationRead').length,1);
});

test('phone reopens the same conversation without reusing the old viewport for unread',async()=>{
 let unread=0;const ui=screen(390,v=>({...v,actions:[...v.actions,'markConversationRead'],conversations:v.conversations.map((c:any)=>c.id==='room-a'?{...c,unreadCount:unread}:c)}));
 await ui.open('Room A');const old=unreadMeasurements(ui);old.scroll.props.onLayout({nativeEvent:{layout:{height:500}}});old.row.props.onLayout({nativeEvent:{layout:{y:200,height:80}}});await ui.tick();assert.equal(ui.commands.filter(c=>c.type==='markConversationRead').length,0);
 assert.equal(ui.back(),true);unread=7;await ui.open('Room A');assert.equal(ui.commands.filter(c=>c.type==='markConversationRead').length,0);
 const fresh=unreadMeasurements(ui);attachChatWindow(fresh, 80);fresh.scroll.props.onLayout({nativeEvent:{layout:{height:500}}});fresh.row.props.onLayout({nativeEvent:{layout:{y:200,height:80}}});await ui.tick();assert.equal(ui.commands.filter(c=>c.type==='markConversationRead').length,1);
});

test('attachment invalidated by view refresh cannot silently turn its caption into a text-only send',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'selectAttachment','sendAttachment']}));ui.type('Caption intended for a file');await ui.open('Attach a file');ui.finish({kind:'attachmentSelection',selectionReference:'public-selection-a',displayName:'public-photo.png'});await ui.tick();assert.ok(ui.control('Send attachment'));
 ui.publishSnapshot({...ui.snapshot(),viewRevision:'refreshed-view'});ui.render();await ui.tick();
 assert.equal(ui.control('Send').props.disabled,true,'text-only send needs explicit user choice after attachment expires');assert.equal(ui.input().props.value,'Caption intended for a file');assert.equal(ui.commands.filter(c=>c.type==='sendMessage'||c.type==='sendAttachment').length,0);
});

test('expired attachment needs an explicit text-only choice and never sends automatically',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'selectAttachment','sendAttachment','loadDraft','saveDraft']}));await initProtected(ui);ui.type('Caption kept');await ui.open('Attach a file');ui.finish({kind:'attachmentSelection',selectionReference:'public-selection-a',displayName:'public-photo.png'});await ui.tick();
 ui.publishSnapshot({...ui.snapshot(),viewRevision:'fresh-attachment-view'});ui.render();await ui.tick();const oldSend=ui.control('Send');oldSend.props.onPress();await ui.tick();assert.equal(ui.commands.filter(c=>c.type==='sendMessage'||c.type==='sendAttachment').length,0);
 await ui.open('Continue without attachment');assert.equal(ui.commands.at(-1)?.cancelAttachmentReference,'public-selection-a');ui.finish({kind:'draft',conversationId:'room-a',draftRevision:'1',body:'Caption kept',replyToMessageId:null,completion:'stored',originalOperationRef:null});await ui.tick();assert.equal(ui.control('Send').props.disabled,false);assert.equal(ui.input().props.value,'Caption kept');await ui.open('Send');assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,1);assert.equal(ui.commands.at(-1)?.body,'Caption kept');
});

test('reselecting an expired file restores only the new original attachment selection',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'selectAttachment','sendAttachment','loadDraft','saveDraft']}));await initProtected(ui);ui.type('Caption kept');await ui.open('Attach a file');ui.finish({kind:'attachmentSelection',selectionReference:'public-selection-a',displayName:'public-photo.png'});await ui.tick();ui.publishSnapshot({...ui.snapshot(),viewRevision:'fresh-attachment-view'});ui.render();await ui.tick();
 await ui.open('Attach a file');ui.finish({kind:'attachmentSelection',selectionReference:'public-selection-b',displayName:'new-photo.png'});await ui.tick();assert.equal(ui.all(n=>n.props?.accessibilityLabel==='Continue without attachment').length,0);await saveSelected(ui);await ui.open('Send attachment');assert.equal(ui.commands.at(-1)?.selectionReference,'public-selection-b');assert.equal(ui.commands.at(-1)?.caption,'Caption kept');assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,0);
});

test('an expired attachment warning follows its conversation, not another room or account',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'selectAttachment','sendAttachment']}));ui.type('Room A caption');await ui.open('Attach a file');ui.finish({kind:'attachmentSelection',selectionReference:'public-selection-a',displayName:'public-photo.png'});await ui.tick();ui.publishSnapshot({...ui.snapshot(),viewRevision:'fresh-attachment-view'});ui.render();await ui.tick();
 await ui.open('Room B');ui.type('Room B text');assert.equal(ui.all(n=>n.props?.accessibilityLabel==='Continue without attachment').length,0);assert.equal(ui.control('Send').props.disabled,false);await ui.open('Room A');assert.ok(ui.control('Continue without attachment'));assert.equal(ui.control('Send').props.disabled,true);assert.equal(ui.input().props.value,'Room A caption');
 ui.publish('public-account-b');ui.render();assert.equal(ui.all(n=>n.props?.accessibilityLabel==='Continue without attachment').length,0);assert.equal(ui.commands.filter(c=>c.type==='sendMessage'||c.type==='sendAttachment').length,0);
});

test('acknowledging an expired selection never releases an UNKNOWN attachment send',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'selectAttachment','sendAttachment','loadDraft','saveDraft']}));await initProtected(ui);ui.type('Original attachment caption');await ui.open('Attach a file');ui.finish({kind:'attachmentSelection',selectionReference:'public-selection-a',displayName:'public-photo.png'});await ui.tick();await saveSelected(ui);await ui.open('Send attachment');ui.finish({kind:'pending',disposition:'unknown',originalOperationRef:'public-attachment-unknown'});await ui.tick();
 ui.publishSnapshot({...ui.snapshot(),viewRevision:'fresh-attachment-view'});ui.render();await ui.tick();await ui.open('Continue without attachment');assert.equal(ui.control('Send').props.disabled,true);assert.equal(ui.controller.getSnapshot().pending[0]?.originalOperationRef,'public-attachment-unknown');assert.equal(ui.commands.filter(c=>c.type==='sendAttachment').length,1);assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,0);assert.equal(ui.input().props.value,'Original attachment caption');
});

test('background and foreground do not silently discard an attachment selection',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'selectAttachment','sendAttachment']}));ui.enableDeactivation();ui.type('Caption across background');await ui.open('Attach a file');ui.finish({kind:'attachmentSelection',selectionReference:'public-selection-a',displayName:'public-photo.png'});await ui.tick();
 ui.background();ui.controller.deactivate();ui.render();ui.foreground();ui.controller.activate();ui.nextSnapshot(ui.snapshot());ui.render();await ui.tick();assert.ok(ui.control('Continue without attachment'));assert.equal(ui.control('Send').props.disabled,true);assert.equal(ui.input().props.value,'Caption across background');assert.equal(ui.commands.filter(c=>c.type==='sendMessage'||c.type==='sendAttachment').length,0);
});
