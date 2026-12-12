import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {decodeSnapshotReply} from './productBoundary';
import {messageStatusKey} from './productModel';
import {productCopy} from './copy';
import {VeilProductController} from './productController';
const snapshot = () => ({kind:'AUTHORIZED', accountViewRef:'public-account', viewRevision:'6',
  profile:{displayName:'Public',publicIdentifier:'public'}, activeConversationId:'room-a',messageWindow:{mode:'latest',anchorMessageId:null,hasEarlier:false},
  conversations:[{id:'room-a',title:'Public peer',preview:'',unreadCount:0}],
  messages:[{id:'original-aborted',conversationId:'room-a',senderLabel:'Public',body:'Retained unsent text',
    direction:'outgoing',submission:'aborted',delivery:'unconfirmed',attachments:[],replyToMessageId:null}],
  contacts:[], contactRequests:[], moments:[], devices:[], audiences:[], recoveries:[],
  actions:['sendMessage','openConversation'],localAi:'unsupported'});
const context = {callId:1,epoch:1,action:'readSnapshot',accountViewRef:null,viewRevision:null} as const;
test('normal snapshot retains aborted text and presents an explicit not-sent status', () => {
  const state=decodeSnapshotReply({context,snapshot:snapshot()},context);
  assert.equal(state.kind,'AUTHORIZED');
  if(state.kind!=='AUTHORIZED') throw Error('expected normal view');
  const message=state.messages[0]!;
  assert.equal(message.body,'Retained unsent text');
  assert.equal(messageStatusKey(message),'aborted');
  assert.equal(productCopy('en','aborted'),'Not sent');
  assert.equal(productCopy('zh','aborted'),'未发送');
  assert.ok(Object.isFrozen(message));
});
test('aborted cannot be delivered/read or represent a received message',()=>{
  for(const delivery of ['delivered','read']) {
    const raw=snapshot();raw.messages[0]!.delivery=delivery;
    assert.throws(()=>decodeSnapshotReply({context,snapshot:raw},context));
  }
  const raw=snapshot();raw.messages[0]!.direction='incoming';
  assert.throws(()=>decodeSnapshotReply({context,snapshot:raw},context));
});
test('controller cannot reply to aborted text but permits a distinct explicit new draft',()=>{
  const c=new VeilProductController();c.activate();const lease=c.beginRead();assert.ok(lease);
  c.completeRead(lease,{context:lease.context,snapshot:snapshot()});c.release(lease);
  assert.equal(c.beginExecute({type:'sendMessage',viewRevision:'6',conversationId:'room-a',body:'New reply',replyToMessageId:'original-aborted'}),null);
  const next=c.beginExecute({type:'sendMessage',viewRevision:'6',conversationId:'room-a',body:'New draft',replyToMessageId:null});
  assert.ok(next);assert.equal(next.command?.type,'sendMessage');
  assert.equal(c.getSnapshot().pending.length,0);
});

test('actual Kotlin normal-read aborted projection reaches the normal JS decoder and status label', {skip:!process.env.VEIL_PUBLIC_KOTLIN_PROJECTION}, () => {
  const produced=JSON.parse(readFileSync(process.env.VEIL_PUBLIC_KOTLIN_PROJECTION!, 'utf8')) as unknown;
  const decoded=decodeSnapshotReply({context,snapshot:produced},context);
  assert.equal(decoded.kind,'AUTHORIZED');
  if(decoded.kind!=='AUTHORIZED') throw Error('expected actual producer projection');
  assert.equal(decoded.accountViewRef,'public-account');
  assert.equal(decoded.messages.length,1);
  const message=decoded.messages[0]!;
  assert.equal(message.body,'Original unsent text');
  assert.equal(messageStatusKey(message),'aborted');
  assert.equal(productCopy('zh',messageStatusKey(message)),'未发送');
  assert.equal(decoded.recoveries.length,0);
  assert.ok(decoded.actions.includes('sendMessage'));
  assert.equal(message.delivery,'unconfirmed');
});
