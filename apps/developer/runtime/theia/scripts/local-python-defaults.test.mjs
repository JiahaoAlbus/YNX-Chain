import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import defaults from '../../ynx-workbench/lib/local-python-defaults.js';
const require = createRequire(new URL('../package.json', import.meta.url));
require('reflect-metadata');
const { PreferenceSchemaServiceImpl } = require('@theia/core/lib/common/preferences/preference-schema-service');
const { PreferenceServiceImpl } = require('@theia/core/lib/common/preferences/preference-service');
const { PreferenceScope } = require('@theia/core/lib/common/preferences/preference-scope');
const key = 'python.defaultInterpreterPath', executable = '/Library/Developer/CommandLineTools/Library/Frameworks/Python3.framework/Versions/3.9/bin/python3.9';
test('early Default registration survives later Python schema and real preference resolution preserves explicit values', async () => {
  const schema = new PreferenceSchemaServiceImpl(); schema.logger = { warn() {} }; schema.validScopes = [PreferenceScope.Default, PreferenceScope.User, PreferenceScope.Workspace, PreferenceScope.Folder];
  schema.preferenceContributions = { getContributions: () => [] }; schema.init(); await schema.ready;
  const contribution = new defaults.LocalPythonDefaults({ getContext: async () => ({ mode: 'local', pythonDefault: executable }) }, schema);
  await contribution.initialize();
  schema.addSchema({ properties: { [key]: { type: 'string', default: 'python' } } });
  assert.equal(schema.getDefaultValue(key), executable);
  const service = new PreferenceServiceImpl(); service.schemaService = schema;
  service.preferenceProviders.set(PreferenceScope.Default, { canHandleScope: () => true, resolve: name => ({ value: schema.getDefaultValue(name) }) });
  assert.equal(service.resolve(key).value, executable);
  for (const scope of [PreferenceScope.User, PreferenceScope.Workspace, PreferenceScope.Folder]) {
    const explicit = '/project/env-' + scope + '/python';
    service.preferenceProviders.set(scope, { canHandleScope: () => true, resolve: () => ({ value: explicit }) });
    assert.equal(service.resolve(key).value, explicit);
  }
  // This registration lives only in this frontend process; no settings or
  // extension interpreter-selection storage is written by the contribution.
});
test('hosted, unavailable or out-of-bound Python does not change defaults', async () => {
  for (const context of [{ mode: 'hosted', pythonDefault: executable }, { mode: 'local' }, { mode: 'local', pythonDefault: '/usr/bin/python3' }, { mode: 'local', pythonDefault: '/Library/Developer/CommandLineTools/../bad' }]) {
    await new defaults.LocalPythonDefaults({ getContext: async () => context }, { registerOverride: () => assert.fail('unexpected override') }).initialize();
  }
});

