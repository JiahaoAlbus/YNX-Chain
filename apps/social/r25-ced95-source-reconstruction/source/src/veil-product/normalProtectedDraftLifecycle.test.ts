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
  const commandContexts: Array<{callId:number; epoch:number; accountViewRef:string; viewRevision:string}> = [];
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
      commandContexts.push(context);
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
  const native = new Proxy({Platform: {OS: platform}, useWindowDimensions: () => ({width, height: 800, fontScale: 1}), Dimensions: {get: () => ({width, height: 800, fontScale: 1})},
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
  return {render, publish, publishSnapshot, all, control, tick, controller, snapshot, commands, commandContexts,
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
test('entering an ordinary current conversation loads the actual protected draft',async()=>{const ui=await loaded();assert.equal(ui.input().props.value,'Protected original');assert.deepEqual(ui.commands[0],{type:'loadDraft',viewRevision:'public-view',conversationId:'room-a'});await ui.flushAutosave();assert.equal(ui.commands.length,1);});
test('editing coalesces to one current protected CAS save and idle never repeats it',async()=>{const ui=await loaded('');ui.type('first edit');ui.type('latest edit');assert.equal(ui.autosaveTimers(),1);await ui.flushAutosave();assert.deepEqual(ui.commands[1],{type:'saveDraft',viewRevision:'public-view',conversationId:'room-a',draftRevision:'7',body:'latest edit',replyToMessageId:null});ui.finish(stored('latest edit'));await ui.tick();await ui.flushAutosave();assert.equal(ui.commands.length,2);});
test('later editor text survives a delayed protected load and is saved using its real revision',async()=>{const ui=draftScreen();assert.equal(ui.commands[0]?.type,'loadDraft');ui.type('Typed during load');ui.finish(readResult());await ui.tick();assert.equal(ui.input().props.value,'Typed during load');await ui.flushAutosave();assert.equal(ui.commands[1]?.body,'Typed during load');assert.equal(ui.commands[1]?.draftRevision,'7');});
test('later edits survive a save receipt and use its next CAS revision',async()=>{const ui=await loaded('');ui.type('first body');await ui.flushAutosave();assert.equal(ui.commands[1]?.type,'saveDraft');ui.type('newer body');ui.finish(stored('first body'));await ui.tick();assert.equal(ui.input().props.value,'newer body');await ui.flushAutosave();assert.equal(ui.commands[2]?.body,'newer body');assert.equal(ui.commands[2]?.draftRevision,'8');});
test('clearing an old protected draft persists empty text without sending',async()=>{const ui=await loaded();ui.type('');await ui.flushAutosave();assert.equal(ui.commands[1]?.type,'saveDraft');assert.equal(ui.commands[1]?.body,'');assert.equal(ui.commands.some(x=>x.type==='sendMessage'),false);});
test('load refusal preserves text and does not auto-retry or invent a CAS',async()=>{const ui=draftScreen();assert.equal(ui.commands[0]?.type,'loadDraft');ui.type('Keep refused text');ui.finish({kind:'error',code:'UNAVAILABLE'});await ui.tick();await ui.flushAutosave();ui.render();await ui.flushAutosave();assert.equal(ui.input().props.value,'Keep refused text');assert.equal(ui.commands.length,1);});
test('save UNKNOWN is retained and cannot become another automatic write after ordinary recovery',async()=>{const ui=await loaded('');ui.type('Keep unknown body');await ui.flushAutosave();assert.equal(ui.commands[1]?.type,'saveDraft');ui.finish({kind:'error',code:'OUTCOME_UNKNOWN'});await ui.tick();ui.publish();await ui.tick();await ui.flushAutosave();assert.equal(ui.input().props.value,'Keep unknown body');assert.equal(ui.commands.length,2);});
test('navigation, background or owner close cancels a scheduled save',async()=>{for(const change of ['navigation','background','closing']as const){const ui=await loaded('');ui.type('Do not save from hidden screen');if(change==='navigation')await ui.open('Friends');if(change==='background')ui.background();if(change==='closing')ui.closeOwner();await ui.flushAutosave();assert.equal(ui.commands.filter(x=>x.type==='saveDraft').length,0,change);}});
test('phone list does not read a draft until its ordinary conversation is opened',async()=>{const ui=draftScreen(400);assert.equal(ui.commands.length,0);await ui.open('Room A');assert.equal(ui.commands[0]?.type,'openConversation');assert.equal(ui.commands[1]?.type,'loadDraft');ui.finish(readResult());await ui.tick();assert.equal(ui.input().props.value,'Protected original');});
test('newly offered read capability does not replace text already typed in this editor',async()=>{const ui=screen();ui.type('Already edited');ui.publishSnapshot({...ui.snapshot(),actions:['openConversation','sendMessage','loadDraft','saveDraft']});await ui.tick();assert.equal(ui.commands[0]?.type,'loadDraft');ui.finish(readResult());await ui.tick();assert.equal(ui.input().props.value,'Already edited');await ui.flushAutosave();assert.equal(ui.commands[1]?.body,'Already edited');});
test('a stale account read cannot restore a draft into a different account',async()=>{const ui=draftScreen();assert.equal(ui.commands[0]?.type,'loadDraft');ui.controller.invalidate();ui.render();ui.finish(readResult('OLD ACCOUNT BODY'));await ui.tick();ui.publish('another-public-account');await ui.tick();assert.notEqual(ui.input()?.props.value,'OLD ACCOUNT BODY');assert.equal(ui.commands.filter(x=>x.type==='saveDraft').length,0);});

test('no projected draft capabilities means no automatic native draft calls',async()=>{const ui=screen();ui.type('Local only until capability exists');await ui.flushAutosave();assert.equal(ui.commands.length,0);});
test('a save capability without a real read revision never invents initial CAS zero',async()=>{const ui=screen(1000,v=>({...v,actions:[...v.actions,'saveDraft']}));ui.type('No invented CAS');await ui.flushAutosave();assert.equal(ui.commands.length,0);});
test('a queued original message prevents an automatic draft write or resend',async()=>{const ui=await loaded('');ui.type('Pending original text');await ui.open('Send');assert.equal(ui.commands[1]?.type,'sendMessage');ui.finish({kind:'pending',disposition:'queued',originalOperationRef:'PUBLIC-pending-send-original'});await ui.tick();await ui.flushAutosave();assert.equal(ui.commands.length,2);assert.equal(ui.input().props.value,'Pending original text');assert.equal(ui.controller.getSnapshot().pending.length,1);});
test('losing the projected save action before the debounce never dispatches',async()=>{const ui=await loaded('');ui.type('Keep unavailable edit');ui.publishSnapshot({...ui.snapshot(),actions:['openConversation','sendMessage','loadDraft']});await ui.tick();await ui.flushAutosave();assert.equal(ui.commands.filter(x=>x.type==='saveDraft').length,0);assert.equal(ui.input().props.value,'Keep unavailable edit');});
test('save STALE_VIEW preserves later edits through normal readback without another write',async()=>{const ui=await loaded('');ui.type('Before stale write');await ui.flushAutosave();assert.equal(ui.commands[1]?.type,'saveDraft');ui.type('Keep newer stale text');ui.finish({kind:'error',code:'STALE_VIEW'});await ui.tick();assert.equal(ui.input(),undefined);ui.publish();await ui.tick();await ui.flushAutosave();assert.equal(ui.input().props.value,'Keep newer stale text');assert.equal(ui.commands.length,2);});

test('the explicit manual read remains usable after a refused automatic read and preserves later typing',async()=>{const ui=draftScreen();assert.equal(ui.commands[0]?.type,'loadDraft');ui.finish({kind:'error',code:'UNAVAILABLE'});await ui.tick();await ui.open('Local draft only');await ui.open('Load saved draft');assert.equal(ui.commands[1]?.type,'loadDraft');ui.type('Later manual read edit');ui.finish(readResult('Older stored draft','12'));await ui.tick();assert.equal(ui.input().props.value,'Later manual read edit');await ui.flushAutosave();assert.equal(ui.commands[2]?.draftRevision,'12');assert.equal(ui.commands[2]?.body,'Later manual read edit');});
test('an explicit manual save before the debounce shares CAS and is not duplicated',async()=>{const ui=await loaded('');ui.type('Manually save this');await ui.open('Local draft only');await ui.open('Save draft on this device');assert.equal(ui.commands[1]?.type,'saveDraft');assert.equal(ui.commands[1]?.draftRevision,'7');ui.finish(stored('Manually save this'));await ui.tick();await ui.flushAutosave();assert.equal(ui.commands.length,2);});
test('the protected automatic save carries the real selected reply target',async()=>{const ui=await loaded('Reply body');await ui.open('Reply');await ui.flushAutosave();assert.equal(ui.commands[1]?.type,'saveDraft');assert.equal(ui.commands[1]?.replyToMessageId,'message-a');assert.equal(ui.commands[1]?.body,'Reply body');assert.equal(ui.commands[1]?.draftRevision,'7');});
test('save REVIEW_REQUIRED retains the editor through fresh readback and does not retry',async()=>{const ui=await loaded('');ui.type('Keep review draft');await ui.flushAutosave();assert.equal(ui.commands[1]?.type,'saveDraft');ui.finish({kind:'error',code:'REVIEW_REQUIRED'});await ui.tick();ui.publish();await ui.tick();await ui.flushAutosave();assert.equal(ui.input().props.value,'Keep review draft');assert.equal(ui.commands.length,2);});

test('draft read admission does not lose the visible-latest unread acknowledgement',async()=>{const ui=screen(1000,v=>({...v,actions:[...v.actions,'loadDraft','saveDraft','markConversationRead']}));assert.equal(ui.commands[0]?.type,'loadDraft');ui.control('Conversation messages').props.onLayout({nativeEvent:{layout:{height:100}}});const last=ui.all(node=>typeof node.props?.onLayout==='function'&&ui.all(child=>child.type==='Text'&&child.props?.children?.includes('Another loaded A message'),node).length>0).at(-1);assert.ok(last);last.props.onLayout({nativeEvent:{layout:{y:10,height:20}}});assert.equal(ui.commands.length,1);ui.finish(readResult(''));await ui.tick();assert.equal(ui.commands[1]?.type,'markConversationRead');assert.equal(ui.commands[1]?.throughMessageId,'message-a2');assert.equal(ui.commands.filter(x=>x.type==='sendMessage'||x.type==='saveDraft').length,0);});

test('phone conversation hides primary tabs and native back restores the list navigation', async () => {
  const ui = screen(390);
  assert.equal(ui.all(node => node.props?.accessibilityRole === 'tab').length, 4);
  await ui.open('Room A');
  assert.equal(ui.all(node => node.props?.accessibilityRole === 'tab').length, 0);
  assert.equal(ui.back(), true);
  assert.equal(ui.all(node => node.props?.accessibilityRole === 'tab').length, 4);
});
test('settings detail back returns to settings without changing account or dispatching a write', async () => {
  const ui = screen(390);
  await ui.open('Profile'); await ui.open('Appearance');
  assert.equal(ui.all(node => node.props?.accessibilityRole === 'tab').length, 0);
  assert.equal(ui.control('Dark').props.accessibilityRole, 'radio');
  assert.equal(ui.back(), true);
  assert.equal(ui.all(node => node.props?.accessibilityRole === 'tab').length, 4);
  assert.ok(ui.control('Appearance'));
  assert.equal(ui.commands.length, 0);
  assert.equal(ui.controller.getSnapshot().snapshot?.kind, 'AUTHORIZED');
});
test('unsupported backup presents no submit, file chooser, new operation or private sample', async () => {
  const ui = screen(); await ui.open('Profile'); await ui.open('Backup and recovery'); await ui.open('Export backup');
  assert.equal(ui.commands.length, 0);
  const page = ui.all(node => node.type === 'View' && node.props?.key === 'settings')[0]; assert.ok(page);
  assert.equal(ui.all(node => node.type === 'TextInput', page).length, 0);
  assert.equal(ui.all(node => node.props?.accessibilityRole === 'button', page).length, 1);
  assert.equal(ui.control('Back').props.accessibilityRole, 'button');
});
test('closing the owner immediately removes a profile detail plaintext', async () => {
  const ui = screen(); await ui.open('Profile'); await ui.open('Your profile');
  assert.ok(ui.all(node => node.type === 'Text' && node.props?.children?.includes('Public test')).length > 0);
  ui.closeOwner(); await ui.tick();
  assert.equal(ui.all(node => node.type === 'Text' && node.props?.children?.includes('Public test')).length, 0);
  assert.equal(ui.commands.length, 0);
});

const withPublicContact = (value: any) => ({...value, contacts: [{id: 'public-contact-a', peerAccountId: 'public-peer-a', displayName: 'Public contact', publicIdentifier: 'public-contact-identifier', conversationId: null}]});
test('accepted contact without a real route opens details but cannot dispatch chat', async () => {
  const ui = screen(390, withPublicContact); await ui.open('Friends'); await ui.open('View contact: Public contact');
  assert.equal(ui.control('Chat with Public contact').props.disabled, true);
  assert.equal(ui.all(node => node.props?.accessibilityRole === 'tab').length, 0);
  assert.equal(ui.commands.length, 0); assert.equal(ui.back(), true);
  assert.equal(ui.all(node => node.props?.accessibilityRole === 'tab').length, 4);
});
test('contact details hide the old public identifier on account change', async () => {
  const ui = screen(390, withPublicContact); await ui.open('Friends'); await ui.open('View contact: Public contact');
  assert.ok(ui.all(node => node.type === 'Text' && node.props?.children?.includes('public-contact-identifier')).length);
  ui.publishSnapshot({...ui.snapshot('public-account-b'), contacts: []}); await ui.tick();
  assert.equal(ui.all(node => node.type === 'Text' && node.props?.children?.includes('public-contact-identifier')).length, 0);
  assert.equal(ui.commands.length, 0);
});
test('a late contact details click cannot reopen the previous account view', async () => {
  const ui = screen(390, withPublicContact); await ui.open('Friends');
  const oldClick = ui.control('View contact: Public contact').props.onPress;
  ui.publishSnapshot({...ui.snapshot('public-account-b'), contacts: []}); await ui.tick(); oldClick(); ui.render();
  assert.equal(ui.all(node => node.type === 'Text' && node.props?.children?.includes('public-contact-identifier')).length, 0);
  assert.equal(ui.all(node => node.props?.accessibilityRole === 'tab').length, 4);
  assert.equal(ui.commands.length, 0);
});

test('desktop Enter uses the original send once and ignores repeat or a pending original', async () => {
  const ui = screen(1000, value => value, undefined, 'en', 'web'); ui.type('Desktop text'); ui.focusComposer();
  assert.equal(ui.keydown(), true); await ui.tick(); assert.equal(ui.commands.length, 1); assert.equal(ui.commands[0].body, 'Desktop text');
  ui.keydown({repeat: true}); ui.keydown(); await ui.tick(); assert.equal(ui.commands.length, 1);
  ui.finish({kind: 'error', code: 'OUTCOME_UNKNOWN'}); await ui.tick(); ui.keydown(); await ui.tick(); assert.equal(ui.commands.length, 1);
});
test('desktop Shift Enter and unfocused input never send', async () => {
  const ui = screen(1000, value => value, undefined, 'en', 'web'); ui.type('Keep multiline'); ui.focusComposer();
  assert.equal(ui.keydown({shiftKey: true}), false); ui.focusComposer(false); assert.equal(ui.keydown(), false);
  assert.equal(ui.commands.length, 0); assert.equal(ui.input().props.value, 'Keep multiline');
});
test('composition survives text rerender and IME Enter cannot submit', async () => {
  const ui = screen(1000, value => value, undefined, 'en', 'web'); ui.type('中文'); ui.focusComposer(); ui.composition(true); ui.type('中文输入中');
  assert.equal(ui.keydown(), false); assert.equal(ui.keydown({isComposing: true}), false); assert.equal(ui.keydown({keyCode: 229}), false);
  assert.equal(ui.commands.length, 0); ui.composition(false); assert.equal(ui.keydown(), true); await ui.tick(); assert.equal(ui.commands[0]?.body, '中文输入中');
});
test('phone web Enter stays a newline action and does not use desktop submit', async () => {
  const ui = screen(390, value => value, undefined, 'en', 'web'); await ui.open('Room A'); ui.commands.length = 0; ui.type('Phone text'); ui.focusComposer();
  assert.equal(ui.keydown(), false); assert.equal(ui.commands.length, 0);
});
test('desktop search shortcut opens the real search without a product command', async () => {
  const ui = screen(1000, value => value, undefined, 'en', 'web'); ui.attachSearchFocus(); await ui.open('Profile');
  assert.equal(ui.keydown({key: 'k', keyCode: 75, ctrlKey: true}), true); await ui.tick();
  assert.equal(ui.searchFocusCount(), 1); assert.ok(ui.control('Search conversations and messages')); assert.equal(ui.commands.length, 0);
});
const withPublicRequest = (value: any) => ({...value, contactRequests: [{id: 'public-request-a', peerAccountId: 'public-request-peer', displayName: 'Public request', publicIdentifier: null, direction: 'incoming'}], actions: [...value.actions, 'acceptContact', 'rejectContact', 'blockContact']});
test('request details submit only the real selected incoming request', async () => {
  const ui = screen(390, withPublicRequest); await ui.open('Friends'); await ui.open('Friend requests'); await ui.open('View request: Public request');
  assert.equal(ui.all(node => node.props?.accessibilityRole === 'tab').length, 0); assert.equal(ui.commands.length, 0);
  await ui.open('Accept request'); assert.equal(ui.commands[0]?.type, 'acceptContact'); assert.equal(ui.commands[0]?.requestId, 'public-request-a');
});
test('late request detail entry cannot reveal a previous account request', async () => {
  const ui = screen(390, withPublicRequest); await ui.open('Friends'); await ui.open('Friend requests');
  const oldClick = ui.control('View request: Public request').props.onPress;
  ui.publishSnapshot({...ui.snapshot('public-account-b'), contactRequests: []}); await ui.tick(); oldClick(); ui.render();
  assert.equal(ui.all(node => node.type === 'Text' && node.props?.children?.includes('Public request')).length, 0); assert.equal(ui.commands.length, 0);
});
const withPublicMoments = (value: any) => ({...value, audiences: [{id: 'public-scope-a', label: 'Service scope A'}, {id: 'public-scope-b', label: 'Service scope B'}], moments: [{id: 'public-moment-a', authorLabel: 'Public author', body: 'Public visible moment', audienceLabel: 'Service scope A'}], actions: [...value.actions, 'publishMoment']});
test('moment composition preserves text through actual audience selection and only submits an offered scope', async () => {
  const ui = screen(390, withPublicMoments); await ui.open('Feed'); await ui.open('Share with the people you choose'); ui.type('My retained moment');
  assert.equal(ui.control('Create a moment').props.disabled, true); await ui.open('Who can see this?'); assert.equal(ui.commands.length, 0);
  await ui.open('Service scope B'); await ui.open('Use selected audience'); assert.equal(ui.input().props.value, 'My retained moment');
  assert.equal(ui.control('Create a moment').props.disabled, false); await ui.open('Create a moment');
  assert.equal(ui.commands[0]?.type, 'publishMoment'); assert.equal(ui.commands[0]?.audienceId, 'public-scope-b'); assert.equal(ui.commands[0]?.body, 'My retained moment');
});
test('removing a selected audience disables publication without discarding the draft', async () => {
  const ui = screen(390, withPublicMoments); await ui.open('Feed'); await ui.open('Share with the people you choose'); ui.type('Keep restricted draft'); await ui.open('Who can see this?'); await ui.open('Service scope A'); await ui.open('Use selected audience');
  ui.publishSnapshot({...ui.snapshot(), audiences: []}); await ui.tick();
  assert.equal(ui.control('Create a moment').props.disabled, true); assert.equal(ui.input().props.value, 'Keep restricted draft'); assert.equal(ui.commands.length, 0);
});
test('moment detail renders only the current authorized account data', async () => {
  const ui = screen(390, withPublicMoments); await ui.open('Feed'); await ui.open('View moment: Public author');
  assert.ok(ui.all(node => node.type === 'Text' && node.props?.children?.includes('Public visible moment')).length);
  ui.publishSnapshot({...ui.snapshot('public-account-b'), moments: []}); await ui.tick();
  assert.equal(ui.all(node => node.type === 'Text' && node.props?.children?.includes('Public visible moment')).length, 0); assert.equal(ui.commands.length, 0);
});

const withPublicBlockAction = (value: any) => ({...withPublicContact(value), actions: [...value.actions, 'blockContact']});
test('block confirmation submits the exact current peer once despite duplicate confirm clicks', async () => {
  const ui = screen(390, withPublicBlockAction); await ui.open('Friends'); await ui.open('View contact: Public contact'); await ui.open('Block person');
  assert.equal(ui.commands.length, 0); assert.equal(ui.all(node => node.type === 'Modal' && node.props.visible).length, 1);
  const confirm = ui.control('Confirm Block person').props.onPress; confirm(); confirm(); await ui.tick();
  assert.equal(ui.commands.length, 1); assert.equal(ui.commands[0]?.type, 'blockContact'); assert.equal(ui.commands[0]?.peerAccountId, 'public-peer-a');
});
test('cancelled block confirmation and its retained old callback cannot write', async () => {
  const ui = screen(390, withPublicBlockAction); await ui.open('Friends'); await ui.open('View contact: Public contact'); await ui.open('Block person');
  const confirm = ui.control('Confirm Block person').props.onPress;
  const modal = ui.all(node => node.type === 'Modal' && node.props.visible)[0]; assert.ok(modal);
  const cancel = ui.all(node => node.props?.accessibilityLabel === 'Cancel', modal)[0]; assert.ok(cancel); cancel.props.onPress(); ui.render(); confirm(); await ui.tick();
  assert.equal(ui.commands.length, 0); assert.equal(ui.all(node => node.type === 'Modal' && node.props.visible).length, 0);
});
test('account change closes block confirmation and fences the old confirm callback', async () => {
  const ui = screen(390, withPublicBlockAction); await ui.open('Friends'); await ui.open('View contact: Public contact'); await ui.open('Block person');
  const confirm = ui.control('Confirm Block person').props.onPress;
  ui.publishSnapshot({...ui.snapshot('public-account-b'), contacts: []}); await ui.tick(); confirm(); await ui.tick();
  assert.equal(ui.commands.length, 0); assert.equal(ui.all(node => node.type === 'Modal' && node.props.visible).length, 0);
  assert.equal(ui.all(node => node.type === 'Text' && node.props?.children?.includes('Public contact')).length, 0);
});
test('declining a request requires confirmation and never turns into blocking', async () => {
  const ui = screen(390, withPublicRequest); await ui.open('Friends'); await ui.open('Friend requests'); await ui.open('View request: Public request'); await ui.open('Decline request');
  assert.equal(ui.commands.length, 0); await ui.open('Confirm Decline request');
  assert.equal(ui.commands.length, 1); assert.equal(ui.commands[0]?.type, 'rejectContact'); assert.equal(ui.commands[0]?.requestId, 'public-request-a');
});
test('unblock confirmation does not optimistically restore friendship or remove the blocked record', async () => {
  const ui = screen(390, value => ({...value, contacts: [], blockedContacts: [{peerAccountId: 'public-blocked-peer', displayName: 'Public blocked'}], actions: [...value.actions, 'unblockContact']}));
  await ui.open('Friends'); await ui.open('Blocked people'); await ui.open('Unblock person'); assert.equal(ui.commands.length, 0); await ui.open('Confirm Unblock person');
  assert.equal(ui.commands[0]?.type, 'unblockContact'); assert.equal(ui.commands[0]?.peerAccountId, 'public-blocked-peer');
  const snapshot = ui.controller.getSnapshot().snapshot; assert.equal(snapshot?.kind, 'AUTHORIZED');
  if (snapshot?.kind === 'AUTHORIZED') {assert.equal(snapshot.contacts.length, 0); assert.equal(snapshot.blockedContacts.length, 1);}
});

const inspectRemoval = 'Check device removal availability';
const reviewRemoval = 'Review device removal';
const inspectCommand = {type:'inspectDeviceReview', viewRevision:'public-view', deviceId:'public-device-a'} as const;
// Synthetic inspection metadata for the root driver only. No approval, click
// receipt, successful submission or Native authority is supplied here.
const selectionReply = {kind:'deviceReviewCheck', id:inspectCommand.deviceId,
  reference:'f06.00000000-0000-4000-8000-000000000001'} as const;
function deviceButtons(ui: ReturnType<typeof screen>, label: string) {
  return ui.all(node => node.type === 'Pressable' && node.props.accessibilityLabel === label).length;
}
async function inspectOriginalDisplay(ui: ReturnType<typeof screen>) {
  assert.equal(deviceButtons(ui, 'Devices & recovery'), 0);
  assert.equal(deviceButtons(ui, reviewRemoval), 0);
  assert.equal(ui.controller.canExecute('reviewDevice'), false);
  await ui.open(inspectRemoval);
  assert.deepEqual(ui.commands, [inspectCommand]);
  assert.equal(deviceButtons(ui, reviewRemoval), 0);
  const context = ui.commandContexts[0]!;
  assert.equal(context.accountViewRef, 'public-account');
  assert.equal(context.viewRevision, inspectCommand.viewRevision);
  ui.finish(selectionReply);
  await ui.tick();
  assert.equal(deviceButtons(ui, reviewRemoval), 1);
  assert.equal(ui.controller.getSnapshot().deviceCheck?.inspectionId, String(context.callId));
  return {type:'reviewDevice', viewRevision:context.viewRevision, deviceId:selectionReply.id,
    inspectionId:String(context.callId), reviewReference:selectionReply.reference} as const;
}

test('device settings render native elements without raw expression text and preserve exact device action', async () => {
  const ui = screen(390, value => ({...value, devices: [{id: 'public-device-a', label: 'Public device', state: 'approved'}], actions: [...value.actions, 'reviewDevice']}));
  await ui.open('Profile'); await ui.open('Personal devices'); await ui.open('View device: Public device');
  assert.equal(ui.commands.length, 0);
  const raw = ui.all(node => node.type !== 'Text' && Array.isArray(node.props?.children) && node.props.children.some((child: unknown) => typeof child === 'string' && child.trim().length));
  assert.equal(raw.length, 0, 'native layout must not contain bare expression text outside Text');
  const launch = await inspectOriginalDisplay(ui);
  const press = ui.control(reviewRemoval).props.onPress;
  press(); press(); await ui.tick();
  assert.deepEqual(ui.commands, [inspectCommand, launch]);
  assert.equal(ui.commands[1]?.type, 'reviewDevice'); assert.equal(ui.commands[1]?.deviceId, 'public-device-a');
  assert.equal(ui.commandContexts[1]?.accountViewRef, ui.commandContexts[0]?.accountViewRef);
  assert.equal(ui.commandContexts[1]?.epoch, ui.commandContexts[0]?.epoch);
  assert.ok(ui.commandContexts[1]!.callId > ui.commandContexts[0]!.callId);
  ui.finish({kind:'error', code:'OUTCOME_UNKNOWN'}); await ui.tick();
  press(); await ui.tick();
  assert.deepEqual(ui.commands, [inspectCommand, launch]);
  const pending = ui.controller.getSnapshot().pending;
  assert.equal(pending.length,1);
  assert.deepEqual(pending[0]?.command,launch);
  assert.equal(pending[0]?.resolution,'unresolved');
  assert.equal(pending[0]?.disposition,'unknown');
});

test('access page navigation keeps a single observer and never starts login or device setup', async () => {
  const ui = screen(390, () => ({kind: 'UNAVAILABLE', gaps: []})); await ui.loginGate.recoverOriginal(); await ui.tick();
  assert.equal(ui.all(node => node.type === 'AccountLoginPanel')[0]?.props.controlsVisible, false);
  assert.equal(ui.all(node => node.props?.accessibilityRole === 'tab').length, 0);
  await ui.open('New account'); assert.equal(ui.all(node => node.type === 'AccountLoginPanel')[0]?.props.controlsVisible, true);
  assert.equal(ui.back(), true); assert.equal(ui.all(node => node.type === 'AccountLoginPanel')[0]?.props.controlsVisible, false);
  assert.equal(ui.loginGate.getSnapshot().intent, null); assert.equal(ui.commands.length, 0); assert.equal(ui.preparations(), 0);
});
test('recognized account opens device access without claiming chat authorization', async () => {
  const ui = screen(390, () => ({kind: 'UNAVAILABLE', gaps: []}), {version: 1, scope: 'NATIVE_STORAGE', originalState: 'RETAINED', originalCase: 'B', status: 'ACCOUNT_OBSERVED', deviceAuthorization: 'REQUIRED'});
  await ui.loginGate.recoverOriginal(); await ui.tick();
  assert.ok(ui.all(node => node.type === 'Text' && node.props?.children?.includes('Set up device access')).length);
  assert.equal(ui.all(node => node.props?.accessibilityRole === 'tab').length, 0); assert.equal(ui.all(node => node.type === 'TextInput' && node.props.multiline).length, 0);
  assert.equal(ui.controller.getSnapshot().snapshot?.kind, 'UNAVAILABLE'); assert.equal(ui.commands.length, 0); assert.equal(ui.preparations(), 0);
  assert.equal(ui.back(), true); assert.equal(ui.loginGate.getSnapshot().intent, 'existingIdentityAddDevice'); assert.equal(ui.loginGate.canSelectIntent('newIdentityFirstDevice'), false);
});
test('unavailable saved login stays in recovery and cannot start a replacement entry', async () => {
  const ui = screen(390, () => ({kind: 'UNAVAILABLE', gaps: []}), {version: 1, scope: 'PROCESS', originalState: 'UNAVAILABLE', originalCase: null, status: 'REVIEW_REQUIRED', deviceAuthorization: 'REQUIRED'});
  await ui.loginGate.recoverOriginal(); await ui.tick();
  assert.equal(ui.control('New account').props.disabled, true); ui.control('New account').props.onPress(); await ui.tick();
  assert.equal(ui.all(node => node.type === 'AccountLoginPanel')[0]?.props.controlsVisible, false);
  await ui.open('Check saved sign-in'); assert.equal(ui.loginGate.getSnapshot().intent, null); assert.equal(ui.commands.length, 0); assert.equal(ui.preparations(), 0);
});
test('browser access progress remains associated with the same retained original after back', async () => {
  const ui = screen(390, () => ({kind: 'UNAVAILABLE', gaps: []}), {version: 1, scope: 'NATIVE_STORAGE', originalState: 'RETAINED', originalCase: 'A', status: 'AWAIT_CALLBACK', deviceAuthorization: 'REQUIRED'});
  await ui.loginGate.recoverOriginal(); await ui.tick();
  assert.ok(ui.all(node => node.type === 'Text' && node.props?.children?.includes('Continue secure sign-in')).length);
  assert.equal(ui.back(), true); assert.equal(ui.loginGate.getSnapshot().intent, 'newIdentityFirstDevice');
  assert.equal(ui.loginGate.canSelectIntent('existingIdentityAddDevice'), false);
  await ui.open('View original sign-in'); assert.ok(ui.all(node => node.type === 'Text' && node.props?.children?.includes('Continue secure sign-in')).length);
  assert.equal(ui.loginGate.getSnapshot().intent, 'newIdentityFirstDevice'); assert.equal(ui.commands.length, 0); assert.equal(ui.preparations(), 0);
});

test('device detail back returns to devices and cannot dispatch a late previous-account review', async () => {
  const ui = screen(390, value => ({...value, devices: [{id: 'public-device-a', label: 'Scoped public device', state: 'pending'}], actions: [...value.actions, 'reviewDevice']}));
  await ui.open('Profile'); await ui.open('Personal devices');
  const oldDetail = ui.control('View device: Scoped public device').props.onPress;
  await ui.open('View device: Scoped public device');
  assert.equal(ui.commands.length, 0);
  assert.equal(deviceButtons(ui, 'Devices & recovery') + deviceButtons(ui, inspectRemoval) + deviceButtons(ui, reviewRemoval), 0);
  assert.equal(ui.controller.beginExecute(inspectCommand), null);
  assert.equal(ui.controller.canExecute('reviewDevice'), false);
  assert.ok(ui.all(node => node.type === 'Text' && node.props?.children?.includes('Awaiting approval')).length);
  assert.equal(ui.back(), true); assert.ok(ui.control('View device: Scoped public device'));
  await ui.open('View device: Scoped public device'); ui.publishSnapshot({...ui.snapshot('public-account-b'), devices: []}); await ui.tick(); oldDetail(); await ui.tick();
  assert.equal(ui.commands.length, 0); assert.equal(ui.all(node => node.type === 'Text' && node.props?.children?.includes('Scoped public device')).length, 0);
});
test('device detail back discards a real second-stage callback before re-entry and account change',async()=>{
  const ui = screen(390, value => ({...value, devices: [{id:'public-device-a',label:'Scoped public device',state:'approved'}], actions:[...value.actions,'reviewDevice']}));
  await ui.open('Profile'); await ui.open('Personal devices'); await ui.open('View device: Scoped public device');
  assert.equal(ui.commands.length, 0);
  const launch = await inspectOriginalDisplay(ui);
  const oldReview = ui.control(reviewRemoval).props.onPress;
  assert.equal(ui.commands.filter(command=>command.type==='reviewDevice').length, 0);
  assert.equal(ui.back(), true); assert.ok(ui.control('View device: Scoped public device'));
  await ui.open('View device: Scoped public device');
  oldReview(); await ui.tick();
  assert.equal(ui.controller.beginExecute(launch),null);
  assert.deepEqual([...ui.commands],[inspectCommand]);
  ui.publishSnapshot({...ui.snapshot('public-account-b'), devices: []}); await ui.tick(); oldReview(); await ui.tick();
  assert.deepEqual([...ui.commands],[inspectCommand]);
  assert.equal(ui.commands.filter(command=>command.type==='reviewDevice').length, 0);
  assert.equal(ui.all(node => node.type === 'Text' && node.props?.children?.includes('Scoped public device')).length, 0);
  assert.equal(ui.controller.getSnapshot().pending.length,0);
});
for(const mode of ['public-only','no-holder','expired','wrong-id','revoked','pending'] as const) {
  test('device settings render no review from a hint or invalid check '+mode, async()=>{
    const ui = screen(390, value => ({...value,devices:[{id:'public-device-a',label:'Public device',state:'approved'}],actions:[...value.actions,'reviewDevice']}));
    await ui.open('Profile'); await ui.open('Personal devices'); await ui.open('View device: Public device');
    assert.equal(ui.commands.length,0);
    assert.equal(deviceButtons(ui, 'Devices & recovery') + deviceButtons(ui, reviewRemoval),0);
    assert.equal(ui.controller.canExecute('reviewDevice'),false);
    const unselected = {type:'reviewDevice',deviceId:inspectCommand.deviceId,viewRevision:inspectCommand.viewRevision,
      inspectionId:'1',reviewReference:selectionReply.reference} as const;
    assert.equal(ui.controller.beginExecute(unselected), null);
    if(mode==='public-only'){
      assert.deepEqual(ui.commands,[]);
      return;
    }
    if(mode==='revoked'||mode==='pending'){
      await inspectOriginalDisplay(ui);
      const oldReview=ui.control(reviewRemoval).props.onPress;
      ui.publishSnapshot({...ui.snapshot(),devices:[{id:'public-device-a',label:'Public device',state:mode}]});
      await ui.tick(); oldReview(); await ui.tick();
      assert.equal(ui.controller.beginExecute(inspectCommand),null);
    }else{
      await ui.open(inspectRemoval);
      ui.finish(mode==='wrong-id'?{...selectionReply,id:'other'}:
        {kind:'error',code:mode==='expired'?'STALE_VIEW':'UNAVAILABLE'});
      await ui.tick();
    }
    assert.deepEqual(ui.commands,[inspectCommand]);
    assert.equal(deviceButtons(ui,reviewRemoval),0);
    assert.equal(ui.controller.canExecute('reviewDevice'),false);
    assert.equal(ui.controller.getSnapshot().pending.length,0);
  });
}
const withPublicRecovery = (value: any) => ({...value, recoveries: [{originalOperationRef: 'public-original-a', label: 'Public retained operation', state: 'unknown'}]});
test('original operation details open read-only and query the exact native original without resending', async () => {
  const ui = screen(390, withPublicRecovery); await ui.open('Profile'); await ui.open('Account & device recovery'); await ui.open('View operation: Public retained operation');
  assert.equal(ui.commands.length, 0); await ui.open('Review original operation');
  assert.equal(ui.commands.length, 1); assert.equal(ui.commands[0]?.type, 'reviewRecovery'); assert.equal(ui.commands[0]?.originalOperationRef, 'public-original-a');
});
test('operation detail back returns to the operation list without dispatching', async () => {
  const ui = screen(390, withPublicRecovery); await ui.open('Profile'); await ui.open('Account & device recovery'); await ui.open('View operation: Public retained operation');
  assert.equal(ui.back(), true); assert.ok(ui.control('View operation: Public retained operation')); assert.equal(ui.commands.length, 0);
});
test('a disappeared operation is not reported as confirmed or retried', async () => {
  const ui = screen(390, withPublicRecovery); await ui.open('Profile'); await ui.open('Account & device recovery'); await ui.open('View operation: Public retained operation');
  ui.publishSnapshot({...ui.snapshot(), recoveries: []}); await ui.tick();
  assert.equal(ui.all(node => node.props?.accessibilityRole === 'button' && node.props?.accessibilityLabel === 'Review original operation').length, 0);
  assert.equal(ui.commands.length, 0); assert.ok(ui.all(node => node.type === 'Text' && node.props?.children?.some?.((value: unknown) => typeof value === 'string' && value.includes('no outcome is inferred'))).length);
});
test('native resolved recovery is not presented as delivered and has no repeat query action', async () => {
  const ui = screen(390, value => ({...value, recoveries: [{originalOperationRef: 'public-resolved-a', label: 'Public resolved record', state: 'resolved'}]}));
  await ui.open('Profile'); await ui.open('Account & device recovery'); await ui.open('View operation: Public resolved record');
  assert.equal(ui.all(node => node.props?.accessibilityRole === 'button' && node.props?.accessibilityLabel === 'Review original operation').length, 0);
  assert.equal(ui.commands.length, 0); assert.ok(ui.all(node => node.type === 'Text' && node.props?.children?.some?.((value: unknown) => typeof value === 'string' && value.includes('does not imply message delivery'))).length);
});
test('old-account operation callbacks cannot query or reveal the previous operation label', async () => {
  const ui = screen(390, withPublicRecovery); await ui.open('Profile'); await ui.open('Account & device recovery'); await ui.open('View operation: Public retained operation');
  const oldQuery = ui.control('Review original operation').props.onPress;
  ui.publishSnapshot({...ui.snapshot('public-account-b'), recoveries: []}); await ui.tick(); oldQuery(); await ui.tick();
  assert.equal(ui.commands.length, 0); assert.equal(ui.all(node => node.type === 'Text' && node.props?.children?.includes('Public retained operation')).length, 0);
});
async function retainedMessageDetails(reference: string | null) {
  const ui = screen(390); await ui.open('Room A'); ui.commands.length = 0; ui.type('Private original message text'); await ui.open('Send');
  ui.finish(reference ? {kind: 'pending', disposition: 'unknown', originalOperationRef: reference} : {kind: 'error', code: 'OUTCOME_UNKNOWN'}); await ui.tick();
  assert.equal(ui.commands.length, 1); assert.equal(ui.back(), true); await ui.open('Profile'); await ui.open('Account & device recovery'); await ui.open('View retained operation: Send'); return ui;
}
test('retained unknown message detail never exposes its body and checks only its original reference', async () => {
  const ui = await retainedMessageDetails('public-retained-send-a');
  assert.equal(ui.all(node => node.type === 'Text' && node.props?.children?.includes('Private original message text')).length, 0);
  await ui.open('Review original operation');
  assert.equal(ui.commands.filter(command => command.type === 'sendMessage').length, 1); assert.equal(ui.commands.at(-1)?.type, 'reviewRecovery'); assert.equal(ui.commands.at(-1)?.originalOperationRef, 'public-retained-send-a');
});
test('unknown message without an original reference keeps its record and offers no fabricated query', async () => {
  const ui = await retainedMessageDetails(null);
  assert.equal(ui.all(node => node.props?.accessibilityRole === 'button' && node.props?.accessibilityLabel === 'Review original operation').length, 0);
  assert.equal(ui.controller.getSnapshot().pending.length, 1); ui.sample(); await ui.tick();
  assert.equal(ui.commands.filter(command => command.type === 'sendMessage').length, 1); assert.equal(ui.commands.some(command => command.type === 'reviewRecovery'), false);
});

test('removed device detail never reuses its old label or infers revocation', async () => {
  const ui = screen(390, value => ({...value, devices: [{id: 'public-device-a', label: 'Removed public device', state: 'approved'}], actions: [...value.actions, 'reviewDevice']}));
  await ui.open('Profile'); await ui.open('Personal devices'); await ui.open('View device: Removed public device');
  ui.publishSnapshot({...ui.snapshot(), devices: []}); await ui.tick();
  assert.equal(ui.all(node => node.type === 'Text' && node.props?.children?.includes('Removed public device')).length, 0);
  assert.equal(ui.all(node => node.props?.accessibilityRole === 'button' && node.props?.accessibilityLabel === 'Devices & recovery').length, 0);
  assert.equal(ui.all(node => node.type === 'Text' && node.props?.children?.includes('Revoked')).length, 0); assert.equal(ui.commands.length, 0);
});
test('locked operation detail hides prior metadata while retaining the uncertain original', async () => {
  const ui = await retainedMessageDetails('public-original-before-lock');
  const oldQuery = ui.control('Review original operation').props.onPress;
  ui.publishSnapshot({kind: 'LOCKED'}); await ui.tick(); oldQuery(); await ui.tick();
  assert.equal(ui.controller.getSnapshot().pending.length, 1);
  assert.equal(ui.commands.filter(command => command.type === 'sendMessage').length, 1); assert.equal(ui.commands.some(command => command.type === 'reviewRecovery'), false);
  assert.equal(ui.all(node => node.type === 'Text' && node.props?.children?.includes('Private original message text')).length, 0);
});
test('recovery-only detail can check its existing original without claiming account or chat access', async () => {
  const ui = screen(390, () => ({kind: 'RECOVERY_REQUIRED', accountViewRef: 'public-recovery-account', viewRevision: 'public-recovery-view', items: [{originalOperationRef: 'public-cold-original', label: 'Public cold operation', state: 'unknown'}]}));
  await ui.open('Open settings'); await ui.open('Account & device recovery'); await ui.open('View operation: Public cold operation');
  assert.equal(ui.commands.length, 0); assert.equal(ui.all(node => node.props?.accessibilityRole === 'tab').length, 0);
  await ui.open('Review original operation'); assert.equal(ui.commands[0]?.type, 'reviewRecovery'); assert.equal(ui.commands[0]?.originalOperationRef, 'public-cold-original');
  assert.equal(ui.controller.getSnapshot().snapshot?.kind, 'RECOVERY_REQUIRED');
});

test('a resolved native row cannot mask an unresolved retained local operation in detail', async () => {
  const ui = await retainedMessageDetails('public-local-hold-a');
  ui.publishSnapshot({...ui.snapshot(), recoveries: [{originalOperationRef: 'public-local-hold-a', label: 'Public native resolved row', state: 'resolved'}]}); await ui.tick();
  assert.equal(ui.controller.getSnapshot().pending.length, 1);
  assert.ok(ui.control('Review original operation'));
  await ui.open('Review original operation'); assert.equal(ui.commands.at(-1)?.type, 'reviewRecovery'); assert.equal(ui.commands.at(-1)?.originalOperationRef, 'public-local-hold-a');
  assert.equal(ui.commands.filter(command => command.type === 'sendMessage').length, 1);
});

test('opening a resolved native record still exposes the matching retained local HOLD', async () => {
  const ui = await retainedMessageDetails('public-local-hold-native-entry');
  ui.publishSnapshot({...ui.snapshot(), recoveries: [{originalOperationRef: 'public-local-hold-native-entry', label: 'Public native completed entry', state: 'resolved'}]}); await ui.tick();
  assert.equal(ui.back(), true); await ui.open('View operation: Public native completed entry');
  assert.ok(ui.control('Review original operation')); assert.equal(ui.controller.getSnapshot().pending.length, 1);
  assert.equal(ui.commands.filter(command => command.type === 'sendMessage').length, 1); assert.equal(ui.commands.some(command => command.type === 'reviewRecovery'), false);
});

test('conversation details preserve the mounted conversation ref and unsent draft on return', async () => {
  const ui = screen(390); await ui.open('Room A'); ui.commands.length = 0; ui.type('Keep my conversation draft');
  const ref = ui.control('Conversation messages').props.ref; const nativeView = {scrollTo() {}, scrollToEnd() {}}; ref.current = nativeView;
  await ui.open('Conversation details'); assert.equal(ui.all(node => node.type === 'Modal' && node.props.visible).length, 1); assert.equal(ui.keyboardDismisses(), 1);
  assert.equal(ui.input().props.value, 'Keep my conversation draft'); assert.equal(ui.commands.length, 0);
  assert.equal(ui.back(), true); assert.equal(ui.control('Conversation messages').props.ref.current, nativeView);
  assert.equal(ui.input().props.value, 'Keep my conversation draft'); assert.equal(ui.commands.length, 0);
});
test('covered conversation cancels autosave and refuses both fresh and retained send callbacks', async () => {
  const ui = await loaded(''); ui.type('Covered draft'); const oldSend = ui.control('Send').props.onPress; assert.equal(ui.autosaveTimers(), 1);
  await ui.open('Conversation details'); assert.equal(ui.autosaveTimers(), 0); oldSend(); ui.control('Send').props.onPress(); await ui.flushAutosave();
  assert.equal(ui.commands.filter(command => command.type === 'sendMessage' || command.type === 'saveDraft').length, 0);
  assert.equal(ui.back(), true); await ui.flushAutosave(); assert.equal(ui.commands.filter(command => command.type === 'saveDraft').length, 1);
  assert.equal(ui.input().props.value, 'Covered draft');
});
test('covered desktop composer cannot send and search shortcut returns to the real search', async () => {
  const ui = screen(1000, value => value, undefined, 'en', 'web'); ui.type('Covered desktop text'); ui.focusComposer(); ui.attachSearchFocus();
  await ui.open('Conversation details'); assert.equal(ui.keydown(), false); assert.equal(ui.commands.length, 0);
  assert.equal(ui.keydown({key: 'k', keyCode: 75, ctrlKey: true}), true); await ui.tick();
  assert.equal(ui.all(node => node.type === 'Modal' && node.props.visible).length, 0); assert.equal(ui.searchFocusCount(), 1); assert.equal(ui.commands.length, 0);
});
// The real Fabric scroll/row refs are attached before layout. These
// controls model those native bounds, independently of the covered offsets.
function attachVisibleGeometry(ui: ReturnType<typeof screen>, row: any, top: number, height: number) {
  const nativeRow = {
    isConnected: true,
    getBoundingClientRect: () => ({left: 20, right: 180, top, bottom: top + height}),
  };
  const viewport = {
    isConnected: true,
    contains: (child: unknown) => child === nativeRow,
    getBoundingClientRect: () => ({left: 10, right: 210, top: 35, bottom: 135}),
  };
  ui.control('Conversation messages').props.ref.current = {getNativeScrollRef: () => viewport};
  row.props.ref.current = nativeRow;
  return {nativeRow, viewport};
}

test('return from details needs the actual latest bubble within this same attached scroll view', async () => {
  for (const mode of ['below', 'above', 'hidden', 'partial', 'wrong-parent', 'detached', 'cross-window', 'throws', 'stale'] as const) {
    const ui = screen(1000, value => ({...value, actions: [...value.actions, 'markConversationRead']}));
    await ui.open('Conversation details');
    const covered = ui.control('Conversation messages');
    covered.props.onLayout({nativeEvent: {layout: {height: 300}}});
    assert.equal(ui.back(), true); await ui.tick();
    const visible = ui.all(node => typeof node.props?.onLayout === 'function' && ui.all(child =>
      child.type === 'Text' && child.props?.children?.includes('Another loaded A message'), node).length > 0).at(-1);
    assert.ok(visible);
    const {nativeRow, viewport} = attachVisibleGeometry(ui, visible, 55, 20);
    if (mode === 'below') nativeRow.getBoundingClientRect = () => ({left: 30, right: 170, top: 158, bottom: 188});
    if (mode === 'above') nativeRow.getBoundingClientRect = () => ({left: 30, right: 170, top: 5, bottom: 28});
    if (mode === 'hidden') nativeRow.getBoundingClientRect = () => ({left: 30, right: 170, top: 55, bottom: 55});
    if (mode === 'partial') nativeRow.getBoundingClientRect = () => ({left: 30, right: 170, top: 120, bottom: 140});
    if (mode === 'wrong-parent') viewport.contains = () => false;
    if (mode === 'detached') nativeRow.isConnected = false;
    if (mode === 'cross-window') nativeRow.getBoundingClientRect = () => ({left: 500, right: 600, top: 55, bottom: 75});
    if (mode === 'throws') viewport.getBoundingClientRect = () => { throw new Error('view detached'); };
    if (mode === 'stale') viewport.getBoundingClientRect = () => {
      ui.control('Conversation messages').props.ref.current = null;
      nativeRow.isConnected = false;
      return {left: 10, right: 210, top: 35, bottom: 135};
    };
    visible.props.onLayout({nativeEvent: {layout: {y: 10, height: 20}}});
    covered.props.onScroll({nativeEvent: {contentOffset: {y: 0}, contentSize: {height: 90}, layoutMeasurement: {height: 100}}});
    await ui.tick();
    assert.equal(ui.commands.length, 0, mode);
  }
});

test('covered viewport measurements never acknowledge unread until the conversation becomes visible', async () => {
  const ui = screen(1000, value => ({...value, actions: [...value.actions, 'markConversationRead']})); await ui.open('Conversation details');
  ui.control('Conversation messages').props.onLayout({nativeEvent: {layout: {height: 100}}});
  const row = ui.all(node => typeof node.props?.onLayout === 'function' && ui.all(child => child.type === 'Text' && child.props?.children?.includes('Another loaded A message'), node).length > 0).at(-1); assert.ok(row);
  row.props.onLayout({nativeEvent: {layout: {y: 10, height: 20}}}); assert.equal(ui.commands.length, 0);
  assert.equal(ui.back(), true); await ui.tick(); assert.equal(ui.commands.length, 0, 'covered geometry is not visible proof');
  const visible = ui.all(node => typeof node.props?.onLayout === 'function' && ui.all(child => child.type === 'Text' && child.props?.children?.includes('Another loaded A message'), node).length > 0).at(-1); assert.ok(visible);
  attachVisibleGeometry(ui, visible, 45, 20);
  visible.props.onLayout({nativeEvent: {layout: {y: 10, height: 20}}}); await ui.tick(); assert.equal(ui.commands[0]?.type, 'markConversationRead'); assert.equal(ui.commands[0]?.throughMessageId, 'message-a2');
});
test('conversation detail preserves an anchored history window without opening latest or marking read', async () => {
  const ui = screen(1000, value => ({...value, messageWindow: {mode: 'anchored', anchorMessageId: 'message-a', hasEarlier: true}, messages: value.messages.filter((message: {id: string}) => message.id === 'message-a'), actions: [...value.actions, 'viewStoredMessage']}));
  assert.equal(ui.controller.getSnapshot().snapshot?.kind, 'AUTHORIZED');
  await ui.open('Conversation details'); assert.equal(ui.back(), true); await ui.tick();
  const view = ui.controller.getSnapshot().snapshot; assert.equal(view?.kind, 'AUTHORIZED');
  if (view?.kind === 'AUTHORIZED') {assert.equal(view.messageWindow.mode, 'anchored'); assert.equal(view.messageWindow.anchorMessageId, 'message-a');}
  assert.equal(ui.commands.length, 0);
});
test('conversation contact navigation requires the explicit selected real route rather than the first match', async () => {
  const ui = screen(390, value => ({...value, contacts: [{id: 'public-contact-1', peerAccountId: 'public-peer-1', displayName: 'First public contact', publicIdentifier: 'public-first', conversationId: 'room-a'}, {id: 'public-contact-2', peerAccountId: 'public-peer-2', displayName: 'Second public contact', publicIdentifier: 'public-second', conversationId: 'room-a'}]}));
  await ui.open('Room A'); ui.commands.length = 0; await ui.open('Conversation details');
  assert.ok(ui.control('View linked contact: First public contact')); await ui.open('View linked contact: Second public contact');
  assert.equal(ui.all(node => node.type === 'Modal' && node.props.visible).length, 0);
  assert.ok(ui.all(node => node.type === 'Text' && node.props?.children?.includes('public-second')).length);
  assert.equal(ui.all(node => node.type === 'Text' && node.props?.children?.includes('public-first')).length, 0); assert.equal(ui.commands.length, 0);
});
test('a locked account removes conversation detail content and fences its retained contact click', async () => {
  const ui = screen(390, value => ({...value, contacts: [{id: 'public-chat-contact', peerAccountId: 'public-chat-peer', displayName: 'Private linked contact', publicIdentifier: 'private-linked-identifier', conversationId: 'room-a'}]}));
  await ui.open('Room A'); ui.commands.length = 0; await ui.open('Conversation details'); const oldClick = ui.control('View linked contact: Private linked contact').props.onPress;
  ui.publishSnapshot({kind: 'LOCKED'}); await ui.tick(); oldClick(); ui.render();
  assert.equal(ui.all(node => node.type === 'Modal' && node.props.visible).length, 0);
  assert.equal(ui.all(node => node.type === 'Text' && node.props?.children?.includes('private-linked-identifier')).length, 0); assert.equal(ui.commands.length, 0);
});
test('a protected draft read already in flight can finish during details without a second read or lost draft', async () => {
  const ui = screen(1000, value => ({...value, actions: [...value.actions, 'loadDraft', 'saveDraft']})); assert.equal(ui.commands[0]?.type, 'loadDraft');
  await ui.open('Conversation details'); ui.finish(readResult('Retained protected draft', '19')); await ui.tick();
  assert.equal(ui.input().props.value, 'Retained protected draft'); assert.equal(ui.back(), true); await ui.tick();
  assert.equal(ui.input().props.value, 'Retained protected draft'); assert.equal(ui.commands.filter(command => command.type === 'loadDraft').length, 1);
  assert.equal(ui.commands.some(command => command.type === 'sendMessage' || command.type === 'saveDraft'), false);
});

test('new latest row measured behind details is acknowledged only after actual conversation return', async () => {
  const ui = screen(1000, value => ({...value, actions: [...value.actions, 'markConversationRead']})); await ui.open('Conversation details');
  const original = ui.snapshot(); ui.publishSnapshot({...original, viewRevision: 'public-new-message-view', messages: [...original.messages, {id: 'public-new-latest', conversationId: 'room-a', senderLabel: 'Public sender', body: 'New public latest body', direction: 'incoming', submission: 'confirmed', delivery: 'unconfirmed', attachments: []}]}); await ui.tick();
  ui.control('Conversation messages').props.onLayout({nativeEvent: {layout: {height: 100}}});
  const latest = ui.all(node => typeof node.props?.onLayout === 'function' && ui.all(child => child.type === 'Text' && child.props?.children?.includes('New public latest body'), node).length > 0).at(-1); assert.ok(latest);
  latest.props.onLayout({nativeEvent: {layout: {y: 1000, height: 30}}});
  ui.control('Conversation messages').props.onScroll({nativeEvent: {contentOffset: {y: 1000}, contentSize: {height: 1100}, layoutMeasurement: {height: 100}}});
  assert.equal(ui.commands.length, 0); assert.equal(ui.back(), true); await ui.tick(); assert.equal(ui.commands.length, 0, 'covered geometry is not visible proof');
  const visible = ui.all(node => typeof node.props?.onLayout === 'function' && ui.all(child => child.type === 'Text' && child.props?.children?.includes('New public latest body'), node).length > 0).at(-1); assert.ok(visible);
  attachVisibleGeometry(ui, visible, 45, 30);
  visible.props.onLayout({nativeEvent: {layout: {y: 1000, height: 30}}}); await ui.tick();
  assert.equal(ui.commands[0]?.type, 'markConversationRead'); assert.equal(ui.commands[0]?.throughMessageId, 'public-new-latest');
  assert.equal(ui.commands.some(command => command.type === 'openConversation' || command.type === 'sendMessage'), false);
});

test('desktop details retain the list navigation and allow an explicit other conversation selection', async () => {
  const ui = screen(1440); await ui.open('Conversation details');
  assert.ok(ui.control('Conversation detail pane')); assert.equal(ui.all(node => node.type === 'Modal' && node.props.visible).length, 0);
  assert.equal(ui.all(node => node.props?.accessibilityRole === 'tab').length, 4);
  await ui.open('Room B'); assert.equal(ui.commands[0]?.type, 'openConversation'); assert.equal(ui.commands[0]?.conversationId, 'room-b');
  assert.equal(ui.all(node => node.props?.accessibilityLabel === 'Conversation detail pane').length, 0);
  assert.equal(ui.controller.getSnapshot().snapshot?.kind, 'AUTHORIZED');
});

 test('stale welcome entry callback cannot change the visible account path', async () => {
  const ui = screen(390, () => ({kind: 'UNAVAILABLE', gaps: []})); await ui.loginGate.recoverOriginal(); await ui.tick();
  const oldExisting = ui.control('Existing account').props.onPress;
  await ui.open('New account');
  assert.equal(ui.all(node => node.type === 'AccountLoginPanel')[0]?.props.intent, 'newIdentityFirstDevice');
  oldExisting(); await ui.tick();
  assert.equal(ui.all(node => node.type === 'AccountLoginPanel')[0]?.props.intent, 'newIdentityFirstDevice');
  assert.equal(ui.loginGate.getSnapshot().intent, null); assert.equal(ui.commands.length, 0); assert.equal(ui.preparations(), 0);
 });

test('background welcome entry callback cannot select a login path', async () => {
  const ui = screen(390, () => ({kind: 'UNAVAILABLE', gaps: []})); await ui.loginGate.recoverOriginal(); await ui.tick();
  const oldExisting = ui.control('Existing account').props.onPress; ui.background(); oldExisting(); await ui.tick();
  const panel = ui.all(node => node.type === 'AccountLoginPanel')[0]; assert.equal(panel?.props.intent, 'newIdentityFirstDevice'); assert.equal(panel?.props.controlsVisible, false);
  assert.equal(ui.commands.length, 0); assert.equal(ui.preparations(), 0);
});
test('current welcome entry still explicitly selects the existing account path', async () => {
  const ui = screen(390, () => ({kind: 'UNAVAILABLE', gaps: []})); await ui.loginGate.recoverOriginal(); await ui.tick();
  await ui.open('Existing account'); const panel = ui.all(node => node.type === 'AccountLoginPanel')[0];
  assert.equal(panel?.props.intent, 'existingIdentityAddDevice'); assert.equal(panel?.props.controlsVisible, true);
  assert.equal(ui.loginGate.getSnapshot().intent, null); assert.equal(ui.commands.length, 0); assert.equal(ui.preparations(), 0);
});

test('editing after a stored receipt removes the obsolete saved-draft claim', async () => {
 const ui = await loaded(''); ui.type('Stored body'); await ui.flushAutosave(); ui.finish(stored('Stored body')); await ui.tick();
 assert.equal(ui.all(node => node.type === 'Text' && node.props?.children?.includes('Draft saved on this device.')).length, 1);
 ui.type('Not stored yet');
 assert.equal(ui.all(node => node.type === 'Text' && node.props?.children?.includes('Draft saved on this device.')).length, 0);
 assert.equal(ui.input().props.value, 'Not stored yet');
});
test('an older stored receipt cannot label newer editor text as saved', async () => {
 const ui = await loaded(''); ui.type('Earlier body'); await ui.flushAutosave(); ui.type('Later body');
 ui.finish(stored('Earlier body')); await ui.tick();
 assert.equal(ui.all(node => node.type === 'Text' && node.props?.children?.includes('Draft saved on this device.')).length, 0);
 assert.equal(ui.all(node => node.type === 'Text' && node.props?.children?.includes('The earlier draft was saved. Your newer changes still need saving.')).length, 1);
 assert.equal(ui.input().props.value, 'Later body'); await ui.flushAutosave(); assert.equal(ui.commands.at(-1)?.draftRevision, '8'); assert.equal(ui.commands.at(-1)?.body, 'Later body');
});

test('desktop Enter sends the exact selected attachment and caption through the one composer action',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'selectAttachment','sendAttachment','loadDraft','saveDraft']}),undefined,'en','web');ui.finish(readResult(''));await ui.tick();ui.type('Keyboard caption');await ui.open('Attach a file');ui.finish({kind:'attachmentSelection',selectionReference:'PUBLIC-keyboard-file',displayName:'Keyboard.pdf'});await ui.tick();ui.focusComposer();
 assert.equal(ui.keydown({shiftKey:true}),false);assert.equal(ui.keydown({isComposing:true}),false);assert.equal(ui.keydown({repeat:true}),false);assert.equal(ui.commands.filter(c=>c.type==='sendAttachment').length,0);
 await ui.flushAutosave();ui.finish(stored('Keyboard caption'));await ui.tick();
 assert.equal(ui.keydown(),true);assert.deepEqual(ui.commands.at(-1),{type:'sendAttachment',viewRevision:'public-view',conversationId:'room-a',selectionReference:'PUBLIC-keyboard-file',caption:'Keyboard caption'});
});
test('desktop Enter supports an empty file caption and never bypasses reply-file incompatibility',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'selectAttachment','sendAttachment','loadDraft','saveDraft']}),undefined,'en','web');ui.finish(readResult(''));await ui.tick();await ui.open('Reply');await ui.open('Attach a file');ui.finish({kind:'attachmentSelection',selectionReference:'PUBLIC-empty-caption-file',displayName:'Empty.pdf'});await ui.tick();ui.focusComposer();
 assert.equal(ui.keydown(),false);assert.equal(ui.commands.filter(c=>c.type==='sendAttachment').length,0);await ui.open('Cancel reply');await ui.flushAutosave();ui.finish(stored(''));await ui.tick();ui.focusComposer();assert.equal(ui.keydown(),true);assert.equal(ui.commands.at(-1)?.type,'sendAttachment');assert.equal(ui.commands.at(-1)?.caption,'');
});

