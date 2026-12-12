const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
const state={token:sessionStorage.getItem('ynx-ai-token')||'',deviceId:sessionStorage.getItem('ynx-ai-device')||'',account:sessionStorage.getItem('ynx-ai-account')||'',challengeId:'',conversationId:'',conversationArchived:false,conversations:[],generationId:'',abort:null,lastPrompt:'',archived:false,provider:null,signingOut:false,sessionEpoch:0};
let privateSession=null,privateLoginEpoch=0;
const taskUI={epoch:0,task:null,cursor:0,latestCursor:0,hasMore:false,changed:false,events:[],steps:new Map(),busy:false,notice:'',needsRead:false,closed:false,listCursor:'',listHasMore:false};
const taskHistory=new Map();
let fixtureAuthEnabled=false;state.sessionSuspended=false;
function renderFixtureAuth(){const form=$('#challenge-form');form.classList.toggle('hidden',!fixtureAuthEnabled);form.hidden=!fixtureAuthEnabled;form.inert=!fixtureAuthEnabled;const tools=$('#fixture-tools');if(tools)tools.dataset.enabled=String(fixtureAuthEnabled);$('#proof-step').classList.add('hidden');}
let byokCatalog=[],byokCredentials=[];
function hasAISession(){return Boolean(state.token||privateSession?.current.status==='connected')}
const signoutNoticeKey='ynx-ai-signout-status';
function clearAISession(){state.sessionEpoch+=1;resetTaskUI();resetBYOKUI();for(const key of ['ynx-ai-token','ynx-ai-account','ynx-ai-device'])sessionStorage.removeItem(key);state.token='';state.account='';state.deviceId='';state.challengeId='';state.conversationId='';state.conversations=[];state.lastPrompt='';state.provider=null;state.abort?.abort();state.abort=null;state.generationId=''}
function showSignoutNotice(){const status=sessionStorage.getItem(signoutNoticeKey);if(status)$('#auth-error').textContent=status==='wallet-changed'?'Wallet identity changed. The local AI session was cleared; remote revocation is not confirmed.':status==='permission-changed'?'Wallet account access ended. AI access is suspended here; remote AI revocation is not confirmed.':status==='expired'?'Your AI session is no longer valid. Sign in again to continue.':status==='revoked'?'Signed out on this device. The server confirmed revocation of this AI session.':'Signed out on this device. Server revocation is not confirmed; this AI session may still be active on the server.'}
const scopes=['ai:conversations','ai:generate','ai:permissions','ai:data-control'];
async function api(path,options={}){const epoch=state.sessionEpoch;if(state.signingOut)throw new Error('The AI session has ended.');if(state.sessionSuspended&&path!=='/api/auth/session')throw new Error('AI access is suspended until session readback completes.');const headers={...(options.body?{'Content-Type':'application/json'}:{}),...(state.token?{Authorization:`Bearer ${state.token}`,'X-YNX-Device-ID':state.deviceId}:{})};const response=await aiRequest(path,{...options,headers:{...headers,...options.headers}},async response=>{const data=response.status===204?null:await response.json().catch(()=>({error:`HTTP ${response.status}`}));return {status:response.status,ok:response.ok,json:async()=>data}});if(state.signingOut||epoch!==state.sessionEpoch)throw new Error('The AI session has ended.');if(response.status===204)return null;const data=await response.json().catch(()=>({error:`HTTP ${response.status}`}));if(state.signingOut||epoch!==state.sessionEpoch)throw new Error('The AI session has ended.');if(!response.ok){const error=new Error(data.error||`HTTP ${response.status}`);error.status=response.status;throw error}return data}
async function loadPublicStatus(){const badge=$('#public-status-badge');try{const response=await fetch('/api/public-status',{headers:{Accept:'application/json'}});const data=await response.json();if(!response.ok||!data.gatewayReady)throw new Error(data.status||'Gateway unavailable');badge.textContent='Gateway ready';badge.className='runtime-badge available';$('#public-gateway').textContent='Operational';$('#public-provider').textContent=`${data.provider} · ${data.model}`;$('#public-status-detail').textContent=`${data.status} ${data.providerGenerationEvidence}.`;badge.title=`Source: ${data.source} · ${data.asOf}`}catch(error){badge.textContent='Unavailable';badge.className='runtime-badge unavailable';$('#public-gateway').textContent='Unavailable';$('#public-provider').textContent='No substitute model';$('#public-status-detail').textContent=error.message}}
function toast(message){const node=$('#toast');node.textContent=message;node.classList.add('show');setTimeout(()=>node.classList.remove('show'),2200)}
function escapeHTML(value=''){return value.replace(/[&<>'"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]))}

$('#challenge-form').addEventListener('submit',async event=>{event.preventDefault();if(state.signingOut)return;$('#auth-error').textContent='';try{const meta=await api('/api/meta');if(!meta.localFixtureAuthEnabled)throw new Error('Canonical YNX Wallet integration is not deployed. Sign-in is fail-closed; no local session was created.');const out=await api('/api/auth/challenges',{method:'POST',body:JSON.stringify({account:$('#account').value,deviceId:$('#device-id').value,deviceSigningPublicKey:$('#device-public').value,callback:meta.walletCallback,scopes})});if(state.signingOut)return;state.challengeId=out.challengeId;state.deviceId=$('#device-id').value;$('#wallet-link').href=out.walletUrl;$('#proof-step').classList.remove('hidden')}catch(error){if(!state.signingOut)$('#auth-error').textContent=error.message}});
$('#verify-form').addEventListener('submit',async event=>{event.preventDefault();if(state.signingOut)return;$('#auth-error').textContent='';try{const out=await api(`/api/auth/challenges/${encodeURIComponent(state.challengeId)}/verify`,{method:'POST',body:JSON.stringify({accountPublicKey:$('#account-public').value,accountSignature:$('#account-signature').value,deviceSignature:$('#device-signature').value})});if(state.signingOut)return;state.token=out.token;state.account=out.account;state.deviceId=out.deviceId;sessionStorage.setItem('ynx-ai-token',out.token);sessionStorage.setItem('ynx-ai-account',out.account);sessionStorage.setItem('ynx-ai-device',out.deviceId);sessionStorage.removeItem(signoutNoticeKey);await enterApp()}catch(error){if(!state.signingOut)$('#auth-error').textContent=error.message}});
let restoreTask=null;
function enterApp(){if(state.signingOut||!hasAISession())return Promise.resolve();if(!restoreTask)restoreTask=restoreSession().finally(()=>{restoreTask=null});return restoreTask}
async function restoreSession(){
 const epoch=state.sessionEpoch;
 $('#app').classList.add('hidden');$('#signin').classList.remove('hidden');
 $('#challenge-form').classList.add('hidden');$('#proof-step').classList.add('hidden');
 $('#session-recovery').classList.remove('hidden');$('#session-retry').disabled=true;
 $('#session-recovery-status').textContent='Checking your existing session. No new wallet authorization is requested.';
 try{
  const session=await api('/api/auth/session');
  if(state.signingOut)return;
  if(session.account!==state.account||session.deviceId!==state.deviceId){const error=new Error('AI session identity changed.');error.status=401;throw error}
  state.sessionSuspended=false;$('#session-recovery').classList.add('hidden');$('#signin').classList.add('hidden');$('#app').classList.remove('hidden');
  $('#account-label').textContent=session.account;
  const results=await Promise.allSettled([loadConversations(),loadProvider(),loadPrivacy()]);
  void loadBYOKSettings().catch(()=>{});
  try{const hint=JSON.parse(globalThis.localStorage?.getItem('ynx-ai-last-conversation')||'null');if(hint?.account===state.account&&state.conversations.some(item=>item.id===hint.id))await selectConversation(hint.id);}catch{} 
  if(!state.signingOut&&results.some(result=>result.status==='rejected'))toast('Your session is active. Some workspace data could not be loaded; retry without signing in again.');
 }catch(error){
  if(state.signingOut||epoch!==state.sessionEpoch)return;
  if(error.status===401){clearAISession();sessionStorage.setItem(signoutNoticeKey,'expired');showSignoutNotice();$('#session-recovery').classList.add('hidden');renderFixtureAuth()}
  else $('#session-recovery-status').textContent='Your session could not be checked. Retry when the service is available; your saved session has been kept. No new wallet authorization was requested.';
 }finally{if(!state.signingOut)$('#session-retry').disabled=false}
}
$('#session-retry').addEventListener('click',()=>enterApp());
async function signOut(){
 if(state.signingOut)return;
 privateLoginEpoch+=1;
 if(privateSession)return privateSignOut();
 state.signingOut=true;
 const token=state.token,deviceId=state.deviceId;
 sessionStorage.setItem(signoutNoticeKey,'unconfirmed');
 clearAISession();
 $('#signout').disabled=true;
 $('#session-signout').disabled=true;
 $('#session-recovery').classList.add('hidden');
 $('#app').classList.add('hidden');
 $('#signin').classList.remove('hidden');
 $('#challenge-form').inert=true;
 $('#verify-form').inert=true;
 if($('#modal').open)$('#modal').close();
 showSignoutNotice();
 const controller=new AbortController();
 const timer=setTimeout(()=>controller.abort(),8000);
 try{
  if(token){const response=await fetch('/api/auth/revoke',{method:'POST',signal:controller.signal,redirect:'error',headers:{Authorization:`Bearer ${token}`,'X-YNX-Device-ID':deviceId}});if(response.status===204)sessionStorage.setItem(signoutNoticeKey,'revoked')}
 }catch{/* Local sign-out is complete; the server result remains unconfirmed. */}
 finally{clearTimeout(timer);clearAISession();showSignoutNotice();location.reload()}
}
$('#signout').addEventListener('click',signOut);
$('#session-signout').addEventListener('click',signOut);

async function loadConversations(){const query=$('#conversation-search')?.value?.trim()||'';const data=await api(`/api/conversations?archived=${state.archived}&q=${encodeURIComponent(query)}`);state.conversations=data.conversations;renderConversationList();if(!state.conversationId&&state.conversations.length)await selectConversation(state.conversations[0].id)}
$('#conversation-search').addEventListener('input',()=>{void loadConversations().catch(error=>toast(error.message))});
function renderConversationList(){const list=$('#conversation-list');if(!state.conversations.length){list.innerHTML=`<p class="cost-line">${state.archived?'No archived conversations.':'No conversations yet.'}</p>`;return}list.innerHTML=state.conversations.map(c=>`<button class="conversation-item ${c.id===state.conversationId?'active':''}" data-id="${c.id}"><strong>${escapeHTML(c.title)}</strong><small>${escapeHTML(c.lastPreview||`${c.messageCount} messages`)}</small></button>`).join('');$$('.conversation-item').forEach(b=>b.onclick=()=>selectConversation(b.dataset.id))}
async function selectConversation(id){if(state.conversationId!==id){state.conversationId=id;resetTaskUI()}const taskFence=taskContext();try{globalThis.localStorage?.setItem('ynx-ai-last-conversation',JSON.stringify({account:state.account,id}));}catch{} const data=await api(`/api/conversations/${encodeURIComponent(id)}`);if(!taskContextCurrent(taskFence))return;state.conversationId=id;state.conversationArchived=data.conversation.archived;$('#conversation-title').textContent=data.conversation.title;$('#conversation-kicker').textContent=`${data.conversation.messageCount} messages · ${data.conversation.retentionDays} day retention`;$('#conversation-actions').classList.remove('hidden');$('#archive-conversation').textContent=data.conversation.archived?'Unarchive':'Archive';renderMessages(data.messages);renderConversationList();renderTaskUI();if(matchMedia('(max-width: 900px)').matches)document.querySelector('.sessions').classList.remove('open')}
function renderMessages(messages){$('#empty-state').classList.toggle('hidden',messages.length>0);const node=$('#messages');node.innerHTML=messages.map(messageHTML).join('');node.scrollTop=node.scrollHeight}
function messageHTML(m){const label=m.role==='assistant'?'YNX AI':'You';const money=m.cost?.moneyKnown?`$${m.cost.moneyUsdEstimate.toFixed(6)} est.`:'money unknown';const cost=m.role==='assistant'?`<span class="cost-line">~${m.cost.inputTokensEstimate+m.cost.outputTokensEstimate} tokens · ${m.cost.resourceUnitsEstimate} resource · ${money} · actual usage not reported</span>`:'';return `<article class="message" data-message="${m.id}"><div class="message-head"><strong>${label}</strong>${cost}</div><div class="message-body">${escapeHTML(m.content)}</div><div class="message-actions"><button class="text-button copy" type="button">Copy</button>${m.role==='assistant'?'<button class="text-button retry" type="button">Retry</button><button class="text-button continue" type="button">Continue</button>':''}</div></article>`}
$('#messages').addEventListener('click',event=>{const article=event.target.closest('.message');if(!article)return;if(event.target.classList.contains('copy')){navigator.clipboard.writeText(article.querySelector('.message-body').textContent);toast('Copied')}if(event.target.classList.contains('retry'))sendPrompt(state.lastPrompt||article.previousElementSibling?.querySelector('.message-body')?.textContent||'',article.dataset.message);if(event.target.classList.contains('continue'))sendPrompt('','',article.dataset.message)});
$('#new-conversation').onclick=async()=>{const out=await api('/api/conversations',{method:'POST',body:JSON.stringify({title:'New conversation'})});state.conversationId=out.id;resetTaskUI();await loadConversations();await selectConversation(out.id);$('#prompt').focus()};
$$('.session-tabs button').forEach(button=>button.onclick=async()=>{$$('.session-tabs button').forEach(b=>b.classList.remove('active'));button.classList.add('active');state.archived=button.dataset.archive==='true';state.conversationId='';resetTaskUI();await loadConversations()});
$('#rename-conversation').onclick=()=>openModal('Rename conversation','<label>Title<input name="title" required maxlength="120"></label>',async data=>{await api(`/api/conversations/${encodeURIComponent(state.conversationId)}`,{method:'PATCH',body:JSON.stringify({title:data.title})});await selectConversation(state.conversationId);await loadConversations();toast('Conversation renamed')});
$('#branch-conversation').onclick=async()=>{const last=$$('#messages .message').at(-1)?.dataset.message||'';const branch=await api(`/api/conversations/${encodeURIComponent(state.conversationId)}/branch`,{method:'POST',body:JSON.stringify({throughMessageId:last,title:`${$('#conversation-title').textContent} — branch`})});state.conversationId=branch.id;resetTaskUI();await loadConversations();await selectConversation(branch.id);toast('Independent encrypted branch created')};
$('#archive-conversation').onclick=async()=>{const wasArchived=state.conversationArchived;await api(`/api/conversations/${encodeURIComponent(state.conversationId)}`,{method:'PATCH',body:JSON.stringify({archived:!wasArchived})});state.conversationId='';resetTaskUI();$('#conversation-actions').classList.add('hidden');await loadConversations();toast(wasArchived?'Conversation unarchived':'Conversation archived')};
$('#delete-conversation').onclick=()=>openModal('Delete conversation','<p>This removes encrypted content and metadata. Type <strong>delete</strong> to confirm.</p><label>Confirmation<input name="confirmation" required></label>',async data=>{if(data.confirmation!=='delete')throw new Error('Exact confirmation is required');await api(`/api/conversations/${encodeURIComponent(state.conversationId)}?confirm=delete`,{method:'DELETE'});state.conversationId='';resetTaskUI();$('#conversation-actions').classList.add('hidden');await loadConversations();toast('Conversation deleted')});
$('#export-conversation').onclick=async()=>{try{const blob=await aiRequest(`/api/conversations/${encodeURIComponent(state.conversationId)}/export`,{headers:{Authorization:`Bearer ${state.token}`,'X-YNX-Device-ID':state.deviceId}},async response=>{if(!response.ok)throw new Error('Export failed');return response.blob()});const href=URL.createObjectURL(blob),link=document.createElement('a');link.href=href;link.download='ynx-ai-conversation.json';link.click();setTimeout(()=>URL.revokeObjectURL(href),1000)}catch(error){toast(error.message)}};

$('#prompt').addEventListener('input',event=>{event.target.style.height='auto';event.target.style.height=Math.min(event.target.scrollHeight,180)+'px';const tokens=Math.ceil([...event.target.value].length/4);$('#estimate').textContent=`~${tokens} input tokens · ~${Math.ceil(tokens/1000)} resource · money/quota unknown`});
$('#context-details').onclick=()=>$('#exclusion-row').classList.toggle('hidden');
$('#composer').addEventListener('submit',event=>{event.preventDefault();sendPrompt($('#prompt').value)});
async function sendPrompt(prompt,retryOf='',continueFrom=''){
 prompt=prompt.trim();
 if(state.signingOut||!hasAISession()||(!prompt&&!continueFrom)||state.generationId)return;
 const generationId=crypto.randomUUID(),controller=new AbortController();
 let conversationId=state.conversationId;
 const included=$$('.context-strip input:checked').map(n=>n.value),excluded=$$('.exclusion-row input:checked').map(n=>n.value);
 const credentialProvider=$('#generation-provider')?.value||'';
 const selectedCredential=byokCredentials.find(item=>item.provider===credentialProvider);
 const provider=credentialProvider||state.provider?.provider||'',model=credentialProvider?(selectedCredential?.model||''):(state.provider?.model||'');
 const outputLanguage=$('#output-language')?.value||'en';
 state.generationId=generationId;state.abort=controller;
 $('#cancel-generation').classList.remove('hidden');
 try{
  if(!conversationId){
   const conversation=await api('/api/conversations',{method:'POST',signal:controller.signal,body:JSON.stringify({title:prompt.slice(0,64)})});
   if(controller.signal.aborted||state.signingOut)return;
   conversationId=conversation.id;
   if(!state.conversationId)state.conversationId=conversationId;
  }
  if(controller.signal.aborted||state.signingOut)return;
  if(prompt)state.lastPrompt=prompt;
  if($('#prompt').value.trim()===prompt)$('#prompt').value='';
  if(state.conversationId===conversationId){
   $('#empty-state').classList.add('hidden');
   const messages=$('#messages');
   messages.insertAdjacentHTML('beforeend',(prompt?messageHTML({id:'local-user',role:'user',content:prompt,cost:{}}):'')+'<article id="streaming-message" class="message streaming"><div class="message-head"><strong>YNX AI</strong><span class="cost-line">provider-backed stream pending</span></div><div class="message-body"></div></article>');
   messages.scrollTop=messages.scrollHeight;
  }
  await aiRequest('/api/conversations/'+encodeURIComponent(conversationId)+'/generate',{method:'POST',signal:controller.signal,headers:{'Content-Type':'application/json',Authorization:'Bearer '+state.token,'X-YNX-Device-ID':state.deviceId},body:JSON.stringify({generationId,prompt,continueFrom,provider,model,credentialProvider,outputLanguage,includedContext:included,excludedContext:excluded,retryOf})},async(response,guard=()=>{})=>{
  if(controller.signal.aborted||state.signingOut)return;
  if(!response.ok){const data=await response.json();throw new Error(data.error||'Generation failed')}
  await consumeSSE(response.body,()=>{guard();return !state.signingOut&&state.generationId===generationId&&state.conversationId===conversationId});
  });
 }catch(error){
  if(!state.signingOut&&state.conversationId===conversationId){
   const body=$('#streaming-message .message-body');
   if(body)body.textContent=controller.signal.aborted?'Generation cancelled. You can retry safely.':error.message;
   if(!$('#prompt').value&&prompt)$('#prompt').value=prompt;
   toast(controller.signal.aborted?'Generation cancelled.':'Generation did not complete. Your prompt is available to retry.');
  }
 }finally{
  if(state.generationId===generationId){state.generationId='';state.abort=null}
  $('#cancel-generation').classList.add('hidden');
  if(!state.signingOut){
   $('#streaming-message')?.classList.remove('streaming');
   try{await loadConversations();if(conversationId&&state.conversationId===conversationId)await selectConversation(conversationId)}catch{toast('Could not refresh the conversation. Your session is still available.')}
  }
 }
}
async function consumeSSE(body,visible=()=>true){
 if(!body)throw new Error('Provider response had no stream; no completion was claimed.');
 const reader=body.getReader(),decoder=new TextDecoder();
 let buffer='',terminal=false;
 const deliver=block=>{
  let event='',data='';
  for(const line of block.split(/\r?\n/)){if(line.startsWith('event:'))event=line.slice(6).trim();if(line.startsWith('data:'))data+=(data?'\n':'')+line.slice(5).trimStart()}
  if(!data||terminal)return;
  const payload=JSON.parse(data);
  if(event==='token'){
   if(typeof payload.text!=='string')throw new Error('Provider stream contained an invalid token.');
   if(visible()){const node=$('#streaming-message .message-body');if(node)node.textContent+=payload.text;$('#messages').scrollTop=$('#messages').scrollHeight}
  }
  if(event==='error'){terminal=true;throw new Error(payload.error||'Provider generation failed.')}
  if(event==='done'){terminal=true;if(visible())toast('Provider-backed response stored with encrypted policy')}
 };
 try{
  while(!terminal){
   const {done,value}=await reader.read();
   buffer+=done?decoder.decode():decoder.decode(value,{stream:true});
   let match=buffer.match(/\r?\n\r?\n/);
   while(match&&match.index!==undefined&&!terminal){deliver(buffer.slice(0,match.index));buffer=buffer.slice(match.index+match[0].length);match=buffer.match(/\r?\n\r?\n/)}
   if(buffer.length>1048576)throw new Error('Provider stream event exceeded the size limit.');
   if(done){if(buffer.trim()&&!terminal)deliver(buffer);break}
  }
  if(!terminal)throw new Error('Provider stream ended without a terminal event; no completion was claimed.');
 }finally{try{await reader.cancel()}catch{}reader.releaseLock()}
}
$('#cancel-generation').onclick=async()=>{const generationId=state.generationId,controller=state.abort;if(!generationId)return;controller?.abort();try{await api(`/api/generations/${encodeURIComponent(generationId)}/cancel`,{method:'POST'})}catch{}};

async function loadProvider(){try{state.provider=await api('/api/provider');$('#provider-dot').classList.remove('offline');$('#provider-label').textContent=state.provider.provider||'Provider available';$('#model-label').textContent=`${state.provider.model||'configured model'} · quota unknown`}catch(error){state.provider={available:false};$('#provider-dot').classList.add('offline');$('#provider-label').textContent='Provider unavailable';$('#model-label').textContent='No substitute answers';}}

$$('.rail-button[data-panel]').forEach(button=>button.onclick=async()=>{$$('.rail-button').forEach(b=>b.classList.remove('active'));button.classList.add('active');$$('.panel').forEach(p=>p.classList.remove('active'));$(`#${button.dataset.panel}-panel`).classList.add('active');const sessions=document.querySelector('.sessions');if(button.dataset.panel==='chat'&&matchMedia('(max-width: 900px)').matches)sessions.classList.toggle('open');else sessions.classList.remove('open');if(button.dataset.panel==='review')await loadReviews();if(button.dataset.panel==='control')await loadPrivacy();if(button.dataset.panel==='audit')await loadAudit()});
async function loadReviews(){const [actions,permissions]=await Promise.all([api('/api/actions'),api('/api/permissions')]);$('#action-list').innerHTML=actions.actions.length?actions.actions.map(a=>`<article class="review-card"><header><div><strong>${escapeHTML(a.kind.replace('_',' '))}</strong><p>${escapeHTML(a.description)}</p></div><span class="badge">${escapeHTML(a.status)}</span></header><p><strong>Target:</strong> ${escapeHTML(a.target)} · <strong>Risk:</strong> ${escapeHTML(a.risk)} · <strong>Provider:</strong> ${escapeHTML(a.provider||'not reported')}</p><p><strong>Scope:</strong> ${escapeHTML(a.scope)}${a.walletStillNeeded?' · Wallet signature still required':''}</p><pre class="payload-preview">${escapeHTML(a.payloadPreview)}</pre><p><strong>Evidence:</strong> ${(a.evidence||[]).map(escapeHTML).join(' · ')||'none supplied'}</p>${a.status==='pending_review'?`<div class="review-actions"><button class="primary small review-approve" data-id="${a.id}">Approve review</button><button class="danger review-reject" data-id="${a.id}">Reject</button></div>`:''}</article>`).join(''):'<p class="cost-line">No tool or action proposals.</p>';$('#permission-list').innerHTML=permissions.permissions.length?permissions.permissions.map(p=>`<article class="review-card"><strong>${escapeHTML(p.scope)}</strong><p>${escapeHTML(p.purpose)} · ${escapeHTML(p.status)}</p><small>${new Date(p.expiresAt).toLocaleString()}</small></article>`).join(''):'<p class="cost-line">No permissions granted.</p>';$$('.review-approve').forEach(b=>b.onclick=()=>reviewAction(b.dataset.id,'approve',permissions.permissions));$$('.review-reject').forEach(b=>b.onclick=()=>reviewAction(b.dataset.id,'reject',permissions.permissions))}
$('#new-action').onclick=()=>openModal('Create explicit review',`<label>Kind<select name="kind"><option value="tool">Tool</option><option value="action">Product action</option><option value="chain_action">Chain action</option></select></label><label>Scope<input name="scope" required placeholder="read:selected_chain_record"></label><label>Target<input name="target" required placeholder="record:exact-id"></label><label>Risk<select name="risk"><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="critical">Critical</option></select></label><label>Description<textarea name="description" required></textarea></label><label>Exact payload preview<textarea name="payloadPreview" required></textarea></label><label>Evidence references (one per line)<textarea name="evidence"></textarea></label><label>Provider<input name="provider" placeholder="YNX AI Gateway"></label>`,async data=>{data.evidence=data.evidence.split('\n').map(v=>v.trim()).filter(Boolean);await api('/api/actions',{method:'POST',body:JSON.stringify({...data,conversationId:state.conversationId||'standalone-review'})});await loadReviews();toast('Proposal created; nothing executed')});
function reviewAction(id,decision,permissions){const options=permissions.filter(p=>p.status==='active').map(p=>`<option value="${p.gatewayId}">${escapeHTML(p.scope)} · ${escapeHTML(p.purpose)}</option>`).join('');openModal(decision==='approve'?'Approve review, not execution':'Reject action',decision==='approve'?`<div class="boundary-banner"><strong>This will not execute the action.</strong> Chain actions still stop at YNX Wallet.</div><label>Explicit permission<select name="permissionGatewayId" required>${options}</select></label>`:'<p>Reject this proposal and preserve the audit record?</p>',async data=>{await api(`/api/actions/${id}/review`,{method:'POST',body:JSON.stringify({decision,...data})});await loadReviews();toast(decision==='approve'?'Approved, not executed':'Rejected')})}

async function loadPrivacy(){if(!state.token)return;try{const data=await api('/api/privacy');$('#retention').value=String(data.policy.retentionDays);$('#save-body').checked=data.policy.saveEncryptedBody;$$('.policy-context').forEach(n=>n.checked=data.policy.allowedContextTypes.includes(n.value))}catch{}}
$('#privacy-form').onsubmit=async event=>{event.preventDefault();await api('/api/privacy',{method:'PUT',body:JSON.stringify({retentionDays:Number($('#retention').value),saveEncryptedBody:$('#save-body').checked,allowedContextTypes:$$('.policy-context:checked').map(n=>n.value)})});toast('Data policy saved')};
$('#delete-all').onclick=()=>openModal('Delete all YNX AI data','<p>This cannot be undone. Type <strong>delete-all</strong> to remove local product data.</p><label>Confirmation<input name="confirmation" required></label>',async data=>{if(data.confirmation!=='delete-all')throw new Error('Exact confirmation is required');await api('/api/privacy/data?confirm=delete-all',{method:'DELETE'});state.conversationId='';resetTaskUI();await loadConversations();toast('All local YNX AI data deleted')});

async function loadAudit(){const [usage,audit,appeals]=await Promise.all([api('/api/usage'),api('/api/audit'),api('/api/appeals')]);const u=usage.usage;$('#usage-cards').innerHTML=[['Generations',u.generations],['Tokens',`~${u.inputTokensEstimate+u.outputTokensEstimate}`],['Resource',`~${u.resourceUnitsEstimate}`],['Money',u.moneyKnown?`$${u.moneyUsdEstimate.toFixed(6)}`:'Unknown']].map(([label,value])=>`<div class="usage-card"><strong>${value}</strong><small>${label}${label==='Tokens'||label==='Resource'?' estimate':''}</small></div>`).join('');$('#audit-list').innerHTML=audit.audit.slice().reverse().map(a=>`<div class="audit-row"><strong>${escapeHTML(a.type)}</strong><span>${escapeHTML(a.detail)}</span><small>#${a.sequence} · ${escapeHTML(a.hash.slice(0,8))}</small></div>`).join('')||'<p class="cost-line">No audit events.</p>';$('#appeal-list').innerHTML=appeals.appeals.map(a=>`<article class="review-card"><strong>${escapeHTML(a.status)}</strong><p>${escapeHTML(a.reason)}</p><a href="${escapeHTML(a.trustUrl)}" target="_blank" rel="noreferrer">Open Trust Center</a></article>`).join('')||'<p class="cost-line">No appeals.</p>'}
$('#new-appeal').onclick=()=>openModal('Submit Trust appeal','<label>Reason<textarea name="reason" required maxlength="1000" placeholder="Describe the disputed result or review outcome"></textarea></label>',async data=>{await api('/api/appeals',{method:'POST',body:JSON.stringify({...data,conversationId:state.conversationId})});await loadAudit();toast('Appeal recorded for Trust review')});

function openModal(title,body,onSubmit){$('#modal-title').textContent=title;$('#modal-body').innerHTML=body;$('#modal-error').textContent='';const modal=$('#modal');const form=$('#modal-form');form.onsubmit=async event=>{event.preventDefault();if(event.submitter?.value==='cancel'){modal.close();return}const data=Object.fromEntries(new FormData(form));try{await onSubmit(data);modal.close()}catch(error){$('#modal-error').textContent=error.message}};modal.showModal()}

showSignoutNotice();loadPublicStatus();
void initializePrivateLogin();

function invalidateWalletSession(event){
 const reason=event?.detail?.reason;
 if(!reason||reason==='account-unavailable'){
  privateLoginEpoch++;state.sessionEpoch++;resetTaskUI();state.sessionSuspended=true;state.abort?.abort();state.abort=null;state.generationId='';privateSession?.close();privateSession=null;resetPrivateOpenLink();
  $('#app').classList.add('hidden');$('#signin').classList.remove('hidden');renderFixtureAuth();
  $('#session-recovery').classList.remove('hidden');$('#session-recovery-status').textContent='Wallet state needs verification. Restore your existing AI permission before continuing; remote revocation is not confirmed.';return;
 }
 if(!['account-changed','permissions-revoked','identity-revoked'].includes(reason))return;
 const hadSession=hasAISession()||Boolean(state.generationId);
 privateLoginEpoch+=1;
 privateSession?.close();privateSession=null;resetPrivateOpenLink();
 if(!hadSession){$('#app').classList.add('hidden');$('#signin').classList.remove('hidden');renderFixtureAuth();return;}
 clearAISession();sessionStorage.setItem(signoutNoticeKey,reason==='account-changed'?'wallet-changed':'permission-changed');
 $('#app').classList.add('hidden');$('#signin').classList.remove('hidden');
 $('#session-recovery').classList.add('hidden');renderFixtureAuth();
 $('#proof-step').classList.add('hidden');showSignoutNotice();
}
globalThis.addEventListener?.('ynx-ai-wallet-invalidated',invalidateWalletSession);
globalThis.addEventListener?.('ynx-ai-wallet-state',event=>{if(event.detail?.status==='connected'&&privateSession?.current.status==='connected'&&!globalThis.YNXAIWallet?.privateSubjectMatches(privateSession.current.session.account))invalidateWalletSession({detail:{reason:'account-changed'}});});
$('#provider-retry')?.addEventListener('click',async()=>{
 const button=$('#provider-retry');button.disabled=true;
 try{await loadProvider()}catch(error){toast(error.message)}
 finally{button.disabled=false}
});

function privateScope(path){
 const route=new URL(path,location.origin).pathname;
 if(route==='/api/provider-catalog'||route==='/api/provider-credentials'||route.startsWith('/api/provider-credentials/'))return 'ai:data-control';
 if(route==='/api/provider'||route.startsWith('/api/generations/')||/\/generate$/.test(route))return 'ai:generate';
 if(/\/attachments(?:\/|$)/.test(route))return 'ai:attachments';
 if(/\/export$/.test(route)||/^\/api\/(usage|audit|privacy|appeals)(?:\/|$)/.test(route))return 'ai:data-control';
 if(/^\/api\/tasks\/[^/]+\/cancel$/.test(route))return 'ai:permissions';
 if(/^\/api\/(actions|permissions)(?:\/|$)/.test(route))return 'ai:permissions';
 return 'ai:conversations';
}
async function aiRequest(path,options,consume){
 if(privateSession){const wallet=globalThis.YNXAIWallet;if(wallet&&!wallet.privateSubjectMatches(privateSession.current.session?.account))throw new Error('Your selected wallet differs from this AI session. Choose the matching account.');return privateSession.request(path,privateScope(path),options,consume);}
 const epoch=state.sessionEpoch;
 const guard=()=>{if(state.signingOut||epoch!==state.sessionEpoch)throw new Error('The AI session has ended.')};
 guard();const response=await fetch(path,options);guard();const result=await consume(response,guard);guard();return result;
}
async function privateSignOut(){
 if(state.signingOut)return;
 privateLoginEpoch+=1;
 state.signingOut=true;clearAISession();
 $('#app').classList.add('hidden');$('#signin').classList.remove('hidden');
 $('#session-recovery').classList.add('hidden');
 if($('#modal').open)$('#modal').close();
 $('#private-status').textContent='Revoking the AI session through Wallet. Local access is suspended.';
 try{const result=await privateSession.disconnect();$('#private-status').textContent=result.message||'Sign-out needs another attempt.';sessionStorage.setItem(signoutNoticeKey,result.revocationConfirmed===true?'revoked':'unconfirmed')}
 catch(error){$('#private-status').textContent=error.message+' Remote revocation is not confirmed; retry sign-out.'}
 finally{state.signingOut=false;$('#private-revoke').hidden=false;showSignoutNotice()}
}
async function initializePrivateLogin(loadPrivateModule=()=>import('./private-session.mjs')){
 const status=$('#private-status'),begin=$('#private-begin'),restore=$('#private-restore');
 if(!status)return;
 let initialization=null;
 async function initialize(){
  if(privateSession)return privateSession;
  if(!initialization)initialization=(async()=>{
   const epoch=privateLoginEpoch;
   const guard=()=>{if(epoch!==privateLoginEpoch||state.signingOut)throw new Error('The AI login attempt has ended.');};
   const response=await fetch('/api/wallet/config',{cache:'no-store',redirect:'error'});
   guard();
   if(!response.ok)throw new Error('Wallet configuration is unavailable. Retry when the service returns.');
   const config=await response.json();
   guard();
   fixtureAuthEnabled=config.localFixtureAuthEnabled===true;renderFixtureAuth();
   if(config.localFixtureAuthEnabled){if(state.token)await enterApp();throw new Error('Local fixture mode only. Canonical private login is disabled.');}
   if(!config.canonicalConfigured)throw new Error('Canonical Wallet authority is not configured for this AI runtime.');
   // Legacy fixture credentials never migrate into the new authority.
   clearAISession();
   const {createAIPrivateSession}=await loadPrivateModule();
   guard();
   const candidate=await createAIPrivateSession();
   try{guard()}catch(error){candidate.close();throw error}
   privateSession=candidate;
   return privateSession;
  })().finally(()=>{initialization=null});
  return initialization;
 }
 async function run(action){
  const epoch=privateLoginEpoch;
  const guard=()=>{if(epoch!==privateLoginEpoch||state.signingOut)throw new Error('The AI login attempt has ended.');};
  resetPrivateOpenLink();
  begin.disabled=true;restore.disabled=true;
  try{
   const client=await initialize();
   guard();
   const result=await action(client);
   guard();
   status.textContent=result.message||result.status;
   if(result.status==='connected'){
    state.sessionSuspended=false;state.sessionEpoch+=1;state.account=result.session.account;state.deviceId=result.session.deviceId;resetTaskUI();
    sessionStorage.removeItem(signoutNoticeKey);
    if(location.pathname==='/wallet-auth/callback')history.replaceState(null,'','/');
    await enterApp();
   }else{
    clearAISession();$('#app').classList.add('hidden');$('#signin').classList.remove('hidden');
    if(result.route?.status==='ready'&&result.automatic===false){
     const link=$('#private-open-wallet');
     link.href=result.route.url;link.hidden=false;
     link.onclick=event=>{if(epoch!==privateLoginEpoch||state.signingOut){event.preventDefault();resetPrivateOpenLink()}};
     status.textContent='Request prepared. Click Open YNX Wallet to ask your browser to open it. Installation is unverified; only a verified Wallet return can sign you in.';
    }
    if(result.route?.status==='wallet-not-installed'||result.route?.status==='scheme-not-registered')status.textContent+=' This browser cannot verify native installation or scheme registration. An injected EVM provider is not proof of either.';
   }
  }catch(error){if(epoch===privateLoginEpoch&&!state.signingOut)status.textContent=error.message}
  finally{begin.disabled=false;restore.disabled=false}
 }
 begin.onclick=()=>{const reservation=globalThis.YNXAIWallet?.reservePrivateRequest?.();return run(async client=>{
  await reservation;
  let pending=await client.begin();
  const wallet=globalThis.YNXAIWallet;
  if(pending.revocationPending||pending.revocationConfirmed===true)return pending;
  if(pending.status==='connecting'&&pending.route?.status==='ready'&&wallet?.privateProviderAvailable?.()){
   const response=await wallet.requestProductSessionV2(pending.route.url);
   const settled=await client.handleReturn(response.returnUrl);
   if(settled.status==='connected'&&!wallet.privateSubjectMatches(settled.session.account)){await client.disconnect();throw new Error('The approved AI account differs from your selected wallet. Choose the matching account and retry.');}
   return settled;
  }
  return pending;
 });};
 restore.onclick=()=>run(client=>client.restore());
 $('#private-revoke').onclick=async()=>{try{await initialize();await privateSignOut()}catch(error){status.textContent=error.message}};
 if(location.pathname==='/wallet-auth/callback')await run(client=>client.handleReturn(location.href));
 else {await run(client=>client.restore());}
 globalThis.addEventListener?.('pagehide',()=>{privateLoginEpoch++;resetTaskUI();privateSession?.close();privateSession=null;state.abort?.abort();});
 globalThis.addEventListener?.('pageshow',event=>{if(event.persisted)void run(client=>client.restore());});
 globalThis.addEventListener?.('online',()=>{if(!state.signingOut)void run(client=>client.restore());});
}

function resetBYOKUI(){
 resetPrivateOpenLink();
 byokCatalog=[];byokCredentials=[];
 if($('#byok-key'))$('#byok-key').value='';
 if($('#byok-confirm'))$('#byok-confirm').checked=false;
 if($('#generation-provider')){$('#generation-provider').innerHTML='<option value="">Hosted default</option>';$('#generation-provider').value=''}
 if($('#byok-list'))$('#byok-list').textContent='';
}
function resetPrivateOpenLink(){
 const link=$('#private-open-wallet');if(link){link.hidden=true;link.href='';link.onclick=event=>event.preventDefault()}
}
function renderBYOKModels(){
 const provider=byokCatalog.find(item=>item.id===$('#byok-provider').value);
 $('#byok-model').innerHTML=(provider?.models||[]).map(model=>`<option value="${escapeHTML(model)}">${escapeHTML(model)}</option>`).join('');
}
async function loadBYOKSettings(){
 const epoch=state.sessionEpoch;
 try{
  const [catalog,stored]=await Promise.allSettled([api('/api/provider-catalog'),api('/api/provider-credentials')]);
  if(epoch!==state.sessionEpoch||state.signingOut)return;
  byokCatalog=catalog.status==='fulfilled'?(catalog.value.providers||[]):[];
  byokCredentials=stored.status==='fulfilled'?(stored.value.credentials||[]):[];
  $('#byok-provider').innerHTML='<option value="">Choose a provider</option>'+byokCatalog.map(item=>`<option value="${escapeHTML(item.id)}">${escapeHTML(item.id)}</option>`).join('');
  renderBYOKModels();
  const selected=$('#generation-provider').value;
  $('#generation-provider').innerHTML='<option value="">Hosted default</option>'+byokCredentials.map(item=>`<option value="${escapeHTML(item.provider)}">Your ${escapeHTML(item.provider)} / ${escapeHTML(item.model)}</option>`).join('');
  $('#generation-provider').value=byokCredentials.some(item=>item.provider===selected)?selected:'';
  $('#byok-list').innerHTML=byokCredentials.map(item=>`<p>${escapeHTML(item.provider)} / ${escapeHTML(item.model)} <button class="text-button" type="button" data-remove-provider="${escapeHTML(item.provider)}">Remove stored key</button></p>`).join('');
  $('#byok-save').disabled=byokCatalog.length===0;
  $('#byok-status').textContent=catalog.status==='rejected'?'BYOK catalog unavailable. Saved keys can still be removed; hosted generation is separate.':stored.status==='rejected'?'Saved credentials could not be loaded. Retry before selecting a provider.':'Select a saved provider in the composer before sending. No model call has been made.';
 }catch(error){if(epoch===state.sessionEpoch&&!state.signingOut)$('#byok-status').textContent=error.message}
}
$('#byok-provider')?.addEventListener('change',renderBYOKModels);
$('#byok-refresh')?.addEventListener('click',()=>loadBYOKSettings());
$('#byok-form')?.addEventListener('submit',async event=>{
 event.preventDefault();if(state.signingOut||!hasAISession())return;
 const epoch=state.sessionEpoch,provider=$('#byok-provider').value,model=$('#byok-model').value;
 if(!$('#byok-confirm').checked||!byokCatalog.some(item=>item.id===provider&&item.models.includes(model)))return;
 const body=JSON.stringify({model,apiKey:$('#byok-key').value,confirmation:'store-provider-key'});
 $('#byok-key').value='';$('#byok-confirm').checked=false;$('#byok-save').disabled=true;
 try{await api('/api/provider-credentials/'+encodeURIComponent(provider),{method:'PUT',body});if(epoch===state.sessionEpoch&&!state.signingOut){await loadBYOKSettings();$('#byok-status').textContent='Key saved encrypted. Select this provider in the composer; generation has not been verified.'}}
 catch(error){if(epoch===state.sessionEpoch&&!state.signingOut)$('#byok-status').textContent=error.message+' Re-enter the key to retry.'}
 finally{if(epoch===state.sessionEpoch&&!state.signingOut)$('#byok-save').disabled=byokCatalog.length===0}
});
$('#byok-list')?.addEventListener('click',event=>{
 const provider=event.target.dataset?.removeProvider;if(!provider)return;
 openModal('Remove provider key','<p>This deletes the stored key from active AI data. It does not revoke the key at your provider or erase old encrypted backups.</p><label>Type delete<input name="confirmation" required></label>',async data=>{
  if(data.confirmation!=='delete')throw new Error('Exact confirmation is required');
  await api('/api/provider-credentials/'+encodeURIComponent(provider)+'?confirm=delete-provider-key',{method:'DELETE'});
  await loadBYOKSettings();toast('Stored provider key removed');
 });
});

// Task metadata uses the existing AI session; it never grants execution authority.
function taskText(en,zh){return document.documentElement.lang==='zh-CN'?zh:en}
function taskContext(){return {epoch:taskUI.epoch,session:state.sessionEpoch,account:state.account,device:state.deviceId,conversation:state.conversationId}}
function taskContextCurrent(c){return Boolean(c.account&&c.device&&c.conversation)&&c.epoch===taskUI.epoch&&c.session===state.sessionEpoch&&c.account===state.account&&c.device===state.deviceId&&c.conversation===state.conversationId&&!state.signingOut&&!state.sessionSuspended}
function taskHistoryKey(c=taskContext()){return 'ynx-ai-task-ids:'+JSON.stringify([c.account,c.device,c.conversation])}
function taskHistoryFor(c=taskContext()){
 const key=taskHistoryKey(c);
 if(!taskHistory.has(key)){let saved;try{saved=JSON.parse(sessionStorage.getItem(key)||'null')}catch{}taskHistory.set(key,{ids:Array.isArray(saved?.ids)?saved.ids.filter(id=>typeof id==='string'):[],pending:saved?.pending===true})}
 return taskHistory.get(key);
}
function saveTaskHistory(c){try{sessionStorage.setItem(taskHistoryKey(c),JSON.stringify(taskHistoryFor(c)));return true}catch{return false}}
function resetTaskUI(){Object.assign(taskUI,{epoch:taskUI.epoch+1,task:null,cursor:0,latestCursor:0,hasMore:false,changed:false,events:[],steps:new Map(),busy:false,notice:'',needsRead:false,closed:false,listCursor:'',listHasMore:false});renderTaskUI()}
function renderTaskUI(){
 const active=hasAISession()&&!state.signingOut&&!state.sessionSuspended&&Boolean(state.account&&state.deviceId&&state.conversationId);
 $('#task-panel').hidden=!active;
 const history=taskHistoryFor(),task=taskUI.task;
 $('#task-title').textContent=taskText('Conversation tasks','对话任务');
 $('#task-create').textContent=taskText('Create task','创建任务');
 $('#task-discover').textContent=taskUI.listHasMore?taskText('Find more tasks','查找更多任务'):taskText('Find tasks','查找任务');
 $('#task-refresh').textContent=taskUI.hasMore?taskText('Read next events','读取下一页事件'):taskText('Refresh task','刷新任务');
 $('#task-cancel').textContent=taskText('Cancel future dispatch','取消后续调度');
 $('#task-history-label').textContent=taskText('Task history on this device','此设备上的任务历史');
 $('#task-boundary').textContent=taskText('Status and source references only. No execution authority is granted. Cancellation closes future dispatch; sent / UNKNOWN operations may need reconciliation. It does not roll back remote effects.','仅显示状态与来源引用，不授予执行权限。取消仅关闭后续调度；已发送 / UNKNOWN 操作可能需要对账，不会回滚远端效果。');
 $('#task-history').innerHTML='<option value="">'+taskText('Select a saved task','选择已保存的任务')+'</option>'+history.ids.map(id=>`<option value="${escapeHTML(id)}">${escapeHTML(id)}</option>`).join('');
 $('#task-history').value=task?.id||'';
 $('#task-history').disabled=taskUI.busy;
 $('#task-create').disabled=!active||taskUI.busy||history.pending;
 $('#task-discover').disabled=!active||taskUI.busy;
 $('#task-refresh').disabled=!active||taskUI.busy||!task;
 $('#task-cancel').disabled=!active||taskUI.busy||!task||taskUI.needsRead||taskUI.closed||task?.recoveryOnly===true||task?.holder!==state.deviceId||!['DRAFT','READY','WORKING','NEEDS_APPROVAL','RECONCILING'].includes(task.status);
 $('#task-summary').textContent=task?`${task.id} · ${task.status} · revision ${task.revision} · generation ${task.generation} · holder ${task.holder} · cursor ${taskUI.cursor} / ${taskUI.latestCursor} · changed ${taskUI.changed} · hasMore ${taskUI.hasMore}`:taskText('No task loaded. Create only when you choose.','尚未加载任务；仅在你主动选择时创建。');
 $('#task-notice').textContent=[taskUI.notice,history.pending?taskText('Task creation result UNKNOWN. Finding tasks cannot identify the original request; do not retry creation until reconciled.','任务创建结果 UNKNOWN。查找任务无法确定原请求；对账前请勿重试创建。'):'',task?.recoveryOnly===true||task?.holder&&task.holder!==state.deviceId?taskText('Read-only history: the current device cannot cancel this task.','只读历史：当前设备不能取消此任务。'):''].filter(Boolean).join(' ');
 $('#task-events').textContent=taskUI.events.map(e=>`#${e.sequence} · ${e.type} · ${e.objectId}`).join('\n');
 $('#task-steps').textContent=[...taskUI.steps.values()].map(step=>`${step.id} · ${step.status} · ${step.toolStep?.operationId||''} · ${step.toolStep?.toolId||''}`).join('\n');
}
function validTask(task,c,id=task?.id){return task&&typeof task.id==='string'&&task.id===id&&task.account===c.account&&task.conversationId===c.conversation&&typeof task.holder==='string'&&task.holder.length>0&&typeof task.status==='string'&&Number.isSafeInteger(task.revision)&&task.revision>0&&Number.isSafeInteger(task.generation)&&task.generation>0}
async function createConversationTask(){
 const c=taskContext(),history=taskHistoryFor(c);
 if(!taskContextCurrent(c)||!hasAISession()||!c.conversation||taskUI.busy||history.pending)return;
 taskUI.busy=true;taskUI.notice='';history.pending=true;
 if(!saveTaskHistory(c)){history.pending=false;taskUI.busy=false;taskUI.notice=taskText('Task creation is unavailable because its pending marker could not be saved.','无法保存待确认标记，暂不能创建任务。');renderTaskUI();return}
 renderTaskUI();
 try{
  const task=await api('/api/tasks',{method:'POST',body:JSON.stringify({conversationId:c.conversation})});
  if(!validTask(task,c))throw new Error(taskText('Invalid task response; reconcile creation before retrying.','任务响应无效；请先对账创建结果。'));
  if(!history.ids.includes(task.id))history.ids.push(task.id);
  history.pending=false;saveTaskHistory(c);
  if(!taskContextCurrent(c))return;
  Object.assign(taskUI,{task,cursor:0,latestCursor:0,changed:false,hasMore:false,events:[],steps:new Map(),closed:false,needsRead:false});
 }catch(error){
  // HTTP errors may mask a failed or uncertain persistence outcome; retain the original pending marker.
  if(taskContextCurrent(c))taskUI.notice=error.message;
 }finally{if(taskContextCurrent(c)){taskUI.busy=false;renderTaskUI()}}
}
async function discoverConversationTasks(){
 const c=taskContext(),after=taskUI.listHasMore?taskUI.listCursor:'';
 if(!taskContextCurrent(c)||!hasAISession()||!c.conversation||taskUI.busy)return;
 taskUI.busy=true;taskUI.notice='';renderTaskUI();
 try{
  const page=await api('/api/tasks'+(after?'?afterId='+encodeURIComponent(after):''));
  if(!taskContextCurrent(c))return;
  if(!Array.isArray(page.tasks)||page.tasks.length>100||typeof page.hasMore!=='boolean'||(page.hasMore&&(!page.tasks.length||typeof page.nextId!=='string'||page.nextId<=after||page.nextId!==page.tasks[page.tasks.length-1]?.id)))throw new Error(taskText('Invalid task list.','任务列表无效。'));
  let previous=after;
  for(const item of page.tasks){if(!item||typeof item.id!=='string'||!item.id||item.id<=previous||item.account!==c.account||typeof item.conversationId!=='string'||!item.conversationId||!validTask(item,{...c,conversation:item.conversationId}))throw new Error(taskText('Invalid task list.','任务列表无效。'));previous=item.id}
  const history=taskHistoryFor(c);
  for(const item of page.tasks)if(item.conversationId===c.conversation&&!history.ids.includes(item.id))history.ids.push(item.id);
  saveTaskHistory(c);taskUI.listHasMore=page.hasMore;taskUI.listCursor=page.hasMore?page.nextId:'';
  taskUI.notice=taskText('Task list updated. Select a task to read its current status.','任务列表已更新。选择任务以读取当前状态。');
 }catch(error){if(taskContextCurrent(c))taskUI.notice=error.message}
 finally{if(taskContextCurrent(c)){taskUI.busy=false;renderTaskUI()}}
}
async function readConversationTask(){
 const c=taskContext(),id=taskUI.task?.id,after=taskUI.cursor;
 if(!taskContextCurrent(c)||!hasAISession()||!id||taskUI.busy)return;
 taskUI.busy=true;renderTaskUI();
 try{
  const projection=await api(`/api/tasks/${encodeURIComponent(id)}?afterCursor=${after}`);
  if(!taskContextCurrent(c))return;
  if(!validTask(projection,c,id)||!Number.isSafeInteger(projection.cursor)||projection.cursor<after||!Number.isSafeInteger(projection.latestCursor)||projection.latestCursor<projection.cursor||!Array.isArray(projection.events)||projection.events.length>100||!Array.isArray(projection.steps))throw new Error(taskText('Invalid task projection.','任务投影无效。'));
  taskUI.task=projection;taskUI.cursor=projection.cursor;taskUI.latestCursor=projection.latestCursor;taskUI.changed=projection.changed===true;taskUI.hasMore=projection.hasMore===true;
  taskUI.events.push(...projection.events);for(const step of projection.steps)taskUI.steps.set(step.id,step);
  taskUI.closed=Boolean(projection.cancelledAt&&Date.parse(projection.cancelledAt)>0)||projection.status==='CANCELLED';taskUI.needsRead=false;taskUI.notice='';
 }catch(error){if(taskContextCurrent(c)){taskUI.needsRead=true;taskUI.notice=error.message}}
 finally{if(taskContextCurrent(c)){taskUI.busy=false;renderTaskUI()}}
}
async function cancelConversationTask(){
 const c=taskContext(),task=taskUI.task;
 if(!taskContextCurrent(c)||!hasAISession()||!task||taskUI.busy||taskUI.closed||taskUI.needsRead||task.recoveryOnly===true||task.holder!==c.device||!['DRAFT','READY','WORKING','NEEDS_APPROVAL','RECONCILING'].includes(task.status))return;
 taskUI.busy=true;renderTaskUI();
 try{
  const result=await api(`/api/tasks/${encodeURIComponent(task.id)}/cancel`,{method:'POST',body:JSON.stringify({revision:task.revision,generation:task.generation})});
  if(!taskContextCurrent(c))return;
  if(!validTask(result.task,c,task.id)||result.futureDispatchClosed!==true||result.remoteRollback!==false)throw new Error(taskText('Cancellation result needs readback.','取消结果需要回读。'));
  taskUI.task=result.task;taskUI.closed=true;taskUI.notice=taskText('Future dispatch closed. Sent / UNKNOWN operations may need reconciliation; remote effects were not rolled back.','后续调度已关闭。已发送 / UNKNOWN 操作可能需要对账；未回滚远端效果。');
 }catch(error){if(taskContextCurrent(c)){taskUI.needsRead=true;taskUI.notice=error.message+' '+taskText('Cancellation is unconfirmed. Refresh before any retry; sent / UNKNOWN operations may need reconciliation. No remote rollback is confirmed.','取消尚未确认。请先刷新再决定是否重试；已发送 / UNKNOWN 操作可能需要对账，未确认远端回滚。')}}
 finally{if(taskContextCurrent(c)){taskUI.busy=false;renderTaskUI()}}
}
$('#task-create').onclick=createConversationTask;
$('#task-discover').onclick=discoverConversationTasks;
$('#task-refresh').onclick=readConversationTask;
$('#task-cancel').onclick=cancelConversationTask;
$('#task-history').onchange=async event=>{const id=event.target.value;resetTaskUI();if(!id||!taskHistoryFor().ids.includes(id))return;taskUI.task={id};await readConversationTask()};
$('#ai-language').addEventListener('change',()=>queueMicrotask(renderTaskUI));
renderTaskUI();
