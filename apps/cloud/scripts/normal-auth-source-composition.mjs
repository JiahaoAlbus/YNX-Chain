// Build composition DATA only. Source, Catalog, issuer and real credentials
// stay under their original owners. No service, DDL, signer or account opens.
import {readFile,mkdir,copyFile,cp,realpath,symlink,readdir,writeFile} from 'node:fs/promises';
import {join,dirname,relative,isAbsolute} from 'node:path';
import {createHash} from 'node:crypto';

const HANDOFF='8107812a583581242f72b41ef16c165535d6d0c51087c49109166829c7fdfc4f';
const MODULE={bytes:5190,sha256:'a75efcab2f1342ed78b4fb653ec4f26e5f0468237ae54cf5933aed166d90319c'};
const SUM={bytes:39759,sha256:'cfa98a228afc945aa54730a821b80cfc31cb1b8c0aa57aa0bd1e7cf3827d23ad'};
const digest=b=>createHash('sha256').update(b).digest('hex');
const below=(base,p)=>{const r=relative(base,p);return r!==''&&r!=='..'&&!r.startsWith('../')&&!isAbsolute(r);};
async function checked(path,expected){
  const bytes=await readFile(path);
  if(bytes.length!==expected.bytes||digest(bytes)!==expected.sha256)throw Error('Frozen normal Auth bytes differ: '+path);
  return bytes;
}
async function pin(path){const b=await readFile(path);return {bytes:b.length,sha256:digest(b)};}

