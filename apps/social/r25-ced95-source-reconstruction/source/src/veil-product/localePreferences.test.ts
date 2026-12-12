import assert from 'node:assert/strict';
import test from 'node:test';
import {productLocale,productCopy,productLocaleName,productNativeLocale} from './copy';
import {createLocalePreferences,VEIL_LOCALE_KEY} from './localePreferences';
test('Traditional Chinese region/script detection uses the shared canonical locale without changing simplified preferences',()=>{
 for(const tag of ['zh-TW','zh-HK','zh-Hant','zh-Hant-HK'])assert.equal(productLocale(tag),'zh-Hant');
 for(const tag of ['zh','zh-CN','zh-Hans','zh-SG'])assert.equal(productLocale(tag),'zh');
 assert.equal(productLocale('en-US'),'en');assert.equal(productLocale(undefined),'en');
 assert.equal(productCopy('zh-Hant','send'),'傳送');assert.equal(productCopy('zh','send'),'发送');assert.equal(productCopy('en','send'),'Send');
 assert.equal(productLocaleName('zh-Hant'),'繁體中文');
 assert.equal(productNativeLocale('zh-Hant'),'zh');assert.equal(productNativeLocale('zh'),'zh');assert.equal(productNativeLocale('en'),'en');
});
test('An explicit Traditional preference restores from the same isolated key and reading never rewrites existing choice',async()=>{
 let value:string|null='zh-Hant';const writes:unknown[]=[];
 const storage={async read(key:string){assert.equal(key,VEIL_LOCALE_KEY);return value;},async write(key:string,next:string){writes.push([key,next]);value=next;}};
 const first=createLocalePreferences(storage);assert.equal(await first.read(),'zh-Hant');assert.deepEqual(writes,[]);
 value='zh';assert.equal(await first.read(),'zh');assert.deepEqual(writes,[]);
 await first.write('zh-Hant');assert.equal(await createLocalePreferences(storage).read(),'zh-Hant');assert.deepEqual(writes,[[VEIL_LOCALE_KEY,'zh-Hant']]);
});
test('An unconfirmed save blocks later writes and invalid values remain rejected',async()=>{
 let value='en',calls=0;const writes:string[]=[];
 const prefs=createLocalePreferences({async read(){return value;},async write(key,next){assert.equal(key,VEIL_LOCALE_KEY);writes.push(next);if(++calls===1)throw Error('PUBLIC save failure');value=next;}});
 const failed=prefs.write('zh');const latest=prefs.write('zh-Hant');await assert.rejects(failed);await assert.rejects(latest);
 assert.equal(value,'en');assert.deepEqual(writes,['zh']);assert.equal(prefs.selectedLocale(),'zh-Hant');await assert.rejects(prefs.write('not-a-locale' as never));assert.equal(value,'en');assert.equal(calls,1);
});


test('reopening while an earlier language write is pending restores the completed choice',async()=>{
 let stored='en';let finish!:()=>void;let started!:()=>void;const begin=new Promise<void>(resolve=>{started=resolve});
 const prefs=createLocalePreferences({read:async()=>stored,write:async(_key,value)=>{started();await new Promise<void>(resolve=>{finish=resolve});stored=value;}});
 const write=prefs.write('zh');await begin;const reopened=prefs.read();finish();await write;assert.equal(await reopened,'zh');
});


test('reopen waits for a newer queued language choice, not just the first write',async()=>{
 let stored='en';let finish!:()=>void;let started!:()=>void;const begin=new Promise<void>(resolve=>{started=resolve});
 const prefs=createLocalePreferences({read:async()=>stored,write:async(_key,value)=>{if(value==='zh'){started();await new Promise<void>(resolve=>{finish=resolve});}stored=value;}});
 const first=prefs.write('zh');await begin;const reopened=prefs.read();const second=prefs.write('zh-Hant');finish();await Promise.all([first,second]);assert.equal(await reopened,'zh-Hant');
});

test('reopen after an unconfirmed pending write does not treat a read as resolution',async()=>{
 let fail!:()=>void;let started!:()=>void;const begin=new Promise<void>(resolve=>{started=resolve});let reads=0;
 const prefs=createLocalePreferences({read:async()=>{reads++;return 'en';},write:async()=>{started();await new Promise<void>((_resolve,reject)=>{fail=()=>reject(Error('PUBLIC write failed'));});}});
 const write=prefs.write('zh');await begin;const reopened=prefs.read();fail();await assert.rejects(write);await assert.rejects(reopened);assert.equal(reads,0);
});
test('a rejected write with a later effect must not overwrite a subsequent selection',async()=>{
 let disk='en',late:(()=>void)|undefined;const writes:string[]=[];const prefs=createLocalePreferences({read:async()=>disk,write:async(_key,value)=>{writes.push(value);if(value==='zh'){late=()=>{disk=value};throw Error('PUBLIC unknown')};disk=value;}});
 await assert.rejects(prefs.write('zh'));await assert.rejects(prefs.write('zh-Hant'));assert.ok(late);late();assert.deepEqual(writes,['zh']);assert.equal(disk,'zh');
});

test('first write failure remains the same across later choices and reads',async()=>{
 const first=Error('PUBLIC first');let count=0;const prefs=createLocalePreferences({read:async()=>{throw Error('must not read')},write:async()=>{count++;throw first}});await assert.rejects(prefs.write('en'),e=>e===first);await assert.rejects(prefs.write('zh-Hant'),e=>e===first);await assert.rejects(prefs.read(),e=>e===first);assert.equal(prefs.getFirstWriteFailure(),first);assert.equal(prefs.selectedLocale(),'zh-Hant');assert.equal(count,1);
});
test('normal explicit English, simplified and traditional selections all persist in order',async()=>{
 const writes:string[]=[];const prefs=createLocalePreferences({read:async()=>null,write:async(_key,value)=>{writes.push(value)}});for(const locale of ['en','zh','zh-Hant'] as const)await prefs.write(locale);assert.deepEqual(writes,['en','zh','zh-Hant']);assert.equal(prefs.hasUnconfirmedWrite(),false);
});