test('desktop contact directory is unique and its search filters the actual left list',async()=>{
 const ui=screen(1000,v=>({...withPublicContact(v),contacts:[...withPublicContact(v).contacts,{id:'public-contact-b',peerAccountId:'public-peer-b',displayName:'Second person',publicIdentifier:'second-public-id',conversationId:null}]}));await ui.open('Friends');
 assert.equal(ui.all(n=>n.props?.accessibilityLabel==='View contact: Public contact').length,1);
 ui.control('Search friends').props.onChangeText('Second');await ui.tick();
 assert.equal(ui.all(n=>n.props?.accessibilityLabel==='View contact: Public contact').length,0);assert.equal(ui.all(n=>n.props?.accessibilityLabel==='View contact: Second person').length,1);assert.equal(ui.commands.length,0);
});
test('a stale settings menu callback cannot replace the current detail path',async()=>{
 const ui=screen(390);await ui.open('Profile');const old=ui.control('Personal devices').props.onPress;await ui.open('Appearance');old();await ui.tick();
 assert.ok(ui.control('Follow system'));assert.equal(ui.commands.length,0);
});

test('mobile directory search survives contact details and back without reading or opening a room',async()=>{
 const ui=screen(390,v=>({...withPublicContact(v),contacts:[...withPublicContact(v).contacts,{id:'public-contact-b',peerAccountId:'public-peer-b',displayName:'Second person',publicIdentifier:'second-public-id',conversationId:null}]}));await ui.open('Friends');ui.control('Search friends').props.onChangeText('Second');await ui.tick();await ui.open('View contact: Second person');
 assert.equal(ui.all(n=>n.props?.accessibilityRole==='tab').length,0);assert.equal(ui.back(),true);assert.equal(ui.control('Search friends').props.value,'Second');assert.equal(ui.all(n=>n.props?.accessibilityLabel==='View contact: Public contact').length,0);assert.equal(ui.commands.length,0);
});
test('old directory navigation cannot replace the friend request path',async()=>{
 const ui=screen(390,withPublicContact);await ui.open('Friends');const old=ui.control('View contact: Public contact').props.onPress;await ui.open('Friend requests');old();await ui.tick();
 assert.ok(ui.all(n=>n.type==='Text'&&n.props?.children?.includes('No friend requests.')).length);assert.equal(ui.commands.length,0);
});
test('profile to devices to device detail returns through the actual parent pages',async()=>{
 const ui=screen(390,v=>({...v,devices:[{id:'public-device-parent',label:'Parent device',state:'approved'}]}));await ui.open('Profile');await ui.open('Your profile');await ui.open('Personal devices');await ui.open('View device: Parent device');
 assert.equal(ui.back(),true);assert.ok(ui.control('View device: Parent device'));assert.equal(ui.back(),true);assert.ok(ui.control('Edit profile'));assert.equal(ui.back(),true);assert.ok(ui.control('Appearance'));assert.equal(ui.commands.length,0);
});
test('old settings back cannot close a subsequently selected language page',async()=>{
 const ui=screen(390);await ui.open('Profile');await ui.open('Appearance');const oldBack=ui.control('Back').props.onPress;assert.equal(ui.back(),true);await ui.open('Language');oldBack();await ui.tick();
 assert.ok(ui.control('English'));assert.equal(ui.all(n=>n.props?.accessibilityLabel==='Follow system').length,0);assert.equal(ui.commands.length,0);
});
test('request details do not expose an internal peer id as a public identifier',async()=>{
 const ui=screen(390,withPublicRequest);await ui.open('Friends');await ui.open('Friend requests');await ui.open('View request: Public request');
 assert.ok(ui.all(n=>n.type==='Text'&&n.props?.children?.includes('A public identifier was not provided for this request.')).length);
 assert.equal(ui.all(n=>n.type==='Text'&&n.props?.children?.includes('public-request-peer')).length,0);await ui.open('Accept request');assert.deepEqual(ui.commands[0],{type:'acceptContact',viewRevision:'public-view',requestId:'public-request-a'});
});
test('a stale request detail callback cannot open a different peer reusing its id',async()=>{
 const ui=screen(390,withPublicRequest);await ui.open('Friends');await ui.open('Friend requests');const old=ui.control('View request: Public request').props.onPress;
 ui.publishSnapshot({...ui.snapshot(),contactRequests:[{id:'public-request-a',peerAccountId:'different-peer',displayName:'Different person',publicIdentifier:null,direction:'incoming'}]});
 old();await ui.tick();assert.equal(ui.all(n=>n.props?.accessibilityLabel==='Accept request').length,0);assert.ok(ui.control('View request: Different person'));assert.equal(ui.commands.length,0);
});
test('open request details close when the request id is rebound to a different peer',async()=>{
 const ui=screen(390,withPublicRequest);await ui.open('Friends');await ui.open('Friend requests');await ui.open('View request: Public request');
 ui.publishSnapshot({...ui.snapshot(),contactRequests:[{id:'public-request-a',peerAccountId:'different-peer',displayName:'Different person',publicIdentifier:null,direction:'incoming'}]});await ui.tick();
 assert.equal(ui.all(n=>n.props?.accessibilityLabel==='Accept request').length,0);assert.ok(ui.control('View request: Different person'));assert.equal(ui.commands.length,0);
});