test('unavailable context service cannot prevent IDE startup', async () => {
  await new defaults.LocalPythonDefaults({ getContext: async () => { throw new Error('offline'); } }, { registerOverride: () => assert.fail('unexpected override') }).initialize();
});
async function actualSchema(){const schema=new PreferenceSchemaServiceImpl();schema.logger={warn(){}};schema.validScopes=[PreferenceScope.Default,PreferenceScope.User,PreferenceScope.Workspace,PreferenceScope.Folder];schema.preferenceContributions={getContributions:()=>[]};schema.init();await schema.ready;schema.addSchema({properties:{[key]:{type:'string',default:'python'}}});return schema;}
test('Python defaults recover after another component fills the shared context limit',async()=>{
 const {readProjectContext}=require('../ynx-workbench/lib/bounded-project-context'),schema=await actualSchema(),pending=[];let calls=0;
 const context={getContext(){if(++calls<=16)return new Promise(resolve=>pending.push(resolve));return Promise.resolve({mode:'local',pythonDefault:executable});}};
 for(let index=0;index<16;index++)await assert.rejects(readProjectContext(context,1),/timed out/);
 const contribution=new defaults.LocalPythonDefaults(context,schema,{contextTimeoutMs:2});
 try {for(let index=0;index<3;index++)await contribution.initialize();assert.equal(calls,16);assert.equal(schema.getDefaultValue(key),'python');
  pending.shift()({mode:'local',pythonDefault:'/Library/Developer/CommandLineTools/old-python'});
  for(let index=0;index<100&&!contribution.registration;index++)await new Promise(resolve=>setTimeout(resolve,2));
  assert.equal(calls,18);assert.equal(schema.getDefaultValue(key),executable);
 } finally {contribution.onStop();for(const resolve of pending)resolve({mode:'hosted'});}
});
test('a stopped Python defaults owner does not restart when shared context capacity returns',async()=>{
 const {readProjectContext}=require('../ynx-workbench/lib/bounded-project-context'),schema=await actualSchema(),pending=[];let calls=0;
 const context={getContext(){calls++;return new Promise(resolve=>pending.push(resolve));}};
 for(let index=0;index<16;index++)await assert.rejects(readProjectContext(context,1),/timed out/);
 const contribution=new defaults.LocalPythonDefaults(context,schema,{contextTimeoutMs:2});await contribution.initialize();contribution.onStop();
 for(const resolve of pending)resolve({mode:'local',pythonDefault:executable});await new Promise(resolve=>setImmediate(resolve));
 assert.equal(calls,16);assert.equal(contribution.registration,undefined);assert.equal(schema.getDefaultValue(key),'python');
});
test('stopped Python default does not register after delayed context arrives',async()=>{
 const schema=await actualSchema();let resolve;const context=new Promise(ok=>resolve=ok),contribution=new defaults.LocalPythonDefaults({getContext:()=>context},schema);
 const pending=contribution.initialize();contribution.onStop();resolve({mode:'local',pythonDefault:executable});await pending;assert.equal(schema.getDefaultValue(key),'python');
});
test('Python default cleanup removes only its own registration and preserves later overrides',async()=>{
 const schema=await actualSchema(),contribution=new defaults.LocalPythonDefaults({getContext:async()=>({mode:'local',pythonDefault:executable})},schema);
 await contribution.initialize();schema.registerOverride(key,undefined,'/project/custom/python');contribution.onStop();contribution.onStop();
 assert.equal(schema.getDefaultValue(key),'/project/custom/python');const values=[...schema.defaultOverrides.get(key).values()][0];assert.equal(values.length,1);assert.equal(values[0][1],'/project/custom/python');
});
test('stopping during synchronous registration releases the late Python default',async()=>{
 const schema=await actualSchema(),contribution=new defaults.LocalPythonDefaults({getContext:async()=>({mode:'local',pythonDefault:executable})},schema);
 const listener=schema.onDidChangeDefaultValue(e=>{if(e.newValue===executable)contribution.onStop();});
 try{await contribution.initialize();assert.equal(schema.getDefaultValue(key),'python');}finally{listener.dispose();}
});
test('repeated startup and same-valued preexisting override preserve the original tuple',async()=>{
 const schema=await actualSchema();schema.registerOverride(key,undefined,executable);const original=[...schema.defaultOverrides.get(key).values()][0][0];
 const contribution=new defaults.LocalPythonDefaults({getContext:async()=>({mode:'local',pythonDefault:executable})},schema);
 const first=contribution.initialize();assert.equal(contribution.initialize(),first);await first;await contribution.onStart();const values=[...schema.defaultOverrides.get(key).values()][0];assert.equal(values.length,2);
 contribution.onStop();assert.equal(values.length,1);assert.equal(values[0],original);assert.equal(schema.getDefaultValue(key),executable);
});
test('a transient project context failure retries Python default selection during startup',async()=>{
 const schema=await actualSchema();let calls=0;const contribution=new defaults.LocalPythonDefaults({async getContext(){if(++calls===1)throw Error('temporary context failure');return {mode:'local',pythonDefault:executable};}},schema);
 await contribution.initialize();assert.equal(calls,3);assert.equal(schema.getDefaultValue(key),executable);contribution.onStop();assert.equal(schema.getDefaultValue(key),'python');
});
test('Python default context retries are bounded and cannot register after shutdown',async()=>{
 const schema=await actualSchema();let calls=0;const failed=new defaults.LocalPythonDefaults({async getContext(){calls++;throw Error('unavailable');}},schema);await failed.initialize();assert.equal(calls,2);assert.equal(schema.getDefaultValue(key),'python');failed.onStop();
 let rejectRetry;calls=0;const stopped=new defaults.LocalPythonDefaults({async getContext(){if(++calls===1)throw Error('temporary');return new Promise((_,reject)=>{rejectRetry=reject;});}},schema),starting=stopped.initialize();await new Promise(resolve=>setImmediate(resolve));assert.equal(calls,2);stopped.onStop();rejectRetry(Error('late failure'));await starting;assert.equal(schema.getDefaultValue(key),'python');
});
test('frontend startup retries the Python default after the initial project context becomes available',async()=>{
 const schema=await actualSchema();let calls=0;const contribution=new defaults.LocalPythonDefaults({async getContext(){if(++calls<=2)throw Error('temporary context outage');return {mode:'local',pythonDefault:executable};}},schema);
 await contribution.initialize();assert.equal(schema.getDefaultValue(key),'python');await contribution.onStart();assert.equal(calls,4);assert.equal(schema.getDefaultValue(key),executable);contribution.onStop();assert.equal(schema.getDefaultValue(key),'python');
});
test('frontend startup does not retry Python defaults after shutdown',async()=>{
 const schema=await actualSchema();let calls=0;const contribution=new defaults.LocalPythonDefaults({async getContext(){calls++;throw Error('offline');}},schema);
 await contribution.initialize();contribution.onStop();await contribution.onStart();assert.equal(calls,2);assert.equal(schema.getDefaultValue(key),'python');
});
test('an unresponsive Python context does not hold frontend startup and late replies cannot overwrite the retry',async()=>{
 const schema=await actualSchema();let calls=0;const late=[];const contribution=new defaults.LocalPythonDefaults({getContext(){if(++calls<=2)return new Promise(resolve=>late.push(resolve));return Promise.resolve({mode:'local',pythonDefault:executable});}},schema,{contextTimeoutMs:10});
 await contribution.initialize();assert.equal(calls,2);assert.equal(schema.getDefaultValue(key),'python');await contribution.onStart();assert.equal(calls,4);assert.equal(schema.getDefaultValue(key),executable);
 for(const resolve of late)resolve({mode:'local',pythonDefault:'/Library/Developer/CommandLineTools/other-python'});await new Promise(resolve=>setImmediate(resolve));assert.equal(schema.getDefaultValue(key),executable);contribution.onStop();assert.equal(schema.getDefaultValue(key),'python');
});
test('late Python context responses retry with the current interpreter, not the stale response',async()=>{
 const schema=await actualSchema();let calls=0;const late=[];const contribution=new defaults.LocalPythonDefaults({getContext(){if(++calls<=2)return new Promise(resolve=>late.push(resolve));return Promise.resolve({mode:'local',pythonDefault:executable});}},schema,{contextTimeoutMs:10});
 try{await contribution.onStart();assert.equal(calls,2);assert.equal(schema.getDefaultValue(key),'python');late[0]({mode:'local',pythonDefault:'/Library/Developer/CommandLineTools/old-python'});
  for(let i=0;i<100&&!contribution.registration;i++)await new Promise(resolve=>setTimeout(resolve,2));assert.equal(calls,4);assert.equal(schema.getDefaultValue(key),executable);
 }finally{contribution.onStop();}
});
test('late Python context responses cannot restart a stopped contribution',async()=>{
 const schema=await actualSchema();let calls=0;const late=[];const contribution=new defaults.LocalPythonDefaults({getContext(){calls++;return new Promise(resolve=>late.push(resolve));}},schema,{contextTimeoutMs:10});
 await contribution.onStart();contribution.onStop();for(const resolve of late)resolve({mode:'local',pythonDefault:executable});await new Promise(resolve=>setImmediate(resolve));
 assert.equal(calls,2);assert.equal(schema.getDefaultValue(key),'python');assert.equal(contribution.registration,undefined);
});
test('a second late Python context response recovers after a retry times out',async()=>{
 const schema=await actualSchema();let calls=0;const late=[];const contribution=new defaults.LocalPythonDefaults({getContext(){if(++calls<=4)return new Promise(resolve=>late.push(resolve));return Promise.resolve({mode:'local',pythonDefault:executable});}},schema,{contextTimeoutMs:10});
 try{await contribution.onStart();late[0]({mode:'local',pythonDefault:executable});for(let i=0;i<100&&calls<4;i++)await new Promise(resolve=>setTimeout(resolve,2));
  assert.equal(calls,4);await new Promise(resolve=>setTimeout(resolve,20));late[1]({mode:'local',pythonDefault:executable});for(let i=0;i<100&&!contribution.registration;i++)await new Promise(resolve=>setTimeout(resolve,2));
  assert.equal(calls,6);assert.equal(schema.getDefaultValue(key),executable);
 }finally{contribution.onStop();}
});
test('simultaneous late Python context responses share one initialization',async()=>{
 const schema=await actualSchema();let calls=0;const late=[];const contribution=new defaults.LocalPythonDefaults({getContext(){if(++calls<=2)return new Promise(resolve=>late.push(resolve));return Promise.resolve({mode:'local',pythonDefault:executable});}},schema,{contextTimeoutMs:10});
 try{await contribution.onStart();for(const resolve of late)resolve({mode:'local',pythonDefault:executable});for(let i=0;i<100&&!contribution.registration;i++)await new Promise(resolve=>setTimeout(resolve,2));
  assert.equal(calls,4);assert.equal(schema.getDefaultValue(key),executable);
 }finally{contribution.onStop();}
});
test('a stale local Python default is not registered after the active project changes',async()=>{
 const schema=await actualSchema();let calls=0;const context={async getContext(){calls++;return calls===1?{mode:'local',workspace:'/project/old',projectId:'old',pythonDefault:executable}:{mode:'hosted'};}};
 const contribution=new defaults.LocalPythonDefaults(context,schema);try{await contribution.initialize();assert.equal(calls,2);assert.equal(schema.getDefaultValue(key),'python');assert.equal(contribution.registration,undefined);}finally{contribution.onStop();}
});
test('a changed local project is rechecked before selecting its Python default',async()=>{
 const schema=await actualSchema(),newPath='/Library/Developer/CommandLineTools/new-python';let calls=0;const context={async getContext(){calls++;return calls===1?{mode:'local',workspace:'/old',projectId:'old',pythonDefault:executable}:{mode:'local',workspace:'/new',projectId:'new',pythonDefault:newPath};}};
 const contribution=new defaults.LocalPythonDefaults(context,schema);try{await contribution.onStart();for(let i=0;i<50&&!contribution.registration;i++)await new Promise(resolve=>setTimeout(resolve,2));assert.equal(calls,4);assert.equal(schema.getDefaultValue(key),newPath);}finally{contribution.onStop();}
});
test('a timed-out Python confirmation cannot install its late stale value',async()=>{
 const schema=await actualSchema();let calls=0,late;const context={getContext(){calls++;if(calls===1)return Promise.resolve({mode:'local',workspace:'/old',pythonDefault:executable});if(calls===2)return new Promise(resolve=>{late=resolve;});return Promise.resolve({mode:'hosted'});}};
 const contribution=new defaults.LocalPythonDefaults(context,schema,{contextTimeoutMs:10});try{await contribution.onStart();assert.equal(calls,2);assert.equal(schema.getDefaultValue(key),'python');late({mode:'local',workspace:'/old',pythonDefault:executable});for(let i=0;i<50&&calls<3;i++)await new Promise(resolve=>setTimeout(resolve,2));assert.equal(calls,3);assert.equal(schema.getDefaultValue(key),'python');assert.equal(contribution.registration,undefined);}finally{contribution.onStop();}
});
test('a continuously changing local project does not cause an unbounded Python default retry',async()=>{
 const schema=await actualSchema();let calls=0;const context={async getContext(){calls++;return{mode:'local',workspace:'/project/'+calls,pythonDefault:executable};}};
 const contribution=new defaults.LocalPythonDefaults(context,schema);try{await contribution.onStart();await new Promise(resolve=>setTimeout(resolve,20));assert.equal(calls,4);assert.equal(schema.getDefaultValue(key),'python');assert.equal(contribution.registration,undefined);}finally{contribution.onStop();}
});
test('stopping during Python default confirmation prevents any later registration',async()=>{
 const schema=await actualSchema();let calls=0,release;const context={getContext(){if(++calls===1)return Promise.resolve({mode:'local',pythonDefault:executable});return new Promise(resolve=>{release=resolve;});}};
 const contribution=new defaults.LocalPythonDefaults(context,schema),starting=contribution.initialize();await new Promise(resolve=>setImmediate(resolve));assert.equal(calls,2);contribution.onStop();release({mode:'local',pythonDefault:executable});await starting;assert.equal(schema.getDefaultValue(key),'python');assert.equal(contribution.registration,undefined);
});
test('the real local project context cannot install an interpreter after switching to hosted mode',async()=>{
 const {localProjectContext}=require('../ynx-workbench/lib/local-project-context'),schema=await actualSchema(),env={YNX_WORKSPACE_MODE:'local',YNX_LOCAL_WORKSPACE:'/project/old',YNX_LOCAL_PROJECT_ID:'old',YNX_IDE_PYTHON_ENTRY:executable};let calls=0;
 const context={async getContext(){const snapshot=localProjectContext(env,'darwin');if(++calls===1)env.YNX_WORKSPACE_MODE='hosted';return snapshot;}};
 const contribution=new defaults.LocalPythonDefaults(context,schema);try{await contribution.initialize();assert.equal(calls,2);assert.equal(schema.getDefaultValue(key),'python');assert.equal(contribution.registration,undefined);}finally{contribution.onStop();}
});
