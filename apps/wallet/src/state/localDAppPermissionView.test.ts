import test from 'node:test';
import assert from 'node:assert/strict';
import {WalletConnectSecurityStore} from '../walletConnect/securityStore';
import {createWalletConnectSessionApproval,reviewWalletConnectSessionProposal,digestHex} from '@ynx-chain/wallet-auth';
import {localDAppPermissionView,localDAppCopy} from './localDAppPermissionView';

const a='0x'+'11'.repeat(20),b='0x'+'22'.repeat(20);
function storage(){const values=new Map<string,string>();let writes=0;return{values,get writes(){return writes},getItem:async(key:string)=>values.get(key)??null,setItem:async(key:string,value:string)=>{writes++;values.set(key,value)},deleteItem:async(key:string)=>{writes++;values.delete(key)}}}
function approval(account:string,topic:string,now:number){
  const review=reviewWalletConnectSessionProposal({id:10,verifyContext:{verified:{origin:'https://example.com',validation:'VALID',verifyUrl:'https://verify.walletconnect.com',isScam:false}},params:{id:10,pairingTopic:'c'.repeat(64),expiryTimestamp:Math.floor(now/1000)+300,
    proposer:{publicKey:'d'.repeat(64),metadata:{name:'Public SDK fixture',url:'https://example.com',description:'Isolated fixture only',icons:['https://example.com/icon.png']}},
    requiredNamespaces:{eip155:{chains:['eip155:6423'],methods:['eth_accounts'],events:[]}},optionalNamespaces:{},relays:[{protocol:'irn'}]}},{account,now:new Date(now)});
  return createWalletConnectSessionApproval(review,{approved:true,topic},new Date(now));
}
test('real store read is account-bound and read-only, preserves saved expiry and exposes no session topic',async()=>{
  const s=storage(),store=new WalletConnectSecurityStore(s),now=Date.now();
  await store.saveSession(approval(a,'a'.repeat(64),now));await store.saveSession(approval(b,'b'.repeat(64),now));
  const bytes=[...s.values],writes=s.writes;
  const rows=await store.localGrants(a,()=>{});assert.equal(rows.length,1);assert.equal(rows[0]!.origin,'https://example.com');
  assert.equal(localDAppPermissionView(rows[0]!,now).scope,'address-network');
  assert.equal(localDAppPermissionView(rows[0]!,Date.parse(rows[0]!.expiresAt)).expiry,'expired');
  assert.equal(localDAppPermissionView(rows[0]!,NaN).expiry,'unknown');
  assert.equal((await store.localGrants(b,()=>{})).length,1);assert.equal((await store.localGrants('0x'+'33'.repeat(20),()=>{})).length,0);
  assert.deepEqual([...s.values],bytes);assert.equal(s.writes,writes);assert.ok(!JSON.stringify(rows).includes('a'.repeat(64)));
});
test('real reader refuses foreign-chain and unsupported-method records even with an internally recomputed binding',async()=>{
  for(const fault of ['chain','method']){
    const s=storage(),store=new WalletConnectSecurityStore(s);await store.saveSession(approval(a,'a'.repeat(64),Date.now()));
    const [key,bytes]=[...s.values][0]!,state=JSON.parse(bytes),record=state.sessions[0];
    if(fault==='chain'){record.namespaces.eip155.chains=['eip155:1'];record.namespaces.eip155.accounts=['eip155:1:'+a]}
    else record.namespaces.eip155.methods=['eth_sign'];
    const {sessionBinding,...original}=record;record.sessionBinding=digestHex('YNX_WALLETCONNECT_SESSION_APPROVAL_V1',original);
    s.values.set(key,JSON.stringify(state));const before=[...s.values];
    await assert.rejects(store.localGrants(a,()=>{}));assert.deepEqual([...s.values],before);
  }
});
test('failed or cancelled local reads do not erase retained bytes or claim empty remote permissions',async()=>{
  const s=storage(),store=new WalletConnectSecurityStore(s);await store.saveSession(approval(a,'a'.repeat(64),Date.now()));const bytes=[...s.values];
  await assert.rejects(store.localGrants(a,()=>{throw Error('retired scope')}));assert.deepEqual([...s.values],bytes);
  for(const locale of ['en','zh-Hans']){assert.ok(localDAppCopy(locale,'empty'));assert.ok(localDAppCopy(locale,'failed'));assert.ok(localDAppCopy(locale,'noRemote'))}
  assert.match(localDAppCopy('en','empty'),/does not confirm remote revocation/);assert.match(localDAppCopy('en','noRemote'),/cannot connect, approve or revoke/);
});
