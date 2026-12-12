// Local QA artifact consistency only. No certificate, publisher, Source,
// account approval or installed/runtime qualification is supplied here.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import childProcess from 'node:child_process';

const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const records=new WeakMap();
const EXECUTABLES=Object.freeze([
  'Contents/MacOS/ynx-network-qa','Contents/Helpers/ynx-network-helper',
  'Contents/Helpers/ynx-consensus-proof-verify','Contents/Helpers/ynx-network-task-worker',
  'Contents/Helpers/ynx-network-resource-monitor',
  'Contents/Helpers/YNX Network Consent.app/Contents/MacOS/ynx-network-native-consent',
]);
const NATIVE_APP='Contents/Helpers/YNX Network Consent.app';
const NATIVE_INFO=NATIVE_APP+'/Contents/Info.plist';
const CONFIG='Contents/Resources/qa-build.json';
const LAUNCHER_FILES=Object.freeze({helperSHA256:EXECUTABLES[1],proofSHA256:EXECUTABLES[2],
  resourceWorkerSHA256:EXECUTABLES[3],resourceMonitorSHA256:EXECUTABLES[4],
  nativeConsentSHA256:EXECUTABLES[5],nativeConsentInfoSHA256:NATIVE_INFO});
function fail(code,evidence){const error=new Error(code);error.code=code;error.evidence=evidence;throw error;}
function check(signal){if(signal?.aborted)fail('QA_BUNDLE_SEAL_CANCELLED');}
function options(value){if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>k!=='signal'))fail('QA_FIXED_ADHOC_SIGNER_ONLY');const signal=value.signal;if(signal!==undefined&&(!signal||typeof signal.aborted!=='boolean'||typeof signal.addEventListener!=='function'||typeof signal.removeEventListener!=='function'))fail('QA_ABORT_SIGNAL_REQUIRED');return value;}
function same(a,b){return ['dev','ino','mode','uid','nlink','size','mtimeNs','ctimeNs'].every(k=>a[k]===b[k]);}
function held(file,max=128*1024**2){
  if(!path.isAbsolute(file)||fs.realpathSync(file)!==file)fail('QA_BUNDLE_CANONICAL_FILE_REQUIRED',{file});
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{const before=fs.fstatSync(fd,{bigint:true});
    if(!before.isFile()||before.uid!==BigInt(process.getuid())||before.nlink!==1n||(before.mode&0o022n)!==0n||before.size>BigInt(max))fail('QA_BUNDLE_FILE_IDENTITY',{file});
    const bytes=fs.readFileSync(fd),after=fs.fstatSync(fd,{bigint:true}),named=fs.lstatSync(file,{bigint:true});
    if(!same(before,after)||!same(after,named)||BigInt(bytes.length)!==before.size)fail('QA_BUNDLE_FILE_CHANGED',{file});
    return bytes;
  }finally{fs.closeSync(fd);}
}
function buildApp(app){
  if(typeof app!=='string'||!path.isAbsolute(app)||path.basename(app)!=='YNX Network QA.app'||!/^\.network-qa-build-[A-Za-z0-9_-]+$/.test(path.basename(path.dirname(app))))fail('QA_OWNED_BUILD_APP_REQUIRED');
  for(const p of[path.dirname(app),app]){const st=fs.lstatSync(p);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&0o022)||fs.realpathSync(p)!==p)fail('QA_BUILD_DIRECTORY_IDENTITY');}
  if(fs.lstatSync(path.dirname(app)).mode&0o077)fail('QA_PRIVATE_STAGING_REQUIRED');
  return app;
}

