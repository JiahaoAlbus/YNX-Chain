import assert from 'node:assert/strict';
import test from 'node:test';
import {APPEARANCE_KEY, createAppearancePreferences, resolveAppearance} from './appearancePreferences';

test('following system changes actual mode, fixed choices remain fixed', () => {
  assert.equal(resolveAppearance('system', 'dark'), 'dark');
  assert.equal(resolveAppearance('system', 'light'), 'light');
  assert.equal(resolveAppearance('system', null), 'light');
  assert.equal(resolveAppearance('light', 'dark'), 'light');
  assert.equal(resolveAppearance('dark', 'light'), 'dark');
});
test('slow initial preference read cannot replace a newer explicit choice', async () => {
  let resolveRead!: (value: string) => void;
  const writes: string[] = [];
  const prefs = createAppearancePreferences({read: () => new Promise(resolve => {resolveRead = resolve;}), write: async (key, value) => {assert.equal(key, APPEARANCE_KEY); writes.push(value);}});
  const initial = prefs.initialize();
  await prefs.select('dark');
  resolveRead('light'); await initial;
  assert.deepEqual(prefs.getSnapshot(), {preference: 'dark', saving: false, saveFailed: false, writeUnconfirmed: false});
  assert.deepEqual(writes, ['dark']);
});
test('serialized rapid changes do not write after an older uncertain failure', async () => {
  let rejectFirst!: (reason: Error) => void;
  const writes: string[] = [];
  let started!: () => void;
  const firstWriteStarted = new Promise<void>(resolve => {started = resolve;});
  const prefs = createAppearancePreferences({read: async () => null, write: async (_key, value) => {
    writes.push(value); if (value === 'light') await new Promise<void>((_resolve, reject) => {rejectFirst = reject; started();});
  }});
  const first = prefs.select('light'); await firstWriteStarted;
  const second = prefs.select('dark');
  assert.equal(prefs.getSnapshot().preference, 'dark');
  rejectFirst(new Error('storage unavailable')); await first; await second;
  assert.deepEqual(writes, ['light']);
  assert.deepEqual(prefs.getSnapshot(), {preference: 'dark', saving: false, saveFailed: true, writeUnconfirmed: true});
});
test('failed storage blocks retry while write outcome is unknown', async () => {
  let writes = 0;
  const prefs = createAppearancePreferences({read: async () => null, write: async () => {if (++writes === 1) throw new Error('unavailable');}});
  await prefs.select('dark');
  assert.deepEqual(prefs.getSnapshot(), {preference: 'dark', saving: false, saveFailed: true, writeUnconfirmed: true});
  await Promise.resolve(); assert.equal(writes, 1);
  await prefs.select('dark'); assert.equal(writes, 1); assert.equal(prefs.getSnapshot().writeUnconfirmed, true);
});
test('only supported display preferences enter persistence', async () => {
  let writes = 0;
  const prefs = createAppearancePreferences({read: async () => 'unexpected', write: async () => {writes++;}});
  await prefs.initialize(); assert.equal(prefs.getSnapshot().preference, 'system');
  await assert.rejects(prefs.select('unknown' as never)); assert.equal(writes, 0);
});
test('a stored fixed preference is restored without writing or changing account state', async () => {
  let reads = 0;
  const prefs = createAppearancePreferences({read: async key => {assert.equal(key, APPEARANCE_KEY); reads++; return 'dark';}, write: async () => {throw new Error('unexpected write');}});
  let updates = 0; const unsubscribe = prefs.subscribe(() => {updates++;});
  await Promise.all([prefs.initialize(), prefs.initialize()]);
  assert.equal(reads, 1); assert.equal(updates, 1); assert.equal(prefs.getSnapshot().preference, 'dark');
  unsubscribe();
});


test('reopening after a transient initial read failure restores the saved appearance',async()=>{
 let reads=0;const prefs=createAppearancePreferences({read:async()=>{if(++reads===1)throw Error('PUBLIC temporary read failure');return 'dark';},write:async()=>{throw Error('unexpected write');}});
 await prefs.initialize();assert.equal(prefs.getSnapshot().saveFailed,true);await prefs.initialize();assert.equal(reads,2);assert.equal(prefs.getSnapshot().preference,'dark');assert.equal(prefs.getSnapshot().saveFailed,false);
});


test('a new choice after a failed initial read is not replaced on reopen',async()=>{
 let reads=0;const prefs=createAppearancePreferences({read:async()=>{reads++;throw Error('PUBLIC read failure');},write:async()=>{throw Error('PUBLIC write failure');}});
 await prefs.initialize();await prefs.select('dark');await prefs.initialize();assert.equal(reads,1);assert.deepEqual(prefs.getSnapshot(),{preference:'dark',saving:false,saveFailed:true,writeUnconfirmed:true});
});

test('concurrent retries after read failure share one read and do not write',async()=>{
 let reads=0,writes=0,complete!:(value:string)=>void;const prefs=createAppearancePreferences({read:async()=>{if(++reads===1)throw Error('PUBLIC read failure');return await new Promise<string>(resolve=>{complete=resolve;});},write:async()=>{writes++;}});
 await prefs.initialize();const first=prefs.initialize(),second=prefs.initialize();assert.equal(reads,2);complete('light');await Promise.all([first,second]);assert.equal(prefs.getSnapshot().preference,'light');assert.equal(prefs.getSnapshot().saveFailed,false);assert.equal(writes,0);
});
test('PUBLIC late failed write must not overwrite a later selected setting',async()=>{
 let late:(()=>void)|undefined;const disk:{value:string|null}={value:null};const writes:string[]=[];const prefs=createAppearancePreferences({read:async()=>disk.value,write:async(_k,v)=>{writes.push(v);if(v==='dark'){late=()=>{disk.value=v;};throw Error('PUBLIC unknown');}disk.value=v;}});
 await prefs.select('dark');await prefs.select('light');assert.ok(late);late();assert.deepEqual(writes,['dark']);assert.equal(prefs.getSnapshot().preference,'dark');
});
