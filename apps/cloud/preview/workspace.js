// This module is appended only to the local preview copy of web/app.js.
// It is never imported by the shipped web site or installed as a Wallet.
// The local verifier requires an explicit -dev-wallet Go process.
{
  if(location.protocol!=='http:'||location.hostname!=='127.0.0.1'||!location.port||apiBase!=='/cloud/api/v1')
    throw Error('Local Cloud preview requires an isolated loopback service.');
  const publicAccount='ynx1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqp7h6v';
  const workspaceScopes=['audit.read','files.read','files.write','permissions.manage'];
  const button=$('#wallet'),shell=$('.shell');
  const banner=document.createElement('div');
  banner.className='local-notice';
  banner.setAttribute('role','status');
  document.querySelector('.topbar').after(banner);
  state.localPreview=true;
  const zh=()=>document.documentElement.lang.startsWith('zh');
  const accountActions=$('.account-actions');
  const gate=document.createElement('section');
  gate.className='local-gate';
  gate.setAttribute('role','main');
  gate.setAttribute('aria-labelledby','workspace-name');
  const title=document.createElement('h1'),note=document.createElement('p'),failureLabel=document.createElement('p');
  title.id='workspace-name';
  failureLabel.className='danger';
  failureLabel.setAttribute('role','alert');
  gate.append($('.brand .icon').cloneNode(true),title,note,failureLabel);
  banner.after(gate);
  let timer,opening=false;
  function labels(){
    document.title=zh()?'YNX Cloud · 本机开发版':'YNX Cloud · Local preview';
    banner.textContent=zh()?'本机开发版 · 测试文件保存在这台 Mac，未做客户端加密。仅使用非隐私数据。':'Local preview · Files stay on this Mac without client-side encryption. Use test files only.';
    state.signInLabel=zh()?'进入本机测试空间':'Open local workspace';
    state.connectedLabel=zh()?'刷新测试会话':'Refresh test session';
    title.textContent=zh()?'本机测试空间':'Local workspace';
    note.textContent=zh()?'测试会话约 5 分钟后到期，无需真实钱包。文件仅保存在这台 Mac，未做客户端加密，请勿使用隐私文件。':'Test sessions last about five minutes. No Wallet is connected. Files stay on this Mac without client-side encryption. Use test data only.';
    button.textContent=opening?(zh()?'正在打开…':'Opening…'):state.token?state.connectedLabel:state.signInLabel;
    button.title=state.token?(zh()?'手动续期并重新打开根目录':'Start a fresh local session at the top folder'):'';
    const signedIn=Boolean(state.token),target=signedIn?accountActions:gate;
    if(button.parentElement!==target)target.append(button);
    gate.hidden=signedIn;
    $('.search').hidden=!signedIn;
    shell.hidden=!signedIn;
    shell.inert=!signedIn;
    banner.hidden=!signedIn;
  }
  state.sessionLabels=labels;
  const reset=()=>{
    clearTimeout(timer);
    state.token='';state.account='';state.erasureToken='';
    clearWorkspace();
    delete button.dataset.connected;
    labels();
  };
  async function enter(){
    if(opening)return;
    opening=true;button.disabled=true;failureLabel.textContent='';labels();
    let failure;
    try{
      // No application/user device key, account picker, or persisted credential.
      const pair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
      const raw=new Uint8Array(await crypto.subtle.exportKey('raw',pair.publicKey));
      const device=b64url(Uint8Array.of(raw[64]%2?3:2,...raw.slice(1,33)));
      const now=Date.now();
      const request={...binding,nonce:b64url(crypto.getRandomValues(new Uint8Array(32))),
        productDeviceKey:device,scopes:workspaceScopes,purpose:'Local PUBLIC development workspace only.',
        issuedAt:new Date(now).toISOString(),expiresAt:new Date(now+285000).toISOString()};
      const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonical(request)));
      const {scopes:grantedScopes,...fields}=request;
      // Explicit public test envelope understood only by the opt-in verifier.
      const approval={...fields,grantedScopes,account:publicAccount,accountPublicKey:'02'+'0'.repeat(64),
        walletSignature:'0'.repeat(128),requestDigest:Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('')};
      const {token}=await completeDeviceSession(request,approval,pair);
      const current=await api('/session',{token,cache:'no-store',redirect:'error'});
      if(current.account!==publicAccount||current.product!=='cloud'||
         canonical(current.scopes)!==canonical(grantedScopes)||!queueSessionUsable(current))throw Error('Unexpected preview session');
      reset();
      state.account=publicAccount;state.token=token;button.dataset.connected='true';
      timer=setTimeout(()=>{if(state.token===token)reset()},Math.max(0,Date.parse(current.expiresAt)-Date.now()));
      labels();await load();
      if(state.token===token&&location.search.includes('share='))await checkSharedIntent();
    }catch(error){failure=error}
    finally{opening=false;button.disabled=false;labels()}
    if(failure)failureLabel.textContent=(zh()?'测试空间打开失败，未重试。':'Unable to open local preview. ')+failure.message;
  }
  $('#erase-open').hidden=true;
  $('#sync').hidden=true;
  $('[data-view="shared"]').hidden=true;
  $('.brand').addEventListener('click',event=>{
    event.preventDefault();
    if(state.token)$('[data-view="files"]').click();
  });
  $('#ai-open').hidden=true;
  directRecoveryButton.hidden=true;
  $('#auth-start').disabled=true;
  $('#auth-start').onclick=null;
  $('#auth-dialog').addEventListener('close',()=>{if(!state.token)labels()});
  button.onclick=enter;
  state.ui.localize();
  $('#locale').addEventListener('change',labels);
  labels();
}
