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
  const timeouts = new Map<number, () => void>();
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

async function initProtected(ui: ReturnType<typeof screen>) {
  assert.equal(ui.commands.at(-1)?.type,'loadDraft');
  ui.finish({kind:'draft',conversationId:'room-a',draftRevision:'0',body:'',replyToMessageId:null,completion:'read',originalOperationRef:null}); await ui.tick();
}
async function saveSelected(ui: ReturnType<typeof screen>) {
  await ui.flushAutosave();const cmd=ui.commands.at(-1);assert.equal(cmd?.type,'saveDraft');assert.ok(cmd.attachmentSelectionReference);
  ui.finish({kind:'draft',conversationId:cmd.conversationId,draftRevision:String(Number(cmd.draftRevision)+1),body:cmd.body,replyToMessageId:cmd.replyToMessageId,completion:'stored',originalOperationRef:null});await ui.tick();
}



const protectedAttachmentScreen=()=>screen(1000,view=>({...view,actions:[...view.actions,'selectAttachment','sendAttachment','openAttachment','loadDraft','saveDraft']}));
const attachmentScreen=()=>screen(1000,view=>({...view,actions:[...view.actions,'selectAttachment','sendAttachment','openAttachment']}));
async function chooseAttachment(ui:ReturnType<typeof screen>,reference='PUBLIC-selection-a',name='PUBLIC-photo.png'){await ui.open('Attach a file');ui.finish({kind:'attachmentSelection',selectionReference:reference,displayName:name});await ui.tick();}
test('attachment preview can remove an unsubmitted choice without clearing the caption or dispatching a send',async()=>{const ui=protectedAttachmentScreen();await initProtected(ui);ui.type('Keep caption');await chooseAttachment(ui);await ui.open('Remove selected attachment');assert.equal(ui.commands.at(-1)?.cancelAttachmentReference,'PUBLIC-selection-a');ui.finish({kind:'draft',conversationId:'room-a',draftRevision:'1',body:'Keep caption',replyToMessageId:null,completion:'stored',originalOperationRef:null});await ui.tick();assert.equal(ui.input().props.value,'Keep caption');assert.equal(ui.all(x=>x.props?.accessibilityLabel==='Send attachment').length,0);assert.equal(ui.commands.filter(x=>x.type==='sendMessage'||x.type==='sendAttachment').length,0);assert.equal(ui.controller.getSnapshot().pending.length,0);});
test('attachment preview cancelled old send callback cannot send the removed selection',async()=>{const ui=protectedAttachmentScreen();await initProtected(ui);await chooseAttachment(ui);const old=ui.control('Send attachment');await ui.open('Remove selected attachment');assert.equal(ui.commands.at(-1)?.cancelAttachmentReference,'PUBLIC-selection-a');ui.finish({kind:'draft',conversationId:'room-a',draftRevision:'1',body:'',replyToMessageId:null,completion:'stored',originalOperationRef:null});await ui.tick();assert.equal(ui.all(n=>n.props?.accessibilityLabel==='Send attachment').length,0);old.props.onPress();await ui.tick();assert.equal(ui.commands.filter(x=>x.type==='sendAttachment'||x.type==='sendMessage').length,0);});
test('attachment preview stale remove callback cannot clear a newly selected file',async()=>{const ui=protectedAttachmentScreen();await initProtected(ui);await chooseAttachment(ui);await saveSelected(ui);const old=ui.control('Remove selected attachment');await chooseAttachment(ui,'PUBLIC-selection-b','PUBLIC-second.pdf');old.props.onPress();await ui.tick();assert.ok(ui.control('Send attachment'));assert.ok(ui.all(x=>x.type==='Text'&&x.props.children.includes('PUBLIC-second.pdf')).length);});
test('attachment preview cancelled then reselected identical reference still rejects its old send callback',async()=>{const ui=protectedAttachmentScreen();await initProtected(ui);await chooseAttachment(ui);const old=ui.control('Send attachment');await ui.open('Remove selected attachment');ui.finish({kind:'draft',conversationId:'room-a',draftRevision:'1',body:'',replyToMessageId:null,completion:'stored',originalOperationRef:null});await ui.tick();assert.equal(ui.all(n=>n.props?.accessibilityLabel==='Send attachment').length,0);await chooseAttachment(ui);old.props.onPress();await ui.tick();assert.equal(ui.commands.filter(x=>x.type==='selectAttachment').length,2);assert.equal(ui.commands.filter(x=>x.type==='sendAttachment'||x.type==='sendMessage').length,0);});
test('attachment preview cannot remove an active or retained unknown send original',async()=>{const ui=protectedAttachmentScreen();await initProtected(ui);await chooseAttachment(ui);await saveSelected(ui);const remove=ui.control('Remove selected attachment');await ui.open('Send attachment');remove.props.onPress();await ui.tick();assert.ok(ui.control('Send attachment'));assert.equal(ui.control('Remove selected attachment').props.disabled,true);ui.finish({kind:'pending',disposition:'unknown',originalOperationRef:'PUBLIC-original-attachment'});await ui.tick();const retained=ui.controller.getSnapshot().pending;assert.equal(retained.length,1);ui.control('Remove selected attachment').props.onPress();await ui.tick();assert.equal(ui.control('Remove selected attachment').props.disabled,true);assert.ok(ui.control('Send attachment'));assert.equal(ui.controller.getSnapshot().pending.length,1);assert.equal(ui.commands.filter(x=>x.type==='sendAttachment').length,1);});
test('attachment preview old remove callback cannot change another section',async()=>{const ui=attachmentScreen();await chooseAttachment(ui);const old=ui.control('Remove selected attachment');await ui.open('Friends');old.props.onPress();await ui.tick();assert.equal(ui.commands.length,1);});
test('attachment preview ordinary current choice still sends its exact selected original',async()=>{const ui=protectedAttachmentScreen();await initProtected(ui);ui.type('PUBLIC caption');await chooseAttachment(ui);await saveSelected(ui);await ui.open('Send attachment');assert.deepEqual(ui.commands.at(-1),{type:'sendAttachment',viewRevision:'public-view',conversationId:'room-a',selectionReference:'PUBLIC-selection-a',caption:'PUBLIC caption'});});
test('attachment names identify each received attachment and preserve its exact read command',async()=>{const ui=screen(1000,view=>({...view,actions:[...view.actions,'openAttachment'],messages:view.messages.map((m:any)=>m.id==='message-a'?{...m,attachments:[{reference:'PUBLIC-file-a',name:'PUBLIC-first.pdf'},{reference:'PUBLIC-file-b',name:'PUBLIC-second.png'}]}:m)}));assert.ok(ui.control('Open attachment: PUBLIC-first.pdf'));assert.ok(ui.control('Open attachment: PUBLIC-second.png'));await ui.open('Open attachment: PUBLIC-second.png');assert.deepEqual(ui.commands.at(-1),{type:'openAttachment',viewRevision:'public-view',conversationId:'room-a',messageId:'message-a',attachmentReference:'PUBLIC-file-b'});});

