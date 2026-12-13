// Optional cross-check of independently signed, original DATA. Neither a
// role provider nor a replacement for live PID, code, current and FD checks.
import {isAbsolute,normalize} from 'node:path';
import {check,sha} from '../commissioning/stage.mjs';
import {checkWindow} from '../commissioning/source.mjs';

const roles=['root','profile','current','subject'];
const hex=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const number=x=>Number.isSafeInteger(x)&&x>=0;
const pid=x=>number(x)&&x>1&&x<=2147483647;
const same=(a,b,fields,code)=>check(fields.every(k=>a[k]===b[k]),code);

export function checkChannel(selection,request,exact){
  check(selection?.originalServiceRole==='original-private-daemon','DAEMON_ROLE');
  const {originalServiceSocket:path,originalServiceChannel:channel,originalServicePID}=selection;
  check(pid(originalServicePID),'DAEMON_PID');
  check(typeof path==='string'&&isAbsolute(path)&&normalize(path)===path&&!path.includes('\0')&&
    !path.endsWith('/')&&Buffer.byteLength(path)<104,'DAEMON_SOCKET');
  const fields=['consumerManifestDigest','gatewayManifestDigest','registryDigest','currentReference'];
  exact(channel,['version','parentIdentity','peer',...fields]);
  check(channel.version==='YNX-REGISTERED-PRIVATE-CHANNEL/v1'&&fields.every(k=>hex(channel[k])),'DAEMON_CHANNEL');
  same(channel,request,fields,'DAEMON_REQUEST');
  const parent=channel.parentIdentity;
  exact(parent,['device','inode','uid','gid','mode','nlink']);
  check(Object.values(parent).every(number)&&parent.mode===0o700&&parent.nlink>0&&parent.inode>0,'DAEMON_PARENT');
  const peer=channel.peer;
  exact(peer,['pid','startSeconds','startMicroseconds','codeHashBase64']);
  check(pid(peer.pid)&&peer.pid!==originalServicePID&&number(peer.startSeconds)&&peer.startSeconds>0&&
    number(peer.startMicroseconds)&&peer.startMicroseconds<1000000&&typeof peer.codeHashBase64==='string'&&
    peer.codeHashBase64.length>0&&Buffer.from(peer.codeHashBase64,'base64').toString('base64')===peer.codeHashBase64,
    'DAEMON_PEER');
}

export async function reviewNative(ctx,observer,request){
  const {load,exact,canonical,read,finalChecks}=ctx;
  exact(request,['root','enrollment','profile','policy','registrations','registrationWindow','nativeChainId']);
  const {policy,registrations,registrationWindow:window,nativeChainId}=request;
  exact(registrations,roles);exact(window,['notBeforeMs','expiresAtMs']);
  check(typeof nativeChainId==='string'&&/^[1-9][0-9]*$/.test(nativeChainId),'DAEMON_CHAIN');
  const {parsePQAccountAuthorization}=await load('src/pq-wallet-policy.js');
  const {verifyOriginalAuthSourceProfileV2}=await load('native/original-auth-identity-source-v2-verifier.mjs');
  const {prepareOriginalWalletServiceAdmission}=await load('src/original-wallet-service-admission.js');
  const root=read(request.root,16384),enrollment=read(request.enrollment,393216),profile=read(request.profile,393216);
  const {networkId}=JSON.parse(root),views={};
  for(const role of roles){
    const input=JSON.parse(read(registrations[role],393216));
    views[role]=parsePQAccountAuthorization(input,{chainId:networkId,nativeChainId,owner:input.owner});
  }
  check(new Set(roles.map(k=>views[k].executionHeight)).size===1,'DAEMON_REGISTRATION_HEIGHT');
  const start=Date.now();
  const validate=()=>{
    const now=Date.now();
    check(now>=start,'DAEMON_CLOCK');
    checkWindow(window,now,30000);
    const result=verifyOriginalAuthSourceProfileV2(root,enrollment,profile,policy,views,now);
    check(result.dataOnly===true&&result.nativeAdmission===false,'DAEMON_PROFILE');
    const selected=result.profile.selection,request=selected.expectedRequest;
    checkChannel(selected,request,exact);
    check(canonical(selected.sourceSelection)===canonical(observer.roleSource),'DAEMON_PUBLISHER');
    same(request,observer.instance,['currentReference','instanceId'],'DAEMON_INSTANCE');
    same(request,observer.instanceSource,['gatewayManifestDigest'],'DAEMON_MANIFEST');
    check(request.registryDigest===ctx.inputs.registryDigest,'DAEMON_REGISTRY');
    const gate=prepareOriginalWalletServiceAdmission(selected.sourceSelection,
      selected.receiptSelection,request,()=>new Date());
    const {service,productId,platform,gatewayOrigin}=request;
    for(const operation of request.operations)gate.assertCurrent({service,productId,platform,gatewayOrigin,operation});
    checkWindow(window,Date.now(),30000);
    return {profileDigest:sha(profile),executionHeight:result.executionHeight,
      signedAdmissionMatched:true,nativeAdmission:false,liveCurrentChecked:false};
  };
  const report=validate();
  finalChecks.push(validate);
  return report;
}
