// Local human-readable comparison only. No decision API, signer, host or ledger.
import {createPublicKey} from 'node:crypto';
import {join,basename} from 'node:path';
import {lstatSync} from 'node:fs';
import {verifiedStage,sha,check} from '../commissioning/stage.mjs';

const fields=['first-enrollment.json','exchange.json','review.json','selection.unsigned','root.json'];
const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)&&!/^0+$/.test(v);
const raw32=v=>typeof v==='string'&&/^[a-zA-Z0-9_-]{43}$/.test(v)&&
  Buffer.from(v,'base64url').toString('base64url')===v&&!Buffer.from(v,'base64url').equals(Buffer.alloc(32));
const stamp=t=>new Date(t).toISOString()+'  (UTC+8 '+new Date(t+28800000).toISOString().slice(0,-1)+')';

function sheet(inputs,summary){
  return [
    'YNX Wallet｜隔离测试环境 · 服务发布者首次登记预审',
    '仅核对公开资料。本表不签发、不写入钱包、不授权账户或交易。',
    '此申请针对 developer / macOS 的 wallet-product-session-v2。它不登记 Wallet 客户端。',
    '登记服务  https://wallet-auth.ynxweb4.com',
    '固定 SDK 摘要  '+inputs.stamp.digest,
    '固定产品登记表摘要  '+inputs.registryDigest,
    '',
    ...(summary??[
      '尚未核对申请。请准备原始导出、审核包和单独取得的公钥及两份清单指纹。',
      '测试账户 ____________________    原操作号 ____________________',
      '保管方 Ed25519 公钥指纹 ____________________',
      '申请端与网关清单指纹 ____________________',
    ]),
    '',
    '请本人独立核对，缺一项请暂缓',
    '□ 钱包中核对账户、原操作号、服务公钥、计划时段及申请摘要，未提交过同一操作。',
    '□ 核准公钥指纹来自实际保管环境，双端清单来自相应构建。没有从同一申请抄回当依据。',
    '□ 申请与签发使用不同系统身份，申请方不能修改签发配置、接触密钥或调度签发设备。',
    '□ 两端日志均已准备并独立保存。已确认撤回、丢响应和原结果查询的负责人及路径。',
    '□ 没有把这份表当作设备登记、硬件保护、运行映像准入或交易批准。',
    '',
    '本人预审意见（手填一项，留空即暂缓）',
    '□ 暂缓，待补资料    □ 退回，存在不一致    □ 建议送独立受控服务继续审核',
    '核对来源与差异 _____________________________________________',
    '审核人 ____________________  时间及所在时区 __________________',
    '本表不能作为签发输入。若已提交或状态未知，只查原操作，不另建申请。',
  ].join('\n')+'\n';
}