test('request list accepts the selected actual request and never adds a contact optimistically',async()=>{
 const ui=screen(390,withPublicRequest);await ui.open('Friends');await ui.open('Friend requests');await ui.open('Accept request: Public request');
 assert.deepEqual(ui.commands[0],{type:'acceptContact',viewRevision:'public-view',requestId:'public-request-a'});assert.equal(ui.controller.getSnapshot().snapshot?.kind,'AUTHORIZED');assert.equal((ui.controller.getSnapshot().snapshot as any).contacts.length,0);
});
test('an old accept callback cannot accept a replaced request for a different peer',async()=>{
 const ui=screen(390,withPublicRequest);await ui.open('Friends');await ui.open('Friend requests');
 const old=ui.control('Accept request: Public request').props.onPress;
 ui.publishSnapshot({...ui.snapshot(),contactRequests:[{id:'public-request-a',peerAccountId:'different-peer',displayName:'Different person',publicIdentifier:null,direction:'incoming'}]});
 old();await ui.tick();assert.equal(ui.commands.filter(c=>c.type==='acceptContact').length,0);
});
test('an old request detail cannot accept a replaced peer',async()=>{
 const ui=screen(390,withPublicRequest);await ui.open('Friends');await ui.open('Friend requests');await ui.open('View request: Public request');
 const old=ui.control('Accept request').props.onPress;
 ui.publishSnapshot({...ui.snapshot(),contactRequests:[{id:'public-request-a',peerAccountId:'different-peer',displayName:'Different person',publicIdentifier:null,direction:'incoming'}]});
 old();await ui.tick();assert.equal(ui.commands.filter(c=>c.type==='acceptContact').length,0);
});
test('request list decline requires the original explicit confirmation and preserves UNKNOWN',async()=>{
 const ui=screen(390,withPublicRequest);await ui.open('Friends');await ui.open('Friend requests');await ui.open('Decline request: Public request');assert.equal(ui.commands.length,0);await ui.open('Confirm Decline request');assert.equal(ui.commands[0]?.type,'rejectContact');assert.equal(ui.commands[0]?.requestId,'public-request-a');
 ui.finish({kind:'pending',disposition:'unknown',originalOperationRef:'PUBLIC-request-list-original'});await ui.tick();assert.equal(ui.controller.getSnapshot().pending.length,1);assert.ok(ui.control('Check change'));assert.equal(ui.commands.length,1);
});
test('an old decline callback cannot select a replaced peer',async()=>{
 const ui=screen(390,withPublicRequest);await ui.open('Friends');await ui.open('Friend requests');const old=ui.control('Decline request: Public request').props.onPress;
 ui.publishSnapshot({...ui.snapshot(),contactRequests:[{id:'public-request-a',peerAccountId:'different-peer',displayName:'Different person',publicIdentifier:null,direction:'incoming'}]});
 old();await ui.tick();assert.equal(ui.all(n=>n.props?.accessibilityLabel==='Confirm Decline request').length,0);assert.equal(ui.commands.length,0);
});
test('decline confirmation cannot act after the selected request changes peer',async()=>{
 const ui=screen(390,withPublicRequest);await ui.open('Friends');await ui.open('Friend requests');await ui.open('Decline request: Public request');const confirm=ui.control('Confirm Decline request').props.onPress;
 ui.publishSnapshot({...ui.snapshot(),contactRequests:[{id:'public-request-a',peerAccountId:'different-peer',displayName:'Different person',publicIdentifier:null,direction:'incoming'}]});
 confirm();await ui.tick();assert.equal(ui.commands.filter(c=>c.type==='rejectContact').length,0);
});
test('a late request list accept cannot execute after entering contact details',async()=>{
 const ui=screen(390,v=>({...withPublicRequest(v),contacts:withPublicContact(v).contacts}));await ui.open('Friends');await ui.open('Friend requests');const old=ui.control('Accept request: Public request').props.onPress;assert.equal(ui.back(),true);await ui.open('View contact: Public contact');old();await ui.tick();assert.equal(ui.commands.length,0);
});

