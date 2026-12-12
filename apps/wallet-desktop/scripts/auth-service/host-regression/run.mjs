// Offline PUBLIC lexical controls only. Leave the staged SDK and its prior
// tests in place. Never ship the new test tree as an admitted runtime.
import {cpSync,constants,lstatSync,mkdirSync,realpathSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {execFileSync,spawnSync} from 'node:child_process';
import {check,sha,file,inventory} from '../commissioning/stage.mjs';

const expected='a0d01ce93d3436210eb0152cb6ffc8709aa104985c35eafbe9ef9477f32c3943';
const updated='96912dccab9ae7ed2008bb00b776a7910a354dfa89ed18a12fde0ae9c334075a';
const delta='a356d234b83e3d5ed3378958b08fbaca9643603cea8dc840352c5a41660f6b82';
const suites=[
  'original-wallet-runtime-observer-daemon-lifecycle',
  'original-private-service-launcher',
  'original-wallet-service-private-dispatch',
  'r14-private-dispatch-intake',
  'original-auth-identity-private-joint-registration',
].map(name=>'test/'+name+'.test.mjs');
check(process.argv.length===4&&process.execArgv.includes('--no-addons')&&
  process.platform==='darwin'&&process.versions.node==='26.7.0'&&process.versions.openssl==='3.6.4',
  'EXPECTED_HOST_AND_NEW_PRIVATE_OUTPUT');
const [host,dest]=process.argv.slice(2);
const parent=dirname(dest),parentStat=lstatSync(parent);
check(realpathSync(host)===host&&resolve(dest)===dest&&!dest.startsWith(host+'/')&&
  realpathSync(parent)===parent&&parentStat.isDirectory()&&parentStat.uid===process.getuid()&&
  !(parentStat.mode&0o077),'NEW_PRIVATE_OUTPUT_REQUIRED');
const source=join(host,'packages/wallet-auth'),copy=join(dest,'packages/wallet-auth');
const patch=file(join(import.meta.dirname,'service-tests.patch'));
check(sha(patch)===delta,'TEST_EDIT_CHANGED');
check(inventory(source).digest===expected,'SOURCE_GRAPH_MISMATCH');
mkdirSync(dest,{mode:0o700});
mkdirSync(dirname(copy),{mode:0o700});
cpSync(source,copy,{recursive:true,force:false,errorOnExist:true,mode:constants.COPYFILE_FICLONE});
check(inventory(copy).digest===expected,'COPIED_GRAPH_MISMATCH');
const options={cwd:copy,env:{PATH:'/usr/bin:/bin',HOME:dest,LANG:'en_US.UTF-8',GIT_CONFIG_NOSYSTEM:'1'},
  encoding:'utf8',timeout:30000,maxBuffer:8*1024*1024};
for(const phase of [['--check'],[]]){
  execFileSync('/usr/bin/git',['apply','--no-index','--whitespace=error',...phase,'-'],{...options,input:patch});
}
check(inventory(copy).digest===updated,'ASSEMBLY_GRAPH_MISMATCH');
const args=['--no-addons','--test','--test-concurrency=1','--test-reporter=tap',...suites];
const result=spawnSync(process.execPath,args,options);
const log=result.stdout??'';
const write=(name,raw)=>writeFileSync(join(dest,name),raw,{flag:'wx',mode:0o600});
write('tests.tap',log);
write('stderr.log',result.stderr??'');
check(inventory(source).digest===expected&&inventory(copy).digest===updated,'GRAPH_CHANGED');
const summary={scope:'isolated-lexical-tests-only',expected,updated,delta,args,status:result.status,
  signal:result.signal,logSha256:sha(log),nativeLoaded:false,admitted:false};
write('RUN.json',JSON.stringify(summary,null,2)+'\n');
console.log(JSON.stringify(summary));
if(result.error)throw result.error;
check(result.status===0&&/^# tests 88$/m.test(log)&&/^# pass 88$/m.test(log)&&
  /^# fail 0$/m.test(log)&&/^# skipped 0$/m.test(log)&&/^# todo 0$/m.test(log),'TEST_FAILURE_SEE_TAP');