export async function review(stage,args,{interrupted=false}={}){
  const {canonical,exact,inputs,load}=await verifiedStage(stage);
  if(!args.length&&!interrupted)return sheet(inputs);
  const [dir,reviewSHA,proposal,inputSHA,exported,selectionSHA,rootSPKI,consumer,gateway]=args;
  check(args.length===9&&[reviewSHA,inputSHA,selectionSHA,rootSPKI,consumer,gateway].every(digest),'REVIEW_USAGE');
  const {prepareOriginalWalletServiceRoleEnrollmentReview:parseReview}=await load('src/original-wallet-service-role-enrollment-state.js');
  const {holdFile,ref}=await load('scripts/runtime-image-commissioning/protected-inputs.mjs');
  const handles=[];
  const hash=v=>sha(canonical(v));
  const same=(a,b)=>check(canonical(a)===canonical(b),'REVIEW_BINDING');
  function read(path,pin){
    const stat=lstatSync(path);
    check(digest(pin)&&stat.isFile()&&stat.size>0&&stat.size<=16384,'REVIEW_FILE');
    const resource=ref(path);
    check(resource.sha256===pin,'REVIEW_CHANGED');
    const held=holdFile(resource,{max:16384});
    handles.push(held);
    const bytes=held.bytes;
    const value=JSON.parse(bytes.toString('utf8'),(k,v)=>{check(k!=='__proto__','REVIEW_FIELDS');return v;});
    check(Buffer.from(canonical(value)).equals(bytes),'REVIEW_CANONICAL');
    return value;
  }
  try{
    const indexPath=join(dir,'REVIEW-INDEX.json');
    const proposalData=read(proposal,inputSHA),stampData=read(join(exported,'selection.json'),selectionSHA);
    function unfinished(){
      // Do not write a completion marker, mint a fresh nonce, or accept a
      // purportedly complete packet under the interrupted path.
      check(!lstatSync(indexPath,{throwIfNoEntry:false}),'REVIEW_INDEX_EXISTS');
      const files={};
      for(const name of fields){
        const path=join(dir,name);
        const stat=lstatSync(path);
        check(stat.isFile()&&stat.size>0&&stat.size<=16384,'REVIEW_FILE');
        files[name]=ref(path).sha256;
      }
      check(files['review.json']===reviewSHA,'REVIEW_ORIGINAL_REQUIRED');
      return {operationId:proposalData.operationId,files,snapshotDigest:stampData.snapshotDigest,
        selectionPin:selectionSHA,pin:inputSHA,reviewDigest:reviewSHA,approved:false,admitted:false};
    }
    const index=interrupted?unfinished():read(indexPath,reviewSHA);
    exact(index,['operationId','files','snapshotDigest','selectionPin','pin','reviewDigest','approved','admitted']);
    exact(index.files,fields);
    check(index.approved===false&&index.admitted===false&&index.pin===inputSHA&&
      index.selectionPin===selectionSHA,'REVIEW_PREFLIGHT_ONLY');
    const [plan,exchange,review,unsigned,root]=fields.map(name=>read(join(dir,name),index.files[name]));
    exact(stampData,['account','vaultId','snapshotDigest','readbackSHA256']);
    const state=read(join(exported,'readback.json'),stampData.readbackSHA256);
    const {account,vaultId,snapshotDigest}=stampData;
    check(typeof account==='string'&&/^0x[a-fA-F0-9]{40}$/.test(account)&&typeof vaultId==='string'&&
      /^[a-f0-9]{32}$/.test(vaultId)&&digest(snapshotDigest)&&snapshotDigest===index.snapshotDigest,
      'REVIEW_ACCOUNT');
    check(raw32(state.holderPublicKey),'REVIEW_HOLDER');
    same(state,{version:1,holderPublicKey:state.holderPublicKey,rootAnchor:null,operations:[],history:[]});
    const {operationId,issuedAt,expiresAt,keyId,roleExpiresAt,publisher,issuer,group}=proposalData;
    check([publisher,issuer,group].every(n=>Number.isSafeInteger(n)&&n>0)&&publisher!==issuer&&
      typeof keyId==='string'&&/^[a-zA-Z0-9._:-]{1,128}$/.test(keyId),'REVIEW_SEPARATION');
    same(proposalData,{version:1,root,operationId,issuedAt,expiresAt,roleExpiresAt,publisher,issuer,group,keyId,
      gatewayManifestDigest:gateway,targetConsumerManifestDigest:consumer});
    parseReview(review);
    check(review.operationId===operationId&&operationId===index.operationId&&basename(dir)===sha(operationId)&&
      review.registryDigest===inputs.registryDigest&&index.reviewDigest===hash(review)&&
      raw32(review.nonce)&&review.holderPublicKey===state.holderPublicKey,'REVIEW_IDENTITY');
    same(review,{...review,issuedAt,expiresAt,gatewayManifestDigest:gateway,targetConsumerManifestDigest:consumer});
    check(typeof root.publicKey==='string'&&root.publicKey.startsWith('-----BEGIN PUBLIC KEY-----')&&
      !root.publicKey.includes('PRIVATE KEY'),'REVIEW_ROOT');
    same(root,{version:1,purpose:review.purpose,rootId:review.rootId,rootKeyId:review.rootKeyId,publicKey:root.publicKey});
    const key=createPublicKey(root.publicKey),der=key.export({format:'der',type:'spki'});
    check(key.asymmetricKeyType==='ed25519'&&key.export({format:'pem',type:'spki'})===root.publicKey&&
      raw32(der.subarray(-32).toString('base64url'))&&der.subarray(-32).toString('base64url')!==review.holderPublicKey&&
      sha(der)===rootSPKI,'REVIEW_ROOT_PIN');
    const common={operationId,holderPublicKey:review.holderPublicKey,
      gatewayManifestDigest:gateway,targetConsumerManifestDigest:consumer};
    same(plan,{version:2,account,vaultId,root,...common,issuedAt,expiresAt,nonce:review.nonce,registryDigest:inputs.registryDigest});
    same(exchange,{version:1,reviewDigest:index.reviewDigest,operatorDigest:hash(plan),publisher,issuer,group,keyId,roleExpiresAt});
    same(unsigned,{version:1,sdkDigest:inputs.stamp.digest,rootDigest:hash(root),...common,
      reviewDigest:index.reviewDigest,keyId,roleExpiresAt});
    check(Number.isSafeInteger(roleExpiresAt)&&roleExpiresAt>expiresAt&&roleExpiresAt-issuedAt<=86400000&&
      roleExpiresAt<=8640000000000000-28800000,'REVIEW_WINDOW');
    for(const h of handles)h.current();
    if(interrupted){
      check(!lstatSync(indexPath,{throwIfNoEntry:false}),'REVIEW_INDEX_EXISTS');
      return [
        '预审未完成。仅核对遗留原件，不补写索引，不签发，不授权。',
        '原操作号  '+operationId,'原申请摘要  '+reviewSHA,
        '原操作五项资料推算的清单摘要  '+hash(index),
        ...fields.map(name=>name+'  '+index.files[name]),
        '若已经提交或结果不明，请仅查询原记录。不得重建操作或重新生成随机值。',
      ].join('\n')+'\n';
    }
    check(Date.now()<issuedAt,'REVIEW_WINDOW_STARTED_QUERY_ORIGINAL_ONLY');
    return sheet(inputs,[
      '核对结果  原资料内部一致，三个外部摘要匹配。来源真实性和是否仍有效须人工确认。',
      '账户  '+account,
      '保险库标识  '+vaultId,
      '原快照摘要  '+snapshotDigest,
      '原操作号  '+operationId,
      '原申请摘要  '+index.reviewDigest,
      '预审包清单摘要  '+reviewSHA,
      '首次登记计划摘要  '+exchange.operatorDigest,
      '登记随机值  '+review.nonce,
      '申请方公钥  '+review.holderPublicKey,
      '签发根与密钥编号  '+root.rootId+' / '+root.rootKeyId,
      '签发根公钥 SPKI SHA-256  '+rootSPKI,
      '申请端清单摘要  '+consumer,
      '网关清单摘要  '+gateway,
      '发布者标识  '+keyId,
      '申请方 UID  '+publisher+'    签发方 UID  '+issuer+'    交换组 GID  '+group,
      '开始  '+stamp(issuedAt),
      '登记截止  '+stamp(expiresAt),
      '角色最晚截止  '+stamp(roleExpiresAt),
    ]);
  }finally{
    let failure;
    for(const held of handles.reverse())try{held.close();}catch(e){failure??=e;}
    if(failure)throw failure;
  }
}

if(import.meta.main)review(process.argv[2],process.argv.slice(3)).then(text=>process.stdout.write(text)).catch(e=>{
  console.error(JSON.stringify({error:/^[A-Z0-9_]+$/.test(e?.code)?e.code:'REVIEW_REJECTED',admitted:false}));
  process.exitCode=1;
});