test('dedicated local search opens a read-only normal route without automatically executing or marking read',async()=>{
 const ui=screen(390,v=>({...v,actions:[...v.actions,'searchLocalMessages','viewStoredMessage','markConversationRead']}));await ui.open('Open local search');
 assert.ok(ui.control('Local message query'));assert.equal(ui.all(n=>n.props?.accessibilityRole==='tab').length,0);assert.equal(ui.commands.length,0);
});
test('conversation search and history have explicit scoped entries without creating write commands',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'searchLocalMessages','viewStoredMessage']}));await ui.open('Search this conversation');assert.ok(ui.control('Local message query'));await ui.open('Close search view');await ui.open('Browse saved history');assert.ok(ui.control('Saved history results'));assert.equal(ui.commands.length,0);
});

const readPathsScreen=(width=390,change:(view:any)=>any=v=>v,platform='android')=>screen(width,v=>change({...v,actions:[...v.actions,'searchLocalMessages','viewStoredMessage','markConversationRead'],messageWindow:{...v.messageWindow,hasEarlier:true}}),undefined,'en',platform);
const localSearchReply=(query='needle',matches=[{messageId:'message-a',conversationId:'room-a',title:'Room A',excerpt:'Saved A needle'},{messageId:'message-b',conversationId:'room-b',title:'Room B',excerpt:'Saved B needle'}],nextBeforeMessageId:string|null=null)=>({kind:'messageSearch',query,matches,nextBeforeMessageId,completion:'read',originalOperationRef:null});
const readPathAnchor=(ui:ReturnType<typeof screen>,id='message-a',room='room-a',revision='public-read-panel-anchor')=>({kind:'snapshot',completion:'read',originalOperationRef:null,snapshot:{...ui.snapshot(),viewRevision:revision,activeConversationId:room,messages:ui.snapshot().messages.filter((m:any)=>m.id===id&&m.conversationId===room),messageWindow:{mode:'anchored',anchorMessageId:id,hasEarlier:true},actions:ui.snapshot().actions.filter((a:string)=>a!=='markConversationRead')}});
async function panelQuery(ui:ReturnType<typeof screen>,mode='Open local search',query='needle'){await ui.open(mode);ui.control('Local message query').props.onChangeText(query);await ui.tick();await ui.open('Search local messages');}

