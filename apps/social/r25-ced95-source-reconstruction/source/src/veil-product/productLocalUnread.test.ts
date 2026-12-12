import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {decodeSnapshotReply,decodeExecuteReply,isProductMutation} from './productBoundary';
import {validateProductCommand} from './productModel';
import {VeilProductController} from './productController';
const command={type:'markConversationRead',viewRevision:'10',conversationId:'room-a',throughMessageId:'incoming-a2'} as const;
const snapshot=()=>({kind:'AUTHORIZED',accountViewRef:'public-account',viewRevision:'10',profile:{displayName:'Public',publicIdentifier:'public'},
 conversations:[{id:'room-a',title:'Public room',preview:'Confirmed text',unreadCount:2}],activeConversationId:'room-a',messageWindow:{mode:'latest',anchorMessageId:null,hasEarlier:false},
 messages:[{id:'incoming-a2',conversationId:'room-a',senderLabel:'Peer',body:'Visible text',direction:'incoming',submission:'confirmed',delivery:'unconfirmed',attachments:[]}],
 contacts:[],contactRequests:[],moments:[],devices:[],audiences:[],recoveries:[],actions:['markConversationRead','sendMessage'],localAi:'unsupported'});
const context={callId:2,epoch:1,action:'markConversationRead',accountViewRef:'public-account',viewRevision:'10'} as const;
test('visible-through read command is strict local metadata, never a message mutation',()=>{
 assert.equal(validateProductCommand(command),null);assert.equal(isProductMutation(command),false);
 assert.notEqual(validateProductCommand({...command,throughMessageId:''}),null);
 const extra={...command,hidden:1};assert.notEqual(validateProductCommand(extra),null);
});
test('controller requires current selected and projected message before local watermark admission',()=>{
 const c=new VeilProductController();c.activate();const r=c.beginRead();assert.ok(r);
 c.completeRead(r,{context:r.context,snapshot:snapshot()});c.release(r);
 assert.equal(c.beginExecute({...command,throughMessageId:'unloaded-original'}),null);
 assert.equal(c.beginExecute({...command,conversationId:'other-room'}),null);
 const lease=c.beginExecute(command);assert.ok(lease);assert.equal(c.getSnapshot().pending.length,0);
});
test('only a read snapshot with null Native original can acknowledge local watermark',()=>{
 const raw={context,result:{kind:'snapshot',completion:'read',originalOperationRef:null,snapshot:snapshot()}};
 assert.equal(decodeExecuteReply(raw,context,command).kind,'snapshot');
 assert.throws(()=>decodeExecuteReply({...raw,result:{...raw.result,completion:'confirmed'}},context,command));
 assert.throws(()=>decodeExecuteReply({...raw,result:{kind:'pending',disposition:'unknown',originalOperationRef:'made-up-original'}},context,command));
});
test('actual Kotlin unread projection reaches normal JS boundary without changing peer delivery', {skip:!process.env.VEIL_PUBLIC_UNREAD_PROJECTION},()=>{
 const projected=JSON.parse(readFileSync(process.env.VEIL_PUBLIC_UNREAD_PROJECTION!,'utf8')) as unknown;
 const read={...context,action:'readSnapshot' as const};
 const decoded=decodeSnapshotReply({context:read,snapshot:projected},read);
 assert.equal(decoded.kind,'AUTHORIZED');if(decoded.kind!=='AUTHORIZED') throw Error('expected projection');
 assert.equal(decoded.conversations[0]?.unreadCount,2);
 assert.ok(decoded.messages.every(x=>x.delivery==='unconfirmed'));
});
