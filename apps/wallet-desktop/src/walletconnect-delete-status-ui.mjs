// Display-only session deletion observations. No API here can retry, approve,
// reveal raw topics/errors, or assert durable storage or remote finality.
const message=(storage,handler)=>{
 const s={pending:'本地记录写入等待中 / Local record write pending',unknown:'本地记录结果未知 / Local record outcome unknown','readback-confirmed':'本地记录已回读，持久性未确认 / Local record read back; durability unconfirmed'}[storage];
 const h={pending:'删除处理等待中 / Deletion handler pending',failed:'删除处理未确认 / Deletion handler unconfirmed',completed:'删除处理回调已返回 / Deletion handler returned'}[handler];
 return `${s} · ${h} · 远端最终状态未确认 / Remote finality unconfirmed`;
};
function parse(payload){
 if(!payload||payload.ok!==true||!payload.value||!Array.isArray(payload.value.records)||payload.value.records.length>64||typeof payload.value.overflow!=='boolean')return null;
 const seen=new Set(),out=[];
 for(const row of payload.value.records){
  if(!row||typeof row.id!=='string'||!/^[a-f0-9]{64}$/.test(row.id)||seen.has(row.id)||!['pending','unknown','readback-confirmed'].includes(row.storage)||!['pending','failed','completed'].includes(row.handler)||typeof row.complete!=='boolean'||row.scope!=='current-process'||row.storageDurable!==false||row.remoteFinality!==false||row.retryAuthorized!==false)return null;
  seen.add(row.id);out.push({id:row.id,storage:row.storage,handler:row.handler});
 }
 return {records:out,overflow:payload.value.overflow};
}
export function createWalletConnectDeleteStatusUI({document:doc,root,read}){
 let revision=0,latest=null,unavailable=false;
 function render(){
  root.replaceChildren();if(!latest&&!unavailable){root.hidden=true;return;}
  root.hidden=false;const title=doc.createElement('h3');title.textContent='连接删除的本地状态 / Local connection deletion status';root.append(title);
  const scope=doc.createElement('p');scope.textContent='仅显示本次运行的观察；重启前未确认的状态不会在此恢复。 / Current run only; earlier unconfirmed outcomes are not restored here.';root.append(scope);
  if(unavailable){const p=doc.createElement('p');p.textContent='状态刷新未确认，保留上次显示。 / Status refresh unconfirmed; showing last known observations.';root.append(p);}
  for(const row of latest?.records??[]){const p=doc.createElement('p');p.textContent=`${row.id} · ${message(row.storage,row.handler)}`;root.append(p);}
  if(latest?.overflow){const p=doc.createElement('p');p.textContent='还有更多记录未显示；本次运行的原状态仍保留。 / More records are not displayed; original states remain retained during this run.';root.append(p);}
 }
 async function refresh(){const selected=++revision;let result;try{result=await read();}catch{if(selected===revision){unavailable=true;render();}return false;}if(selected!==revision)return false;const parsed=parse(result);if(!parsed){unavailable=true;render();return false;}latest=parsed;unavailable=false;render();return true;}
 return Object.freeze({refresh,invalidate(){revision++;},render});
}