test('global exact original and phone back retain query, result page and real scroll offset without another native read',async()=>{
 const ui=readPathsScreen();await panelQuery(ui);assert.deepEqual(ui.commands[0],{type:'searchLocalMessages',viewRevision:'public-view',query:'needle',beforeMessageId:null});ui.finish(localSearchReply());await ui.tick();
 ui.control('Local search results').props.onScroll({nativeEvent:{contentOffset:{y:248}}});await ui.open('Open exact saved message: Saved B needle');assert.deepEqual(ui.commands[1],{type:'viewStoredMessage',viewRevision:'public-view',conversationId:'room-b',messageId:'message-b'});ui.finish(readPathAnchor(ui,'message-b','room-b'));await ui.tick();
 assert.ok(ui.control('Back to search or history'));assert.equal(ui.back(),true);assert.equal(ui.control('Local message query').props.value,'needle');const restored:any[]=[];ui.control('Local search results').props.ref.current={scrollTo:(value:any)=>restored.push(value)};ui.control('Local search results').props.onContentSizeChange();assert.equal(restored.at(-1)?.y,248);assert.equal(ui.commands.length,2);assert.equal(ui.commands.some(c=>c.type==='markConversationRead'||c.type==='sendMessage'),false);
});
test('conversation search filters native pages and preserves the genuine global continuation cursor',async()=>{
 const ui=readPathsScreen(1000);await panelQuery(ui,'Search this conversation');const first=Array.from({length:50},(_,i)=>({messageId:'public-other-'+i,conversationId:'room-b',title:'Room B',excerpt:'Other needle '+i}));ui.finish(localSearchReply('needle',first,first.at(-1)!.messageId));await ui.tick();
 assert.equal(ui.all(n=>n.props?.accessibilityLabel?.startsWith('Open exact saved message: Other needle')).length,0);await ui.open('Next local search page');assert.equal(ui.commands.at(-1)?.beforeMessageId,'public-other-49');ui.finish(localSearchReply('needle',[{messageId:'message-a',conversationId:'room-a',title:'Room A',excerpt:'Own room needle'}]));await ui.tick();assert.ok(ui.control('Open exact saved message: Own room needle'));await ui.open('Previous local search page');assert.equal(ui.commands.at(-1)?.beforeMessageId,null);
});
test('a query edit while native search is pending rejects the old result and performs no replacement search',async()=>{
 const ui=readPathsScreen();await panelQuery(ui);ui.control('Local message query').props.onChangeText('different');await ui.tick();ui.finish(localSearchReply());await ui.tick();assert.equal(ui.control('Local message query').props.value,'different');assert.equal(ui.all(n=>n.props?.accessibilityLabel==='Open exact saved message: Saved A needle').length,0);assert.equal(ui.commands.length,1);
});
test('search errors preserve the query and need an explicit read retry',async()=>{
 const ui=readPathsScreen();await panelQuery(ui);ui.finish({kind:'error',code:'UNAVAILABLE'});await ui.tick();assert.equal(ui.control('Local message query').props.value,'needle');assert.equal(ui.commands.length,1);ui.render();await ui.tick();assert.equal(ui.commands.length,1);await ui.open('Search local messages');assert.equal(ui.commands.length,2);assert.equal(ui.commands[1]?.type,'searchLocalMessages');
});
test('locked or changed account hides a dedicated search result and late callbacks cannot read it',async()=>{
 for(const changed of [false,true]){const ui=readPathsScreen();await panelQuery(ui);ui.finish(localSearchReply());await ui.tick();const old=ui.control('Open exact saved message: Saved A needle').props.onPress;if(changed)ui.publishSnapshot({...ui.snapshot('another-public-account'),messages:[]});else ui.controller.invalidate();await ui.tick();old();await ui.tick();assert.equal(ui.all(n=>n.type==='Text'&&n.props?.children?.includes('Saved A needle')).length,0);assert.equal(ui.commands.length,1);}
});
test('a late search response after explicit close never reopens the route',async()=>{
 const ui=readPathsScreen();await panelQuery(ui);await ui.open('Close search view');ui.finish(localSearchReply());await ui.tick();assert.equal(ui.all(n=>n.props?.accessibilityLabel==='Local message query').length,0);assert.equal(ui.commands.length,1);
});
test('current-window conversation search is scoped and does not invoke a native query or write',async()=>{
 const ui=readPathsScreen(1000);await ui.open('Search this conversation');await ui.open('Current window');ui.control('Local message query').props.onChangeText('needle');await ui.tick();assert.ok(ui.control('Open exact saved message: A needle in loaded history'));assert.equal(ui.commands.length,0);await ui.open('Open exact saved message: A needle in loaded history');assert.equal(ui.commands[0]?.type,'viewStoredMessage');assert.equal(ui.commands[0]?.messageId,'message-a');
});
test('dedicated search disables unavailable native capabilities while keeping the observed current window readable',async()=>{
 const ui=screen(1000);await ui.open('Open local search');ui.control('Local message query').props.onChangeText('needle');await ui.tick();assert.equal(ui.control('Search local messages').props.disabled,true);await ui.open('Current window');assert.equal(ui.control('Open exact saved message: A needle in loaded history').props.disabled,true);ui.control('Open exact saved message: A needle in loaded history').props.onPress();await ui.tick();assert.equal(ui.commands.length,0);
});
test('search route covers composer callbacks and preserves its unsent draft',async()=>{
 const ui=readPathsScreen(1000);ui.type('Preserve original draft');const oldSend=ui.control('Send').props.onPress;await ui.open('Open local search');assert.equal(ui.input().props.editable,false);oldSend();ui.input().props.onChangeText('Covered edit');await ui.tick();assert.equal(ui.input().props.value,'Preserve original draft');assert.equal(ui.commands.length,0);await ui.open('Close search view');assert.equal(ui.input().props.value,'Preserve original draft');
});
test('desktop search Enter respects composition, repeat and Shift Enter and only submits the read once',async()=>{
 const ui=readPathsScreen(1000,v=>v,'web');await ui.open('Open local search');ui.control('Local message query').props.onChangeText('needle');await ui.tick();ui.focusReadQuery();assert.equal(ui.keydown({shiftKey:true}),false);assert.equal(ui.keydown({repeat:true}),false);assert.equal(ui.keydown({isComposing:true}),false);ui.composition(true);assert.equal(ui.keydown(),false);ui.composition(false);assert.equal(ui.keydown(),true);ui.keydown();await ui.tick();assert.equal(ui.commands.length,1);assert.equal(ui.commands[0]?.type,'searchLocalMessages');
});
test('history earlier, previous cached window and latest all remain reads and do not acknowledge messages',async()=>{
 const ui=readPathsScreen(1000);await ui.open('Browse saved history');await ui.open('Load earlier saved history');assert.deepEqual(ui.commands[0],{type:'viewStoredMessage',viewRevision:'public-view',conversationId:'room-a',messageId:'message-a'});ui.finish(readPathAnchor(ui));await ui.tick();await ui.open('Previous viewed history window');assert.equal(ui.commands.length,1);await ui.open('View latest saved history');await ui.tick();assert.equal(ui.commands.at(-1)?.type,'openConversation');assert.equal(ui.commands.filter(c=>c.type==='markConversationRead'||c.type==='sendMessage'||c.type==='saveDraft').length,0);
});
test('history original navigation returns to its cached history without jumping to latest',async()=>{
 const ui=readPathsScreen(1000);await ui.open('Browse saved history');await ui.open('Open history original: A needle in loaded history');ui.finish(readPathAnchor(ui));await ui.tick();await ui.open('Back to search or history');assert.ok(ui.control('Saved history results'));assert.equal(ui.commands.length,1);assert.equal(ui.commands[0]?.type,'viewStoredMessage');
});

test('withdrawn saved-search capability hides cached excerpts even while the account view remains authorized',async()=>{
 const ui=readPathsScreen(1000);await panelQuery(ui);ui.finish(localSearchReply());await ui.tick();ui.publishSnapshot({...ui.snapshot(),viewRevision:'public-withdrawn-read',actions:['openConversation','sendMessage']});await ui.tick();assert.equal(ui.all(n=>n.type==='Text'&&n.props?.children?.includes('Saved A needle')).length,0);assert.equal(ui.commands.length,1);
});
test('a read completed in background does not publish results or leave the foreground route permanently loading',async()=>{
 const ui=readPathsScreen(1000);await panelQuery(ui);ui.background();ui.finish(localSearchReply());await ui.tick();ui.foreground();await ui.tick();assert.equal(ui.all(n=>n.props?.accessibilityLabel==='Open exact saved message: Saved A needle').length,0);assert.equal(ui.control('Search local messages').props.disabled,false);await ui.open('Search local messages');assert.equal(ui.commands.length,2);
});

test('global search to original to conversation search to history returns through retained queries and pages',async()=>{
 const ui=readPathsScreen(1000);await panelQuery(ui);ui.finish(localSearchReply());await ui.tick();ui.control('Local search results').props.onScroll({nativeEvent:{contentOffset:{y:172}}});await ui.open('Open exact saved message: Saved A needle');ui.finish(readPathAnchor(ui));await ui.tick();
 await ui.open('Search this conversation');ui.control('Local message query').props.onChangeText('loaded');await ui.tick();await ui.open('Search local messages');ui.finish(localSearchReply('loaded',[{messageId:'message-a',conversationId:'room-a',title:'Room A',excerpt:'A needle in loaded history'}]));await ui.tick();await ui.open('Close search view');
 await ui.open('Browse saved history');await ui.open('Load earlier saved history');const earlier=readPathAnchor(ui,'message-a','room-a','public-older-panel-window');earlier.snapshot.messages=[{...ui.snapshot().messages[0],id:'public-earlier-original',body:'Earlier saved line'},ui.snapshot().messages[0]];earlier.snapshot.messageWindow.hasEarlier=false;ui.finish(earlier);await ui.tick();await ui.open('View latest saved history');await ui.tick();await ui.open('Close history view');assert.ok(ui.control('Back to search or history'));
 await ui.open('Search this conversation');assert.equal(ui.control('Local message query').props.value,'loaded');assert.ok(ui.control('Open exact saved message: A needle in loaded history'));await ui.open('Close search view');await ui.open('Back to search or history');assert.equal(ui.control('Local message query').props.value,'needle');assert.ok(ui.control('Open exact saved message: Saved A needle'));const offsets:any[]=[];ui.control('Local search results').props.ref.current={scrollTo:(v:any)=>offsets.push(v)};ui.control('Local search results').props.onContentSizeChange();assert.equal(offsets.at(-1)?.y,172);assert.equal(ui.commands.length,5);assert.equal(ui.commands.filter(c=>c.type==='sendMessage'||c.type==='markConversationRead').length,0);
});

test('old result callback stays stale after a round trip while a new result control uses the current native revision',async()=>{
 const ui=readPathsScreen(1000);await panelQuery(ui);ui.finish(localSearchReply());await ui.tick();const old=ui.control('Open exact saved message: Saved A needle').props.onPress;await ui.open('Open exact saved message: Saved A needle');ui.finish(readPathAnchor(ui));await ui.tick();await ui.open('Back to search or history');old();await ui.tick();assert.equal(ui.commands.length,2);await ui.open('Open exact saved message: Saved A needle');assert.equal(ui.commands[2]?.viewRevision,'public-read-panel-anchor');assert.equal(ui.commands[2]?.messageId,'message-a');
});
test('exact original location uses measured row geometry and never marks the anchor as read',async()=>{
 const ui=readPathsScreen(1000);await panelQuery(ui);ui.finish(localSearchReply());await ui.tick();await ui.open('Open exact saved message: Saved A needle');ui.finish(readPathAnchor(ui));await ui.tick();const offsets:any[]=[];ui.control('Conversation messages').props.ref.current={scrollTo:(v:any)=>offsets.push(v)};const row=ui.all(n=>typeof n.props?.onLayout==='function'&&ui.all(child=>child.type==='Text'&&child.props?.children?.includes('A needle in loaded history'),n).length > 0).at(-1);assert.ok(row);row.props.onLayout({nativeEvent:{layout:{y:420,height:40}}});assert.equal(offsets.at(-1)?.y,400);assert.equal(ui.commands.some(c=>c.type==='markConversationRead'),false);
});
test('empty native search and empty observed history are honest read states with no automatic retries',async()=>{
 const ui=readPathsScreen(1000);await panelQuery(ui);ui.finish(localSearchReply('needle',[]));await ui.tick();assert.ok(ui.all(n=>n.type==='Text'&&n.props?.children?.includes('No matches on this page. Check the next saved page when available.')).length);assert.equal(ui.commands.length,1);assert.equal(ui.all(n=>n.props?.accessibilityLabel==='Next local search page').length,0);
 const empty=readPathsScreen(1000,v=>({...v,messages:[],messageWindow:{mode:'latest',anchorMessageId:null,hasEarlier:false}}));await empty.open('Browse saved history');assert.ok(empty.all(n=>n.type==='Text'&&n.props?.children?.includes('No saved messages in this window.')).length);assert.equal(empty.commands.length,0);
});
test('invalid local search query cannot dispatch through either the explicit control or desktop Enter',async()=>{
 const ui=readPathsScreen(1000,v=>v,'web');await ui.open('Open local search');ui.control('Local message query').props.onChangeText('bad\ud800');await ui.tick();assert.equal(ui.control('Search local messages').props.disabled,true);ui.control('Search local messages').props.onPress();ui.focusReadQuery();assert.equal(ui.keydown(),false);assert.equal(ui.commands.length,0);
});
test('closing a search view reschedules only the unsaved draft that never reached native storage',async()=>{
 const ui=await loaded('');ui.type('Preserve while searching');await ui.open('Open local search');await ui.flushAutosave();assert.equal(ui.commands.length,1);await ui.open('Close search view');await ui.flushAutosave();assert.equal(ui.commands[1]?.type,'saveDraft');assert.equal(ui.commands[1]?.body,'Preserve while searching');assert.equal(ui.commands[1]?.draftRevision,'7');
});
test('an original read response with the wrong latest window cannot become an exact location',async()=>{
 const ui=readPathsScreen(1000);await panelQuery(ui);ui.finish(localSearchReply());await ui.tick();await ui.open('Open exact saved message: Saved A needle');ui.finish({kind:'snapshot',completion:'read',originalOperationRef:null,snapshot:{...ui.snapshot(),viewRevision:'public-wrong-panel-latest'}});await ui.tick();assert.equal(ui.all(n=>n.props?.accessibilityLabel==='Back to search or history').length,0);assert.equal(ui.commands.length,2);
});

test('outgoing request exposes details but no incoming decision or invented cancellation control',async()=>{
 const ui=screen(390,v=>({...withPublicRequest(v),contactRequests:[{id:'public-outgoing',peerAccountId:'public-outgoing-peer',displayName:'Outgoing person',publicIdentifier:null,direction:'outgoing'}]}));await ui.open('Friends');await ui.open('Friend requests');assert.equal(ui.all(n=>n.props?.accessibilityLabel==='Accept request: Outgoing person').length,0);assert.equal(ui.all(n=>n.props?.accessibilityLabel==='Decline request: Outgoing person').length,0);await ui.open('View request: Outgoing person');assert.equal(ui.all(n=>n.props?.accessibilityLabel==='Accept request'||n.props?.accessibilityLabel==='Decline request').length,0);const detail=ui.all(n=>n.type==='ScrollView'&&ui.all(child=>child.type==='Text'&&child.props?.children?.includes('Outgoing person'),n).length>0).at(-1);assert.ok(detail);assert.equal(ui.all(n=>/cancel|withdraw/i.test(n.props?.accessibilityLabel??''),detail).length,0);assert.equal(ui.commands.length,0);
});
test('absent accepted public identifier never becomes null text, opaque id or a searchable fake handle',async()=>{
 const ui=screen(390,v=>({...v,contacts:[{id:'public-null-contact',peerAccountId:'opaque-not-a-handle',displayName:'Missing identifier person',publicIdentifier:null,conversationId:null}]}));await ui.open('Friends');assert.ok(ui.all(n=>n.type==='Text'&&n.props?.children?.includes('Public identifier not provided.')).length);ui.control('Search friends').props.onChangeText('null');await ui.tick();assert.equal(ui.all(n=>n.props?.accessibilityLabel==='View contact: Missing identifier person').length,0);ui.control('Search friends').props.onChangeText('opaque-not-a-handle');await ui.tick();assert.equal(ui.all(n=>n.props?.accessibilityLabel==='View contact: Missing identifier person').length,0);assert.equal(ui.commands.length,0);
});

