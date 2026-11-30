import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import vm from 'node:vm';
const require = createRequire(import.meta.url);
require('reflect-metadata');
const { PreferenceSchemaServiceImpl } = require('@theia/core/lib/common/preferences/preference-schema-service');
const { PreferenceServiceImpl } = require('@theia/core/lib/common/preferences/preference-service');
const { DefaultsPreferenceProvider } = require('@theia/core/lib/common/preferences/defaults-preference-provider');
const { PreferenceProviderImpl } = require('@theia/core/lib/common/preferences/preference-provider-impl');
const { PreferenceLanguageOverrideService } = require('@theia/core/lib/common/preferences/preference-language-override-service');
const { PreferenceScope } = require('@theia/core/lib/common/preferences/preference-scope');
const { LocalTerminalDefaults, SHELL_ARGS_PREFERENCE: key, QUIET_BASH_ARGS } = require('../../ynx-workbench/lib/local-terminal-defaults');
// Only storage is in-memory. All default overrides, scoped lookup, array merge,
// provider events and preference inspection use unchanged retained Theia code.
class MemoryProvider extends PreferenceProviderImpl {
  constructor(scope, values = {}) { super(); this.scope = scope; this.values = values; this._ready.resolve(); }
  getPreferences() { return this.values; }
  canHandleScope(scope) { return this.scope === scope; }
  setPreference() { assert.fail('A default contribution must never write user settings.'); }
  async change(name, value) {
    const oldValue=this.values[name];if(value===undefined)delete this.values[name];else this.values[name]=value;
    await this.emitPreferencesChangedEvent([{preferenceName:name,oldValue,newValue:value,scope:this.scope}]);
  }
}
async function fixture(t, userArgs, userShell) {
  const schema = new PreferenceSchemaServiceImpl(), scopes = [PreferenceScope.Default, PreferenceScope.User, PreferenceScope.Workspace, PreferenceScope.Folder, PreferenceScope.Session];
  schema.validScopes = scopes; schema.logger = { warn: message => assert.fail(message) };
  schema.preferenceContributions = { getContributions: () => [{ schema: { properties: { [key]: { type: 'array', items: { type: 'string' }, default: ['-l'] }, 'terminal.integrated.shell.osx': { type:['string','null'] } } } }] };
  schema.init(); await schema.ready;
  const overrides = new PreferenceLanguageOverrideService(); overrides.preferenceSchemaService = schema;
  const defaults = new DefaultsPreferenceProvider(); defaults.preferenceSchemaService = schema; defaults.preferenceOverrideService = overrides; defaults.init();
  const providers = new Map([[PreferenceScope.Default, defaults]]);
  for (const scope of scopes.slice(1)) providers.set(scope, new MemoryProvider(scope, scope === PreferenceScope.User ? { ...(userArgs !== undefined ? { [key]: userArgs } : {}), ...(userShell !== undefined ? { 'terminal.integrated.shell.osx':userShell } : {}) } : {}));
  const preferences = new PreferenceServiceImpl(); preferences.schemaService = schema; preferences.preferenceOverrideService = overrides;
  preferences.logger = { warn: message => assert.fail(message) }; preferences.providerProvider = scope => providers.get(scope);
  preferences.init(); await preferences.ready;
  t.after(() => { preferences.dispose(); for (const provider of providers.values()) provider.dispose(); schema.dispose(); });
  return { schema, preferences, providers };
}
for(const kind of ['profile','legacy preference','backend default'])test(`a zsh ${kind} without custom arguments starts under local defaults`,{skip:process.platform!=='darwin'},async t=>{
 const f=await fixture(t,undefined,kind==='legacy preference'?'/bin/zsh':undefined);
 const source=readFileSync(require.resolve('@theia/terminal/lib/browser/terminal-widget-impl'),'utf8'),begin=source.indexOf('    async createTerminal() {'),end=source.indexOf('    processMessage(',begin);
 assert.ok(begin>=0 && end>begin);const actualCreate=vm.runInNewContext('({'+source.slice(begin,end)+'})',{
  base_terminal_protocol_1:{IBaseTerminalServer:{validateId:id=>id===17}},core_1:{OS:{backend:{type:()=> 'OSX'}}},shell_type_1:{guessShellTypeFromExecutable:()=>undefined},
 }).createTerminal;
 const prototype={createTerminal:actualCreate},contribution=new LocalTerminalDefaults({getContext:async()=>({mode:'local'})},f.schema,{preferences:f.preferences,terminalPrototype:prototype});t.after(()=>contribution.onStop());await contribution.initialize();
 let result;const widget=Object.assign(Object.create(prototype),{options:kind==='profile'?{shellPath:'/bin/zsh'}:{},workspaceService:{roots:Promise.resolve([])},term:{cols:80,rows:24},preferences:{},
  shellPreferences:{shell:{OSX:kind==='legacy preference'?'/bin/zsh':undefined},shellArgs:{OSX:f.preferences.get(key)}},shellTerminalServer:{async create(options){result=spawnSync(options.shell || '/bin/zsh',[...options.args,'-f','-c','printf zsh-ok'],{encoding:'utf8',timeout:3000});return 17;},async getProcessInfo(){return{executable:'/bin/zsh'};}}});
 await widget.createTerminal();assert.equal(result.status,0,result.stderr);assert.equal(result.stdout,'zsh-ok');
});
test('changing the legacy shell updates only the inherited default arguments',async t=>{
 const f=await fixture(t),prototype={async createTerminal(){}},owner=new LocalTerminalDefaults({getContext:async()=>({mode:'local'})},f.schema,{preferences:f.preferences,terminalPrototype:prototype});t.after(()=>owner.onStop());await owner.initialize();
 const user=f.providers.get(PreferenceScope.User),shell='terminal.integrated.shell.osx';assert.deepEqual(f.preferences.get(key),QUIET_BASH_ARGS);
 await user.change(shell,'/bin/zsh');assert.deepEqual(f.preferences.get(key),['-l']);
 await user.change(shell,'/bin/bash');assert.deepEqual(f.preferences.get(key),QUIET_BASH_ARGS);
 await user.change(key,[]);await user.change(shell,'/bin/zsh');assert.deepEqual(f.preferences.get(key),[]);
 await user.change(shell,undefined);assert.deepEqual(f.preferences.get(key),[]);owner.onStop();assert.deepEqual(f.preferences.get(key),[]);
});
test('the real Theia legacy profile observes the selected shell and restored default arguments',{skip:process.platform!=='darwin'},async t=>{
 const f=await fixture(t),prototype={async createTerminal(){}},owner=new LocalTerminalDefaults({getContext:async()=>({mode:'local'})},f.schema,{preferences:f.preferences,terminalPrototype:prototype});t.after(()=>owner.onStop());await owner.initialize();
 const source=readFileSync(require.resolve('@theia/terminal/lib/browser/terminal-frontend-contribution'),'utf8'),begin=source.indexOf('    async mergePreferences() {'),end=source.indexOf('    async resolveShellPath(',begin);assert.ok(begin>=0&&end>begin);
 class Profile{constructor(_service,options){this.options=options;}}
 const merge=vm.runInNewContext('({'+source.slice(begin,end)+'})',{common_1:{OS:{backend:{type:()=> 'OSX'},Type:{OSX:'OSX',Windows:'Windows',Linux:'Linux'}}},shell_terminal_profile_1:{ShellTerminalProfile:Profile},terminal_profile_service_1:{NULL_PROFILE:null}}).mergePreferences;
 const registered=new Map(),service={terminalPreferences:new Proxy({}, {get:(_target,name)=>f.preferences.get(name)}),userProfileStore:{get all(){return [...registered];},registerTerminalProfile(id,profile){registered.set(id,profile);},unregisterTerminalProfile(id){registered.delete(id);}},profileService:{setDefaultProfile(){},getProfile(){return undefined;}}};
 const user=f.providers.get(PreferenceScope.User);await user.change('terminal.integrated.shell.osx','/bin/zsh');await merge.call(service);
 assert.equal(registered.get('Legacy Shell Preferences').options.shellPath,'/bin/zsh');assert.deepEqual(registered.get('Legacy Shell Preferences').options.shellArgs,['-l']);
 const run=spawnSync('/bin/zsh',[...registered.get('Legacy Shell Preferences').options.shellArgs,'-f','-c','printf zsh-ok'],{encoding:'utf8',timeout:3000});assert.equal(run.status,0,run.stderr);assert.equal(run.stdout,'zsh-ok');
});
for(const scenario of [
 {name:'default Bash',shell:'/bin/bash',expected:['--noprofile','--norc']},
 {name:'backend-selected shell with inherited arguments',shell:undefined,expected:['-l']},
 {name:'backend-selected shell with explicit user arguments',shell:undefined,user:['-f'],expected:['-f']},
 {name:'other shell with inherited arguments',shell:'/bin/zsh',expected:['-l']},
 {name:'explicit empty profile arguments',shell:'/bin/zsh',profile:[],expected:[]},
 {name:'explicit profile arguments matching Bash defaults',shell:'/bin/zsh',profile:['--noprofile','--norc'],expected:['--noprofile','--norc']},
 {name:'explicit user arguments',shell:'/bin/zsh',user:['-f'],expected:['-f']},
 {name:'explicit empty user arguments',shell:'/bin/zsh',user:[],expected:[]},
])test(`local terminal preserves ${scenario.name}`,async t=>{
 const f=await fixture(t,scenario.user);let submitted;
 const prototype={async createTerminal(){return this.shellTerminalServer.create({shell:this.options.shellPath,args:this.options.shellArgs??f.preferences.get(key)});}},original=prototype.createTerminal;
 const owner=new LocalTerminalDefaults({getContext:async()=>({mode:'local'})},f.schema,{preferences:f.preferences,terminalPrototype:prototype});t.after(()=>owner.onStop());await owner.initialize();
 const server={tag:42,create(request){assert.equal(this.tag,42);submitted=request;return 17;}},widget=Object.assign(Object.create(prototype),{options:{shellPath:scenario.shell,...(scenario.profile!==undefined?{shellArgs:scenario.profile}:{})},shellTerminalServer:server});
 assert.equal(await widget.createTerminal(),17);assert.deepEqual(submitted.args,scenario.expected);assert.equal(widget.shellTerminalServer,server);
 owner.onStop();assert.equal(prototype.createTerminal,original);
});
test('stopping during terminal setup never starts a late shell or replaces another server',async t=>{
 const f=await fixture(t);let release,dispatched=0;const gate=new Promise(resolve=>release=resolve),prototype={async createTerminal(){await gate;return this.shellTerminalServer.create({shell:'/bin/zsh',args:f.preferences.get(key)});}};
 const owner=new LocalTerminalDefaults({getContext:async()=>({mode:'local'})},f.schema,{preferences:f.preferences,terminalPrototype:prototype});await owner.initialize();
 const server={create(){dispatched++;}},widget=Object.assign(Object.create(prototype),{options:{shellPath:'/bin/zsh'},shellTerminalServer:server}),pending=widget.createTerminal();owner.onStop();release();
 await assert.rejects(pending,/stopped/);assert.equal(dispatched,0);assert.equal(widget.shellTerminalServer,server);
});
test('overlapping terminal creation restores its original server only after both calls settle',async t=>{
 const f=await fixture(t);const releases=[],prototype={async createTerminal(){await new Promise(resolve=>releases.push(resolve));return this.shellTerminalServer.create({shell:'/bin/zsh',args:f.preferences.get(key)});}};
 const owner=new LocalTerminalDefaults({getContext:async()=>({mode:'local'})},f.schema,{preferences:f.preferences,terminalPrototype:prototype});t.after(()=>owner.onStop());await owner.initialize();
 const calls=[],server={create(request){calls.push(request.args);return calls.length;}},widget=Object.assign(Object.create(prototype),{options:{shellPath:'/bin/zsh'},shellTerminalServer:server});
 const first=widget.createTerminal(),second=widget.createTerminal();releases[0]();await first;assert.notEqual(widget.shellTerminalServer,server);
 releases[1]();await second;assert.equal(widget.shellTerminalServer,server);assert.deepEqual(calls,[['-l'],['-l']]);
});
test('the macOS argument adapter never rewrites a non-macOS terminal',async t=>{
 const f=await fixture(t);let sent;const prototype={async createTerminal(){return this.shellTerminalServer.create({shell:'/bin/zsh',args:f.preferences.get(key)});}},owner=new LocalTerminalDefaults({getContext:async()=>({mode:'local'})},f.schema,{preferences:f.preferences,terminalPrototype:prototype,shouldAdapt:()=>false});t.after(()=>owner.onStop());await owner.initialize();
 const widget=Object.assign(Object.create(prototype),{options:{shellPath:'/bin/zsh'},shellTerminalServer:{create(request){sent=request;}}});await widget.createTerminal();assert.deepEqual(sent.args,QUIET_BASH_ARGS);
});
test('a later shell-default registration keeps an unrelated default as the fallback',async t=>{
 const f=await fixture(t),prototype={async createTerminal(){return this.shellTerminalServer.create({shell:'/bin/zsh',args:f.preferences.get(key)});}},owner=new LocalTerminalDefaults({getContext:async()=>({mode:'local'})},f.schema,{preferences:f.preferences,terminalPrototype:prototype});t.after(()=>owner.onStop());await owner.initialize();
 const other=f.schema.registerOverride(key,undefined,['-i']);t.after(()=>other.dispose());const user=f.providers.get(PreferenceScope.User),shell='terminal.integrated.shell.osx';await user.change(shell,'/bin/zsh');await user.change(shell,undefined);
 let sent;const widget=Object.assign(Object.create(prototype),{options:{shellPath:'/bin/zsh'},shellTerminalServer:{create(request){sent=request;}}});await widget.createTerminal();assert.deepEqual(sent.args,['-i']);
 owner.onStop();assert.deepEqual(f.preferences.get(key),['-i']);
});
test('an unconfirmed default registration is not replayed after a preference change',async t=>{
 const f=await fixture(t),failure=Error('registration acknowledgement lost'),register=f.schema.registerOverride.bind(f.schema);let attempts=0,sent;
 f.schema.registerOverride=(...args)=>{attempts++;register(...args);throw failure;};
 const prototype={async createTerminal(){return this.shellTerminalServer.create({shell:'/bin/zsh',args:f.preferences.get(key)});}},owner=new LocalTerminalDefaults({getContext:async()=>({mode:'local'})},f.schema,{preferences:f.preferences,terminalPrototype:prototype});t.after(()=>owner.onStop());
 await assert.rejects(owner.initialize(),error=>error===failure);assert.equal(attempts,1);assert.deepEqual(f.preferences.get(key),QUIET_BASH_ARGS);
 await f.providers.get(PreferenceScope.User).change('terminal.integrated.shell.osx','/bin/zsh');assert.equal(attempts,1);
 const widget=Object.assign(Object.create(prototype),{options:{shellPath:'/bin/zsh'},shellTerminalServer:{create(request){sent=request;}}});await widget.createTerminal();assert.deepEqual(sent.args,['-l']);
 owner.onStop();assert.deepEqual(f.preferences.get(key),QUIET_BASH_ARGS);
});
test('early local initialize changes only native default args before layout and cleanup restores prior defaults', async t => {
  const f = await fixture(t), contribution = new LocalTerminalDefaults({ getContext: async () => ({ mode: 'local' }) }, f.schema);
  t.after(() => contribution.onStop());
  assert.deepEqual(f.preferences.get(key), ['-l']);
  // Actual FrontendApplication calls/awaits initialize before initializeLayout.
  const lifecycle = readFileSync(require.resolve('@theia/core/lib/browser/frontend-application'), 'utf8');
  assert.ok(lifecycle.indexOf("this.measure('startContributions'") < lifecycle.indexOf("this.measure('initializeLayout'"));
  const initializing = contribution.initialize(); assert.equal(contribution.initialize(), initializing); await initializing;
  assert.deepEqual(f.preferences.get(key), QUIET_BASH_ARGS);
  assert.deepEqual(f.preferences.inspect(key).defaultValue, QUIET_BASH_ARGS);
  assert.equal(f.preferences.inspect(key).globalValue, undefined);
  contribution.onStop(); contribution.onStop(); assert.deepEqual(f.preferences.get(key), ['-l']);
});
test('real preference service keeps explicit user args including empty arrays above local defaults', async t => {
  for (const args of [['-l'], ['--noprofile', '-i'], []]) {
    const f = await fixture(t, args), contribution = new LocalTerminalDefaults({ getContext: async () => ({ mode: 'local' }) }, f.schema);
    t.after(() => contribution.onStop()); await contribution.initialize();
    assert.deepEqual(f.preferences.get(key), args); assert.deepEqual(f.preferences.inspect(key).globalValue, args);
    assert.deepEqual(f.preferences.inspect(key).defaultValue, QUIET_BASH_ARGS);
    contribution.onStop(); assert.deepEqual(f.preferences.get(key), args);
  }
});
test('hosted, invalid and unavailable context never override real terminal defaults', async t => {
  for (const getContext of [async () => ({ mode: 'hosted' }), async () => undefined, async () => { throw Error('context unavailable'); }]) {
    const f = await fixture(t), contribution = new LocalTerminalDefaults({ getContext }, f.schema);
    await contribution.initialize(); assert.deepEqual(f.preferences.get(key), ['-l']);
    assert.equal(contribution.registration, undefined); contribution.onStop();
  }
});
test('stopping pending context or schema readiness cannot install a late default override', async t => {
  const f = await fixture(t); let answer;
  const context = new Promise(resolve => { answer = resolve; });
  const first = new LocalTerminalDefaults({ getContext: () => context }, f.schema), waiting = first.initialize();
  first.onStop(); answer({ mode: 'local' }); await waiting; assert.deepEqual(f.preferences.get(key), ['-l']);
  let ready; const pending = new Promise(resolve => { ready = resolve; });
  const second = new LocalTerminalDefaults({ getContext: async () => ({ mode: 'local' }) }, { ready: pending, registerOverride: (...args) => f.schema.registerOverride(...args) });
  const started = second.initialize(); await Promise.resolve(); second.onStop(); ready(); await started;
  assert.deepEqual(f.preferences.get(key), ['-l']);
});
test('synchronous real default-change shutdown disposes the returned late registration', async t => {
  const f = await fixture(t), contribution = new LocalTerminalDefaults({ getContext: async () => ({ mode: 'local' }) }, f.schema);
  const listener = f.schema.onDidChangeDefaultValue(event => { if (event.newValue?.includes('--norc')) contribution.onStop(); });
  t.after(() => listener.dispose()); await contribution.initialize();
  assert.deepEqual(f.preferences.get(key), ['-l']); assert.equal(contribution.registration, undefined);
});
test('stopping our default contribution preserves an unrelated later native override', async t => {
  const f = await fixture(t), contribution = new LocalTerminalDefaults({ getContext: async () => ({ mode: 'local' }) }, f.schema);
  await contribution.initialize(); const later = f.schema.registerOverride(key, undefined, ['-i']); t.after(() => later.dispose());
  const scopes = f.schema.defaultOverrides.get(key), values = [...scopes.values()][0], unrelated = values[0];
  assert.equal(values[0][0], values[1][0], 'Retained native ids are reused; tuple ownership is required.');
  contribution.onStop(); assert.deepEqual(f.preferences.get(key), ['-i']);
  assert.equal(values.length, 1); assert.equal(values[0], unrelated);
  contribution.onStop(); assert.equal(values.length, 1); assert.equal(values[0], unrelated);
});
test('native default change events report restoration exactly once after removing our index-zero tuple', async t => {
  const f = await fixture(t), events = [], listener = f.schema.onDidChangeDefaultValue(event => events.push(event));
  t.after(() => listener.dispose());
  const contribution = new LocalTerminalDefaults({ getContext: async () => ({ mode: 'local' }) }, f.schema);
  await contribution.initialize(); contribution.onStop(); contribution.onStop();
  assert.equal(events.length, 2); assert.deepEqual(events[0].newValue, QUIET_BASH_ARGS);
  assert.deepEqual(events[1].oldValue, QUIET_BASH_ARGS); assert.deepEqual(events[1].newValue, ['-l']);
  assert.equal(events[1].key, key); assert.equal(events[1].overrideIdentifier, undefined);
});
test('transient local context failure retries terminal defaults during the same startup',async t=>{
 const f=await fixture(t);let calls=0;const contribution=new LocalTerminalDefaults({getContext:async()=>{if(++calls===1)throw Error('temporary context failure');return {mode:'local'};}},f.schema);
 await contribution.initialize();assert.equal(calls,3);assert.deepEqual(f.preferences.get(key),QUIET_BASH_ARGS);contribution.onStop();assert.deepEqual(f.preferences.get(key),['-l']);
});
test('terminal default context retries are bounded and stop prevents late registration',async t=>{
 const f=await fixture(t);let calls=0;const failed=new LocalTerminalDefaults({getContext:async()=>{calls++;throw Error('unavailable');}},f.schema);
 await failed.initialize();assert.equal(calls,2);assert.deepEqual(f.preferences.get(key),['-l']);failed.onStop();
 let rejectRetry;calls=0;const stopped=new LocalTerminalDefaults({getContext:async()=>{if(++calls===1)throw Error('temporary');return new Promise((_,reject)=>{rejectRetry=reject;});}},f.schema);
 const starting=stopped.initialize();await new Promise(resolve=>setImmediate(resolve));assert.equal(calls,2);stopped.onStop();rejectRetry(Error('late unavailable'));await starting;assert.deepEqual(f.preferences.get(key),['-l']);assert.equal(stopped.registration,undefined);
});
test('an unresponsive context cannot hang terminal startup and a later frontend start restores defaults',async t=>{
 const f=await fixture(t);let calls=0;const late=[];const contribution=new LocalTerminalDefaults({getContext(){if(++calls<=2)return new Promise(resolve=>late.push(resolve));return Promise.resolve({mode:'local'});}},f.schema,{contextTimeoutMs:10});
 await contribution.initialize();assert.equal(calls,2);assert.deepEqual(f.preferences.get(key),['-l']);await contribution.onStart();assert.equal(calls,4);assert.deepEqual(f.preferences.get(key),QUIET_BASH_ARGS);
 for(const resolve of late)resolve({mode:'hosted'});await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(f.preferences.get(key),QUIET_BASH_ARGS);contribution.onStop();assert.deepEqual(f.preferences.get(key),['-l']);
});
test('a late context response retries terminal initialization with a fresh project query',async t=>{
 const f=await fixture(t);let calls=0;const late=[];const contribution=new LocalTerminalDefaults({getContext(){if(++calls<=2)return new Promise(resolve=>late.push(resolve));return Promise.resolve({mode:'local',workspace:'/current',projectId:'current'});}},f.schema,{contextTimeoutMs:10});
 t.after(()=>contribution.onStop());await contribution.onStart();assert.equal(calls,2);assert.deepEqual(f.preferences.get(key),['-l']);
 late[0]({mode:'local',workspace:'/old',projectId:'old'});for(let i=0;i<100&&!contribution.registration;i++)await new Promise(resolve=>setTimeout(resolve,2));
 assert.equal(calls,4);assert.deepEqual(f.preferences.get(key),QUIET_BASH_ARGS);
});
test('late context replies cannot restart a stopped terminal contribution',async t=>{
 const f=await fixture(t);let calls=0;const late=[];const contribution=new LocalTerminalDefaults({getContext(){calls++;return new Promise(resolve=>late.push(resolve));}},f.schema,{contextTimeoutMs:10});
 await contribution.onStart();contribution.onStop();for(const resolve of late)resolve({mode:'local'});await new Promise(resolve=>setImmediate(resolve));
 assert.equal(calls,2);assert.equal(contribution.registration,undefined);assert.deepEqual(f.preferences.get(key),['-l']);
});
test('a second late context response can recover after the first retry also times out',async t=>{
 const f=await fixture(t);let calls=0;const late=[];const contribution=new LocalTerminalDefaults({getContext(){if(++calls<=4)return new Promise(resolve=>late.push(resolve));return Promise.resolve({mode:'local',workspace:'/current',projectId:'current'});}},f.schema,{contextTimeoutMs:10});
 t.after(()=>contribution.onStop());await contribution.onStart();late[0]({mode:'local'});for(let i=0;i<100&&calls<4;i++)await new Promise(resolve=>setTimeout(resolve,2));
 assert.equal(calls,4);await new Promise(resolve=>setTimeout(resolve,20));late[1]({mode:'local'});for(let i=0;i<100&&!contribution.registration;i++)await new Promise(resolve=>setTimeout(resolve,2));
 assert.equal(calls,6);assert.deepEqual(f.preferences.get(key),QUIET_BASH_ARGS);
});
test('simultaneous late terminal context responses share one initialization',async t=>{
 const f=await fixture(t);let calls=0;const late=[];const contribution=new LocalTerminalDefaults({getContext(){if(++calls<=2)return new Promise(resolve=>late.push(resolve));return Promise.resolve({mode:'local'});}},f.schema,{contextTimeoutMs:10});
 t.after(()=>contribution.onStop());await contribution.onStart();for(const resolve of late)resolve({mode:'local'});for(let i=0;i<100&&!contribution.registration;i++)await new Promise(resolve=>setTimeout(resolve,2));
 assert.equal(calls,4);assert.deepEqual(f.preferences.get(key),QUIET_BASH_ARGS);
});
test('delayed preference readiness does not block startup and later installs the original terminal defaults',async t=>{
 const f=await fixture(t);let release;const ready=new Promise(resolve=>release=resolve),preferences={ready,get:f.preferences.get.bind(f.preferences),inspect:f.preferences.inspect.bind(f.preferences),onPreferenceChanged:f.preferences.onPreferenceChanged.bind(f.preferences)},prototype={async createTerminal(){}};
 const contribution=new LocalTerminalDefaults({getContext:async()=>({mode:'local'})},f.schema,{contextTimeoutMs:10,preferences,terminalPrototype:prototype});t.after(()=>contribution.onStop());
 await contribution.initialize();assert.deepEqual(f.preferences.get(key),['-l']);assert.equal(contribution.adapter,undefined);
 release();for(let i=0;i<20&&!contribution.registration;i++)await new Promise(resolve=>setTimeout(resolve,1));assert.deepEqual(f.preferences.get(key),QUIET_BASH_ARGS);assert.ok(contribution.adapter);
});
for(const phase of ['schema','preferences'])test(`repeated ${phase} readiness timeouts retain one late recovery hook`,async t=>{
 const f=await fixture(t);let release,reads=0,subscriptions=0;const ready=new Promise(resolve=>release=resolve),originalThen=ready.then.bind(ready);
 ready.then=(...args)=>{subscriptions++;return originalThen(...args);};
 const schema=phase==='schema'?new Proxy(f.schema,{get(target,key){const value=key==='ready'?(reads++,ready):Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;}}):f.schema;
 const preferences=phase==='preferences'?{get ready(){reads++;return ready;},get:f.preferences.get.bind(f.preferences),inspect:f.preferences.inspect.bind(f.preferences),onPreferenceChanged:f.preferences.onPreferenceChanged.bind(f.preferences)}:undefined;
 const contribution=new LocalTerminalDefaults({getContext:async()=>({mode:'local'})},schema,{contextTimeoutMs:1,preferences});t.after(()=>{contribution.onStop();release();});
 for(let index=0;index<20;index++)await contribution.initialize();
 assert.equal(reads,16);assert.equal(subscriptions,17);assert.equal(contribution.registration,undefined);
 release();for(let index=0;index<100&&!contribution.registration;index++)await new Promise(resolve=>setTimeout(resolve,2));
 assert.ok(contribution.registration);assert.deepEqual(f.preferences.get(key),QUIET_BASH_ARGS);
});
test('a transient synchronous schema readiness error can still recover on its later original promise',async t=>{
 const f=await fixture(t);let release,reads=0;const ready=new Promise(resolve=>release=resolve);
 const schema=new Proxy(f.schema,{get(target,key){if(key==='ready'){if(++reads===1)throw Error('temporarily unavailable');return ready;}const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;}});
 const contribution=new LocalTerminalDefaults({getContext:async()=>({mode:'local'})},schema,{contextTimeoutMs:5});t.after(()=>{contribution.onStop();release();});
 await contribution.initialize();assert.equal(reads,2);assert.equal(contribution.registration,undefined);release();
 for(let index=0;index<100&&!contribution.registration;index++)await new Promise(resolve=>setTimeout(resolve,2));assert.ok(contribution.registration);
});
test('a replacement terminal owner can recover when an earlier owner filled the readiness limit',async t=>{
 const f=await fixture(t);let release,reads=0;const ready=new Promise(resolve=>release=resolve);
 const schema=new Proxy(f.schema,{get(target,key){const value=key==='ready'?(reads++,ready):Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;}});
 const context={getContext:async()=>({mode:'local'})},first=new LocalTerminalDefaults(context,schema,{contextTimeoutMs:1}),second=new LocalTerminalDefaults(context,schema,{contextTimeoutMs:1});t.after(()=>{first.onStop();second.onStop();release();});
 for(let index=0;index<16;index++)await first.initialize();first.onStop();await second.initialize();assert.equal(reads,16);assert.equal(second.registration,undefined);
 release();for(let index=0;index<100&&!second.registration;index++)await new Promise(resolve=>setTimeout(resolve,2));assert.ok(second.registration);
});
test('terminal defaults recover after another component fills the shared context limit',async t=>{
 const f=await fixture(t),{readProjectContext}=require('../../ynx-workbench/lib/bounded-project-context'),pending=[];let calls=0;
 const context={getContext(){if(++calls<=16)return new Promise(resolve=>pending.push(resolve));return Promise.resolve({mode:'local'});}};
 for(let index=0;index<16;index++)await assert.rejects(readProjectContext(context,1),/timed out/);
 const contribution=new LocalTerminalDefaults(context,f.schema,{contextTimeoutMs:2});t.after(()=>{contribution.onStop();for(const resolve of pending)resolve({mode:'hosted'});});
 for(let index=0;index<3;index++)await contribution.initialize();assert.equal(calls,16);assert.equal(contribution.registration,undefined);pending.shift()({mode:'hosted'});
 for(let index=0;index<100&&!contribution.registration;index++)await new Promise(resolve=>setTimeout(resolve,2));
 assert.ok(contribution.registration);assert.equal(calls,18);assert.deepEqual(f.preferences.get(key),QUIET_BASH_ARGS);
});
test('terminal defaults recover when schema capacity was filled by a different component',async t=>{
 const f=await fixture(t),{readProjectContext}=require('../../ynx-workbench/lib/bounded-project-context');let release,reads=0;
 const ready=new Promise(resolve=>release=resolve),schema=new Proxy(f.schema,{get(target,key){const value=key==='ready'?(reads++,ready):Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;}});
 for(let index=0;index<16;index++)await assert.rejects(readProjectContext({getContext:()=>ready},1,schema),/timed out/);
 const contribution=new LocalTerminalDefaults({getContext:async()=>({mode:'local'})},schema,{contextTimeoutMs:2});t.after(()=>{contribution.onStop();release();});
 await contribution.initialize();assert.equal(reads,0);assert.equal(contribution.registration,undefined);release();
 for(let index=0;index<100&&!contribution.registration;index++)await new Promise(resolve=>setTimeout(resolve,2));assert.ok(contribution.registration);
});
test('delayed terminal schema readiness does not block startup and restores defaults when ready',async t=>{
 const f=await fixture(t);let release;const ready=new Promise(resolve=>release=resolve),schema=new Proxy(f.schema,{get(target,key){const value=key==='ready'?ready:Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;}});
 const contribution=new LocalTerminalDefaults({getContext:async()=>({mode:'local'})},schema,{contextTimeoutMs:10});t.after(()=>contribution.onStop());
 const started=contribution.initialize(),result=await Promise.race([started.then(()=>true),new Promise(resolve=>setTimeout(()=>resolve(false),60))]);
 if(!result)release();assert.equal(result,true,'startup must not wait indefinitely for schema readiness');assert.deepEqual(f.preferences.get(key),['-l']);
 release();for(let i=0;i<30&&!contribution.registration;i++)await new Promise(resolve=>setTimeout(resolve,1));assert.deepEqual(f.preferences.get(key),QUIET_BASH_ARGS);
});
for(const phase of ['schema','preferences'])test(`project identity change during ${phase} readiness cannot install terminal defaults`,async t=>{
 const f=await fixture(t),current={mode:'local',platform:'darwin',workspace:'/project',projectId:'original'};let release;
 const ready=new Promise(resolve=>release=resolve),schema=phase==='schema'?new Proxy(f.schema,{get(target,key){const value=key==='ready'?ready:Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;}}):f.schema;
 const preferences=phase==='preferences'?{ready,get:f.preferences.get.bind(f.preferences),inspect:f.preferences.inspect.bind(f.preferences),onPreferenceChanged:f.preferences.onPreferenceChanged.bind(f.preferences)}:undefined;
 const contribution=new LocalTerminalDefaults({getContext:async()=>current},schema,{contextTimeoutMs:1000,preferences});t.after(()=>contribution.onStop());
 const starting=contribution.initialize();await new Promise(resolve=>setImmediate(resolve));current.projectId='replacement';release();await starting;
 assert.equal(contribution.registration,undefined);assert.deepEqual(f.preferences.get(key),['-l']);
});
test('unavailable final project verification preserves defaults and permits a later retry',async t=>{
 const f=await fixture(t);let reads=0;const contribution=new LocalTerminalDefaults({getContext:async()=>{if(++reads===2)throw Error('unavailable');return {mode:'local',workspace:'/project',projectId:'original'};}},f.schema);
 t.after(()=>contribution.onStop());await contribution.initialize();assert.equal(contribution.registration,undefined);assert.deepEqual(f.preferences.get(key),['-l']);
 await contribution.initialize();assert.deepEqual(f.preferences.get(key),QUIET_BASH_ARGS);
});
test('stopping while schema is unavailable prevents a late terminal default',async t=>{
 const f=await fixture(t);let release;const ready=new Promise(resolve=>release=resolve),schema=new Proxy(f.schema,{get(target,key){const value=key==='ready'?ready:Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;}});
 const contribution=new LocalTerminalDefaults({getContext:async()=>({mode:'local'})},schema,{contextTimeoutMs:10});
 const started=contribution.initialize(),result=await Promise.race([started.then(()=>true),new Promise(resolve=>setTimeout(()=>resolve(false),60))]);
 contribution.onStop();release();assert.equal(result,true);await new Promise(resolve=>setTimeout(resolve,5));assert.equal(contribution.registration,undefined);assert.deepEqual(f.preferences.get(key),['-l']);
});
test('stopping while preferences are unavailable cannot install a late terminal adapter',async t=>{
 const f=await fixture(t);let release;const ready=new Promise(resolve=>release=resolve),preferences={ready,get:f.preferences.get.bind(f.preferences),inspect:f.preferences.inspect.bind(f.preferences),onPreferenceChanged:f.preferences.onPreferenceChanged.bind(f.preferences)},prototype={async createTerminal(){}};
 const original=prototype.createTerminal,contribution=new LocalTerminalDefaults({getContext:async()=>({mode:'local'})},f.schema,{contextTimeoutMs:10,preferences,terminalPrototype:prototype});
 await contribution.initialize();contribution.onStop();release();await new Promise(resolve=>setTimeout(resolve,5));assert.equal(prototype.createTerminal,original);assert.deepEqual(f.preferences.get(key),['-l']);
});
