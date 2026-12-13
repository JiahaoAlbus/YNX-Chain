import {fingerprintCheck} from './registration-fingerprint.mjs';
const publicProposalFields=['kind','protocolVersion','suite','networkId','nativeChainId','owner','pkA','pkB','publicBindingSHA256','chainRegistrationVerified','SourceAdmission','signed','broadcast','privateMaterialIncluded'];
function publicProposalJSON(value,owner){
 if(!value||Object.getPrototypeOf(value)!==Object.prototype)throw Error('PUBLIC_PROPOSAL_UNAVAILABLE');
 const descriptors=Object.getOwnPropertyDescriptors(value),keys=Reflect.ownKeys(descriptors);
 if(keys.length!==publicProposalFields.length||keys.some(k=>typeof k!=='string'||!publicProposalFields.includes(k)||!descriptors[k].enumerable||!Object.hasOwn(descriptors[k],'value')))throw Error('PUBLIC_PROPOSAL_UNAVAILABLE');
 const v=Object.fromEntries(publicProposalFields.map(k=>[k,descriptors[k].value]));
 if(v.kind!=='YNX_WALLET_PQ_PUBLIC_PROPOSAL/v1'||v.owner!==owner||!/^0x[0-9a-f]{40}$/.test(v.owner)||! /^[0-9a-f]{64}$/.test(v.networkId??'')||v.nativeChainId!=='6423'||typeof v.protocolVersion!=='string'||! /^[A-Za-z0-9/.+-]{1,64}$/.test(v.protocolVersion)||typeof v.suite!=='string'||! /^[A-Za-z0-9/_.+-]{1,128}$/.test(v.suite)||! /^[0-9a-f]{5184}$/.test(v.pkA??'')||! /^[0-9a-f]{128}$/.test(v.pkB??'')||! /^[0-9a-f]{64}$/.test(v.publicBindingSHA256??'')||['chainRegistrationVerified','SourceAdmission','signed','broadcast','privateMaterialIncluded'].some(k=>v[k]!==false))throw Error('PUBLIC_PROPOSAL_UNAVAILABLE');
 // Display only the Main public tuple. This is no cryptographic verifier,
 // registration result, signing approval or route to the protected backup.
 return JSON.stringify(v,null,2);
}
/** No SDK or key material in renderer. Explicit local preparation only;
 * encrypted custody does not mean independent backup or chain activation. */
