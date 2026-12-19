import test from 'node:test';
import assert from 'node:assert/strict';
import {rolesOK,plistBytes} from './draft.mjs';
test('submission group must satisfy the bound launcher and actual caller roles',()=>{
 const ids={user:{id:603},group:{id:607},clients:{id:611}};
 const observed={receiverUid:603,receiverGid:607,receiverGroups:[607],submitUid:617,submitGroups:[611,678]};
 rolesOK(ids,observed);
 for(const change of [{receiverUid:709},{receiverGid:611},{receiverGroups:[]},
    {receiverGroups:[607,611]},{submitUid:603},{submitGroups:[987]},{submitGroups:[607,611]}])
  assert.throws(()=>rolesOK(ids,{...observed,...change}),{code:'INTAKE_EFFECTIVE_GROUPS'});
 assert.throws(()=>rolesOK({...ids,clients:{id:100}},{...observed,submitGroups:[100]}),
  {code:'INTAKE_EFFECTIVE_GROUPS'});
});
test('system plist roundtrip preserves integer, boolean and spaced file name',()=>{
 const data=plistBytes({publicOnly:[432,true,'Wallet QA']}).toString();
 assert.match(data,/<integer>432<\/integer>/);
 assert.match(data,/<true\/>/);
 assert.match(data,/<string>Wallet QA<\/string>/);
});
