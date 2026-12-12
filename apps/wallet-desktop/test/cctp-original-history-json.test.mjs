import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {CctpHistory} from '../src/features/cross-chain/cctp-history.mjs';
import {CctpReadonlyJournal} from '../src/features/cross-chain/cctp-readonly-journal.mjs';
import {parseOriginalHistoryJSON} from '../src/features/cross-chain/cctp-original-json.mjs';

test('original history and journal reject ambiguous decoded fields without changing their bytes',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'ynx-cctp-original-json-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=path.join(dir,'original.json');
 for(const body of ['{"version":0,"version":1,"records":[]}', '{"version":1,"\\u0076ersion":1,"records":[]}']){
  await writeFile(file,body);
  await assert.rejects(new CctpHistory({filePath:file}).read());
  await assert.rejects(new CctpReadonlyJournal({filePath:file}).list('network','account'));
  assert.equal(await readFile(file,'utf8'),body);
 }
});

test('nested and escaped duplicate names cannot hide inside original records',()=>{
 for(const text of ['{"records":[{"hash":"a","hash":"b"}]}','{"records":[{"hash":"a","\\u0068ash":"b"}]}'])assert.throws(()=>parseOriginalHistoryJSON(text));
 assert.deepEqual(parseOriginalHistoryJSON('{"records":[{"hash":"a"}]}'),{records:[{hash:'a'}]});
});

test('original history and journal continue to read normal whitespace and key order',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'ynx-cctp-original-json-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=path.join(dir,'original.json'),body=' { "records" : [ ], "version" : 1 }\n';await writeFile(file,body);
 assert.deepEqual(await new CctpHistory({filePath:file}).read(),{version:1,records:[]});
 assert.deepEqual(await new CctpReadonlyJournal({filePath:file}).list('network','account'),[]);
 assert.equal(await readFile(file,'utf8'),body);
});
