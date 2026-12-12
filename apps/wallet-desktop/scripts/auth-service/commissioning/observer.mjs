// The existing signed Developer daemon observer is independent of the
// PQ device issuer. Neither approval is inferred from the other.
import {createPublicKey,verify} from 'node:crypto';
import {check,sha} from './stage.mjs';
const domain='YNX_WALLET_SERVICE_RUNTIME_INSTANCE_V1\n';
const purpose='wallet-product-session-v2-runtime-instance/v1';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_.:-]{1,128}$/.test(x);
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
export function checkRuntimeBinding(body,role,root,manifestDigest,now){
  check(root.version===1&&root.purpose===purpose&&id(root.rootId)&&id(root.rootKeyId)&&
    typeof root.publicKey==='string'&&root.publicKey.startsWith('-----BEGIN PUBLIC KEY-----')&&
    !root.publicKey.includes('PRIVATE KEY'),'RUNTIME_ROOT');
  check(body.version===1&&body.purpose===purpose&&body.rootId===root.rootId&&
    body.rootKeyId===root.rootKeyId&&id(body.registrationId)&&body.service==='wallet-product-session-v2'&&
    body.productId==='developer'&&body.platform==='macos'&&body.gatewayOrigin==='https://wallet-auth.ynxweb4.com',
    'RUNTIME_SERVICE');
  check(body.keyId===role.keyId&&body.roleDigest===role.roleDigest&&body.registryDigest===role.registryDigest&&
    body.gatewayManifestDigest===manifestDigest&&digest(manifestDigest)&&id(body.instanceId)&&digest(body.currentReference),
    'RUNTIME_BINDING');
  check(['::1','127.0.0.1'].includes(body.bindAddress)&&Number.isSafeInteger(body.bindPort)&&body.bindPort>=1&&body.bindPort<=65535,
    'RUNTIME_BIND');
  check(Number.isSafeInteger(body.issuedAtMs)&&Number.isSafeInteger(body.expiresAtMs)&&body.issuedAtMs>=role.issuedAtMs&&
    body.expiresAtMs<=role.expiresAtMs&&body.issuedAtMs<=now&&now<body.expiresAtMs&&
    body.expiresAtMs-body.issuedAtMs<=86400000,'RUNTIME_WINDOW');
}
export async function prepareObserver(context,request,mode){
  const {load,inputs,exact,canonical,finalChecks}=context;
  exact(request,['roleSource','instanceSource','instance']);
  const {roleSource,instanceSource:s,instance}=request;
  const signed=mode==='observer';
  const paths=['rootPath','rootDigest','gatewayManifestPath','gatewayManifestDigest','registryPath','registryFileDigest'];
  exact(s,signed?[...paths,'instancePath','instanceDigest']:paths);
  const {prepareOriginalWalletServiceAdmissionHolderBinding}=await load('src/original-wallet-service-admission.js');
  const {readOriginalOperationProtectedSource:read}=await load('src/original-operation-protected-startup.js');
  const holder=prepareOriginalWalletServiceAdmissionHolderBinding(roleSource,()=>new Date());
  const role=holder.binding;
  check(role.roleDigest===roleSource.roleDigest&&role.registryDigest===inputs.registryDigest&&
    s.registryFileDigest===inputs.registryFileDigest,'RUNTIME_REGISTRY');
  function original(path,digest){
    const raw=read(path,digest);
    finalChecks.push(()=>check(read(path,digest).equals(raw),'RUNTIME_INPUT_CHANGED'));
    return raw.toString('utf8');
  }
  const rootRaw=original(s.rootPath,s.rootDigest),root=JSON.parse(rootRaw);
  exact(root,['version','purpose','rootId','rootKeyId','publicKey']);
  check(canonical(root)===rootRaw,'RUNTIME_ROOT_CANONICAL');
  original(s.gatewayManifestPath,s.gatewayManifestDigest);
  original(s.registryPath,s.registryFileDigest);
  exact(instance,['registrationId','instanceId','currentReference','bindAddress','bindPort','issuedAtMs','expiresAtMs']);
  const roleBinding={keyId:role.keyId,roleDigest:role.roleDigest,registryDigest:role.registryDigest};
  const body={version:1,purpose,rootId:root.rootId,rootKeyId:root.rootKeyId,service:'wallet-product-session-v2',
    productId:'developer',platform:'macos',gatewayOrigin:'https://wallet-auth.ynxweb4.com',...roleBinding,
    gatewayManifestDigest:s.gatewayManifestDigest,...instance};
  const now=Date.now();
  const current=()=>{
    holder.assertCurrent();
    const end=Date.now();
    check(end>=now,'RUNTIME_CLOCK');
    checkRuntimeBinding(body,role,root,s.gatewayManifestDigest,end);
  };
  current();
  finalChecks.push(current);
  const key=createPublicKey(root.publicKey);
  check(key.asymmetricKeyType==='ed25519','RUNTIME_KEY_TYPE');
  const message=Buffer.from(domain+canonical(body));
  if(!signed)return {review:{body,messageSHA256:sha(message)},message};
  const text=original(s.instancePath,s.instanceDigest),envelope=JSON.parse(text);
  exact(envelope,['body','signature']);
  check(canonical(envelope)===text&&canonical(envelope.body)===canonical(body)&&
    typeof envelope.signature==='string'&&/^[A-Za-z0-9_-]{86}$/.test(envelope.signature),'RUNTIME_ENVELOPE');
  const signature=Buffer.from(envelope.signature,'base64url');
  check(signature.length===64&&signature.toString('base64url')===envelope.signature&&
    verify(null,message,key,signature),'RUNTIME_SIGNATURE');
  return {observer:{instanceSource:s,roleBinding},review:{expiresAtMs:body.expiresAtMs,instanceDigest:s.instanceDigest}};
}
