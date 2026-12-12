import test from 'node:test';
import assert from 'node:assert/strict';
import {sessionOwnedValue,taskActionCurrent} from './taskSessionView';

test('task content is hidden on the first render after logout or session replacement',()=>{
 const first={},second={},privateView={answer:'original private result'};
 assert.equal(sessionOwnedValue(first,first,privateView),privateView);
 assert.equal(sessionOwnedValue(undefined,first,privateView),null);
 assert.equal(sessionOwnedValue(second,first,privateView),null);
 assert.equal(sessionOwnedValue(undefined,undefined,privateView),null);
});
test('a delayed task confirmation and rejection cannot act on or write into a replacement session',async()=>{
 const first={},second={},oldController={},newController={};let session:object|undefined=first,controller:object|null=oldController,executions=0,shown=0;
 let live=true;const current=()=>taskActionCurrent(session,controller,first,oldController,live);
 let reject!:(reason:Error)=>void;const oldWork=new Promise<void>((_,fail)=>{reject=fail}).catch(()=>{if(current())shown++});
 const pending=Promise.resolve().then(()=>{if(current())executions++});
 session=second;controller=newController;reject(Error('old session error'));await Promise.all([pending,oldWork]);
 assert.equal(executions,0);assert.equal(shown,0);
 assert.equal(taskActionCurrent(first,oldController,first,oldController,true),true);
 assert.equal(taskActionCurrent(first,oldController,first,oldController,false),false);
 assert.equal(taskActionCurrent(undefined,null,undefined,null,true),false);
});
