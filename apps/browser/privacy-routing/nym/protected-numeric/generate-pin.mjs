import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import {execFileSync} from 'node:child_process';import{fileURLToPath}from'node:url';
const base='@LOCAL_WORK_VOLUME@/YNX-large-work/coordination-v5-20261031/owners/P05/privacy-routing/supply/nym',out=base+'/protected-numeric-overlay',source=base+'/nym-f92749c5f45bf1fdaacb824f9796bca2d641c6f9';
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const python=String.raw`import json,tarfile,hashlib,difflib,pathlib,sys
base=pathlib.Path(sys.argv[1]);src=base/'nym-f92749c5f45bf1fdaacb824f9796bca2d641c6f9';snapshot=json.loads((base/'protected-numeric-overlay/source-before-build.json').read_text());entries=snapshot['entries'];seen=set();changes={};patch=[]
with tarfile.open(base/'source-f92749.tar.gz','r:gz') as archive:
 for member in archive:
  parts=pathlib.PurePosixPath(member.name).parts
  if len(parts)<2 or member.isdir():continue
  name='/'.join(parts[1:]);seen.add(name);current=entries[name]
  if member.issym():
   assert current=={'link':member.linkname};continue
  assert member.isfile()
  before=archive.extractfile(member).read();digest=hashlib.sha256(before).hexdigest()
  if current['sha256']!=digest:
   after=(src/name).read_bytes();assert hashlib.sha256(after).hexdigest()==current['sha256'];changes[name]={'before':digest,'after':current['sha256']};patch.extend(difflib.unified_diff(before.decode().splitlines(True),after.decode().splitlines(True),'a/'+name,'b/'+name))
for name in sorted(set(entries)-seen):
 after=(src/name).read_bytes();assert hashlib.sha256(after).hexdigest()==entries[name]['sha256'];changes[name]={'before':None,'after':entries[name]['sha256']};patch.extend(difflib.unified_diff([],after.decode().splitlines(True),'/dev/null','b/'+name))
print(json.dumps({'changes':changes,'patch':''.join(patch),'sourceTreeSHA256':hashlib.sha256(json.dumps(entries,sort_keys=True,separators=(',',':')).encode()).hexdigest(),'sourceFiles':len(entries)}))`;
const result=JSON.parse(execFileSync('/usr/bin/python3',['-c',python,base],{encoding:'utf8',maxBuffer:8*1024*1024}));
const dir=path.dirname(fileURLToPath(import.meta.url));fs.writeFileSync(dir+'/protected-numeric.patch',result.patch);
const pin={schema:'YNX_NYM_PROTECTED_NUMERIC_SOURCE_V1',class:'YNX overlay, not official original bytes',baseCommit:'f92749c5f45bf1fdaacb824f9796bca2d641c6f9',baseArchiveSHA256:'a8f1d3f61247487feedbb8a4408e123ab2198091ac36829be598a2ab8e342485',previousRuntimeSHA256:'04d788aa0ed3395162fc475e4973353fa71afd4c0ce75c5e00bd36326e357248',originalLockSHA256:'467c16dec695795084b23a28d76411b3955f993fb9cf17965ee5825faacfa695',successorLockSHA256:sha(fs.readFileSync(source+'/Cargo.lock')),lockChange:'Only direct existing locked hyper0.14.32 and reqwest0.11.27 edges for distinct Tendermint transport; no package version change',patchSHA256:sha(Buffer.from(result.patch)),sourceTreeSHA256:result.sourceTreeSHA256,sourceFiles:result.sourceFiles,files:result.changes,candidateCReceipt:'@LOCAL_WORK_VOLUME@/YNX-large-work/coordination-v5-20261031/owners/P05/privacy-routing/C-dns-delivery.json',candidateCReceiptSHA256:'51adbdd292b6a53a686be8aab903b60f83b1abb4e6d2e6765e09e5c62d9503b3',license:'Apache-2.0',actualNymNetwork:'NOT_RUN',realKeys:'NOT_CREATED'};
fs.writeFileSync(dir+'/source-pin.json',JSON.stringify(pin,null,2)+'\n');fs.writeFileSync(out+'/source-pin.json',JSON.stringify(pin,null,2)+'\n');console.log(JSON.stringify({files:Object.keys(pin.files).length,sourceFiles:pin.sourceFiles,patchSHA256:pin.patchSHA256,successorLockSHA256:pin.successorLockSHA256}));