test('mixed request directions count only incoming decisions and submit the actual incoming original',async()=>{
 const ui=screen(390,v=>({...withPublicRequest(v),contactRequests:[...withPublicRequest(v).contactRequests,{id:'public-mixed-outgoing',peerAccountId:'public-mixed-peer',displayName:'Outgoing person',publicIdentifier:null,direction:'outgoing'}]}));await ui.open('Friends');const link=ui.control('Friend requests');assert.equal(ui.all(n=>n.type==='Text'&&n.props?.children?.includes(1),link).length,1);await ui.open('Friend requests');assert.ok(ui.control('View request: Outgoing person'));assert.equal(ui.all(n=>n.props?.accessibilityLabel==='Accept request: Outgoing person').length,0);await ui.open('Accept request: Public request');assert.equal(ui.commands[0]?.requestId,'public-request-a');
});
test('a retained incoming accept callback cannot execute after the actual projection reports outgoing',async()=>{
 const ui=screen(390,withPublicRequest);await ui.open('Friends');await ui.open('Friend requests');const old=ui.control('Accept request: Public request').props.onPress;ui.publishSnapshot({...ui.snapshot(),viewRevision:'public-reclassified-request',contactRequests:[{id:'public-request-a',peerAccountId:'public-request-peer',displayName:'Public request',publicIdentifier:null,direction:'outgoing'}]});await ui.tick();old();await ui.tick();assert.equal(ui.commands.length,0);assert.equal(ui.all(n=>n.props?.accessibilityLabel==='Accept request: Public request').length,0);
});
test('a supplied public request identifier is displayed as provided while its opaque peer id stays routing-only',async()=>{
 const ui=screen(390,v=>({...withPublicRequest(v),contactRequests:[{id:'public-identified-request',peerAccountId:'opaque-routing-not-a-handle',displayName:'Identified person',publicIdentifier:'provided-public-handle',direction:'incoming'}]}));await ui.open('Friends');await ui.open('Friend requests');await ui.open('View request: Identified person');assert.ok(ui.all(n=>n.type==='Text'&&n.props?.children?.includes('provided-public-handle')&&n.props?.selectable).length);assert.equal(ui.all(n=>n.type==='Text'&&n.props?.children?.includes('opaque-routing-not-a-handle')).length,0);assert.equal(ui.commands.length,0);
});

test('expired attachment remains visible when the same account restores its protected caption after lock',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'loadDraft','saveDraft','selectAttachment','sendAttachment']}));
 ui.finish(readResult('Saved caption'));await ui.tick();await ui.open('Attach a file');ui.finish({kind:'attachmentSelection',selectionReference:'public-file',displayName:'file.pdf'});await ui.tick();
 ui.publishSnapshot({...ui.snapshot(),viewRevision:'next-view'});await ui.tick();assert.ok(ui.control('Continue without attachment'));
 ui.publishSnapshot({kind:'LOCKED'});await ui.tick();ui.publish();await ui.tick();assert.equal(ui.commands.at(-1)?.type,'loadDraft');ui.finish(readResult('Saved caption'));await ui.tick();
 assert.equal(ui.input().props.value,'Saved caption');assert.ok(ui.control('Continue without attachment'));assert.equal(ui.control('Send').props.disabled,true);assert.equal(ui.commands.filter(c=>c.type==='sendMessage'||c.type==='sendAttachment').length,0);
});

test('attachment warning is hidden from another account and returns with the original protected caption',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'loadDraft','saveDraft','selectAttachment','sendAttachment']}));
 ui.finish(readResult('Account A caption'));await ui.tick();await ui.open('Attach a file');ui.finish({kind:'attachmentSelection',selectionReference:'public-file-a',displayName:'a.pdf'});await ui.tick();
 ui.publish('account-b');await ui.tick();assert.equal(ui.all(n=>n.props?.accessibilityLabel==='Continue without attachment').length,0);ui.finish(readResult('Account B draft'));await ui.tick();
 ui.publish();await ui.tick();assert.equal(ui.commands.at(-1)?.type,'loadDraft');ui.finish(readResult('Account A caption'));await ui.tick();assert.equal(ui.input().props.value,'Account A caption');assert.ok(ui.control('Continue without attachment'));assert.equal(ui.control('Send').props.disabled,true);assert.equal(ui.commands.filter(c=>c.type==='sendMessage'||c.type==='sendAttachment').length,0);
});

test('selecting a file saves the exact selected original with the protected draft CAS',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'loadDraft','saveDraft','selectAttachment','sendAttachment']}));
 ui.finish(readResult('Protected caption'));await ui.tick();await ui.open('Attach a file');ui.finish({kind:'attachmentSelection',selectionReference:'PUBLIC-selection',displayName:'file.pdf'});await ui.tick();await ui.flushAutosave();
 assert.deepEqual(ui.commands.at(-1),{type:'saveDraft',viewRevision:'public-view',conversationId:'room-a',draftRevision:'7',body:'Protected caption',replyToMessageId:null,attachmentSelectionReference:'PUBLIC-selection'});
 ui.finish(stored('Protected caption'));await ui.tick();await ui.flushAutosave();assert.equal(ui.commands.filter(c=>c.type==='saveDraft').length,1);
});

test('stale selection is not bound after account or view changes',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'loadDraft','saveDraft','selectAttachment','sendAttachment']}));
 ui.finish(readResult('Protected caption'));await ui.tick();await ui.open('Attach a file');ui.finish({kind:'attachmentSelection',selectionReference:'PUBLIC-selection',displayName:'file.pdf'});await ui.tick();
 ui.publishSnapshot({...ui.snapshot(),viewRevision:'new-view'});await ui.tick();await ui.flushAutosave();
 assert.equal(ui.commands.filter(c=>c.type==='saveDraft'&&c.attachmentSelectionReference==='PUBLIC-selection').length,0);assert.ok(ui.control('Continue without attachment'));
});

test('an unknown attachment-draft save is not repeated by later renders or timers',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'loadDraft','saveDraft','selectAttachment','sendAttachment']}));
 ui.finish(readResult('Protected caption'));await ui.tick();await ui.open('Attach a file');ui.finish({kind:'attachmentSelection',selectionReference:'PUBLIC-selection',displayName:'file.pdf'});await ui.tick();await ui.flushAutosave();
 assert.equal(ui.commands.at(-1)?.type,'saveDraft');ui.finish({kind:'error',code:'OUTCOME_UNKNOWN'});await ui.tick();ui.render();await ui.flushAutosave();
 assert.equal(ui.commands.filter(c=>c.type==='saveDraft').length,1);assert.equal(ui.commands.filter(c=>c.type==='sendAttachment'||c.type==='sendMessage').length,0);
});

test('fast attachment send waits for its exact saved draft receipt',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'loadDraft','saveDraft','selectAttachment','sendAttachment']}));
 ui.finish(readResult('Protected caption'));await ui.tick();await ui.open('Attach a file');ui.finish({kind:'attachmentSelection',selectionReference:'PUBLIC-selection',displayName:'file.pdf'});await ui.tick();
 assert.equal(ui.control('Send attachment').props.disabled,true);ui.control('Send attachment').props.onPress();await ui.tick();assert.equal(ui.commands.filter(c=>c.type==='sendAttachment').length,0);
 await ui.flushAutosave();assert.equal(ui.commands.at(-1)?.type,'saveDraft');assert.equal(ui.control('Send attachment').props.disabled,true);
 ui.finish(stored('Protected caption'));await ui.tick();assert.equal(ui.control('Send attachment').props.disabled,false);await ui.open('Send attachment');assert.equal(ui.commands.at(-1)?.selectionReference,'PUBLIC-selection');
});

test('explicit attachment removal waits for same draft CAS confirmation',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'loadDraft','saveDraft','selectAttachment','sendAttachment']}));
 ui.finish(readResult('Caption'));await ui.tick();await ui.open('Attach a file');ui.finish({kind:'attachmentSelection',selectionReference:'PUBLIC-selection',displayName:'file.pdf'});await ui.tick();
 await ui.flushAutosave();ui.finish(stored('Caption'));await ui.tick();await ui.open('Remove selected attachment');
 assert.deepEqual(ui.commands.at(-1),{type:'saveDraft',viewRevision:'public-view',conversationId:'room-a',draftRevision:'8',body:'Caption',replyToMessageId:null,cancelAttachmentReference:'PUBLIC-selection'});assert.ok(ui.control('Send attachment'));
 ui.finish(stored('Caption','9'));await ui.tick();assert.equal(ui.all(n=>n.props?.accessibilityLabel==='Send attachment').length,0);assert.equal(ui.control('Send').props.disabled,false);
});

test('unknown explicit removal retains the original selection and does not retry',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'loadDraft','saveDraft','selectAttachment','sendAttachment']}));
 ui.finish(readResult('Caption'));await ui.tick();await ui.open('Attach a file');ui.finish({kind:'attachmentSelection',selectionReference:'PUBLIC-selection',displayName:'file.pdf'});await ui.tick();await ui.flushAutosave();ui.finish(stored('Caption'));await ui.tick();await ui.open('Remove selected attachment');
 ui.finish({kind:'error',code:'OUTCOME_UNKNOWN'});await ui.tick();ui.render();await ui.flushAutosave();assert.equal(ui.commands.filter(c=>c.cancelAttachmentReference==='PUBLIC-selection').length,1);assert.ok(ui.control('Send attachment'));assert.equal(ui.commands.filter(c=>c.type==='sendMessage'||c.type==='sendAttachment').length,0);
 ui.publish();await ui.tick();if(ui.commands.at(-1)?.type==='loadDraft'){ui.finish({kind:'error',code:'REVIEW_REQUIRED'});await ui.tick();}assert.equal(ui.control('Send attachment').props.disabled,true);assert.equal(ui.commands.filter(c=>c.type==='sendMessage'||c.type==='sendAttachment').length,0);
});

test('expired saved file stays blocked until explicit same-original cancellation is confirmed',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'loadDraft','saveDraft','selectAttachment','sendAttachment']}));
 ui.finish(readResult('Caption'));await ui.tick();await ui.open('Attach a file');ui.finish({kind:'attachmentSelection',selectionReference:'PUBLIC-selection',displayName:'file.pdf'});await ui.tick();await ui.flushAutosave();ui.finish(stored('Caption'));await ui.tick();
 ui.publishSnapshot({...ui.snapshot(),viewRevision:'new-view'});await ui.tick();assert.equal(ui.control('Send').props.disabled,true);await ui.open('Continue without attachment');
 assert.equal(ui.commands.at(-1)?.cancelAttachmentReference,'PUBLIC-selection');assert.ok(ui.control('Continue without attachment'));ui.finish(stored('Caption','9'));await ui.tick();assert.equal(ui.all(n=>n.props?.accessibilityLabel==='Continue without attachment').length,0);assert.equal(ui.control('Send').props.disabled,false);
});

test('unknown attachment picker outcome does not enable a silent text-only send or second picker',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'selectAttachment','sendAttachment']}));ui.type('File caption');await ui.open('Attach a file');ui.finish({kind:'error',code:'OUTCOME_UNKNOWN'});await ui.tick();
 assert.equal(ui.control('Send').props.disabled,true);assert.equal(ui.control('Attach a file').props.disabled,true);assert.equal(ui.commands.filter(c=>c.type==='sendMessage'||c.type==='sendAttachment').length,0);
});

test('picker unknown stays scoped through refresh and account switches',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'selectAttachment','sendAttachment']}));ui.type('Caption A');await ui.open('Attach a file');ui.finish({kind:'error',code:'OUTCOME_UNKNOWN'});await ui.tick();
 ui.publish();await ui.tick();assert.equal(ui.control('Send').props.disabled,true);assert.equal(ui.control('Attach a file').props.disabled,true);
 ui.publish('account-b');await ui.tick();ui.type('Caption B');assert.equal(ui.control('Send').props.disabled,false);assert.equal(ui.control('Attach a file').props.disabled,false);
 ui.publish();await ui.tick();ui.type('Caption A again');assert.equal(ui.control('Send').props.disabled,true);assert.equal(ui.control('Attach a file').props.disabled,true);assert.equal(ui.commands.filter(c=>c.type==='selectAttachment').length,1);
});

test('definite picker cancellation keeps text sending available',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'selectAttachment','sendAttachment']}));ui.type('Text');await ui.open('Attach a file');ui.finish({kind:'error',code:'INPUT_INVALID'});await ui.tick();assert.equal(ui.control('Send').props.disabled,false);assert.equal(ui.control('Attach a file').props.disabled,false);
});

test('protected draft picker review after restart disables text send and repeated selection',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'loadDraft','saveDraft','selectAttachment','sendAttachment']}));
 ui.finish({kind:'error',code:'REVIEW_REQUIRED',field:'selectionReference'});await ui.tick();ui.type('New local text');
 assert.ok(ui.all(n=>n.type==='Text'&&n.props?.children?.includes('Attachment state needs review. Sending is unavailable until it can be verified.')).length);
 assert.equal(ui.control('Send').props.disabled,true);assert.equal(ui.control('Attach a file').props.disabled,true);assert.equal(ui.commands.filter(c=>c.type==='sendMessage'||c.type==='selectAttachment').length,0);
});

test('contact peer replacement cannot retarget a stale details click', async () => {
 const ui=screen(390,withPublicContact); await ui.open('Friends'); const old=ui.control('View contact: Public contact').props.onPress;
 ui.publishSnapshot({...ui.snapshot(),contacts:[{id:'public-contact-a',peerAccountId:'other-peer',displayName:'Other person',publicIdentifier:'other-id',conversationId:null}]}); old(); await ui.tick();
 assert.equal(ui.all(n=>n.props?.accessibilityLabel==='Chat with Other person').length,0); assert.equal(ui.commands.length,0);
});
test('contact peer replacement closes already open original details', async () => {
 const ui=screen(390,withPublicContact); await ui.open('Friends'); await ui.open('View contact: Public contact');
 ui.publishSnapshot({...ui.snapshot(),contacts:[{id:'public-contact-a',peerAccountId:'other-peer',displayName:'Other person',publicIdentifier:'other-id',conversationId:null}]}); await ui.tick();
 assert.equal(ui.all(n=>n.props?.accessibilityLabel==='Chat with Other person').length,0); assert.equal(ui.commands.length,0);
});
test('contact peer replacement cannot retarget a stale chat click', async () => {
 const ui=screen(390,v=>({...withPublicContact(v),contacts:[{...withPublicContact(v).contacts[0],conversationId:'room-a'}]})); await ui.open('Friends'); await ui.open('View contact: Public contact'); const old=ui.control('Chat with Public contact').props.onPress;
 ui.publishSnapshot({...ui.snapshot(),contacts:[{id:'public-contact-a',peerAccountId:'other-peer',displayName:'Other person',publicIdentifier:'other-id',conversationId:'room-a'}]}); old(); await ui.tick(); assert.equal(ui.commands.length,0);
});

test('background send receipt retains the original and foreground review never resends',async()=>{
 const ui=await loaded(''); ui.type('Keep interrupted message'); await ui.open('Send'); ui.background();
 ui.finish({kind:'pending',disposition:'unknown',originalOperationRef:'PUBLIC-background-original'}); await ui.tick();
 assert.equal(ui.controller.getSnapshot().pending[0]?.originalOperationRef,'PUBLIC-background-original');
 ui.foreground(); ui.controller.activate(); ui.publish(); await ui.tick();
 assert.equal(ui.input().props.value,'Keep interrupted message'); assert.equal(ui.control('Send').props.disabled,true);
 await ui.open('Check send status'); assert.equal(ui.commands.filter(x=>x.type==='sendMessage').length,1);
 assert.equal(ui.commands.at(-1)?.type,'reviewRecovery'); assert.equal(ui.commands.at(-1)?.originalOperationRef,'PUBLIC-background-original');
});
test('account switch cannot review a retained send from another account',async()=>{
 const ui=await loaded(''); ui.type('Original account draft'); await ui.open('Send');
 ui.finish({kind:'pending',disposition:'unknown',originalOperationRef:'PUBLIC-account-original'}); await ui.tick();
 const old=ui.control('Check send status').props.onPress;
 ui.publish('public-account-b'); await ui.tick(); old(); await ui.tick();
 assert.equal(ui.commands.filter(x=>x.type==='sendMessage').length,1);
 assert.equal(ui.commands.filter(x=>x.type==='reviewRecovery').length,0);
 assert.equal(ui.controller.getSnapshot().pending[0]?.originalOperationRef,'PUBLIC-account-original');
});
test('unknown send without reference opens its own retained operation details',async()=>{
 const ui=screen(390);await ui.open('Room A');ui.commands.length=0;ui.type('Uncertain message');await ui.open('Send');ui.finish({kind:'error',code:'OUTCOME_UNKNOWN'});await ui.tick();
 await ui.open('View operation details');assert.ok(ui.all(n=>n.type==='Text'&&n.props?.children?.includes('This record cannot be checked yet. Its contents are retained. Check the current state again later.')).length);assert.equal(ui.commands.filter(x=>x.type==='sendMessage').length,1);assert.equal(ui.commands.some(x=>x.type==='reviewRecovery'),false);assert.equal(ui.back(),true);assert.ok(ui.control('View retained operation: Send'));
});

test('retained send details reject late account and background callbacks',async()=>{
 for(const change of ['account','background','navigation'] as const){const ui=screen(390);await ui.open('Room A');ui.commands.length=0;ui.type('Uncertain message');await ui.open('Send');ui.finish({kind:'error',code:'OUTCOME_UNKNOWN'});await ui.tick();const old=ui.control('View operation details').props.onPress;if(change==='account'){ui.publish('public-account-b');await ui.tick();}else if(change==='background') ui.background();else assert.equal(ui.back(),true);old();await ui.tick();assert.equal(ui.all(n=>n.type==='Text'&&n.props?.children?.includes('This record cannot be checked yet. Its contents are retained. Check the current state again later.')).length,0);assert.equal(ui.commands.filter(x=>x.type==='sendMessage').length,1);assert.equal(ui.commands.some(x=>x.type==='reviewRecovery'),false);}
});
test('unknown send details remain accessible while a message result is focused',async()=>{
 const ui=screen(390,v=>({...v,actions:[...v.actions,'viewStoredMessage']}));await ui.open('Room A');ui.commands.length=0;ui.type('Uncertain message');await ui.open('Send');ui.finish({kind:'error',code:'OUTCOME_UNKNOWN'});await ui.tick();assert.equal(ui.back(),true);
 ui.control('Search conversations and messages').props.onChangeText('needle');await ui.tick();await ui.open('Open message result: A needle in loaded history');assert.equal(ui.commands.at(-1)?.type,'viewStoredMessage');
 ui.finish({kind:'snapshot',completion:'read',originalOperationRef:null,snapshot:{...ui.snapshot(),viewRevision:'public-focus',messages:ui.snapshot().messages.filter((m:any)=>m.id==='message-a'),messageWindow:{mode:'anchored',anchorMessageId:'message-a',hasEarlier:false}}});await ui.tick();
 await ui.open('View operation details');assert.ok(ui.all(n=>n.type==='Text'&&n.props?.children?.includes('This record cannot be checked yet. Its contents are retained. Check the current state again later.')).length);assert.equal(ui.commands.filter(x=>x.type==='sendMessage').length,1);assert.equal(ui.commands.some(x=>x.type==='reviewRecovery'),false);
});


