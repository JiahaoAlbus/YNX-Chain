import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
export const hardhatArtifactsPath='./artifacts/hardhat';
const namespace=hardhatArtifactsPath.slice(2);
const markerName='.ynx-hardhat-output.json';
const markerValue={schema:'ynx-hardhat-output/v1',namespace};
function tracked(root,relative){return execFileSync('git',['-C',root,'ls-files','-z','--',relative],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).split('\0').filter(Boolean);}
function info(p){try{return fs.lstatSync(p);}catch(e){if(e.code==='ENOENT')return null;throw e;}}
function regularDirectory(p){const s=info(p);if(s&&(!s.isDirectory()||s.isSymbolicLink()))throw Error('Hardhat output requires an owned regular directory: '+p);}

// Hardhat owns and may remove its complete artifacts directory. Never give it
// the shared artifacts root, tracked evidence, a link, or an unclaimed directory.
export function prepareHardhatOutput(root=process.cwd()){
 root=path.resolve(root);const base=path.join(root,'artifacts'),managed=path.join(root,namespace),marker=path.join(base,markerName);
 regularDirectory(base);regularDirectory(managed);
 if(tracked(root,namespace).length)throw Error('tracked inputs inside managed Hardhat output; refusing build');
 fs.mkdirSync(base,{recursive:true,mode:0o700});
 const m=info(marker);
 if(m){
  if(!m.isFile()||m.isSymbolicLink()||JSON.stringify(JSON.parse(fs.readFileSync(marker,'utf8')))!==JSON.stringify(markerValue))throw Error('Hardhat output ownership marker differs');
 }else{
  if(info(managed))throw Error('existing Hardhat output is unclaimed; refusing to clean it');
  fs.writeFileSync(marker,JSON.stringify(markerValue)+'\n',{flag:'wx',mode:0o600});
 }
 return {root,base,managed};
}

function treeContents(directory){
 const rows=[];
 function walk(dir,relative=''){
  for(const name of fs.readdirSync(dir).sort()){
   const p=path.join(dir,name),key=path.join(relative,name),s=fs.lstatSync(p);
   if(s.isSymbolicLink()||(!s.isDirectory()&&!s.isFile()))throw Error('artifact output contains an uncontrolled link or special input: '+p);
   if(s.isDirectory()){rows.push(['directory',key]);walk(p,key);}
   else rows.push(['file',key,createHash('sha256').update(fs.readFileSync(p)).digest('hex')]);
  }
 }
 walk(directory);return JSON.stringify(rows);
}

// Keep original real directories: Go filepath.WalkDir does not traverse a root
// symlink. Copy only the declared compiler outputs, retain prior bytes outside
// the compiler namespace, and never move or replace controlled source inputs.
export function finishHardhatOutput(root=process.cwd()){
 const {base,managed}=prepareHardhatOutput(root);root=path.resolve(root);
 const lock=path.join(base,'.ynx-hardhat-publish.lock');
 try{fs.mkdirSync(lock,{mode:0o700});}catch(err){
  if(err.code==='EEXIST')throw Object.assign(Error('Hardhat artifact publication is already active or unresolved; retained lock: '+lock),{code:'HARDHAT_PUBLISH_IN_PROGRESS'});
  throw err;
 }
 let failure;
 try{return publishHardhatOutput(root,base,managed);}
 catch(err){failure=err;throw err;}
 finally{
  if(!failure?.rollbackError){
   try{fs.rmdirSync(lock);}catch(err){if(failure)failure.cleanupError=err;else throw err;}
  }
 }
}

function publishHardhatOutput(root,base,managed){
 const entries=['contracts','build-info'].map(name=>({name,target:path.join(managed,name),destination:path.join(base,name)}));
 for(const e of entries){
  regularDirectory(e.target);if(!info(e.target))throw Error('successful Hardhat output missing: '+e.name);
  const expected=treeContents(e.target);regularDirectory(e.destination);
  if(tracked(root,'artifacts/'+e.name).length)throw Error('refusing to replace controlled artifact input: '+e.destination);
  e.done=!!info(e.destination)&&treeContents(e.destination)===expected;
 }
 const pending=entries.filter(entry=>!entry.done);
 let active;
 try{
  // Validate both copies before changing either compatibility directory.
  for(const entry of pending){
   active=entry;
   entry.staging=fs.mkdtempSync(path.join(base,'.'+entry.name+'-publish-'));
   entry.temp=path.join(entry.staging,'output');
   fs.cpSync(entry.target,entry.temp,{recursive:true,errorOnExist:true,force:false});
   if(treeContents(entry.temp)!==treeContents(entry.target))throw Error('copied artifact output differs');
  }
  for(const entry of pending){
   active=entry;
   if(info(entry.destination)){
    const cache=path.join(root,'cache');
    const savedBase=path.join(cache,'hardhat-retained-artifacts');
    regularDirectory(cache);
    regularDirectory(savedBase);
    fs.mkdirSync(savedBase,{recursive:true,mode:0o700});
    const backup=path.join(fs.mkdtempSync(path.join(savedBase,'build-')),entry.name);
    fs.renameSync(entry.destination,backup);
    entry.backup=backup;
   }
   fs.renameSync(entry.temp,entry.destination);
   entry.published=true;
  }
 }catch(err){
  err.stagingDirectory=active?.staging;
  err.stagingDirectories=pending.map(entry=>entry.staging).filter(Boolean);
  const rollbackErrors=[];
  for(const entry of pending.toReversed()){
   try{
    if(entry.published){
     if(info(entry.temp))throw Error('cannot retain published output at occupied staging path: '+entry.temp);
     fs.renameSync(entry.destination,entry.temp);
    }
    if(entry.backup){
     if(info(entry.destination))throw Error('cannot restore original output at occupied destination: '+entry.destination);
     fs.renameSync(entry.backup,entry.destination);
    }
   }catch(rollbackError){rollbackErrors.push(rollbackError);}
  }
  if(rollbackErrors.length){
   err.rollbackError=rollbackErrors[0];
   err.rollbackErrors=rollbackErrors;
  }
  throw err;
 }
 for(const entry of pending)fs.rmdirSync(entry.staging);
 return {managedArtifacts:namespace,compatibilityDirectories:entries.map(e=>path.relative(root,e.destination)),retainedPreviousDirectories:pending.filter(entry=>entry.backup).map(entry=>path.relative(root,entry.backup))};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const mode=process.argv[2];
 if(mode==='prepare'){prepareHardhatOutput();console.log('Hardhat output namespace verified; shared artifacts remain outside compiler cleanup');}
 else if(mode==='finish')console.log(JSON.stringify(finishHardhatOutput()));
 else throw Error('usage: hardhat-output.mjs prepare|finish');
}