// Read every file-backed section, rather than infer code identity from a
// signature display. Signature/link-edit bytes are not executable sections.
export function machoSections(bytes){
  if(bytes.length<32||bytes.readUInt32LE(0)!==0xfeedfacf||bytes.readUInt32LE(4)!==0x0100000c)fail('QA_ARM64_MACHO_REQUIRED');
  const count=bytes.readUInt32LE(16),size=bytes.readUInt32LE(20);if(count>4096||size>bytes.length-32)fail('QA_MACHO_COMMAND_BOUND');
  const end=32+size;let at=32;const out=[];
  const str=pos=>bytes.subarray(pos,pos+16).toString('utf8').replace(/\0.*$/s,'');
  for(let n=0;n<count;n++){
    if(at+8>end)fail('QA_MACHO_TRUNCATED');const command=bytes.readUInt32LE(at),length=bytes.readUInt32LE(at+4);
    if(length<8||length%8||length>end-at)fail('QA_MACHO_COMMAND_BOUND');
    if(command===0x19){if(length<72)fail('QA_MACHO_SEGMENT_BOUND');const sections=bytes.readUInt32LE(at+64);if(sections>4096||72+80*sections>length)fail('QA_MACHO_SECTION_BOUND');
      for(let i=0;i<sections;i++){const s=at+72+i*80,bytesLength=bytes.readBigUInt64LE(s+40),offset=bytes.readUInt32LE(s+48),flags=bytes.readUInt32LE(s+64);if([1,12,18].includes(flags&255))continue;
        if(bytesLength>BigInt(Number.MAX_SAFE_INTEGER)||bytesLength>BigInt(bytes.length)||offset+Number(bytesLength)>bytes.length)fail('QA_MACHO_SECTION_BOUND');
        out.push({segment:str(s+16),section:str(s),address:bytes.readBigUInt64LE(s+32).toString(),flags,bytes:Number(bytesLength),sha256:sha(bytes.subarray(offset,offset+Number(bytesLength)))});
      }
    }at+=length;
  }
  if(at!==end||!out.some(s=>s.section==='__text'&&s.bytes>0))fail('QA_MACHO_TEXT_REQUIRED');return out;
}
function unchangedSections(before,after,file){if(JSON.stringify(before)!==JSON.stringify(after))fail('QA_RUNTIME_SECTIONS_CHANGED',{file});}
function codesign(args,{signal}={}){
  check(signal);
  return new Promise((resolve,reject)=>{
    const began=Date.now();let cause,bytes=0,stdout='',stderr='',spawnError;
    const child=childProcess.spawn('/usr/bin/codesign',args,{stdio:['ignore','pipe','pipe']});
    const stop=code=>{cause??=code;child.kill('SIGKILL');},abort=()=>stop('QA_BUNDLE_SEAL_CANCELLED');
    signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
    const timer=setTimeout(()=>stop('QA_CODESIGN_TIMEOUT'),60000);
    for(const[stream,key]of[[child.stdout,'stdout'],[child.stderr,'stderr']])stream.on('data',raw=>{bytes+=raw.length;if(bytes>(1<<20)){stop('QA_CODESIGN_OUTPUT_BOUND');return;}if(key==='stdout')stdout+=raw;else stderr+=raw;});
    child.once('error',error=>{cause??='QA_CODESIGN_SPAWN_FAILED';spawnError=error.message;});
    child.once('close',(code,termination)=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);
      const evidence={command:'/usr/bin/codesign',args,code,signal:termination,stdout,stderr,spawnError,elapsedMs:Date.now()-began,originalCloseObserved:true};
      if(cause||code!==0||termination){const error=new Error(cause||'QA_CODESIGN_FAILED');error.code=cause||'QA_CODESIGN_FAILED';error.evidence=evidence;reject(error);}else resolve(evidence);
    });
  });
}
function state(record,phase){const s=records.get(record);if(!s)fail('QA_ORIGINAL_SEAL_RECORD_REQUIRED');if(s.first)throw s.first;if(s.phase!==phase)fail('QA_BUNDLE_SEQUENCE',{phase:s.phase,expected:phase});return s;}
function remember(s,error){s.first??=error;return error;}
function currentNative(s){buildApp(s.app);if(sha(held(path.join(s.app,EXECUTABLES[5])))!==s.nativeSHA||sha(held(path.join(s.app,NATIVE_INFO),65536))!==s.infoSHA)fail('QA_FINAL_NATIVE_PIN_CHANGED');}