test('stale contact refresh after leaving detail never starts another snapshot',async()=>{
 const ui=screen(390,withPublicContact);await ui.open('Friends');await ui.open('View contact: Public contact');
 const old=ui.control('Refresh').props.onPress;assert.equal(ui.back(),true);const count=ui.reads();old();await ui.tick();
 assert.equal(ui.reads(),count);assert.equal(ui.commands.length,0);
});

test('current contact refresh reads once and stale background or account callbacks do not read',async()=>{
 {const ui=screen(390,withPublicContact);await ui.open('Friends');await ui.open('View contact: Public contact');const count=ui.reads();await ui.open('Refresh');assert.equal(ui.reads(),count+1);assert.equal(ui.commands.length,0);}
 for(const change of ['background','account','removed'] as const){const ui=screen(390,withPublicContact);await ui.open('Friends');await ui.open('View contact: Public contact');const old=ui.control('Refresh').props.onPress;if(change==='background')ui.background();else if(change==='account')ui.publishSnapshot({...ui.snapshot('another-public-account'),contacts:[]});else ui.publishSnapshot({...ui.snapshot(),contacts:[]});await ui.tick();const count=ui.reads();old();await ui.tick();assert.equal(ui.reads(),count,change);assert.equal(ui.commands.length,0);}
});

test('contact refresh rejects replaced peer or an already-created conversation',async()=>{
 for(const change of ['peer','conversation'] as const){const ui=screen(390,withPublicContact);await ui.open('Friends');await ui.open('View contact: Public contact');const old=ui.control('Refresh').props.onPress;const oldView=ui.snapshot();ui.publishSnapshot({...oldView,contacts:[{...oldView.contacts[0],...(change==='peer'?{peerAccountId:'public-other-peer'}:{conversationId:'room-a'})}]});await ui.tick();const count=ui.reads();old();await ui.tick();assert.equal(ui.reads(),count,change);assert.equal(ui.commands.length,0);}
});
test('stale contact refresh never resends an unknown original',async()=>{
 const ui=screen(390,withPublicContact);await ui.open('Room A');ui.commands.length=0;ui.type('Original uncertain text');await ui.open('Send');ui.finish({kind:'pending',disposition:'unknown',originalOperationRef:'public-original-unknown'});await ui.tick();assert.equal(ui.back(),true);await ui.open('Friends');await ui.open('View contact: Public contact');const old=ui.control('Refresh').props.onPress;assert.equal(ui.back(),true);const count=ui.reads();old();await ui.tick();assert.equal(ui.reads(),count);assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,1);assert.equal(ui.controller.getSnapshot().pending[0]?.originalOperationRef,'public-original-unknown');
});


test('stale recovery refresh cannot read after lock',async()=>{
 const ui=screen(390,()=>({kind:'RECOVERY_REQUIRED',accountViewRef:'public-a',viewRevision:'public-v1',items:[]}));
 const old=ui.control('Check recovery again').props.onPress;ui.publishSnapshot({kind:'LOCKED'});await ui.tick();const before=ui.reads();old();await ui.tick();assert.equal(ui.reads(),before);assert.equal(ui.commands.length,0);
});

test('current recovery refresh runs once and stale recovery refresh cannot cross account or background',async()=>{
 const make=()=>screen(390,()=>({kind:'RECOVERY_REQUIRED',accountViewRef:'public-a',viewRevision:'public-v1',items:[]}));
 {const ui=make();const before=ui.reads();await ui.open('Check recovery again');assert.equal(ui.reads(),before+1);assert.equal(ui.commands.length,0);}
 for(const change of ['account','background'] as const){const ui=make();const old=ui.control('Check recovery again').props.onPress;if(change==='background')ui.background();else ui.publishSnapshot({kind:'RECOVERY_REQUIRED',accountViewRef:'public-b',viewRevision:'public-v2',items:[]});await ui.tick();const before=ui.reads();old();await ui.tick();assert.equal(ui.reads(),before,change);assert.equal(ui.commands.length,0);}
});

test('stale unknown-status refresh cannot read after account changes',async()=>{
 const ui=screen(390);await ui.open('Room A');ui.commands.length=0;ui.type('Original unknown body');await ui.open('Send');ui.finish({kind:'error',code:'STALE_VIEW'});await ui.tick();
 const old=ui.control('Check current status').props.onPress;ui.publish('other-account');await ui.tick();const before=ui.reads();old();await ui.tick();assert.equal(ui.reads(),before);assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,1);
});

test('current unknown-status check reads once without resending the original',async()=>{
 const ui=screen(390);await ui.open('Room A');ui.commands.length=0;ui.type('Original uncertain body');await ui.open('Send');ui.finish({kind:'error',code:'STALE_VIEW'});await ui.tick();const before=ui.reads();await ui.open('Check current status');assert.equal(ui.reads(),before+1);assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,1);assert.equal(ui.controller.getSnapshot().pending.length,1);
});


test('stale diagnostics refresh after leaving page does not read',async()=>{
 const ui=screen(390);await ui.open('Profile');await ui.open('Help');await ui.open('Technical details');const old=ui.control('Refresh').props.onPress;assert.equal(ui.back(),true);const before=ui.reads();old();await ui.tick();assert.equal(ui.reads(),before);assert.equal(ui.commands.length,0);
});

test('current diagnostics refresh runs once and old callbacks reject background or account change',async()=>{
 const open=async()=>{const ui=screen(390);await ui.open('Profile');await ui.open('Help');await ui.open('Technical details');return ui;};
 {const ui=await open();const before=ui.reads();await ui.open('Refresh');assert.equal(ui.reads(),before+1);assert.equal(ui.commands.length,0);}
 for(const change of ['background','account'] as const){const ui=await open();const old=ui.control('Refresh').props.onPress;if(change==='background')ui.background();else ui.publish('other-account');await ui.tick();const before=ui.reads();old();await ui.tick();assert.equal(ui.reads(),before);assert.equal(ui.commands.length,0);}
});
test('stale diagnostics refresh preserves unknown original without resending',async()=>{
 const ui=screen(390);await ui.open('Room A');ui.commands.length=0;ui.type('Original uncertain text');await ui.open('Send');ui.finish({kind:'pending',disposition:'unknown',originalOperationRef:'public-diagnostic-original'});await ui.tick();assert.equal(ui.back(),true);await ui.open('Profile');await ui.open('Help');await ui.open('Technical details');const old=ui.control('Refresh').props.onPress;assert.equal(ui.back(),true);const before=ui.reads();old();await ui.tick();assert.equal(ui.reads(),before);assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,1);assert.equal(ui.controller.getSnapshot().pending[0]?.originalOperationRef,'public-diagnostic-original');
});


test('stale original check after leaving conversation does not refresh',async()=>{
 const ui=screen(390,v=>({...v,actions:['openConversation','sendMessage']}));await ui.open('Room A');ui.commands.length=0;ui.type('Original text');await ui.open('Send');ui.finish({kind:'pending',disposition:'unknown',originalOperationRef:'public-original'});await ui.tick();const old=ui.control('Check send status').props.onPress;assert.equal(ui.back(),true);const before=ui.reads();old();await ui.tick();assert.equal(ui.reads(),before);assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,1);
});

test('current original check refreshes capability and reviews only the original',async()=>{
 const ui=screen(390,v=>({...v,actions:['openConversation','sendMessage']}));await ui.open('Room A');ui.commands.length=0;ui.type('Original text');await ui.open('Send');ui.finish({kind:'pending',disposition:'unknown',originalOperationRef:'public-original'});await ui.tick();ui.nextSnapshot({...ui.snapshot(),actions:['openConversation','reviewRecovery'],recoveries:[{originalOperationRef:'public-original',label:'Original',state:'unknown'}]});const before=ui.reads();await ui.open('Check send status');assert.equal(ui.reads(),before+1);assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,1);assert.equal(ui.commands.at(-1)?.type,'reviewRecovery');assert.equal(ui.commands.at(-1)?.originalOperationRef,'public-original');
});
test('stale original check cannot refresh in background or after account change',async()=>{
 for(const change of ['background','account'] as const){const ui=screen(390,v=>({...v,actions:['openConversation','sendMessage']}));await ui.open('Room A');ui.commands.length=0;ui.type('Original text');await ui.open('Send');ui.finish({kind:'pending',disposition:'unknown',originalOperationRef:'public-original'});await ui.tick();const old=ui.control('Check send status').props.onPress;if(change==='background')ui.background();else ui.publish('different-account');await ui.tick();const before=ui.reads();old();await ui.tick();assert.equal(ui.reads(),before,change);assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,1);}
});


test('original check delayed refresh respects navigation, account invalidation, background and owner close',async()=>{
 for(const change of ['navigation','account','background','owner','normal'] as const){
  const ui=screen(390,v=>({...v,actions:['openConversation','sendMessage']}));
  await ui.open('Room A');ui.commands.length=0;ui.type('Original text');await ui.open('Send');
  ui.finish({kind:'pending',disposition:'unknown',originalOperationRef:'public-original'});await ui.tick();
  ui.nextSnapshot({...ui.snapshot(),actions:['openConversation','reviewRecovery'],recoveries:[{originalOperationRef:'public-original',label:'Original',state:'unknown'}]});
  ui.holdReads();const before=ui.reads();ui.control('Check send status').props.onPress();await ui.tick();assert.equal(ui.reads(),before+1,change);
  if(change==='navigation') assert.equal(ui.back(),true);
  if(change==='account') ui.controller.invalidate();
  if(change==='background') ui.background();
  if(change==='owner') ui.closeOwner();
  ui.resumeReads();ui.resolveRead();await ui.tick();
  if(change==='account') {ui.publish('different-account');await ui.tick();}
  const reviews=ui.commands.filter(c=>c.type==='reviewRecovery');
  assert.equal(reviews.length,change==='normal'?1:0,change);
  if(change==='normal') assert.equal(reviews[0].originalOperationRef,'public-original');
  assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,1,change);
  assert.equal(ui.controller.getSnapshot().pending[0]?.originalOperationRef,'public-original',change);
  assert.equal(ui.controller.getSnapshot().pending[0]?.disposition,'unknown',change);
 }
});

test('existing contact conversation displays a later incoming snapshot while retaining the same unknown send',async()=>{
 const ui=screen(390,v=>({...withPublicContact(v),contacts:[{...withPublicContact(v).contacts[0],conversationId:'room-a'}]}));
 await ui.open('Friends');await ui.open('View contact: Public contact');await ui.open('Chat with Public contact');
 assert.equal(ui.commands.at(-1)?.type,'openConversation');assert.equal(ui.commands.at(-1)?.conversationId,'room-a');
 assert.ok(ui.all(n=>n.type==='Text'&&n.props?.children?.includes('Another loaded A message')).length);
 ui.type('Uncertain original');await ui.open('Send');ui.finish({kind:'pending',disposition:'unknown',originalOperationRef:'PUBLIC-existing-route-original'});await ui.tick();
 const latest=ui.snapshot();ui.publishSnapshot({...latest,viewRevision:'public-later-view',messages:[...latest.messages,{id:'public-incoming',conversationId:'room-a',senderLabel:'Public peer',body:'Public received message',direction:'incoming',submission:'confirmed',delivery:'unconfirmed',attachments:[]}]});await ui.tick();
 assert.ok(ui.all(n=>n.type==='Text'&&n.props?.children?.includes('Public received message')).length);
 assert.equal(ui.controller.getSnapshot().pending[0]?.originalOperationRef,'PUBLIC-existing-route-original');
 assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,1);assert.equal(ui.control('Send').props.disabled,true);
 await ui.open('Check send status');assert.equal(ui.commands.at(-1)?.type,'reviewRecovery');assert.equal(ui.commands.at(-1)?.originalOperationRef,'PUBLIC-existing-route-original');assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,1);
});

test('owner close while original status refresh is in flight does not install its late snapshot',async()=>{
 const ui=screen(390,v=>({...v,actions:['openConversation','sendMessage']}));await ui.open('Room A');ui.commands.length=0;ui.type('Original text');await ui.open('Send');ui.finish({kind:'pending',disposition:'unknown',originalOperationRef:'public-owner-original'});await ui.tick();
 const before=ui.controller.getSnapshot().snapshot;assert.equal(before?.kind,'AUTHORIZED');
 ui.nextSnapshot({...ui.snapshot(),viewRevision:'public-late-owner-view',actions:['openConversation','reviewRecovery'],recoveries:[{originalOperationRef:'public-owner-original',label:'Original',state:'unknown'}]});ui.holdReads();ui.control('Check send status').props.onPress();await ui.tick();ui.closeOwner();ui.resumeReads();ui.resolveRead();await ui.tick();
 assert.equal(ui.controller.getSnapshot().snapshot,before);assert.equal(ui.commands.filter(c=>c.type==='reviewRecovery').length,0);assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,1);assert.equal(ui.controller.getSnapshot().pending[0]?.originalOperationRef,'public-owner-original');
});


test('owner close during original status read failure preserves pending without publishing a new error',async()=>{
 const ui=screen(390,v=>({...v,actions:['openConversation','sendMessage']}));await ui.open('Room A');ui.commands.length=0;ui.type('Original text');await ui.open('Send');ui.finish({kind:'pending',disposition:'unknown',originalOperationRef:'public-owner-original'});await ui.tick();
 const before=ui.controller.getSnapshot();ui.holdReads();ui.control('Check send status').props.onPress();await ui.tick();ui.closeOwner();ui.resumeReads();ui.rejectRead();await ui.tick();
 const after=ui.controller.getSnapshot();assert.equal(after.snapshot,before.snapshot);assert.equal(after.error,before.error);assert.equal(after.pending[0]?.originalOperationRef,'public-owner-original');assert.equal(ui.commands.filter(c=>c.type==='reviewRecovery').length,0);assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,1);
});

test('opening a reply outside the loaded window focuses the exact returned original',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'viewStoredMessage'],messages:v.messages.filter((m:any)=>m.id!=='message-a').map((m:any)=>m.id==='message-a2'?{...m,replyToMessageId:'public-earlier'}:m)}));
 const offsets:any[]=[];ui.control('Conversation messages').props.ref.current={scrollTo:(value:any)=>offsets.push(value)};await ui.open('View replied message');assert.equal(ui.commands.at(-1)?.type,'viewStoredMessage');assert.equal(ui.commands.at(-1)?.messageId,'public-earlier');
 const earlier={id:'public-earlier',conversationId:'room-a',senderLabel:'Original sender',body:'Exact original reply',direction:'incoming',submission:'confirmed',delivery:'unconfirmed',attachments:[]};
 const prior={...earlier,id:'public-previous',body:'Other earlier message'};
 ui.finish({kind:'snapshot',completion:'read',originalOperationRef:null,snapshot:{...ui.snapshot(),viewRevision:'public-earlier-window',messages:[prior,earlier],messageWindow:{mode:'anchored',anchorMessageId:'public-earlier',hasEarlier:true},actions:['openConversation','viewStoredMessage']}});await ui.tick();
 const row=ui.all(n=>typeof n.props?.onLayout==='function'&&ui.all(child=>child.type==='Text'&&child.props?.children?.includes('Exact original reply'),n).length>0).at(-1);assert.ok(row);row.props.onLayout({nativeEvent:{layout:{y:800,height:40}}});assert.equal(offsets.at(-1)?.y,780);assert.ok(ui.all(n=>n.type==='Text'&&n.props?.children?.includes('Other earlier message')).length);
 assert.equal(ui.commands.filter(c=>c.type==='viewStoredMessage').length,1);assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,0);
});

test('stale reply-original layout cannot scroll after owner close, account change or background',async()=>{
 for(const change of ['owner','account','background'] as const){
  const ui=screen(1000,v=>({...v,actions:[...v.actions,'viewStoredMessage'],messages:v.messages.filter((m:any)=>m.id!=='message-a').map((m:any)=>m.id==='message-a2'?{...m,replyToMessageId:'public-earlier'}:m)}));
  const offsets:any[]=[];ui.control('Conversation messages').props.ref.current={scrollTo:(value:any)=>offsets.push(value)};await ui.open('View replied message');
  const earlier={id:'public-earlier',conversationId:'room-a',senderLabel:'Original sender',body:'Exact original reply',direction:'incoming',submission:'confirmed',delivery:'unconfirmed',attachments:[]};
  ui.finish({kind:'snapshot',completion:'read',originalOperationRef:null,snapshot:{...ui.snapshot(),viewRevision:'public-earlier-window',messages:[earlier],messageWindow:{mode:'anchored',anchorMessageId:'public-earlier',hasEarlier:true},actions:['openConversation','viewStoredMessage']}});await ui.tick();
  const row=ui.all(n=>typeof n.props?.onLayout==='function'&&ui.all(child=>child.type==='Text'&&child.props?.children?.includes('Exact original reply'),n).length>0).at(-1);assert.ok(row);
  if(change==='owner')ui.closeOwner();else if(change==='background')ui.background();else {ui.publish('public-other-account');await ui.tick();}
  row.props.onLayout({nativeEvent:{layout:{y:800,height:40}}});await ui.tick();assert.equal(offsets.length,0,change);assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,0,change);
 }
});

test('loading earlier messages retains position at the prior first message',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'viewStoredMessage'],messageWindow:{mode:'latest',anchorMessageId:null,hasEarlier:true}}));const offsets:any[]=[];ui.control('Conversation messages').props.ref.current={scrollTo:(value:any)=>offsets.push(value)};
 await ui.open('Load earlier messages');assert.equal(ui.commands.at(-1)?.type,'viewStoredMessage');assert.equal(ui.commands.at(-1)?.messageId,'message-a');
 const first=ui.snapshot().messages.find((m:any)=>m.id==='message-a');const earlier={...first,id:'public-earlier-than-a',body:'Earlier historical message'};
 ui.finish({kind:'snapshot',completion:'read',originalOperationRef:null,snapshot:{...ui.snapshot(),viewRevision:'public-older-page',messages:[earlier,first],messageWindow:{mode:'anchored',anchorMessageId:'message-a',hasEarlier:true},actions:['openConversation','viewStoredMessage']}});await ui.tick();
 const row=ui.all(n=>typeof n.props?.onLayout==='function'&&ui.all(child=>child.type==='Text'&&child.props?.children?.includes('A needle in loaded history'),n).length>0).at(-1);assert.ok(row);row.props.onLayout({nativeEvent:{layout:{y:800,height:40}}});assert.equal(offsets.at(-1)?.y,780);assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,0);
});

