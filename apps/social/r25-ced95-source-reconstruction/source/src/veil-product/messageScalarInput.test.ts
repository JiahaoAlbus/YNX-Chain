import assert from 'node:assert/strict';
import test from 'node:test';
import { validateProductCommand, type VeilProductCommand } from './productModel';
import { VeilProductController } from './productController';
const view={kind:'AUTHORIZED',accountViewRef:'public-account',viewRevision:'public-view',profile:{displayName:'Public',publicIdentifier:'public'},conversations:[{id:'room',title:'Room',preview:'',unreadCount:0}],messages:[],activeConversationId:'room',messageWindow:{mode:'latest',anchorMessageId:null,hasEarlier:false},contacts:[],contactRequests:[],blockedContacts:[],moments:[],devices:[],audiences:[],recoveries:[],actions:['sendMessage','saveDraft','sendAttachment'],localAi:'unsupported'};
const commands=(text:string):[VeilProductCommand,VeilProductCommand,VeilProductCommand]=>[
 {type:'sendMessage',viewRevision:'public-view',conversationId:'room',body:text,replyToMessageId:null},
 {type:'saveDraft',viewRevision:'public-view',conversationId:'room',draftRevision:'0',body:text,replyToMessageId:null},
 {type:'sendAttachment',viewRevision:'public-view',conversationId:'room',selectionReference:'public-selection',caption:text},
];
test('message, draft and attachment caption reject unpaired UTF-16 before admission',()=>{
 for(const text of ['\ud800','\udc00','a\ud800b','\udc00\ud800']) for(const command of commands(text)) assert.equal(validateProductCommand(command)?.code,'INPUT_INVALID',command.type);
});
test('valid emoji and combining text remain valid in message, draft and caption',()=>{
 for(const text of ['Hello 😀','e\u0301','👨‍👩‍👧‍👦']) for(const command of commands(text)) assert.equal(validateProductCommand(command),null,command.type);
 assert.equal(validateProductCommand(commands('')[1]),null);assert.equal(validateProductCommand(commands('')[2]),null);
});
test('controller refuses unpaired text without selecting an operation or pending original',()=>{
 const c=new VeilProductController();c.activate();const read=c.beginRead();assert.ok(read);c.completeRead(read,{context:read.context,snapshot:view});c.release(read);
 const command=commands('keep\ud800text')[0];assert.equal(c.beginExecute(command,1),null);assert.equal(c.getSnapshot().pending.length,0);assert.equal(c.getSnapshot().busy,false);assert.equal(c.getSnapshot().error,'INPUT_INVALID');
});
