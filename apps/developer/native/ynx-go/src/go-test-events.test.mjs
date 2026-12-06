import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const {createGoTestEvents,createGoTestJsonStream}=createRequire(import.meta.url)('./go-test-events.cjs');
function admittedParserTestGo() {
 const go=join(process.env.YNX_TEST_REAL_GO_ROOT,'bin',process.platform==='win32'?'go.exe':'go');
 const version=spawnSync(go,['version'],{encoding:'utf8',timeout:5000});if(version.error)throw version.error;
 assert.equal(version.status,0,version.stderr);assert.match(version.stdout.trim(),/^go version go1\.25\.7 (?:darwin|linux|windows)\/(?:arm64|amd64)$/);return go;
}
test('official Go parser checks example candidate identities and ambiguous snapshots',{skip:!process.env.YNX_TEST_REAL_GO_ROOT,timeout:60000},()=>{
 const go=admittedParserTestGo(),helper=fileURLToPath(new URL('./example-location-helper.go',import.meta.url)),cases=fileURLToPath(new URL('./example-location-helper_test.go',import.meta.url));
 const result=spawnSync(go,['test','-p=2','-count=1',helper,cases],{encoding:'utf8',timeout:55000,env:{...process.env,GO111MODULE:'off',GOTOOLCHAIN:'local',GOPROXY:'off',GOSUMDB:'off',GOMAXPROCS:'2'}});
 if(result.error)throw result.error;assert.equal(result.status,0,result.stderr||result.stdout);
});
test('official Go parser helper exposes a candidate without reading project files',{skip:!process.env.YNX_TEST_REAL_GO_ROOT,timeout:60000},()=>{
 const go=admittedParserTestGo(),helper=fileURLToPath(new URL('./example-location-helper.go',import.meta.url));
 const request={name:'ExampleValue',files:[{path:join(tmpdir(),'unopened_example_test.go'),text:'package sample\n// ExampleValue is a comment\nfunc ExampleValue() {\n// Output:\n}\n'}]};
 const result=spawnSync(go,['run',helper],{input:JSON.stringify(request),encoding:'utf8',timeout:55000,env:{...process.env,GO111MODULE:'off',GOTOOLCHAIN:'local',GOPROXY:'off',GOSUMDB:'off',GOMAXPROCS:'2'}});
 if(result.error)throw result.error;assert.equal(result.status,0,result.stderr);assert.deepEqual(JSON.parse(result.stdout),{status:'candidate',path:request.files[0].path,line:3});
});
test('example candidate eligibility agrees with real Go test discovery',{skip:!process.env.YNX_TEST_REAL_GO_ROOT,timeout:60000},async t=>{
 const go=admittedParserTestGo(),dir=await mkdtemp(join(tmpdir(),'ynx-go-example-discovery-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=join(dir,'example_test.go'),text='package sample\nfunc Ignored() {}\nfunc Value() {}\nfunc ExampleIgnored() {}\nfunc ExampleValue() {\n// Output:\n}\n';await writeFile(file,text);
 const env={...process.env,GO111MODULE:'off',GOTOOLCHAIN:'local',GOPROXY:'off',GOSUMDB:'off',GOMAXPROCS:'2'};
 const discovered=spawnSync(go,['test','-p=2','-list','^Example'],{cwd:dir,encoding:'utf8',timeout:55000,env});if(discovered.error)throw discovered.error;assert.equal(discovered.status,0,discovered.stderr);assert.match(discovered.stdout,/^ExampleValue$/m);assert.doesNotMatch(discovered.stdout,/^ExampleIgnored$/m);
 const helper=fileURLToPath(new URL('./example-location-helper.go',import.meta.url));
 for(const [name,status] of [['ExampleIgnored','missing'],['ExampleValue','candidate']]) { const result=spawnSync(go,['run',helper],{input:JSON.stringify({name,files:[{path:file,text}]}),encoding:'utf8',timeout:55000,env});if(result.error)throw result.error;assert.equal(result.status,0,result.stderr);assert.equal(JSON.parse(result.stdout).status,status); }
});
test('failed Go examples without a source location mark diagnostics incomplete',()=>{
 const parser=createGoTestEvents(),event=(action,output)=>parser.accept({Package:'pkg',Test:'ExampleValue',Action:action,Output:output});
 event('output','--- FAIL: ExampleValue (0.00s)\ngot:\nactual\nwant:\nexpected\n');assert.deepEqual(event('fail'),[]);assert.equal(parser.degraded,true);
 for(const action of ['pass','skip']){const other=createGoTestEvents();other.accept({Package:'pkg',Test:'ExampleValue',Action:'output',Output:'got:\nactual\nwant:\nexpected\n'});other.accept({Package:'pkg',Test:'ExampleValue',Action:action});assert.equal(other.degraded,false);}
});
test('failed Go example output that resembles a source diagnostic is not a marker',()=>{
 const parser=createGoTestEvents();parser.accept({Package:'pkg',Test:'ExampleValue',Action:'output',Output:'--- FAIL: ExampleValue (0.00s)\ngot:\nheader\n    /project/sample_test.go:9: ordinary output\nwant:\nexpected\n'});
 assert.deepEqual(parser.accept({Package:'pkg',Test:'ExampleValue',Action:'fail'}),[]);assert.equal(parser.degraded,true);
});
test('failed Go example output resembling a panic is not inferred as a source location',()=>{
 const parser=createGoTestEvents();parser.accept({Package:'pkg',Test:'ExampleValue',Action:'output',Output:'got:\npanic: printed\n\ngoroutine 1 [running]:\n\t/project/sample_test.go:9 +0x2\nwant:\nexpected\n'});
 assert.deepEqual(parser.accept({Package:'pkg',Test:'ExampleValue',Action:'fail'}),[]);assert.equal(parser.degraded,true);
});
test('an unfinished Go example cannot turn its printed panic text into a package marker',()=>{
 const parser=createGoTestEvents();parser.accept({Package:'pkg',Test:'ExampleValue',Action:'output',Output:'panic: printed\n\ngoroutine 1 [running]:\n\t/project/sample_test.go:9 +0x2\n'});
 assert.deepEqual(parser.accept({Package:'pkg',Action:'fail'}),[]);assert.equal(parser.degraded,true);
});
test('a failed test keeps multiline output with its original location',()=>{
 const parser=createGoTestEvents(),output='    /project/a_test.go:4: first\n        second\n        /project/not_a_location.go:999: example text\n    /project/b_test.go:9: another failure\n';
 parser.accept({Package:'pkg',Test:'TestMulti',Action:'output',Output:output});
 assert.deepEqual(parser.accept({Package:'pkg',Test:'TestMulti',Action:'fail'}),[
  {package:'pkg',test:'TestMulti',file:'/project/a_test.go',line:4,message:'first\nsecond\n/project/not_a_location.go:999: example text'},
  {package:'pkg',test:'TestMulti',file:'/project/b_test.go',line:9,message:'another failure'},
 ]);
 const passing=createGoTestEvents();passing.accept({Package:'pkg',Test:'TestLog',Action:'output',Output:output});assert.deepEqual(passing.accept({Package:'pkg',Test:'TestLog',Action:'pass'}),[]);
});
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
test('overflow in one test retains another test and allows later tests to complete',()=>{
 const parser=createGoTestEvents(),event=(name,action,output)=>parser.accept({Package:'pkg',Test:name,Action:action,Output:output});
 event('other','output','    other_test.go:4: retained\n');event('flood','output','x'.repeat(262145));assert.equal(parser.degraded,true);
 assert.deepEqual(event('other','fail'),[{package:'pkg',test:'other',file:'other_test.go',line:4,message:'retained'}]);
 assert.deepEqual(event('flood','fail'),[]);event('later','output','    later_test.go:7: later\n');
 assert.deepEqual(event('later','fail'),[{package:'pkg',test:'later',file:'later_test.go',line:7,message:'later'}]);
});
test('too many active tests preserve known identities and resume only after they end',()=>{
 const parser=createGoTestEvents(),event=(name,action,output)=>parser.accept({Package:'pkg',Test:name,Action:action,Output:output});
 for(let i=0;i<256;i++)event('t'+i,'output',`    t${i}_test.go:4: failure\n`);
 event('untracked','output','    untracked_test.go:1: ignored\n');assert.equal(parser.degraded,true);
 assert.deepEqual(event('t0','fail'),[{package:'pkg',test:'t0',file:'t0_test.go',line:4,message:'failure'}]);
 event('new','output','    new_test.go:1: ignored while saturated\n');assert.deepEqual(event('new','fail'),[]);
 for(let i=1;i<256;i++)event('t'+i,'pass');event('later','output','    later_test.go:8: retained\n');
 assert.deepEqual(event('later','fail'),[{package:'pkg',test:'later',file:'later_test.go',line:8,message:'retained'}]);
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
test('a malformed transport does not resume diagnostic attribution later',()=>{
 const stream=createGoTestJsonStream(),events=[{Package:'pkg',Test:'bad',Action:'output',Output:'    x_test.go:1: not proven\n'},{Package:'pkg',Test:'bad',Action:'fail'}];
 assert.equal(stream.write('not json\n').degraded,true);const result=stream.write(events.map(event=>JSON.stringify(event)+'\n').join(''));
 assert.equal(result.degraded,true);assert.deepEqual(result.diagnostics,[]);assert.match(result.output,/not proven/);stream.finish();
});
test('panic stack locations require a failed test and a goroutine stack',()=>{
 const parser=createGoTestEvents(),event=(name,action,output)=>parser.accept({Package:'pkg',Test:name,Action:action,Output:output});
 const stack='panic: broken\n\ngoroutine 4 [running]:\nsample.TestBad()\n\t/project/sample_test.go:7 +0x2c\n';
 event('pass','output',stack);assert.deepEqual(event('pass','pass'),[]);
 event('text','output','panic: just text\n\t/project/sample_test.go:8 +0x2c\n');assert.deepEqual(event('text','fail'),[]);
 event('bad','output',stack);assert.deepEqual(event('bad','fail'),[{package:'pkg',test:'bad',file:'/project/sample_test.go',line:7,message:'panic: broken (inferred from output; verify location)'}]);
});
test('panic locations come only from the panic goroutine, not unrelated earlier or later stacks',()=>{
 const parser=createGoTestEvents(),event=(action,output)=>parser.accept({Package:'pkg',Test:'bad',Action:action,Output:output});
 event('output','\t/project/before.go:2 +0x1\npanic: broken\n\ngoroutine 4 [running]:\nsample.Bad()\n\t/project/bad_test.go:7 +0x2c\n\ngoroutine 9 [sleep]:\nsample.Other()\n\t/project/other.go:12 +0x10\n');
 assert.deepEqual(event('fail'),[{package:'pkg',test:'bad',file:'/project/bad_test.go',line:7,message:'panic: broken (inferred from output; verify location)'}]);
});
test('package failure reports an unfinished panic stack without claiming a test outcome',()=>{
 const parser=createGoTestEvents(),stack='panic: child crash\n\ngoroutine 9 [running]:\nsample.child()\n\t/project/sample_test.go:7 +0x2c\ncreated by sample.TestChild\n\t/project/sample_test.go:7 +0x20\n';
 assert.deepEqual(parser.accept({Package:'pkg',Test:'TestChild',Action:'output',Output:stack}),[]);
 assert.deepEqual(parser.accept({Package:'pkg',Action:'fail'}),[{package:'pkg',test:'Go test process',file:'/project/sample_test.go',line:7,message:'panic: child crash (inferred from output; verify location)'}]);
});
test('a package initialization panic is located before any test starts',()=>{
 const parser=createGoTestEvents(),stack='panic: initialization failed\n\ngoroutine 1 [running]:\nsample.init.0()\n\t/project/value.go:2 +0x20\n';
 for(const line of stack.match(/[^\n]*\n/g))assert.deepEqual(parser.accept({Package:'pkg',Action:'output',Output:line}),[]);
 assert.deepEqual(parser.accept({Package:'pkg',Action:'fail'}),[{package:'pkg',test:'Go test process',file:'/project/value.go',line:2,message:'panic: initialization failed (inferred from output; verify location)'}]);
});
test('package output from before a test starts is discarded once a test runs',()=>{
 const parser=createGoTestEvents(),stack='panic: not a panic\n\ngoroutine 1 [running]:\n\t/project/fake.go:2 +0x20\n';
 parser.accept({Package:'pkg',Action:'output',Output:stack});parser.accept({Package:'pkg',Test:'TestWorks',Action:'run'});
 parser.accept({Package:'pkg',Test:'TestWorks',Action:'pass'});assert.deepEqual(parser.accept({Package:'pkg',Action:'fail'}),[]);
});
test('package initialization output cannot create diagnostics for a passing or skipped package',()=>{
 for(const action of ['pass','skip']){const parser=createGoTestEvents();parser.accept({Package:'pkg',Action:'output',Output:'panic: printed\n\ngoroutine 1 [running]:\n\t/project/fake.go:2 +0x20\n'});assert.deepEqual(parser.accept({Package:'pkg',Action:action}),[]);}
});
test('oversized initialization output is abandoned without affecting another package',()=>{
 const parser=createGoTestEvents();parser.accept({Package:'large',Action:'output',Output:'x'.repeat(262145)});
 assert.equal(parser.degraded,true);assert.deepEqual(parser.accept({Package:'large',Action:'fail'}),[]);
 parser.accept({Package:'other',Action:'output',Output:'panic: broken\n\ngoroutine 1 [running]:\n\t/project/other.go:3 +0x20\n'});
 assert.deepEqual(parser.accept({Package:'other',Action:'fail'}),[{package:'other',test:'Go test process',file:'/project/other.go',line:3,message:'panic: broken (inferred from output; verify location)'}]);
});
test('a passed test log containing panic-like text is not used for package failure',()=>{
 const parser=createGoTestEvents(),stack='panic: printed text\n\ngoroutine 1 [running]:\n\t/project/other.go:5 +0x1\n';
 parser.accept({Package:'pkg',Test:'TestPass',Action:'output',Output:stack});parser.accept({Package:'pkg',Test:'TestPass',Action:'pass'});
 assert.deepEqual(parser.accept({Package:'pkg',Action:'fail'}),[]);
});
test('a test-level panic is not duplicated by the following package failure',()=>{
 const parser=createGoTestEvents(),stack='panic: failed\n\ngoroutine 1 [running]:\n\t/project/x_test.go:5 +0x1\n';
 parser.accept({Package:'pkg',Test:'TestFail',Action:'output',Output:stack});assert.equal(parser.accept({Package:'pkg',Test:'TestFail',Action:'fail'}).length,1);
 assert.deepEqual(parser.accept({Package:'pkg',Action:'fail'}),[]);
});
test('package failure leaves an unrelated package test untouched',()=>{
 const parser=createGoTestEvents(),stack=file=>`panic: broken\n\ngoroutine 1 [running]:\n\t${file}:5 +0x1\n`;
 parser.accept({Package:'a',Test:'TestA',Action:'output',Output:stack('/project/a_test.go')});parser.accept({Package:'b',Test:'TestB',Action:'output',Output:stack('/project/b_test.go')});
 assert.deepEqual(parser.accept({Package:'a',Action:'fail'}).map(item=>item.file),['/project/a_test.go']);
 assert.deepEqual(parser.accept({Package:'b',Test:'TestB',Action:'fail'}).map(item=>item.file),['/project/b_test.go']);
});
test('post-test panic-like process output warns only on package failure and never invents a marker',()=>{
 for(const action of ['pass','skip','fail']){
  const parser=createGoTestEvents();parser.accept({Package:'pkg',Test:'TestOne',Action:'run'});parser.accept({Package:'pkg',Test:'TestOne',Action:'pass'});
  parser.accept({Package:'pkg',Action:'output',Output:'ordinary text\npan'});parser.accept({Package:'pkg',Action:'output',Output:'ic: printed or actual\n'});
  assert.deepEqual(parser.accept({Package:'pkg',Action:action}),[]);assert.equal(parser.degraded,action==='fail');
 }
 const parser=createGoTestEvents();parser.accept({Package:'pkg',Test:'TestOne',Action:'run'});parser.accept({Package:'pkg',Action:'output',Output:'ordinary failure output\n'});
 assert.deepEqual(parser.accept({Package:'pkg',Action:'fail'}),[]);assert.equal(parser.degraded,false);
});
test('runtime fatal text is incomplete only for failed packages and works across output chunks',()=>{
 for(const afterTest of [false,true])for(const action of ['pass','skip','fail']){
  const parser=createGoTestEvents();if(afterTest)parser.accept({Package:'pkg',Test:'TestOne',Action:'pass'});
  parser.accept({Package:'pkg',Action:'output',Output:'ordinary output\nfatal er'});parser.accept({Package:'pkg',Action:'output',Output:'ror: runtime problem\n'});
  assert.deepEqual(parser.accept({Package:'pkg',Action:action}),[]);assert.equal(parser.degraded,action==='fail');
 }
});
test('real Go Goexit deadlock after a test reports incomplete diagnostics',{skip:!process.env.YNX_TEST_REAL_GO_ROOT,timeout:60000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'ynx-go-post-test-fatal-')),file=join(root,'main_test.go');
 await writeFile(file,'package sample\nimport ("testing"; "runtime")\nfunc TestOne(t *testing.T) {}\nfunc TestMain(m *testing.M) { m.Run(); runtime.Goexit() }\n');
 const go=admittedParserTestGo(),result=spawnSync(go,['test','-timeout=2s','-json','-fullpath','.'],{cwd:root,encoding:'utf8',timeout:10000,env:{...process.env,GO111MODULE:'off',GOTOOLCHAIN:'local',GOPROXY:'off',GOSUMDB:'off',GOMAXPROCS:'2'}});
 if(result.error)throw result.error;assert.notEqual(result.status,0);const parser=createGoTestJsonStream(),parsed=parser.write(result.stdout),end=parser.finish();
 assert.match(parsed.output,/fatal error:/);assert.ok(parsed.degraded||end.degraded,'an unattributed runtime fatal failure must be reported as incomplete');
});
test('real Go runtime fatal failure after a test reports incomplete diagnostics',{skip:!process.env.YNX_TEST_REAL_GO_ROOT,timeout:20000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'ynx-go-post-test-fatal-')),file=join(root,'main_test.go');
 await writeFile(file,'package sample\nimport ("testing"; "sync")\nfunc TestOne(t *testing.T) {}\nfunc TestMain(m *testing.M) { m.Run(); var lock sync.Mutex; lock.Unlock() }\n');
 const go=admittedParserTestGo(),result=spawnSync(go,['test','-json','-fullpath','.'],{cwd:root,encoding:'utf8',timeout:15000,env:{...process.env,GO111MODULE:'off',GOTOOLCHAIN:'local',GOPROXY:'off',GOSUMDB:'off',GOMAXPROCS:'2'}});
 if(result.error)throw result.error;assert.notEqual(result.status,0);const parser=createGoTestJsonStream(),parsed=parser.write(result.stdout),end=parser.finish();
 assert.match(parsed.output,/fatal error:/);assert.ok(parsed.degraded||end.degraded,'an unattributed runtime fatal failure must be reported as incomplete');
});
test('real Go post-test process panic is reported or marked incomplete',{skip:!process.env.YNX_TEST_REAL_GO_ROOT,timeout:60000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'ynx-go-post-test-panic-')),file=join(root,'main_test.go');
 await writeFile(file,'package sample\nimport "testing"\nfunc TestOne(t *testing.T) {}\nfunc TestMain(m *testing.M) { m.Run(); panic("after tests") }\n');
 const go=admittedParserTestGo(),result=spawnSync(go,['test','-json','-fullpath','.'],{cwd:root,encoding:'utf8',timeout:55000,env:{...process.env,GO111MODULE:'off',GOTOOLCHAIN:'local',GOPROXY:'off',GOSUMDB:'off',GOMAXPROCS:'2'}});
 if(result.error)throw result.error;assert.notEqual(result.status,0);const parser=createGoTestJsonStream(),parsed=parser.write(result.stdout),end=parser.finish();
 assert.match(parsed.output,/panic: after tests/);assert.ok(parsed.diagnostics.some(item=>item.file===file)||parsed.degraded||end.degraded,'a failed process without a marker must be reported as incomplete');
});
test('real Go initialization panic is located from the original test JSON stream',{skip:!process.env.YNX_TEST_REAL_GO_ROOT,timeout:30000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'ynx-go-init-panic-'));
 try{
  await writeFile(join(root,'value.go'),'package sample\nfunc init() { panic("initialization failed") }\n');
  await writeFile(join(root,'value_test.go'),'package sample\nimport "testing"\nfunc TestValue(t *testing.T) {}\n');
  const result=spawnSync(join(process.env.YNX_TEST_REAL_GO_ROOT,'bin','go'),['test','-json','-count=1','.'],{cwd:root,encoding:'utf8',env:{...process.env,GO111MODULE:'off',GOTOOLCHAIN:'local',GOPROXY:'off',GOSUMDB:'off',GOMAXPROCS:'2'}});
  assert.equal(result.status,1,result.stderr);const stream=createGoTestJsonStream();let terminal='',diagnostics=[];
  for(let offset=0;offset<result.stdout.length;offset+=37){const part=stream.write(result.stdout.slice(offset,offset+37));terminal+=part.output;diagnostics.push(...part.diagnostics);}
  const end=stream.finish();terminal+=end.output;diagnostics.push(...end.diagnostics);
  assert.match(terminal,/panic: initialization failed/);assert.equal(end.degraded,false);
  assert.ok(diagnostics.some(item=>item.test==='Go test process' && item.file.endsWith('/value.go') && item.line===2 && item.message==='panic: initialization failed (inferred from output; verify location)'));
 }finally{await rm(root,{recursive:true,force:true});}
});
test('real Go output that imitates a panic remains explicitly unverified',{skip:!process.env.YNX_TEST_REAL_GO_ROOT,timeout:30000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'ynx-go-printed-stack-'));
 try{
  const file=join(root,'value.go'),printed=`panic: printed text\n\ngoroutine 1 [running]:\nsample.init.0()\n\t${file}:3 +0x20\n`;
  await writeFile(file,`package sample\nimport ("fmt"; "os")\nfunc init() { fmt.Print(${JSON.stringify(printed)}); os.Exit(1) }\n`);
  await writeFile(join(root,'value_test.go'),'package sample\nimport "testing"\nfunc TestValue(t *testing.T) {}\n');
  const result=spawnSync(join(process.env.YNX_TEST_REAL_GO_ROOT,'bin','go'),['test','-json','-count=1','.'],{cwd:root,encoding:'utf8',env:{...process.env,GO111MODULE:'off',GOTOOLCHAIN:'local',GOPROXY:'off',GOSUMDB:'off',GOMAXPROCS:'2'}});
  assert.equal(result.status,1,result.stderr);const stream=createGoTestJsonStream(),parsed=stream.write(result.stdout);stream.finish();
  assert.match(parsed.output,/panic: printed text/);
  assert.ok(parsed.diagnostics.some(item=>item.file===file&&item.line===3&&/inferred from output; verify location/.test(item.message)));
 }finally{await rm(root,{recursive:true,force:true});}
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