test('old history anchor cannot reposition after background, owner close or account switch',async()=>{
 for(const change of ['background','owner','account'] as const){
  const ui=screen(1000,v=>({...v,actions:[...v.actions,'viewStoredMessage'],messageWindow:{mode:'latest',anchorMessageId:null,hasEarlier:true}}));const offsets:any[]=[];ui.control('Conversation messages').props.ref.current={scrollTo:(value:any)=>offsets.push(value)};await ui.open('Load earlier messages');const first=ui.snapshot().messages.find((m:any)=>m.id==='message-a');
  ui.finish({kind:'snapshot',completion:'read',originalOperationRef:null,snapshot:{...ui.snapshot(),viewRevision:'public-older-page',messages:[first],messageWindow:{mode:'anchored',anchorMessageId:'message-a',hasEarlier:true},actions:['openConversation','viewStoredMessage']}});await ui.tick();
  const row=ui.all(n=>typeof n.props?.onLayout==='function'&&ui.all(child=>child.type==='Text'&&child.props?.children?.includes('A needle in loaded history'),n).length>0).at(-1);assert.ok(row);if(change==='background')ui.background();else if(change==='owner')ui.closeOwner();else{ui.publish('public-other-account');await ui.tick();}row.props.onLayout({nativeEvent:{layout:{y:800,height:40}}});assert.equal(offsets.length,0,change);assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,0,change);
 }
});


test('a refreshed history window does not pull the reader back to an old anchor',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'viewStoredMessage'],messageWindow:{mode:'latest',anchorMessageId:null,hasEarlier:true}}));const offsets:any[]=[];ui.control('Conversation messages').props.ref.current={scrollTo:(v:any)=>offsets.push(v)};await ui.open('Load earlier messages');const first=ui.snapshot().messages.find((m:any)=>m.id==='message-a');
 const anchored={...ui.snapshot(),viewRevision:'public-older-page',messages:[first],messageWindow:{mode:'anchored',anchorMessageId:'message-a',hasEarlier:true},actions:['openConversation','viewStoredMessage']};ui.finish({kind:'snapshot',completion:'read',originalOperationRef:null,snapshot:anchored});await ui.tick();
 const row=()=>ui.all(n=>typeof n.props?.onLayout==='function'&&ui.all(child=>child.type==='Text'&&child.props?.children?.includes('A needle in loaded history'),n).length>0).at(-1);row().props.onLayout({nativeEvent:{layout:{y:800,height:40}}});assert.equal(offsets.length,1);
 ui.publishSnapshot({...anchored,viewRevision:'public-refreshed-page'});await ui.tick();row().props.onLayout({nativeEvent:{layout:{y:900,height:40}}});assert.equal(offsets.length,1);assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,0);
});

test('history location remains pending until the scroll view is attached',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'viewStoredMessage'],messageWindow:{mode:'latest',anchorMessageId:null,hasEarlier:true}}));await ui.open('Load earlier messages');const first=ui.snapshot().messages.find((m:any)=>m.id==='message-a');
 ui.finish({kind:'snapshot',completion:'read',originalOperationRef:null,snapshot:{...ui.snapshot(),viewRevision:'public-older-page',messages:[first],messageWindow:{mode:'anchored',anchorMessageId:'message-a',hasEarlier:true},actions:['openConversation','viewStoredMessage']}});await ui.tick();
 const row=ui.all(n=>typeof n.props?.onLayout==='function'&&ui.all(child=>child.type==='Text'&&child.props?.children?.includes('A needle in loaded history'),n).length>0).at(-1);assert.ok(row);row.props.onLayout({nativeEvent:{layout:{y:800,height:40}}});const offsets:any[]=[];ui.control('Conversation messages').props.ref.current={scrollTo:(v:any)=>offsets.push(v)};row.props.onLayout({nativeEvent:{layout:{y:800,height:40}}});assert.equal(offsets.at(-1)?.y,780);
});


test('removed block target closes its confirmation even when revision is unchanged',async()=>{
 const ui=screen(390,withPublicBlockAction);await ui.open('Friends');await ui.open('View contact: Public contact');await ui.open('Block person');const old=ui.control('Confirm Block person').props.onPress;const prior=ui.snapshot();ui.publishSnapshot({...prior,contacts:[]});await ui.tick();assert.equal(ui.all(n=>n.type==='Modal'&&n.props.visible).length,0);old();await ui.tick();assert.equal(ui.commands.length,0);
});

test('removed unblock target closes its confirmation even when revision is unchanged',async()=>{
 const ui=screen(390,v=>({...v,contacts:[],blockedContacts:[{peerAccountId:'public-blocked-peer',displayName:'Public blocked'}],actions:[...v.actions,'unblockContact']}));await ui.open('Friends');await ui.open('Blocked people');await ui.open('Unblock person');const old=ui.control('Confirm Unblock person').props.onPress;const prior=ui.snapshot();ui.publishSnapshot({...prior,blockedContacts:[]});await ui.tick();assert.equal(ui.all(n=>n.type==='Modal'&&n.props.visible).length,0);old();await ui.tick();assert.equal(ui.commands.length,0);
});

test('contact confirmation and original receipt remain fenced through background and owner close',async()=>{
 for(const change of ['background','owner'] as const){
  const ui=screen(390,withPublicBlockAction);await ui.open('Friends');await ui.open('View contact: Public contact');await ui.open('Block person');const old=ui.control('Confirm Block person').props.onPress;
  if(change==='background')ui.background();else ui.closeOwner();old();await ui.tick();assert.equal(ui.commands.length,0,change);
 }
 const ui=screen(390,withPublicBlockAction);await ui.open('Friends');await ui.open('View contact: Public contact');await ui.open('Block person');await ui.open('Confirm Block person');assert.equal(ui.commands.length,1);ui.background();ui.finish({kind:'pending',disposition:'unknown',originalOperationRef:'PUBLIC-contact-original'});await ui.tick();assert.equal(ui.controller.getSnapshot().pending[0]?.originalOperationRef,'PUBLIC-contact-original');assert.equal(ui.controller.getSnapshot().pending[0]?.disposition,'unknown');assert.equal(ui.commands.filter(c=>c.type==='blockContact').length,1);
});


test('unconfirmed attachment records cannot invoke the native open action',async()=>{
 for(const submission of ['unknown','queued','aborted'] as const){const ui=screen(1000,v=>({...v,actions:[...v.actions,'openAttachment'],messages:[{id:'public-file-message',conversationId:'room-a',senderLabel:'Public sender',body:'Caption',direction:'outgoing',submission,delivery:'unconfirmed',attachments:[{reference:'public-file-reference',name:'public.pdf'}]}]}));const open=ui.control('Open attachment: public.pdf');assert.equal(open.props.disabled,true,submission);open.props.onPress();await ui.tick();assert.equal(ui.commands.filter(c=>c.type==='openAttachment').length,0,submission);}
});


test('confirmed received and sent attachments still use the original open command',async()=>{
 for(const direction of ['incoming','outgoing'] as const){const ui=screen(1000,v=>({...v,actions:[...v.actions,'openAttachment'],messages:[{id:'public-file-message',conversationId:'room-a',senderLabel:'Public sender',body:'Caption',direction,submission:'confirmed',delivery:'unconfirmed',attachments:[{reference:'public-file-reference',name:'public.pdf'}]}]}));const open=ui.control('Open attachment: public.pdf');assert.equal(open.props.disabled,false,direction);open.props.onPress();await ui.tick();assert.equal(ui.commands.length,1,direction);assert.equal(ui.commands[0]?.type,'openAttachment');assert.equal(ui.commands[0]?.messageId,'public-file-message');assert.equal(ui.commands[0]?.attachmentReference,'public-file-reference');assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,0);}
});

test('a stale confirmed attachment click cannot open an unconfirmed or locked original',async()=>{
 for(const change of ['unknown','locked','unavailable'] as const){const ui=screen(1000,v=>({...v,actions:[...v.actions,'openAttachment'],messages:[{id:'public-file-message',conversationId:'room-a',senderLabel:'Public sender',body:'Caption',direction:'outgoing',submission:'confirmed',delivery:'unconfirmed',attachments:[{reference:'public-file-reference',name:'public.pdf'}]}]}));const old=ui.control('Open attachment: public.pdf').props.onPress;const current=ui.snapshot();ui.publishSnapshot(change==='locked'?{kind:'LOCKED'}:change==='unavailable'?{kind:'UNAVAILABLE',gaps:[]}:{...current,messages:current.messages.map((m:any)=>({...m,submission:'unknown'}))});await ui.tick();old();await ui.tick();assert.equal(ui.commands.length,0,change);}
});

test('controller refuses opening an unconfirmed attachment even without a button',()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'openAttachment'],messages:[{id:'public-file-message',conversationId:'room-a',senderLabel:'Public sender',body:'Caption',direction:'outgoing',submission:'unknown',delivery:'unconfirmed',attachments:[{reference:'public-file-reference',name:'public.pdf'}]}]}));const lease=ui.controller.beginExecute({type:'openAttachment',viewRevision:'public-view',conversationId:'room-a',messageId:'public-file-message',attachmentReference:'public-file-reference'});assert.equal(lease,null);assert.equal(ui.commands.length,0);
});


test('post-picker review result retains the draft and cannot silently send text',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'selectAttachment']}));ui.type('Caption for selected file');await ui.open('Attach a file');assert.equal(ui.commands.at(-1)?.type,'selectAttachment');ui.finish({kind:'error',code:'REVIEW_REQUIRED',field:'selectionReference'});await ui.tick();assert.equal(ui.input().props.value,'Caption for selected file');assert.equal(ui.control('Send').props.disabled,true);assert.equal(ui.control('Attach a file').props.disabled,true);ui.control('Send').props.onPress();await ui.tick();assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,0);assert.equal(ui.commands.filter(c=>c.type==='selectAttachment').length,1);
});


test('pre-picker unavailable result leaves ordinary text available',async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'selectAttachment']}));ui.type('Ordinary text');await ui.open('Attach a file');ui.finish({kind:'error',code:'UNAVAILABLE'});await ui.tick();assert.equal(ui.input().props.value,'Ordinary text');assert.equal(ui.control('Send').props.disabled,false);assert.equal(ui.control('Attach a file').props.disabled,false);assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,0);
});


test('foreground reads received messages and preserves an unsent draft',async()=>{
 const ui=screen(390,v=>v,undefined,'en','android',true);await ui.tick();await ui.open('Room A');ui.commands.length=0;ui.type('PUBLIC unsent');const before=ui.reads();ui.transition('background');const v=ui.snapshot();ui.nextSnapshot({...v,viewRevision:'public-reconnected',messages:[...v.messages,{id:'public-arrived',conversationId:'room-a',senderLabel:'Public peer',body:'Public arrival',direction:'incoming',submission:'confirmed',delivery:'unconfirmed',attachments:[]}]});ui.transition('active');await ui.tick();assert.equal(ui.reads(),before+1);assert.ok(ui.all(n=>n.type==='Text'&&n.props?.children?.includes('Public arrival')).length);assert.equal(ui.input().props.value,'PUBLIC unsent');assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,0);
});

test('foreground preserves a background UNKNOWN original without resending',async()=>{
 const ui=screen(390,v=>v,undefined,'en','android',true);await ui.tick();await ui.open('Room A');ui.commands.length=0;ui.type('PUBLIC uncertain');await ui.open('Send');ui.transition('background');ui.finish({kind:'pending',disposition:'unknown',originalOperationRef:'PUBLIC-foreground-original'});await ui.tick();ui.transition('active');await ui.tick();assert.equal(ui.controller.getSnapshot().pending[0]?.originalOperationRef,'PUBLIC-foreground-original');assert.equal(ui.controller.getSnapshot().pending[0]?.disposition,'unknown');assert.equal(ui.commands.filter(c=>c.type==='sendMessage').length,1);
});
test('a profile edit callback cannot navigate after the original owner starts closing',async()=>{
 const ui=screen(390);await ui.open('Profile');await ui.open('Your profile');const old=ui.control('Edit profile').props.onPress;ui.closeOwner();const before=ui.all(n=>n.type==='Text'&&n.props?.children?.includes('This version cannot safely perform this action yet. Existing account data and operations are preserved.')).length;old();await ui.tick();assert.equal(ui.all(n=>n.type==='Text'&&n.props?.children?.includes('This version cannot safely perform this action yet. Existing account data and operations are preserved.')).length,before);assert.equal(ui.commands.length,0);
});
test('read-only profile edit entry stays unavailable and sends no profile command',async()=>{
 const ui=screen(390);await ui.open('Profile');await ui.open('Your profile');await ui.open('Edit profile');assert.ok(ui.all(n=>n.type==='Text'&&n.props?.children?.includes('This version cannot safely perform this action yet. Existing account data and operations are preserved.')).length);assert.equal(ui.commands.length,0);
});
test('old profile edit callback cannot navigate after switching accounts',async()=>{
 const ui=screen(390);await ui.open('Profile');await ui.open('Your profile');const old=ui.control('Edit profile').props.onPress;ui.publish('other-public-account');await ui.tick();old();await ui.tick();assert.equal(ui.all(n=>n.type==='Text'&&n.props?.children?.includes('This version cannot safely perform this action yet. Existing account data and operations are preserved.')).length,0);assert.equal(ui.commands.length,0);
});
test('old profile edit callback cannot navigate after backgrounding or leaving settings',async()=>{
 for(const boundary of ['background','section'] as const){const ui=screen(1000);await ui.open('Profile');await ui.open('Your profile');const old=ui.control('Edit profile').props.onPress;if(boundary==='background')ui.background();else await ui.open('Friends');old();await ui.tick();assert.equal(ui.all(n=>n.type==='Text'&&n.props?.children?.includes('This version cannot safely perform this action yet. Existing account data and operations are preserved.')).length,0,boundary);assert.equal(ui.commands.length,0);}
});
test('observed original event stays unconfirmed and preserves draft without resending',async()=>{
 const ui=screen(390,v=>({...v,actions:['openConversation','sendMessage']}));await ui.open('Room A');ui.commands.length=0;ui.type('Original uncertain text');await ui.open('Send');ui.finish({kind:'pending',disposition:'unknown',originalOperationRef:'PUBLIC-original-event'});await ui.tick();ui.nextSnapshot({...ui.snapshot(),actions:['openConversation','reviewRecovery'],recoveries:[{originalOperationRef:'PUBLIC-original-event',label:'Original',state:'unknown'}]});await ui.open('Check send status');assert.equal(ui.commands.at(-1)?.type,'reviewRecovery');assert.equal(ui.commands.at(-1)?.originalOperationRef,'PUBLIC-original-event');ui.finish({kind:'originalReview',originalOperationRef:'PUBLIC-original-event',resolution:'unresolved',nextStep:'review-only',eventObservation:'present'});await ui.tick();assert.equal(ui.input().props.value,'Original uncertain text');assert.equal(ui.controller.getSnapshot().pending[0]?.originalOperationRef,'PUBLIC-original-event');assert.equal(ui.controller.getSnapshot().pending[0]?.resolution,'unresolved');assert.equal(ui.commands.filter(x=>x.type==='sendMessage').length,1);assert.ok(ui.all(n=>n.type==='Text'&&n.props?.children?.includes('The original message exists on the chat service. Its local status still needs confirmation; do not send it again.')).length);
});
test('background scroll callback cannot replace the saved search position',async()=>{
 const ui=readPathsScreen();await panelQuery(ui);ui.finish(localSearchReply());await ui.tick();
 const panel=ui.control('Local search results');panel.props.onScroll({nativeEvent:{contentOffset:{y:248}}});
 ui.background();panel.props.onScroll({nativeEvent:{contentOffset:{y:900}}});ui.foreground();
 await ui.open('Open exact saved message: Saved B needle');ui.finish(readPathAnchor(ui,'message-b','room-b'));await ui.tick();
 assert.equal(ui.back(),true);const restored:any[]=[];ui.control('Local search results').props.ref.current={scrollTo:(v:any)=>restored.push(v)};
 ui.control('Local search results').props.onContentSizeChange();assert.equal(restored.at(-1)?.y,248);assert.equal(ui.commands.filter(c=>c.type==='sendMessage'||c.type==='markConversationRead').length,0);
});
test('old search scroll callback cannot change the reopened results position',async()=>{
 const ui=readPathsScreen(1000);await panelQuery(ui);ui.finish(localSearchReply());await ui.tick();
 const old=ui.control('Local search results');old.props.onScroll({nativeEvent:{contentOffset:{y:248}}});
 await ui.open('Close search view');await ui.open('Open local search');
 old.props.onScroll({nativeEvent:{contentOffset:{y:900}}});
 await ui.open('Open exact saved message: Saved B needle');ui.finish(readPathAnchor(ui,'message-b','room-b'));await ui.tick();
 await ui.open('Back to search or history');const restored:any[]=[];ui.control('Local search results').props.ref.current={scrollTo:(v:any)=>restored.push(v)};
 ui.control('Local search results').props.onContentSizeChange();assert.equal(restored.at(-1)?.y,248);assert.equal(ui.commands.filter(c=>c.type==='sendMessage'||c.type==='markConversationRead').length,0);
});
test('closing search does not invent an unobserved conversation offset',async()=>{
 const ui=readPathsScreen(1000);const scroll=ui.control('Conversation messages');const calls:any[]=[];
 scroll.props.ref.current={scrollTo:(v:any)=>calls.push(v)};
 await ui.open('Search this conversation');await ui.open('Close search view');
 assert.equal(calls.length,0,'an unmeasured position must not be restored as zero');
 assert.equal(ui.commands.filter(c=>c.type==='sendMessage'||c.type==='markConversationRead').length,0);
});
test('closing search restores only the measured same-conversation offset',async()=>{
 const ui=readPathsScreen(1000);const scroll=ui.control('Conversation messages');const calls:any[]=[];
 scroll.props.ref.current={scrollTo:(v:any)=>calls.push(v)};
 scroll.props.onScroll({nativeEvent:{contentOffset:{y:173},contentSize:{height:2000},layoutMeasurement:{height:500}}});
 await ui.open('Search this conversation');await ui.open('Close search view');
 assert.equal(calls.length,1);assert.equal(calls[0]?.y,173);assert.equal(ui.commands.filter(c=>c.type==='sendMessage'||c.type==='markConversationRead').length,0);
});