export async function sealNestedConsent(app,value={}){
  options(value);check(value.signal);buildApp(app);
  const file=path.join(app,EXECUTABLES[5]),before=held(file),infoBefore=held(path.join(app,NATIVE_INFO),65536),sections=machoSections(before),commands=[];
  try{
    commands.push(await codesign(['--force','--sign','-','--timestamp=none',path.join(app,NATIVE_APP)],value));
    check(value.signal);buildApp(app);const after=held(file),infoAfter=held(path.join(app,NATIVE_INFO),65536);
    unchangedSections(sections,machoSections(after),EXECUTABLES[5]);if(sha(infoBefore)!==sha(infoAfter))fail('QA_NATIVE_INFO_CHANGED_DURING_SEAL');
    const record=Object.freeze({artifactDataOnly:true,nativeConsentSHA256:sha(after),nativeConsentInfoSHA256:sha(infoAfter)});
    records.set(record,{app,nativeSHA:sha(after),infoSHA:sha(infoAfter),preSealSHA:sha(before),nativeSections:sections,commands,phase:'native-sealed'});return record;
  }catch(error){error.bundleSealEvidence={commands,partialStagingPreserved:true,publisherSigned:false};throw error;}
}
export function helperConsentLinkerFlags(record){
  const s=state(record,'native-sealed');try{currentNative(s);s.fragment=`-X main.nativeConsentSHA256=${s.nativeSHA} -X main.nativeConsentInfoSHA256=${s.infoSHA}`;s.phase='helper-flags-issued';return s.fragment;}catch(error){throw remember(s,error);}
}
function occurrences(bytes,text){let count=0,at=0;const needle=Buffer.from(text);while((at=bytes.indexOf(needle,at))>=0){count++;at+=needle.length;}return count;}
export function assertHelperPinBindings(flags,nativeSHA,infoSHA){
  if(typeof flags!=='string'||![nativeSHA,infoSHA].every(v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)))fail('QA_HELPER_FINAL_NATIVE_BINDING_REQUIRED');
  for(const[key,expected]of[['nativeConsentSHA256',nativeSHA],['nativeConsentInfoSHA256',infoSHA]]){const matches=[...flags.matchAll(new RegExp(`(?:^|\\s)-X\\s+main\\.${key}=([^\\s]+)`,'g'))];if(matches.length!==1||matches[0][1]!==expected)fail('QA_HELPER_FINAL_NATIVE_BINDING_REQUIRED',{key});}
}
export function captureHelperBinding(record,helper,usedLinkerFlags){
  const s=state(record,'helper-flags-issued');try{
    currentNative(s);if(helper!==path.join(s.app,EXECUTABLES[1])||typeof usedLinkerFlags!=='string'||!usedLinkerFlags.includes(s.fragment))fail('QA_HELPER_FINAL_NATIVE_BINDING_REQUIRED');
    assertHelperPinBindings(usedLinkerFlags,s.nativeSHA,s.infoSHA);
    const raw=held(helper);s.helperSHA=sha(raw);s.phase='helper-bound';
    // Raw string counts are DATA observations only. They cannot establish a Go
    // variable value or authority, and never decide admission or success.
    s.helperBinding={helperSHA256:s.helperSHA,usedLinkerFlags,nativeConsentSHA256:s.nativeSHA,nativeConsentInfoSHA256:s.infoSHA,
      rawDigestObservation:{classification:'RAW_BINARY_DATA_ONLY',finalNativeOccurrences:occurrences(raw,s.nativeSHA),preSealNativeOccurrences:occurrences(raw,s.preSealSHA),compiledVariableValueVerified:false},artifactDataOnly:true};
    return Object.freeze({...s.helperBinding});
  }catch(error){throw remember(s,error);}
}
export function validateLauncherPins(app){
  const config=JSON.parse(held(path.join(app,CONFIG),65536));
  if(config.version!=='YNX-NETWORK-LOCAL-QA/v1'||!/^[a-f0-9]{40}$/.test(config.sourceRevision)||!/^qa-[a-f0-9]{16}$/.test(config.buildID))fail('QA_LAUNCHER_BUILD_IDENTITY');
  const checks=Object.entries(LAUNCHER_FILES).map(([key,file])=>({key,path:file,expectedSHA256:config[key],actualSHA256:sha(held(path.join(app,file)))}));
  if(checks.some(v=>typeof v.expectedSHA256!=='string'||!/^[a-f0-9]{64}$/.test(v.expectedSHA256)||v.expectedSHA256!==v.actualSHA256))fail('QA_LAUNCHER_PIN_MISMATCH',{checks});return{allSixMatch:true,checks};
}
function snapshot(app,signal){
  const files=[],executables=[];let totalBytes=0;
  function walk(dir){check(signal);for(const name of fs.readdirSync(dir).sort()){const file=path.join(dir,name),st=fs.lstatSync(file);if(st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&0o022))fail('QA_BUNDLE_NO_ALIASES');if(st.isDirectory()){walk(file);continue;}if(!st.isFile()||files.length>=256)fail('QA_BUNDLE_FILE_BOUND');const raw=held(file);totalBytes+=raw.length;if(totalBytes>1024**3)fail('QA_BUNDLE_SIZE_BOUND');const relative=path.relative(app,file);files.push({path:relative,bytes:raw.length,sha256:sha(raw)});if(EXECUTABLES.includes(relative))executables.push({path:relative,sha256:sha(raw),sections:machoSections(raw)});}}
  walk(app);if(executables.length!==EXECUTABLES.length)fail('QA_EXECUTABLE_SET_REQUIRED');return{files,executables,totalBytes};
}
export async function sealQABundle(record,value={}){
  options(value);check(value.signal);const s=state(record,'helper-bound');try{
    currentNative(s);if(sha(held(path.join(s.app,EXECUTABLES[1])))!==s.helperSHA)fail('QA_BOUND_HELPER_CHANGED');
    const pins=validateLauncherPins(s.app),config=JSON.parse(held(path.join(s.app,CONFIG),65536));
    if(config.nativeConsentSHA256!==s.nativeSHA||config.nativeConsentInfoSHA256!==s.infoSHA||config.helperSHA256!==s.helperSHA)fail('QA_CONFIG_HELPER_NATIVE_BINDING_MISMATCH');
    const before=snapshot(s.app,value.signal);s.phase='outer-selected';
    s.commands.push(await codesign(['--force','--sign','-','--timestamp=none',s.app],value));
    s.commands.push(await codesign(['--verify','--deep','--strict','--verbose=4',s.app],value));
    check(value.signal);currentNative(s);const after=snapshot(s.app,value.signal),runtime=[];
    for(const old of before.executables){const next=after.executables.find(v=>v.path===old.path);if(!next)fail('QA_EXECUTABLE_REMOVED');unchangedSections(old.sections,next.sections,old.path);if(old.path!==EXECUTABLES[0]&&old.sha256!==next.sha256)fail('QA_PROTECTED_HELPER_BYTES_CHANGED',{path:old.path});runtime.push({path:old.path,beforeSHA256:old.sha256,afterSHA256:next.sha256,wholeFileUnchanged:old.sha256===next.sha256,allFileBackedSectionsUnchanged:true,sections:old.sections});}
    const old=new Map(before.files.map(v=>[v.path,v]));if(before.files.some(v=>!after.files.some(n=>n.path===v.path)))fail('QA_BUNDLE_FILE_REMOVED');
    const changed=after.files.filter(v=>!old.has(v.path)||old.get(v.path).sha256!==v.sha256),allowed=new Set([EXECUTABLES[0],'Contents/_CodeSignature/CodeResources']);if(changed.some(v=>!allowed.has(v.path)))fail('QA_OUTER_UNEXPECTED_CHANGE',{changed});
    const finalPins=validateLauncherPins(s.app);s.phase='complete';
    return{schema:'YNX-NETWORK-LOCAL-QA-SEAL/v1',commands:s.commands,nestedConsent:{preSealSHA256:s.preSealSHA,finalSHA256:s.nativeSHA,infoSHA256:s.infoSHA,allFileBackedSectionsUnchanged:true},helperBinding:s.helperBinding,before,after,runtime,changedByOuterSeal:changed,launcherPins:finalPins,strictDeepVerified:true,localAdhocOnly:true,publisherSigned:false,notarized:false,installed:false,RootAdmission:false,SourceAdmission:false};
  }catch(error){remember(s,error);error.bundleSealEvidence={commands:s.commands,helperBinding:s.helperBinding,partialStagingPreserved:true,publisherSigned:false};throw error;}
}
