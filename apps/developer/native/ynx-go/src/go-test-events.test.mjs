import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
const {createGoTestEvents,createGoTestJsonStream}=createRequire(import.meta.url)('./go-test-events.cjs');
test('output stays associated with its test until a conclusive result',()=>{
 const parser=createGoTestEvents(),event=(testName,action,output)=>parser.accept({Package:'pkg',Test:testName,Action:action,Output:output});
 assert.deepEqual(event('pass','output','    x_test.go:4: ordinary log\n'),[]);
 assert.deepEqual(event('pass','pass'),[]);
 assert.deepEqual(event('skip','output','    x_test.go:5: skipped\n'),[]);
 assert.deepEqual(event('skip','skip'),[]);
 assert.deepEqual(event('parent/bad','output','    x_test.go:6: fail\n'),[]);
 assert.deepEqual(event('parent/good','output','    x_test.go:7: pass\n'),[]);
 assert.deepEqual(event('parent/good','pass'),[]);
 assert.deepEqual(event('parent/bad','fail'),[{package:'pkg',test:'parent/bad',file:'x_test.go',line:6,message:'fail'}]);
 assert.deepEqual(event('unfinished','output','    x_test.go:8: unknown\n'),[]);
 assert.deepEqual(parser.finish(),[]);
});
test('identical test names in different packages, split lines, and unfinished output stay separate',()=>{
 const parser=createGoTestEvents();
 assert.deepEqual(parser.accept({Package:'a',Test:'TestX',Action:'output',Output:'    sample_test.'}),[]);
 assert.deepEqual(parser.accept({Package:'b',Test:'TestX',Action:'output',Output:'    other_test.go:2: passing\n'}),[]);
 assert.deepEqual(parser.accept({Package:'a',Test:'TestX',Action:'output',Output:'go:3: failed\n'}),[]);
 assert.deepEqual(parser.accept({Package:'b',Test:'TestX',Action:'pass'}),[]);
 assert.deepEqual(parser.accept({Package:'a',Test:'TestX',Action:'fail'}),[{package:'a',test:'TestX',file:'sample_test.go',line:3,message:'failed'}]);
 assert.deepEqual(parser.finish(),[]);assert.deepEqual(parser.accept({Package:'a',Test:'TestX',Action:'fail'}),[]);
});
test('oversized output is abandoned without emitting partial diagnoses',()=>{
 const parser=createGoTestEvents();assert.deepEqual(parser.accept({Package:'a',Test:'TestX',Action:'output',Output:'x'.repeat(262145)}),[]);
 assert.deepEqual(parser.accept({Package:'a',Test:'TestX',Action:'fail'}),[]);assert.deepEqual(parser.finish(),[]);
});
test('JSON stream restores terminal output and retains split event identity',()=>{
 const stream=createGoTestJsonStream(),events=[
  {Package:'pkg',Test:'pass',Action:'output',Output:'    a_test.go:2: log\n'},
  {Package:'pkg',Test:'pass',Action:'pass'},
  {Package:'pkg',Test:'fail',Action:'output',Output:'    a_test.go:3: broken\n'},
  {Package:'pkg',Test:'fail',Action:'fail'}
 ].map(event=>JSON.stringify(event)+'\n').join('');
 const results=[];for(let i=0;i<events.length;i+=7)results.push(stream.write(events.slice(i,i+7)));
 results.push(stream.finish());assert.equal(results.map(x=>x.output).join(''),'    a_test.go:2: log\n    a_test.go:3: broken\n');
 assert.deepEqual(results.flatMap(x=>x.diagnostics),[{package:'pkg',test:'fail',file:'a_test.go',line:3,message:'broken'}]);
});
test('malformed or incomplete transport is displayed and never fabricates failure evidence',()=>{
 const stream=createGoTestJsonStream();assert.deepEqual(stream.write('non-json stderr\n'),{output:'non-json stderr\n',diagnostics:[],degraded:true});
 assert.deepEqual(stream.write('{"Package":"a"'),{output:'',diagnostics:[],degraded:true});
 assert.deepEqual(stream.finish(),{output:'{"Package":"a"',diagnostics:[],degraded:true});
});
test('real Go JSON distinguishes failed subtest output from passing and skipped logs',{skip:!process.env.YNX_TEST_REAL_GO_ROOT,timeout:30000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'ynx-go-json-'));
 try{
  await writeFile(join(root,'sample_test.go'),`package sample\nimport "testing"\nfunc TestPass(t *testing.T){ t.Log("passing log") }\nfunc TestSkip(t *testing.T){ t.Skip("skipping log") }\nfunc TestParent(t *testing.T){ t.Run("bad",func(t *testing.T){ t.Error("broken result") }); t.Run("good",func(t *testing.T){ t.Log("child pass") }) }\n`);
  const result=spawnSync(join(process.env.YNX_TEST_REAL_GO_ROOT,'bin','go'),['test','-json','-count=1','.'],{cwd:root,encoding:'utf8',env:{...process.env,GO111MODULE:'off',GOTOOLCHAIN:'local',GOPROXY:'off',GOSUMDB:'off',GOMAXPROCS:'2'}});
  assert.equal(result.status,1,result.stderr);const parser=createGoTestJsonStream(),diagnostics=[];let terminal='';
  for(let offset=0;offset<result.stdout.length;offset+=37){const part=parser.write(result.stdout.slice(offset,offset+37));terminal+=part.output;diagnostics.push(...part.diagnostics);}
  const end=parser.finish();terminal+=end.output;diagnostics.push(...end.diagnostics);assert.equal(end.degraded,false);
  assert.match(terminal,/--- PASS: TestPass/);assert.match(terminal,/--- SKIP: TestSkip/);assert.match(terminal,/--- FAIL: TestParent\/bad/);
  assert.equal(diagnostics.length,1);assert.equal(diagnostics[0].test,'TestParent/bad');assert.equal(diagnostics[0].file,'sample_test.go');assert.equal(diagnostics[0].line,5);assert.equal(diagnostics[0].message,'broken result');
 }finally{await rm(root,{recursive:true,force:true});}
});