export async function composeNormalAuthClosure({cloud,supplier,out,handoffRaw,finiteGetSupplier,finiteGetContextSupplier}){
  if(![cloud,supplier,out].every(isAbsolute)||[cloud,supplier].some(p=>p===out||below(p,out)||below(out,p)))throw Error('Fresh output overlaps original source/supplier');
  if(handoffRaw.length!==2482||digest(handoffRaw)!==HANDOFF)throw Error('Fixed normal Auth closure differs');
  const h=JSON.parse(handoffRaw);
  if(h.root!==supplier)throw Error('Frozen normal Auth root differs');
  const documents={};
  for(const [name,key] of Object.entries({'SOURCEFILES.json':'sourceFiles','SOURCE-CAS.json':'AuthCAS','CONSUMER-CAS.json':'ConsumerCAS','DEPENDENCIES.json':'dependencies','FUNCTION_RESULT.json':'result','INTEGRATION.md':'integration'}))documents[name]=await checked(join(supplier,name),h[key]);
  const source=JSON.parse(documents['SOURCEFILES.json']),consumer=JSON.parse(documents['CONSUMER-CAS.json']);
  if(source.files.length!==100||consumer.target!=='internal/cloud/ide_deployment_v2_auth_adapter.go')throw Error('Normal Auth closure schema differs');
  await checked(join(cloud,consumer.target),consumer.after);
  const leaves=[];
  for(const row of source.files){
    const selected=join(supplier,row.path);
    if(!below(supplier,selected))throw Error('Normal Auth source path escapes supplier');
    await checked(selected,row);
    if(row.path.startsWith('source/internal/'))leaves.push({...row,target:row.path.slice('source/'.length)});
    else if(row.path.startsWith('binary-source/'))leaves.push({...row,target:row.path});
  }
  const mod=await checked(join(supplier,'cloud.mod'),MODULE),sum=await checked(join(supplier,'cloud.sum'),SUM);
  const comet=await realpath(join(supplier,'source/third_party/cometbft'));
  // A selected existing public module cache is a build dependency, not a
  // credential/provider input. All new build caches and output stay in out.
  const moduleCache=await realpath(process.env.GOMODCACHE??join(cloud,'go-module-cache'));
  if([cloud,supplier].some(p=>p===moduleCache||below(p,moduleCache)))throw Error('Use an independent existing module cache');
  await mkdir(out,{recursive:false,mode:0o700});
  for(const name of ['go-cache','tmp','bin','evidence','supplier-provenance'])await mkdir(join(out,name),{mode:0o700});
  for(const row of leaves){const p=join(out,row.target);await mkdir(dirname(p),{recursive:true});await copyFile(join(supplier,row.path),p);await checked(p,row);}
  for(const name of ['internal/cloud','apps/cloud/cmd/ynx-cloudd','apps/cloud/sdk','apps/cloud/client']){
    await mkdir(dirname(join(out,name)),{recursive:true});
    await cp(join(cloud,name),join(out,name),{recursive:true,filter:p=>!p.split('/').includes('node_modules')});
  }
  await mkdir(join(out,'third_party'));await symlink(comet,join(out,'third_party/cometbft'),'dir');
  const dep='apps/cloud/client/node_modules/@ynx-chain/open-protocol';
  await mkdir(dirname(join(out,dep)),{recursive:true});await cp(join(cloud,dep),join(out,dep),{recursive:true});
  const moduleText=mod.toString().replace(join(supplier,'binary-source'),'./binary-source').replace(join(supplier,'source/third_party/cometbft'),'./third_party/cometbft');
  if(moduleText===mod.toString()||moduleText.includes(supplier))throw Error('Normal Auth module paths were not selected');
  await writeFile(join(out,'go.mod'),moduleText);await writeFile(join(out,'go.sum'),sum);
  let finiteGET=null;
  if(finiteGetSupplier){
    const frozen=await realpath(finiteGetSupplier);
    if(frozen===out||below(out,frozen)||below(frozen,out))throw Error('Finite GET supplier overlaps output');
    const hPath=join(frozen,'HANDOFF.json'),hPin={bytes:4320,sha256:'14c503e45a90e966caf1ec907fdffc8e1b88a14b8775079ef85566c21bb87e02'};
    const finiteRaw=await checked(hPath,hPin),finite=JSON.parse(finiteRaw);
    for(const p of [finite.sourcefiles,finite.integration,...Object.values(finite.dependencies)])await checked(p.path,p);
    if(finite.dependencies.mother.sha256!==HANDOFF)throw Error('Finite GET requires a different normal Source mother');
    const inventory=JSON.parse(await readFile(finite.sourcefiles.path));
    if(inventory.files.length!==32||inventory.CAS.length!==5)throw Error('Incomplete fixed finite GET source closure');
    for(const p of inventory.files){if(!below(frozen,p.path))throw Error('Finite GET source escapes frozen closure');await checked(p.path,p);}
    for(const row of inventory.CAS){
      if(!/^[a-z0-9_]+\.go$/.test(row.leaf))throw Error('Finite GET CAS target differs');
      await checked(row.before.path,row.before);await checked(row.after.path,row.after);await checked(row.diff.path,row.diff);
      await checked(join(out,'internal/developerauthority',row.leaf),row.before);
    }
    const installed=[];
    for(const p of inventory.files){
      if(!/^source\/internal\/developerauthority\/[a-z0-9_]+\.go$/.test(p.relative??''))continue;
      const target=p.relative.slice('source/'.length);await copyFile(p.path,join(out,target));await checked(join(out,target),p);installed.push({...p,target});
    }
    if(installed.length!==11)throw Error('Finite GET normal Go closure differs');
    const provenance=join(out,'supplier-provenance/finite-get');await mkdir(provenance,{recursive:true});
    await writeFile(join(provenance,'HANDOFF.json'),finiteRaw);
    await copyFile(finite.sourcefiles.path,join(provenance,'SOURCEFILES.json'));
    await copyFile(finite.integration.path,join(provenance,'INTEGRATION.md'));
    // Fixed JS child and schema changes stay reviewable source inputs. They
    // are not installed into an admitted SDK and no migration runs here.
    for(const p of inventory.files){if((p.relative??'').startsWith('source/')){const target=join(provenance,p.relative);if(!below(provenance,target))throw Error('Finite GET provenance escapes output');await mkdir(dirname(target),{recursive:true});await copyFile(p.path,target);}}
    finiteGET={supplier:frozen,handoff:{path:hPath,...hPin},installedGoLeaves:installed.length,installed,decoder:'same protected pinned Node→sole SDK V4→Core19; no hot replacement with DATA-only Go decoder',normalListenerBinding:'GO_TLS_REJECTED_AWAITING_REVIEWED_LINK_LISTENER_CONTRACT',protectedSDKChildInstalled:false,schemaExecuted:false,RootAdmission:false};
    if(finiteGetContextSupplier){
      const contextRoot=await realpath(finiteGetContextSupplier),contextHPath=join(contextRoot,'HANDOFF.json');
      if(contextRoot===out||below(contextRoot,out)||below(out,contextRoot))throw Error('Context successor overlaps output');
      const contextPin={bytes:2164,sha256:'b095c2d812d755afd60969ff4998bb9b7b5f0ce6670679e71fb5e37c5128cb0a'};
      const contextRaw=await checked(contextHPath,contextPin),contextH=JSON.parse(contextRaw);
      await checked(contextH.base.path,contextH.base);await checked(contextH.files.path,contextH.files);
      if(contextH.base.sha256!==hPin.sha256)throw Error('Context successor requires another principal mother');
      const contextFiles=JSON.parse(await readFile(contextH.files.path));
      if(contextFiles.files.length!==15||contextFiles.CAS.length!==2)throw Error('Context successor closure differs');
      for(const p of contextFiles.files){if(!below(contextRoot,p.path))throw Error('Context source escapes closure');await checked(p.path,p);}
      for(const row of contextFiles.CAS){
        if(!/^[a-z0-9_]+\.go$/.test(row.leaf))throw Error('Context CAS target differs');
        await checked(row.before.path,row.before);await checked(row.after.path,row.after);await checked(row.diff.path,row.diff);
        await checked(join(out,'internal/developerauthority',row.leaf),row.before);
      }
      const contextProvenance=join(provenance,'context-successor');await mkdir(contextProvenance,{recursive:true});
      const contextInstalled=[];
      for(const p of contextFiles.files){
        if(!/^source\/internal\/developerauthority\/[a-z0-9_]+\.go$/.test(p.relative??''))continue;
        const target=p.relative.slice('source/'.length);await copyFile(p.path,join(out,target));await checked(join(out,target),p);contextInstalled.push({...p,target});
      }
      if(contextInstalled.length!==3)throw Error('Context source leaves differ');
      await writeFile(join(contextProvenance,'HANDOFF.json'),contextRaw);await copyFile(contextH.files.path,join(contextProvenance,'SOURCEFILES.json'));
      finiteGET.requestContextSuccessor={supplier:contextRoot,handoff:{path:contextHPath,...contextPin},installed:contextInstalled,clientHostContextChanged:false};
    }
  }
  if(finiteGetContextSupplier&&!finiteGET)throw Error('Request context successor requires the exact principal closure');
  await writeFile(join(out,'supplier-provenance/HANDOFF.json'),handoffRaw);
  for(const [name,bytes] of Object.entries(documents))await writeFile(join(out,'supplier-provenance',name),bytes);
  const sourcePins=[];
  async function inventory(name){for(const item of (await readdir(join(out,name),{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){const r=join(name,item.name);if(item.isDirectory())await inventory(r);else if(item.isFile())sourcePins.push({relative:r,...await pin(join(out,r))});else throw Error('Unexpected nonregular normal source');}}
  for(const name of ['internal','binary-source','apps/cloud'])await inventory(name);
  const receipt={schema:'ynx-cloud-original-auth-normal-source-composition/v2',cloudSource:cloud,supplier,supplierHandoff:{bytes:handoffRaw.length,sha256:HANDOFF},supplierGoLeaves:leaves.length,finiteGET,consumer:consumer.after,sourcePins,modules:{goMod:await pin(join(out,'go.mod')),goSum:await pin(join(out,'go.sum'))},tags:['cloud_auth_v2','cloud_http_v5',...(finiteGET?['cloud_auth_finite_get']:[])],existingThirdParty:comet,cache:{GOCACHE:join(out,'go-cache'),GOMODCACHE:moduleCache,GOTMPDIR:join(out,'tmp'),TMPDIR:join(out,'tmp')},SQLExecuted:false,RootAdmission:false,SourceAdmission:false,serviceStarted:false,installed:false,deployed:false};
  await writeFile(join(out,'CLOUD_AUTH_V2_COMPOSITION.json'),JSON.stringify(receipt,null,2)+'\n');
  return {out,normalFactory:'OpenOriginalDeploymentV2AuthorityForSource',finiteGETFactoryIncluded:finiteGET?'OpenOriginalIDEFiniteGETPrincipalSource':null,normalListenerBinding:finiteGET?.normalListenerBinding??null,supplierHandoffSHA256:HANDOFF,sourceFiles:sourcePins.length,SourceAdmission:false};
}
