import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, realpath, readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import vm from 'node:vm';
const require = createRequire(new URL('../package.json', import.meta.url));
require('reflect-metadata');
const URI = require('@theia/core/lib/common/uri').default;
const { ProblemMatcherRegistry } = require('@theia/task/lib/browser/task-problem-matcher-registry');
const { AbstractLineMatcher } = require('@theia/task/lib/node/task-abstract-line-matcher');
const { FileLocationKind } = require('@theia/task/lib/common/problem-matcher-protocol');
const { install } = require('../ynx-workbench/lib/go-diagnostic-path');
const metadata = JSON.parse(await readFile(new URL('../../../native/ynx-go/package.json', import.meta.url)));
const contribution = metadata.contributes.problemMatchers.find(item => item.name === 'ynx-go-compile');
const source = await readFile(require.resolve('@theia/task/lib/browser/task-service'),'utf8');
const method = source.slice(source.indexOf('    async resolveProblemMatchers(task, customizationObject) {'),source.indexOf('    async getTaskCustomization(task) {')).trim();
const taskServicePrototype = vm.runInNewContext(`({${method}})`, { uri_1:{default:URI} });
install(taskServicePrototype, URI, FileLocationKind);
async function fixture(root, target) {
 const service = Object.create(taskServicePrototype), registry = new ProblemMatcherRegistry();
 const shared = await registry.getProblemMatcherFromContribution(contribution);
 registry.matchers.set(shared.name, shared); registry.onReady = async () => {};
 service.problemMatcherRegistry = registry;
 service.variableResolverService = { resolve: async () => root };
 const scope = URI.fromFilePath(root).toString();
 let current = scope;
 const listeners=new Set();
 service.workspaceService = { tryGetRoots: () => [{ resource: new URI(current) }], onWorkspaceChanged:fn=>{listeners.add(fn);return{dispose:()=>listeners.delete(fn)};} };
 const task = { type:'ynx-go', stage:'build', target, _scope:scope, options:{cwd:target==='.'?root:join(root,...target.split('/'))} };
 return { service, task, shared, switchProject:next=>{current=next;for(const fn of listeners)fn();}, resolve:()=>service.resolveProblemMatchers(task,{problemMatcher:['$ynx-go-compile']}) };
}
test('Go diagnostics bind the original package directory without mutating the shared matcher',async()=>{
 const root='/tmp/YNX project ${literal} 中',line='./main.go';
 for(const target of ['.','pkg space/${literal}/中文']) {
  const f=await fixture(root,target),[matched]=await f.resolve();
  assert.equal(matched.filePrefix,f.task.options.cwd);assert.equal(f.shared.filePrefix,root);
  assert.equal(new AbstractLineMatcher(matched).getResource(line,matched).path.toString(),join(f.task.options.cwd,'main.go'));
 }
});
test('Go diagnostic binding refuses a changed project or task directory',async()=>{
 const root='/tmp/original-project',f=await fixture(root,'pkg');
 let release;const gate=new Promise(resolve=>{release=resolve;}),started=new Promise(resolve=>{f.service.variableResolverService.resolve=async()=>{resolve();await gate;return root;};});
 const pending=f.resolve();await started;f.switchProject(URI.fromFilePath('/tmp/other-project').toString());release();await assert.rejects(pending,/diagnostic directory could not be confirmed/);
 const g=await fixture(root,'pkg');g.task.options.cwd='/tmp/other-project';await assert.rejects(g.resolve(),/diagnostic directory could not be confirmed/);
});
test('Go diagnostic binding rejects switching away and back during matcher resolution',async()=>{
 const root='/tmp/original-project',f=await fixture(root,'pkg');let release;
 const gate=new Promise(resolve=>{release=resolve;}),started=new Promise(resolve=>{f.service.variableResolverService.resolve=async()=>{resolve();await gate;return root;};});
 const pending=f.resolve();await started;f.switchProject(URI.fromFilePath('/tmp/other-project').toString());f.switchProject(f.task._scope);release();await assert.rejects(pending,/diagnostic directory could not be confirmed/);
});
test('concurrent Go tasks keep separate matcher directories and other tasks remain unchanged',async()=>{
 const root='/tmp/parallel-project',a=await fixture(root,'a'),b=await fixture(root,'b');
 b.service.problemMatcherRegistry=a.service.problemMatcherRegistry;
 const [[first],[second]]=await Promise.all([a.resolve(),b.resolve()]);
 assert.equal(first.filePrefix,join(root,'a'));assert.equal(second.filePrefix,join(root,'b'));assert.notEqual(first,second);
 assert.notEqual(first.owner,second.owner);const [again]=await a.resolve();assert.equal(again.owner,first.owner);
 const otherProject=await fixture('/tmp/another-project','a'),[otherOwner]=await otherProject.resolve();assert.notEqual(otherOwner.owner,first.owner);
 const other={...a.task,type:'other-task'},[unrelated]=await a.service.resolveProblemMatchers(other,{problemMatcher:['$ynx-go-compile']});
 assert.equal(unrelated.filePrefix,root);
});
test('Theia plugin task conversion retains the Go package cwd for the matcher',async()=>{
 const types=require('@theia/plugin-ext/lib/plugin/types-impl'),converter=require('@theia/plugin-ext/lib/plugin/type-converters');
 const root='/tmp/project with spaces',f=await fixture(root,'pkg'),definition={type:'ynx-go',stage:'build',target:'pkg',runId:'original'};
 const task=new types.Task(definition,{uri:URI.fromFilePath(root)},'Go','YNX Go',new types.ProcessExecution('/bin/go',['build','.'],{cwd:join(root,'pkg')}),['$ynx-go-compile']);
 const dto=converter.fromTask(task);assert.equal(dto.options.cwd,join(root,'pkg'));assert.equal(dto.scope,f.task._scope);assert.deepEqual(dto.problemMatcher,['$ynx-go-compile']);
 const matched=await f.service.resolveProblemMatchers({...dto,_scope:dto.scope},{problemMatcher:dto.problemMatcher});assert.equal(matched[0].filePrefix,join(root,'pkg'));
});
test('rebuilding one Go package keeps another package compiler problems',{skip:!process.env.YNX_TEST_REAL_GO_ROOT,timeout:30000},async()=>{
 await import('./python-terminal-test-fixture.mjs');
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-go-owner-')));try{
  const problems=new (require('@theia/markers/lib/browser/problem/problem-manager').ProblemManager)(),matchers=[];
  for(const target of ['first','second']){
   const dir=join(root,target);await mkdir(dir);await writeFile(join(dir,'main.go'),'package main\nfunc main(){ missing() }\n');
   const f=await fixture(root,target),[matcher]=await f.resolve(),go=join(process.env.YNX_TEST_REAL_GO_ROOT,'bin','go');
   const result=spawnSync(go,['build','.'],{cwd:dir,encoding:'utf8',env:{...process.env,GO111MODULE:'off',GOTOOLCHAIN:'local',GOPROXY:'off',GOSUMDB:'off',GOMAXPROCS:'2'}});assert.equal(result.status,1,result.stderr);
   const found=result.stderr.split(/\r?\n/).map(line=>new RegExp(contribution.pattern.regexp).exec(line)).find(Boolean);assert.ok(found,result.stderr);
   const resource=new AbstractLineMatcher(matcher).getResource(found[contribution.pattern.file],matcher);problems.setMarkers(resource,matcher.owner,[{message:found[contribution.pattern.message],severity:1,range:{start:{line:1,character:0},end:{line:1,character:1}}}]);matchers.push(matcher);
  }
  const start=source.indexOf('    async removeProblemMarkers(option) {'),end=source.indexOf('    /**',start),{removeProblemMarkers}=vm.runInNewContext(`({${source.slice(start,end).trim()}})`,{uri_1:{default:URI}});
  await removeProblemMarkers.call({problemManager:problems},{customization:{problemMatcher:[matchers[0]]}});
  assert.deepEqual(problems.findMarkers().map(marker=>marker.uri),[URI.fromFilePath(join(root,'second','main.go')).toString()]);
  await removeProblemMarkers.call({problemManager:problems},{customization:{problemMatcher:[matchers[1]]}});assert.equal(problems.findMarkers().length,0);
 }finally{await rm(root,{recursive:true,force:true});}
});
test('real Go compiler diagnostics select the nested file when root has the same name',{skip:!process.env.YNX_TEST_REAL_GO_ROOT,timeout:30000},async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'ynx-go-problem-')));try{
  const pkg=join(root,'pkg space ${literal} 中文');await mkdir(pkg);await writeFile(join(root,'main.go'),'package main\nfunc main() { missing() }\n');await writeFile(join(pkg,'main.go'),'package main\nfunc main() { missing() }\n');
  for(const [target,cwd] of [['.',root],['pkg space ${literal} 中文',pkg]]){
   const f=await fixture(root,target),[matched]=await f.resolve();
   const go=join(process.env.YNX_TEST_REAL_GO_ROOT,'bin','go');const result=spawnSync(go,['build','.'],{cwd,encoding:'utf8',env:{...process.env,GO111MODULE:'off',GOTOOLCHAIN:'local',GOPROXY:'off',GOSUMDB:'off',GOMAXPROCS:'2'}});
   assert.equal(result.status,1,result.stderr);const found=result.stderr.split(/\r?\n/).map(line=>new RegExp(contribution.pattern.regexp).exec(line)).find(Boolean);assert.ok(found,result.stderr);
   const resource=new AbstractLineMatcher(matched).getResource(found[contribution.pattern.file],matched);
   assert.equal(resource.path.toString(),join(cwd,'main.go'));assert.equal(found[contribution.pattern.line],'2');assert.equal(found[contribution.pattern.column],'15');
  }
 }finally{await rm(root,{recursive:true,force:true});}
});
