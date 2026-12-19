/** Local summaries and explicit original-outcome queries. A query may persist
 * its observation locally; it never polls, publishes, signs or launches callbacks. */
export function createSessionRecoveryUI({api,getKeyState,document:doc=document,schedule=setTimeout,cancel=clearTimeout}){
 const section=doc.createElement('section'),title=doc.createElement('h3'),help=doc.createElement('p'),refresh=doc.createElement('button'),rows=doc.createElement('div'),output=doc.createElement('p');
 if(output.style)output.style.overflowWrap='anywhere';
 section.id='session-original-recovery';title.textContent='登录原件恢复 / Sign-in original recovery';
 help.textContent='保留原签名与未知结果。查询可能把观察结果保存到本地，不重新签名、发布或回跳；过期记录不会恢复为新授权。 / An original outcome query may save its observation locally; no new signature, publication, callback or grant.';
 refresh.type='button';refresh.disabled=true;refresh.textContent='查看本地记录 / Show local records';output.setAttribute('role','status');section.append(title,help,refresh,rows,output);doc.querySelector('#backup-section').append(section);
 let generation=0,listEpoch=0,stamp='',busy=false,buttons=[],active=null;const physical=new Map();
 const stateKey=s=>JSON.stringify([s.account,s.revision,s.locked,s.authenticating]);
 const render=()=>{const s=getKeyState(),next=stateKey(s);if(next!==stamp){stamp=next;generation++;listEpoch++;active=null;busy=false;rows.replaceChildren();buttons=[];output.textContent='';}refresh.disabled=busy||s.locked||s.authenticating||!s.account||typeof api?.sessionPublicationRecords!=='function';for(const button of buttons)button.disabled=busy||s.locked||s.authenticating||!s.account||typeof api?.sessionPublicationOutcome!=='function'||button.unavailable;};
 const start=()=>{render();if(busy||refresh.disabled)return null;const account=getKeyState().account;if(physical.has(account)||physical.size>=2){output.textContent='先前查询可能仍在进行；等待结束后再手动查询，保留原记录。 / An earlier query may still be running. Wait before checking again; preserve the original.';return null;}const owner={account,token:generation,security:stamp};active=owner;busy=true;render();owner.live=()=>{render();return active===owner&&owner.token===generation&&owner.security===stamp;};return owner;};
 const finish=owner=>{if(active===owner){active=null;busy=false;}render();};
 const bounded=async(owner,action)=>{const token={};physical.set(owner.account,token);let promise;try{promise=Promise.resolve(action());}catch(error){physical.delete(owner.account);throw error;}const settled=()=>{if(physical.get(owner.account)===token)physical.delete(owner.account);};promise.then(settled,settled);let timer;const deadline=new Promise((_,reject)=>{timer=schedule(()=>reject(Object.assign(Error('SESSION_RECOVERY_TIMEOUT'),{code:'SESSION_RECOVERY_TIMEOUT'})),15000);timer?.unref?.();});try{return await Promise.race([promise,deadline]);}finally{cancel(timer);}};
 refresh.addEventListener('click',async()=>{
  const owner=start();if(!owner)return;const live=owner.live;
  const listToken=++listEpoch;
  rows.replaceChildren();buttons=[];output.textContent='正在读取本机登录记录… / Reading local sign-in records…';
  try{
   const response=await bounded(owner,()=>api.sessionPublicationRecords());if(!live())return;
   if(response?.ok!==true||!Array.isArray(response.value)||response.value.length>8)throw Error('LOCAL_RECORDS_UNAVAILABLE');
   const seen=new Set();
   for(const row of response.value){
    // The journal is selected by digest. Main returns the original request ID,
    // not the new transport ID that it uses for each outcome query.
    const {requestId,requestDigest,createdAt,productId,publicationStatus,signed}=row??{};
    if(typeof requestId!=='string'||!/^[A-Za-z0-9._:-]{1,128}$/.test(requestId)||
       typeof requestDigest!=='string'||!/^[a-f0-9]{64}$/.test(requestDigest)||seen.has(requestDigest)||
       typeof createdAt!=='string'||new Date(createdAt).toISOString()!==createdAt||
       typeof signed!=='boolean'||typeof productId!=='string'||!/^[a-z][a-z0-9-]{1,31}$/.test(productId)||
       !['publish-unknown','reference-ready','not-published'].includes(publicationStatus))throw Error('LOCAL_RECORDS_INVALID');
    seen.add(requestDigest);
    const line=doc.createElement('p'),label=doc.createElement('span'),check=doc.createElement('button');
    // The journal enforces uniqueness by digest, not by request ID. Keep
    // the same visible row number in the status until the list is retired.
    const identity=`#${seen.size} · ${productId} · ${requestId}`;
    label.id='session-original-label-'+seen.size;label.dir='ltr';
    if(label.style)label.style.overflowWrap='anywhere';
    label.textContent=`${identity} · ${new Date(createdAt).toLocaleString()} · ${publicationStatus} · ${requestDigest} `;
    check.setAttribute('aria-describedby',label.id);
    check.type='button';check.textContent='核对原结果（可能本地保存） / Check original (may save locally)';check.unavailable=!signed||publicationStatus==='not-published';
    check.addEventListener('click',async()=>{
     render();if(listToken!==listEpoch||check.unavailable||typeof api?.sessionPublicationOutcome!=='function')return;
     const query=start();if(!query)return;const current=query.live;
     const report=message=>{output.textContent=identity+' · '+message;};
     report('正在核对这笔原申请… / Checking this original request…');
     try{
      const reply=await bounded(query,()=>api.sessionPublicationOutcome(requestDigest));if(!current())return;const value=reply?.value;
      if(reply?.ok!==true||value?.requestId!==requestId||typeof value.expired!=='boolean'||
         !['pending','completed','not_found'].includes(value.state)||value.retryAuthorized!==false||
         value.callbackEmitted!==false||value.productSessionCreated!==false)throw Error('ORIGINAL_OUTCOME_UNAVAILABLE');
      report(value.state==='not_found'?'原服务当前未找到匹配记录；仍保留未知结果，不会重新发布。 / Not found is only an observation; original remains UNKNOWN, no republish.':`${value.state==='completed'?'原服务记录已完成 / Original service record completed':'原服务记录仍待处理 / Original service record pending'}${value.expired?' · 请求已过期 / Request expired':''}。观察结果可能保存在本地，未产生新授权或回跳。 / Observation may save locally; no new grant or callback.`);
     }catch(error){if(current())report(error?.code==='SESSION_RECOVERY_TIMEOUT'?'原查询可能仍在进行，也可能保存观察结果；等待结束，不自动重试。 / Original query may still be running and may save its observation locally; wait without automatic retry.':'无法确认原结果；保留记录，不会重新签名、发布或回跳。 / Original outcome unavailable; retained, no automatic retry.');}
     finally{finish(query);}
    });
    buttons.push(check);line.append(label,check);rows.append(line);
   }
   output.textContent=response.value.length?'请选择原记录；查询可能保存观察结果。 / Select an original; its observation may be saved.':'此设备未找到原记录；这不能证明此前没有操作。 / No local originals found; this does not prove no earlier operation.';
  }catch(error){if(live()){rows.replaceChildren();buttons=[];output.textContent=error?.code==='SESSION_RECOVERY_TIMEOUT'?'先前读取可能仍在进行；等待结束并保留原记录。 / An earlier read may still be running; wait and preserve the original records.':'本地记录无法验证；请保留钱包数据。 / Local records unavailable; preserve this Wallet.';}}
  finally{finish(owner);}
 });
 return Object.freeze({render});
}