test('selected attachment uses the one primary send action rather than parallel text and file sends', async () => {
 const ui=protectedAttachmentScreen();await initProtected(ui);ui.type('Caption for selected file');await chooseAttachment(ui);await saveSelected(ui);
 assert.equal(ui.all(x=>x.props?.accessibilityLabel==='Send').length,0);assert.equal(ui.all(x=>x.props?.accessibilityLabel==='Send attachment').length,1);
 await ui.open('Send attachment');assert.equal(ui.commands.at(-1)?.type,'sendAttachment');assert.equal(ui.commands.at(-1)?.caption,'Caption for selected file');
});
test('a text-send callback retained before file selection cannot send text around the selected file',async()=>{
 const ui=attachmentScreen();ui.type('Caption kept with file');const old=ui.control('Send').props.onPress;await chooseAttachment(ui);old();await ui.tick();
 assert.deepEqual(ui.commands.map(x=>x.type),['selectAttachment']);assert.equal(ui.input().props.value,'Caption kept with file');
});

test('attachment capability absence disables the primary action without falling back to a text send', async()=>{
 const ui=screen(1000,v=>({...v,actions:[...v.actions,'selectAttachment','loadDraft','saveDraft']}));await initProtected(ui);ui.type('Caption without file capability');await chooseAttachment(ui);
 assert.equal(ui.control('Send attachment').props.disabled,true);ui.control('Send attachment').props.onPress();await ui.tick();assert.equal(ui.commands.filter(x=>x.type==='sendAttachment'||x.type==='sendMessage').length,0);
 await ui.open('Remove selected attachment');assert.equal(ui.commands.at(-1)?.cancelAttachmentReference,'PUBLIC-selection-a');ui.finish({kind:'draft',conversationId:'room-a',draftRevision:'1',body:'Caption without file capability',replyToMessageId:null,completion:'stored',originalOperationRef:null});await ui.tick();assert.equal(ui.control('Send').props.disabled,false);await ui.open('Send');assert.equal(ui.commands.at(-1)?.type,'sendMessage');
});
test('reply plus attachment keeps both choices and requires an explicit resolution before sending',async()=>{
 const ui=protectedAttachmentScreen();await initProtected(ui);ui.type('Reply caption');await ui.open('Reply');await chooseAttachment(ui);
 const button=ui.control('Send attachment');assert.equal(button.props.disabled,true);button.props.onPress();await ui.tick();assert.equal(ui.commands.filter(x=>x.type==='sendAttachment').length,0);assert.ok(ui.control('Cancel reply'));assert.ok(ui.control('Remove selected attachment'));
 await ui.open('Cancel reply');await saveSelected(ui);assert.equal(ui.control('Send attachment').props.disabled,false);await ui.open('Send attachment');assert.equal(ui.commands.at(-1)?.type,'sendAttachment');assert.equal(ui.commands.at(-1)?.caption,'Reply caption');
});
test('an UNKNOWN attachment original disables the single send action and cannot be submitted again',async()=>{
 const ui=protectedAttachmentScreen();await initProtected(ui);await chooseAttachment(ui);await saveSelected(ui);await ui.open('Send attachment');ui.finish({kind:'pending',disposition:'unknown',originalOperationRef:'PUBLIC-selected-original'});await ui.tick();
 assert.equal(ui.control('Send attachment').props.disabled,true);ui.control('Send attachment').props.onPress();await ui.tick();assert.equal(ui.commands.filter(x=>x.type==='sendAttachment').length,1);assert.equal(ui.controller.getSnapshot().pending.length,1);
});