export function createPQKeyPreparationUI({api,getKeyState,document:doc=document}){
 const section=doc.querySelector('#backup-section'),panel=doc.createElement('section'),title=doc.createElement('h3'),help=doc.createElement('p'),prepare=doc.createElement('button'),check=doc.createElement('button'),result=doc.createElement('p'),dialog=doc.createElement('dialog'),notice=doc.createElement('p'),confirm=doc.createElement('button'),cancel=doc.createElement('button');
 const policyCheck=doc.createElement('button'),policyResult=doc.createElement('p');policyCheck.type='button';policyCheck.textContent='核对链上 PQ 授权 / Check on-chain PQ authorization';policyResult.setAttribute('role','status');
 const publicRead=doc.createElement('button'),publicResult=doc.createElement('p'),publicDetails=doc.createElement('details'),publicSummary=doc.createElement('summary'),publicJSON=doc.createElement('textarea');publicRead.type='button';publicRead.id='pq-key-public-proposal-read';publicRead.textContent='查看本地 PQ 公钥登记信息 / View local PQ public proposal';publicResult.id='pq-key-public-proposal-status';publicResult.setAttribute('role','status');publicSummary.textContent='查看公开 JSON / View public JSON';publicJSON.id='pq-key-public-proposal-data';publicJSON.readOnly=true;publicJSON.setAttribute('aria-label','本地 PQ 公开提案 JSON / Local PQ public proposal JSON');publicJSON.rows=10;publicJSON.spellcheck=false;publicJSON.value='';publicDetails.hidden=true;publicDetails.append(publicSummary,publicJSON);
 panel.id='pq-key-preparation';title.textContent='独立 PQ 密钥准备 / Independent PQ keys';
 help.textContent='新密钥与原助记词不同，仅加密保存在当前钱包。此操作不迁移账户、不签名、不发送，也不代表已完成独立备份。 / Separate from the mnemonic; encrypted local custody only. No migration, signature, send or independent backup claim.';
 prepare.type=check.type=confirm.type=cancel.type='button';prepare.textContent='准备独立 PQ 密钥 / Prepare independent PQ keys';check.textContent='核对原准备结果 / Check original preparation';result.setAttribute('role','status');
 notice.textContent='为当前选中账户生成一对新的独立 PQ 密钥并加密保存？不会覆盖已有密钥，不会注册、签名或广播。原助记词不能恢复这对新密钥。 / Generate and encrypt a separate pair for this selected account? Existing keys are never replaced. No registration, signing or broadcast. The original mnemonic cannot restore this pair.';
 confirm.textContent='确认仅生成并本地保存 / Generate and save locally';cancel.textContent='取消 / Cancel';dialog.append(notice,confirm,cancel);panel.append(title,help,prepare,check,result,dialog,policyCheck,policyResult,publicRead,publicResult,publicDetails);if(api.localAccountQA===true){
   policyCheck.remove();policyResult.remove();
   title.textContent='本机测试账户双钥 / Local test account keys';
   prepare.id='prepare-local-pq';check.id='recover-local-pq';confirm.id='confirm-local-pq';
   result.id='local-pq-result';
 }
 section.append(panel);
 let busy=false,publicScope=null,review=null,original=null,generation=0;const policyReads=new Map(),publicReads=new Map();
 const same=s=>{const now=getKeyState();return !now.locked&&!now.authenticating&&s.account===now.account&&s.revision===now.revision;};
 const fingerprint=fingerprintCheck({doc,language:()=>doc.documentElement?.lang?.startsWith('zh')?'zh':'en',
   check:async()=>{
     const selected=publicScope,token=generation;
     if(!selected||!same(selected)||busy||publicReads.size)throw Error('PQ_PUBLIC_PROPOSAL_BUSY');
     const fresh=await api.readPQPublicProposal();
     if(fresh?.ok!==true||publicScope!==selected||token!==generation||!same(selected))throw Error('PQ_PUBLIC_PROPOSAL_CHANGED');
     return JSON.parse(publicProposalJSON(fresh.value,selected.account)).publicBindingSHA256;
   }});
 panel.append(fingerprint.box);
 function clearPublic(){fingerprint.clear();publicScope=null;publicJSON.value='';publicResult.textContent='';publicDetails.hidden=true;}
 function render(){const security=getKeyState(),policyBusy=policyReads.has(security.account),publicBusy=publicReads.has(security.account);if(publicScope&&!same(publicScope))clearPublic();if(review&&!same(review)){review=null;dialog.close();}prepare.disabled=typeof api.generatePQKeys!=='function'||!security.account||busy||policyBusy||publicBusy||security.locked||security.authenticating||original?.phase&&original.phase!=='idle';check.disabled=typeof api.recoverPQKeys!=='function'||!security.account||busy||policyBusy||publicBusy||security.locked||security.authenticating;confirm.disabled=busy||policyBusy||publicBusy||!review||!same(review);publicRead.disabled=typeof api.readPQPublicProposal!=='function'||busy||policyBusy||publicBusy||publicReads.size>=2||!security.account||security.locked||security.authenticating;policyCheck.disabled=typeof api.pqAccountAuthorization!=='function'||!security.account||busy||policyBusy||policyReads.size>=2||publicBusy||security.locked||security.authenticating;}
 function display(value){original=value;result.textContent=value?.persisted===true?'独立密钥已加密保存在本地；未注册、未签名、未广播，尚非独立备份。 / Encrypted local custody verified; no registration, signature, broadcast or independent backup.':value?.persistenceAttempted?'原保存结果尚未确认；仅核对原记录，不会再次保存或生成。 / Original save unconfirmed; check only, without saving or generating again.':value?.preparationUnknown?'原生成结果未知；不会再次生成。 / Original generation unknown; no replacement generation.':value?.phase==='idle'?'当前进程尚未发起准备；已有密钥会由保险库拒绝覆盖。 / No preparation entered in this process; existing keys cannot be overwritten.':'原操作未完成；不会自动重试。 / Original operation incomplete; no automatic retry.';}
 async function perform(action){if(busy)return;const state={...getKeyState()},token=generation;if(!same(state))return;busy=true;render();try{const response=await action();if(token!==generation||!same(state))return;if(response?.ok===true)display(response.value);else {const code=response?.error?.data?.code??response?.error?.code;result.textContent=['PASSWORD_VAULT_PQ_ORIGINAL_EXISTS','PQ_KEY_ORIGINAL_REQUIRES_RECOVERY'].includes(code)?'当前账户已有原密钥或原准备记录；请点击“核对原准备结果”，不会再次生成。 / Original keys or preparation already exist; check the original result, without another generation.':'操作未确认；保留原记录，不会自动重新生成或保存。 / Unconfirmed; originals retained, no automatic regeneration or save.';}}catch{if(token===generation&&same(state))result.textContent='通道不可用；不会自动重试。 / Channel unavailable; no automatic retry.';}finally{busy=false;render();}}
 prepare.addEventListener('click',()=>{if(prepare.disabled)return;review={...getKeyState()};dialog.showModal();render();});
 cancel.addEventListener('click',()=>{review=null;dialog.close();render();});dialog.addEventListener('cancel',()=>{review=null;});
 confirm.addEventListener('click',()=>{if(!review||!same(review)||busy)return;review=null;dialog.close();void perform(()=>api.generatePQKeys());});
 check.addEventListener('click',()=>void perform(()=>api.recoverPQKeys()));
 policyCheck.addEventListener('click',()=>{if(policyCheck.disabled)return;void(async()=>{
  const state={...getKeyState()},token=generation;if(!same(state)||policyReads.has(state.account)||policyReads.size>=2)return;const physical={};policyReads.set(state.account,physical);policyResult.textContent='正在核对当前账户的链上授权… / Reading selected account authorization…';render();
  try{
   const response=await api.pqAccountAuthorization();if(token!==generation||!same(state))return;
   if(response?.ok!==true)throw Object.assign(Error('Policy unavailable'),{code:response?.error?.code});
   const value=response.value,names={active:'已生效 / active',pending_activation:'待生效 / pending',revocation_pending:'撤销待生效 / revocation pending',revoked:'已撤销 / revoked',legacy:'未启用 PQ / legacy'};
   if(!value||value.account!==state.account||!names[value.authorizationStatus]||value.readOnly!==true||value.signingAuthorized!==false||!['ledgerNonce','executionHeight'].every(k=>typeof value[k]==='string'&&/^(0|[1-9][0-9]*)$/.test(value[k])))throw Error('Policy binding changed');
   policyResult.textContent=`${names[value.authorizationStatus]} · 观察高度 / observed H: ${value.committedHeight??'—'} · 执行高度 / execution H: ${value.executionHeight} · nonce: ${value.ledgerNonce} · 版本 / revision: ${value.policyRevision??'—'}。本次仅查询；签名前仍需独立确认与 Native 校验。 / Read only; signing still requires separate approval and Native checks.`;
  }catch(error){if(token===generation&&same(state))policyResult.textContent=`暂时无法核对链上授权；未推断账户状态。 / Authorization unavailable; account state not inferred.${typeof error?.code==='string'&&/^[A-Z0-9_]{1,100}$/.test(error.code)?' '+error.code:''}`;}
  finally{if(policyReads.get(state.account)===physical)policyReads.delete(state.account);render();}
 })();});
 publicRead.addEventListener('click',()=>{if(publicRead.disabled)return;void(async()=>{
  const state={...getKeyState()},token=generation;if(!same(state)||publicReads.has(state.account)||publicReads.size>=2)return;const physical={};publicReads.set(state.account,physical);clearPublic();render();
  try{const response=await api.readPQPublicProposal();if(token!==generation||!same(state))return;if(response?.ok!==true)throw Error('PUBLIC_PROPOSAL_UNAVAILABLE');const json=publicProposalJSON(response.value,state.account);publicScope=state;publicJSON.value=json;publicDetails.hidden=false;fingerprint.show(JSON.parse(json).publicBindingSHA256);publicResult.textContent='本地 PQ 公钥提案已读取，链上登记尚未核对。此信息不包含私钥、助记词或备份凭据，也不代表签名或授权。 / Local PQ public proposal read; chain registration not verified. No private key, recovery phrase or backup credential is included; this is not a signature or approval.';}
  catch{if(token===generation&&same(state)){clearPublic();publicResult.textContent='本地 PQ 公钥提案暂不可用，请先核对原密钥准备结果。 / Local PQ public proposal unavailable. Check the original key preparation result.';}}
  finally{if(publicReads.get(state.account)===physical)publicReads.delete(state.account);render();}
 })();});
 return Object.freeze({render,invalidate(){generation++;clearPublic();review=null;original=null;dialog.close();result.textContent='';policyResult.textContent='';render();}});
}
