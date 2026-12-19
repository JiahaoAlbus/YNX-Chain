import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import {AccountLoginGate, signInCheckPending} from './accountLogin';
import type {AccountEntryCase} from './accountEntry';

// Real panel handlers and real retained-attempt gate. Only rendering and native
// public results are controlled here; this does not supply runtime authority.
function panel(options: {original?: unknown; holdRead?: boolean; initialStatus?: string; holdProgress?: boolean; diagnostic?: () => Promise<unknown>} = {}) {
  const calls: string[] = [];
  let reads = 0, finishRead: ((value: unknown) => void) | null = null;
  const absent = {version: 1, scope: 'PROCESS', originalState: 'ABSENT', originalCase: null, status: 'UNAVAILABLE', deviceAuthorization: 'REQUIRED'};
  let original: unknown = options.original ?? absent;
  const gate = new AccountLoginGate(async () => ({
    beginAccountLogin: async intent => {calls.push(`begin:${intent}`); return {status: options.initialStatus ?? 'AWAIT_CALLBACK', deviceAuthorization: 'REQUIRED'};},
    observeAccountLogin: async () => {calls.push('observe'); return {status: 'AWAIT_CALLBACK', deviceAuthorization: 'REQUIRED'};},
    cancelAccountLogin: async () => {calls.push('cancel'); return {status: 'CANCELLED', deviceAuthorization: 'REQUIRED'};},
    readAccountLoginFailureDiagnostic: options.diagnostic,
    readAccountLoginOriginal: async () => {reads++; return options.holdRead || (options.holdProgress && reads > 1) ? new Promise(resolve => {finishRead = resolve;}) : original;},
  }));
  const slots: any[] = [], effects: Array<() => void> = [];
  const listeners = new Set<(state: string) => void>();
  let cursor = 0, tree: any;
  const react = {
    createElement(type: any, props: any, ...children: any[]) {return {type, props: {...props, children}};},
    useState(initial: any) {const index = cursor++; if (!(index in slots)) slots[index] = initial; return [slots[index], (value: any) => {slots[index] = typeof value === 'function' ? value(slots[index]) : value;}];},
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
  const appState = {currentState: 'active', addEventListener: (_event: string, callback: (state: string) => void) => {listeners.add(callback); return {remove() {listeners.delete(callback);}};}};
  const require = createRequire(import.meta.url);
  const imports = (id: string): any => {
    if (id === 'react') return react;
    if (id === 'react-native') return {AppState: appState, Pressable: 'Pressable', Text: 'Text', View: 'View'};
    if (id === './accountLogin') return {accountLoginGate: gate, signInCheckPending};
    if (id === './useProductTheme') return {useProductTheme: () => ({styles: {}, colors: {}})};
    return require(id);
  };
  const compiled = ts.transpileModule(readFileSync(new URL('./AccountLoginPanel.tsx', import.meta.url), 'utf8'),
    {compilerOptions: {module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true, target: ts.ScriptTarget.ES2022}}).outputText;
  const module = {exports: {} as any};
  const timers = new Set<() => void>();
  const schedule = (fn: () => void) => {timers.add(fn); return fn;};
  new Function('require', 'module', 'exports', 'setTimeout', 'clearTimeout', compiled)(
    imports, module, module.exports, schedule, (fn: () => void) => timers.delete(fn));
  let props = {intent: 'newIdentityFirstDevice' as AccountEntryCase, locale: 'en', disabled: false, controlsVisible: true};
  const render = (next: Partial<typeof props> = {}) => {props = {...props, ...next}; cursor = 0; tree = module.exports.AccountLoginPanel(props); for (const effect of effects.splice(0)) effect();};
  const all = (root = tree): any[] => Array.isArray(root) ? root.flatMap(child => all(child ?? null)) : !root || typeof root !== 'object' ? [] : [root, ...all(root.props?.children ?? [])];
  const control = (label: string) => {const found = all().find(node => node.props?.accessibilityLabel === label); assert.ok(found, label); return found;};
  const tick = async () => {for (let i = 0; i < 16; i++) await Promise.resolve(); render();};
  render();
  return {calls, gate, render, control, tick,
    all,
    reads: () => reads,
    timerCount: () => timers.size,
    advance: async () => {
      const current = [...timers]; timers.clear();
      for (const fire of current) fire();
      await tick();
    },
    original: (value: unknown) => {original = value;},
    finishRead: (value: unknown) => {assert.ok(finishRead); finishRead(value);},
    background: () => {appState.currentState = 'background';},
    unmount: () => {for (const slot of slots) if (typeof slot?.cleanup === 'function') slot.cleanup();},
    foregroundCallback: () => [...listeners][0]!,
  };
}

test('stale login begin cannot dispatch after disable, background or unmount', async () => {
  for (const boundary of ['disabled', 'background', 'unmount'] as const) {
    const ui = panel(); await ui.tick(); const oldBegin = ui.control('Create account');
    if (boundary === 'disabled') ui.render({disabled: true});
    else if (boundary === 'background') ui.background();
    else ui.unmount();
    oldBegin.props.onPress(); await ui.tick();
    assert.deepEqual(ui.calls, [], boundary);
    assert.equal(ui.gate.getSnapshot().intent, null, boundary);
    assert.equal(ui.gate.isPending(), false, boundary);
  }
});

test('disabled or unmounted login controls retain the original instead of cancelling it', async () => {
  for (const boundary of ['disabled', 'unmount'] as const) {
    const ui = panel(); await ui.tick(); ui.control('Create account').props.onPress(); await ui.tick();
    const oldCancel = ui.control('Cancel sign-in');
    if (boundary === 'disabled') ui.render({disabled: true}); else ui.unmount();
    oldCancel.props.onPress(); await ui.tick();
    assert.deepEqual(ui.calls, ['begin:A']);
    assert.equal(ui.gate.getSnapshot().status, 'AWAIT_CALLBACK');
    assert.equal(ui.gate.getSnapshot().intent, 'newIdentityFirstDevice');
  }
});

test('current foreground controls observe and cancel only their retained login', async () => {
  const ui = panel(); await ui.tick(); ui.control('Create account').props.onPress(); await ui.tick();
  ui.control('Check sign-in').props.onPress(); await ui.tick();
  assert.deepEqual(ui.calls, ['begin:A', 'observe']);
  ui.control('Cancel sign-in').props.onPress(); await ui.tick();
  assert.deepEqual(ui.calls, ['begin:A', 'observe', 'cancel']);
  assert.equal(ui.gate.getSnapshot().status, 'CANCELLED');
  assert.equal(ui.gate.getSnapshot().intent, 'newIdentityFirstDevice');
});

test('a begin from a previously selected case cannot start that case after the selection changes', async () => {
  const ui = panel(); await ui.tick(); const oldBegin = ui.control('Create account');
  ui.render({intent: 'existingIdentityAddDevice'}); oldBegin.props.onPress(); await ui.tick();
  assert.deepEqual(ui.calls, []);
  assert.equal(ui.gate.getSnapshot().intent, null);
  ui.control('Sign in').props.onPress(); await ui.tick();
  assert.deepEqual(ui.calls, ['begin:B']);
  assert.equal(ui.gate.getSnapshot().intent, 'existingIdentityAddDevice');
});

test('an old foreground notification cannot observe after the panel unmounts', async () => {
  const ui = panel(); await ui.tick(); ui.control('Create account').props.onPress(); await ui.tick();
  const oldForeground = ui.foregroundCallback(); ui.unmount(); oldForeground('active'); await ui.tick();
  assert.deepEqual(ui.calls, ['begin:A']);
});

const retained = (originalCase = 'B', status = 'AWAIT_CALLBACK') => ({version: 1, scope: 'PROCESS', originalState: 'RETAINED', originalCase, status, deviceAuthorization: 'REQUIRED'});

test('a fresh panel recovers the actual retained case on mount without beginning or cancelling', async () => {
  const ui = panel({original: retained()}); await ui.tick();
  assert.equal(ui.reads(), 1);
  assert.equal(ui.gate.getSnapshot().intent, 'existingIdentityAddDevice');
  assert.equal(ui.gate.getSnapshot().originalState, 'RETAINED');
  assert.deepEqual(ui.calls, []);
  assert.equal(ui.all().some(node => node.props?.accessibilityLabel === 'Create account'), false);
  assert.equal(ui.control('Continue sign-in').props.disabled, true);
  ui.foregroundCallback()('active'); await ui.tick();
  assert.deepEqual(ui.calls, ['observe']);
  assert.equal(ui.reads(), 1, 'Foreground observes the same retained attempt');
});

test('a pending readonly login query disables begin and retains the same native query', async () => {
  const ui = panel({holdRead: true}); await ui.tick();
  assert.equal(ui.reads(), 1);
  assert.equal(ui.control('Create account').props.disabled, true);
  ui.control('Create account').props.onPress(); await ui.tick();
  assert.deepEqual(ui.calls, []);
  ui.finishRead(retained('C', 'CLOSED')); await ui.tick();
  assert.equal(ui.gate.getSnapshot().intent, 'restoreIdentity');
  assert.equal(ui.gate.getSnapshot().status, 'CLOSED');
  assert.equal(ui.reads(), 1);
  assert.deepEqual(ui.calls, []);
});

test('an unavailable readonly login query offers recheck and never claims absence or starts login', async () => {
  const ui = panel({original: {version: 1, scope: 'PROCESS', originalState: 'UNAVAILABLE', originalCase: null, status: 'CLOSED', deviceAuthorization: 'REQUIRED'}}); await ui.tick();
  assert.equal(ui.gate.getSnapshot().originalState, 'UNAVAILABLE');
  assert.equal(ui.control('Create account').props.disabled, true);
  ui.original(retained('D', 'CANCELLED')); await ui.tick();
  await (async () => {ui.control('Check saved sign-in').props.onPress(); await ui.tick();})();
  assert.equal(ui.reads(), 2);
  assert.equal(ui.gate.getSnapshot().intent, 'revokedDeviceAttempt');
  assert.equal(ui.gate.getSnapshot().status, 'CANCELLED');
  assert.deepEqual(ui.calls, []);
});

test('actual process-local absence enables one explicit begin without a false unavailable-build message', async () => {
  const ui = panel(); await ui.tick();
  assert.equal(ui.reads(), 1);
  assert.equal(ui.gate.getSnapshot().originalState, 'ABSENT');
  assert.equal(ui.control('Create account').props.disabled, false);
  assert.equal(ui.all().some(node => node.type === 'Text' && node.props.children.includes('Secure sign-in is not available in this build.')), false);
  ui.control('Create account').props.onPress(); await ui.tick();
  assert.deepEqual(ui.calls, ['begin:A']);
});


const retainedProgress = (status: string, originalCase = 'A') => ({
  version: 1, scope: 'NATIVE_STORAGE', originalState: 'RETAINED', originalCase,
  status, deviceAuthorization: 'REQUIRED',
});
async function startPending(holdProgress = false) {
  const ui = panel({initialStatus: 'OBSERVATION_PENDING', holdProgress});
  await ui.tick();
  ui.control('Create account').props.onPress(); await ui.tick();
  assert.equal(ui.gate.getSnapshot().status, 'OBSERVATION_PENDING');
  assert.deepEqual(ui.calls, ['begin:A']);
  return ui;
}

test('foreground login presents the completed local result without another sign-in or HTTP observation', async () => {
  for (const terminal of ['REVIEW_REQUIRED', 'ACCOUNT_OBSERVED', 'AWAIT_CALLBACK', 'VERIFIED_CALLBACK_REQUIRED']) {
    const ui = await startPending();
    ui.original(retainedProgress('OBSERVATION_PENDING')); await ui.advance();
    ui.original(retainedProgress(terminal)); await ui.advance();
    assert.equal(ui.gate.getSnapshot().status, terminal);
    assert.equal(ui.gate.getSnapshot().intent, 'newIdentityFirstDevice');
    assert.equal(ui.reads(), 3);
    assert.equal(ui.timerCount(), 0);
    assert.deepEqual(ui.calls, ['begin:A']);
  }
});

test('a hidden, disabled, background, changed or unmounted panel cannot accept a late local result', async () => {
  for (const boundary of ['hidden', 'disabled', 'background', 'changed', 'unmounted']) {
    const ui = await startPending(true);
    await ui.advance();
    assert.equal(ui.reads(), 2);
    if (boundary === 'hidden') ui.render({controlsVisible: false});
    if (boundary === 'disabled') ui.render({disabled: true});
    if (boundary === 'background') ui.background();
    if (boundary === 'changed') ui.render({intent: 'existingIdentityAddDevice'});
    if (boundary === 'unmounted') ui.unmount();
    ui.finishRead(retainedProgress('ACCOUNT_OBSERVED')); await ui.advance();
    assert.equal(ui.gate.getSnapshot().status, 'OBSERVATION_PENDING');
    assert.equal(ui.timerCount(), 0);
    assert.deepEqual(ui.calls, ['begin:A']);
  }
});

test('a local read cannot replace a cancellation or a different original', async () => {
  const ui = await startPending(true);
  await ui.advance();
  ui.control('Cancel sign-in').props.onPress(); await ui.tick();
  ui.finishRead(retainedProgress('ACCOUNT_OBSERVED')); await ui.tick();
  assert.equal(ui.gate.getSnapshot().status, 'CANCELLED');
  assert.deepEqual(ui.calls, ['begin:A', 'cancel']);
  for (const other of [retainedProgress('ACCOUNT_OBSERVED', 'B'), {...retainedProgress('ACCOUNT_OBSERVED'), deviceAuthorization: 'GRANTED'}, null]) {
    const another = await startPending();
    another.original(other); await another.advance();
    assert.equal(another.gate.getSnapshot().status, 'OBSERVATION_PENDING');
    assert.equal(another.timerCount(), 0);
    assert.equal(another.reads(), 2);
    assert.deepEqual(another.calls, ['begin:A']);
  }
});

test('slow local progress reads do not overlap or keep polling indefinitely', async () => {
  const ui = await startPending();
  ui.original(retainedProgress('OBSERVATION_PENDING'));
  for (let i = 0; i < 50; i++) await ui.advance();
  assert.ok(ui.reads() > 1 && ui.reads() <= 31);
  assert.equal(ui.timerCount(), 0);
  assert.deepEqual(ui.calls, ['begin:A']);
  const slow = await startPending(true);
  for (let i = 0; i < 4; i++) await slow.advance();
  assert.equal(slow.reads(), 2);
  assert.equal(slow.timerCount(), 0);
  slow.finishRead(retainedProgress('REVIEW_REQUIRED')); await slow.tick();
  assert.equal(slow.gate.getSnapshot().status, 'REVIEW_REQUIRED');
});


test('startup TLS refusal is shown only for known pre-submission failure and a late diagnostic cannot lose progress', async () => {
  for (const remoteOutcomeUnknown of [false, true]) {
    let resolve!: (value: unknown) => void;
    const first = new Promise<unknown>(done => { resolve = done; });
    const ui = panel({initialStatus: 'OBSERVATION_PENDING', holdProgress: true, diagnostic: () => first});
    await ui.tick();
    ui.control('Create account').props.onPress(); await ui.tick();
    await ui.advance();
    resolve({state: 'CLIENT_REFUSED', operation: 'START', reason: 'TLS_FAILED', httpStatus: 0,
      remoteOutcomeUnknown, exception: 'NONE'});
    await ui.tick();
    ui.finishRead(retainedProgress('REVIEW_REQUIRED')); await ui.tick();
    assert.equal(ui.gate.getSnapshot().status, 'REVIEW_REQUIRED');
    const visible = ui.all().filter(item => item.type === 'Text').flatMap(item => item.props.children);
    assert.equal(visible.some(text => String(text).includes('secure connection')), !remoteOutcomeUnknown);
    assert.equal(visible.some(text => String(text).includes('needs review')), remoteOutcomeUnknown);
    assert.deepEqual(ui.calls, ['begin:A']);
  }
});

test('only expanded technical details reveal the public login code without another operation', async () => {
  const first = {state: 'CLIENT_REFUSED', operation: 'START', reason: 'HTTP_REFUSED', httpStatus: 400,
    remoteOutcomeUnknown: true, exception: 'NONE', businessError: 'INVALID_LOGIN_INTENT'};
  let diagnostic: unknown = {state: 'NOT_RECORDED', operation: 'NONE', reason: 'NONE', httpStatus: 0,
    remoteOutcomeUnknown: false, exception: 'NONE'};
  const ui = panel({initialStatus: 'OBSERVATION_PENDING', diagnostic: async () => diagnostic});
  await ui.tick();
  ui.control('Create account').props.onPress(); await ui.tick();
  diagnostic = first;
  ui.original(retainedProgress('REVIEW_REQUIRED')); await ui.advance();
  const text = () => ui.all().filter(n => n.type === 'Text').flatMap(n => n.props.children).join(' ');
  const details = () => ui.all().find(n => n.type === 'Pressable' &&
    n.props.children.some((c: any) => c?.props?.children.includes('Technical details')));
  assert.ok(!text().includes(first.businessError));
  const reads = ui.reads();
  details().props.onPress(); await ui.tick();
  assert.ok(text().includes(first.businessError));
  assert.ok(text().includes('HTTP_REFUSED'));
  assert.ok(text().includes('Remote outcome unknown'));
  assert.equal(ui.gate.getSnapshot().status, 'REVIEW_REQUIRED');
  assert.equal(ui.gate.getSnapshot().failureDiagnostic?.remoteOutcomeUnknown, true);
  details().props.onPress(); await ui.tick();
  assert.ok(!text().includes(first.businessError));
  assert.equal(ui.reads(), reads);
  assert.deepEqual(ui.calls, ['begin:A']);
});

test('restoring a retained case reads only its in-process failure and keeps the original intent', async () => {
  const ui = panel({original: retainedProgress('REVIEW_REQUIRED', 'B'), diagnostic: async () => ({
    state: 'CLIENT_REFUSED', operation: 'ORIGINAL', reason: 'HTTP_REFUSED', httpStatus: 409,
    remoteOutcomeUnknown: true, exception: 'NONE', businessError: 'LOGIN_ATTEMPT_REQUIRES_RESOLUTION',
  })});
  await ui.tick();
  assert.equal(ui.gate.getSnapshot().intent, 'existingIdentityAddDevice');
  assert.equal(ui.gate.getSnapshot().failureDiagnostic?.operation, 'ORIGINAL');
  assert.equal(ui.gate.getSnapshot().failureDiagnostic?.businessError, 'LOGIN_ATTEMPT_REQUIRES_RESOLUTION');
  assert.equal(ui.reads(), 1);
  assert.deepEqual(ui.calls, []);
});

test('check installation and continue stays explicit, localized and distinct from a submitted sign-in', async () => {
  for (const status of ['INSTALLATION_NOT_REGISTERED','SIGN_IN_SERVICE_EXPIRED','SIGN_IN_CHECK_UNAVAILABLE','SIGN_IN_SERVICE_PENDING']) {
    const ui = panel({original: retainedProgress(status), initialStatus: 'OBSERVATION_PENDING'});
    await ui.tick();
    assert.deepEqual(ui.calls, []);
    const labels = () => ui.all().map(n => n.props.accessibilityLabel);
    assert(!labels().includes('Check sign-in') && !labels().includes('Cancel sign-in') && !labels().includes('Continue sign-in'));
    assert.equal(ui.control('Check again and continue').props.disabled,false);
    ui.render({locale: 'zh-Hant'});
    assert.ok(ui.control('再次檢查並繼續'));
    ui.render({locale: 'zh'});
    const check = ui.control('再次检查并继续');
    assert.ok(ui.all().some(n => n.type === 'Text' && n.props.children.join('').includes('尚未提交登录请求')));
    if (status === 'SIGN_IN_SERVICE_PENDING') {
      const text = ui.all().filter(n => n.type === 'Text').map(n => n.props.children.join('')).join(' ');
      assert.ok(text.includes('登录服务还没有启用') && !text.includes('检查网络') && !text.includes('NEW_CORE'));
    }
    check.props.onPress(); check.props.onPress(); await ui.tick();
    assert.deepEqual(ui.calls,['begin:A']);
    check.props.onPress(); await ui.tick();
    assert.deepEqual(ui.calls,['begin:A']);
    ui.unmount();
  }
});

test('a held installation check cannot begin after leaving or continue an intervening operation', async () => {
  for (const action of ['leave','change','unmount','hide']) {
    const ui = panel({holdProgress:true, original:retainedProgress('INSTALLATION_NOT_REGISTERED')});
    await ui.tick();
    ui.control('Check again and continue').props.onPress();
    await ui.tick();
    if (action === 'leave') ui.background();
    if (action === 'unmount') ui.unmount();
    if (action === 'hide') ui.render({controlsVisible:false});
    ui.finishRead(retainedProgress(action === 'change' ? 'REVIEW_REQUIRED' : 'INSTALLATION_NOT_REGISTERED'));
    await ui.tick();
    assert.deepEqual(ui.calls,[]);
    ui.unmount();
  }
});