test('unavailable attachment explains disabled action and stale button cannot dispatch',async()=>{const ui=screen(1000,view=>({...view,actions:[...view.actions,'openAttachment'],messages:view.messages.map((m:any)=>m.id==='message-a'?{...m,attachments:[{reference:'PUBLIC-file',name:'PUBLIC-file.pdf'}]}:m)}));const old=ui.control('Open attachment: PUBLIC-file.pdf');assert.equal(old.props.disabled,false);const next=ui.snapshot();next.actions=next.actions.filter((a:string)=>a!=='openAttachment');ui.publishSnapshot(next);await ui.tick();assert.equal(ui.control('Open attachment: PUBLIC-file.pdf').props.disabled,true);assert.ok(ui.all(n=>n.type==='Text' && n.props.children.includes('Opening attachments is currently unavailable.')).length);old.props.onPress();await ui.tick();assert.equal(ui.commands.filter((c:any)=>c.type==='openAttachment').length,0);});
test('an old picker button cannot replace a later selected attachment, while the current button can',async()=>{
 const ui=protectedAttachmentScreen();await initProtected(ui);ui.type('Caption preserved');const old=ui.control('Attach a file').props.onPress;await chooseAttachment(ui);await saveSelected(ui);old();await ui.tick();
 assert.equal(ui.commands.filter(x=>x.type==='selectAttachment').length,1);assert.equal(ui.input().props.value,'Caption preserved');assert.ok(ui.all(x=>x.type==='Text'&&x.props.children.includes('PUBLIC-photo.png')).length);
 await ui.open('Attach a file');assert.equal(ui.commands.filter(x=>x.type==='selectAttachment').length,2);
});
test('an old picker button stays stale after cancellation and same-reference reselection',async()=>{
 const ui=protectedAttachmentScreen();await initProtected(ui);await chooseAttachment(ui);await saveSelected(ui);const old=ui.control('Attach a file').props.onPress;
 await ui.open('Remove selected attachment');ui.finish({kind:'draft',conversationId:'room-a',draftRevision:'2',body:'',replyToMessageId:null,completion:'stored',originalOperationRef:null});await ui.tick();await chooseAttachment(ui);old();await ui.tick();
 assert.equal(ui.commands.filter(x=>x.type==='selectAttachment').length,2);assert.equal(ui.commands.filter(x=>x.type==='sendAttachment'||x.type==='sendMessage').length,0);
});
test('repeated picker taps while its original selection is pending start only one operation',async()=>{
 const ui=protectedAttachmentScreen();await initProtected(ui);const press=ui.control('Attach a file').props.onPress;press();press();await ui.tick();assert.equal(ui.commands.filter(x=>x.type==='selectAttachment').length,1);
 ui.finish({kind:'error',code:'INPUT_INVALID'});await ui.tick();assert.equal(ui.commands.filter(x=>x.type==='selectAttachment').length,1);await ui.open('Attach a file');assert.equal(ui.commands.filter(x=>x.type==='selectAttachment').length,2);
});
test('unknown picker outcome fences repeated old and current picker callbacks',async()=>{
 const ui=protectedAttachmentScreen();await initProtected(ui);const old=ui.control('Attach a file').props.onPress;old();await ui.tick();ui.finish({kind:'error',code:'OUTCOME_UNKNOWN'});await ui.tick();old();ui.control('Attach a file').props.onPress();await ui.tick();assert.equal(ui.commands.filter(x=>x.type==='selectAttachment').length,1);assert.equal(ui.controller.getSnapshot().pending.length,0);
});
test('old picker callback cannot act after account or conversation changes',async()=>{
 for(const scope of ['account','conversation']) {const ui=protectedAttachmentScreen();await initProtected(ui);const old=ui.control('Attach a file').props.onPress;ui.publish(scope==='account'?'public-other':'public-account',scope==='conversation'?'room-b':'room-a');await ui.tick();old();await ui.tick();assert.equal(ui.commands.filter(x=>x.type==='selectAttachment').length,0,scope);}
});
test('unpaired text remains in editor and cannot dispatch send or protected autosave',async()=>{
 const ui=protectedAttachmentScreen();await initProtected(ui);ui.type('Keep \ud800 text');const baseline=ui.commands.length;ui.control('Send').props.onPress();await ui.tick();await ui.flushAutosave();assert.equal(ui.input().props.value,'Keep \ud800 text');assert.equal(ui.commands.length,baseline);assert.equal(ui.controller.getSnapshot().pending.length,0);
});
test('unpaired attachment caption preserves original file and does not save or send',async()=>{
 const ui=protectedAttachmentScreen();await initProtected(ui);await chooseAttachment(ui);await saveSelected(ui);ui.type('Keep \udc00 caption');const baseline=ui.commands.length;await ui.flushAutosave();ui.control('Send attachment').props.onPress();await ui.tick();assert.equal(ui.input().props.value,'Keep \udc00 caption');assert.ok(ui.all(x=>x.type==='Text'&&x.props.children.includes('PUBLIC-photo.png')).length);assert.equal(ui.commands.length,baseline);assert.equal(ui.controller.getSnapshot().pending.length,0);
});
test('unpaired message input is visibly explained and valid emoji can then send',async()=>{
 const ui=protectedAttachmentScreen();await initProtected(ui);ui.type('Keep \ud800 text');ui.control('Send').props.onPress();await ui.tick();assert.ok(ui.all(n=>n.type==='Text'&&n.props.children.includes('Please check your input.')).length);assert.equal(ui.input().props.value,'Keep \ud800 text');assert.equal(ui.commands.filter(x=>x.type==='sendMessage').length,0);ui.type('Hello 😀 e\u0301');await ui.open('Send');assert.equal(ui.commands.at(-1)?.type,'sendMessage');assert.equal(ui.commands.at(-1)?.body,'Hello 😀 e\u0301');
});
test('unpaired attachment caption is visibly explained while retaining selection and corrected text can save',async()=>{
 const ui=protectedAttachmentScreen();await initProtected(ui);await chooseAttachment(ui);await saveSelected(ui);ui.type('Keep \udc00 caption');await ui.flushAutosave();assert.ok(ui.all(n=>n.type==='Text'&&n.props.children.includes('Please check your input.')).length);assert.equal(ui.input().props.value,'Keep \udc00 caption');assert.ok(ui.all(x=>x.type==='Text'&&x.props.children.includes('PUBLIC-photo.png')).length);assert.equal(ui.commands.filter(x=>x.type==='sendAttachment').length,0);assert.ok(ui.all(n=>n.type==='Text'&&n.props.children.includes('Some characters are incomplete. Remove or retype them before saving or sending.')).length);ui.type('File 😀 e\u0301');assert.equal(ui.all(n=>n.type==='Text'&&n.props.children.includes('Some characters are incomplete. Remove or retype them before saving or sending.')).length,0);await ui.flushAutosave();assert.equal(ui.commands.at(-1)?.type,'saveDraft');assert.equal(ui.commands.at(-1)?.body,'File 😀 e\u0301');
});
test('invalid characters get a specific composer hint that disappears after correction',async()=>{
 const ui=protectedAttachmentScreen();await initProtected(ui);ui.type('File \ud800 caption');assert.ok(ui.all(n=>n.type==='Text'&&n.props.children.includes('Some characters are incomplete. Remove or retype them before saving or sending.')).length);ui.type('File 😀 e\u0301');assert.equal(ui.all(n=>n.type==='Text'&&n.props.children.includes('Some characters are incomplete. Remove or retype them before saving or sending.')).length,0);assert.equal(ui.input().props.value,'File 😀 e\u0301');
});

test('invalid-character hint is localized in simplified and traditional Chinese',async()=>{
 for(const [language,hint] of [['zh-CN','部分字符不完整。请删除或重新输入后再保存或发送。'],['zh-TW','部分字元不完整。請刪除或重新輸入後再儲存或傳送。']] as const){const ui=screen(1000,v=>v,undefined,language);ui.type('无效 \ud800');assert.ok(ui.all(n=>n.type==='Text'&&n.props.children.includes(hint)).length,language);ui.type('你好 😀');assert.equal(ui.all(n=>n.type==='Text'&&n.props.children.includes(hint)).length,0,language);}
});
