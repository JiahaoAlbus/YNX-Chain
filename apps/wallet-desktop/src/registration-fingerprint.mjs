// Never display or retain a pasted value as an identity. Compare only with
// Main's newly read public binding under the same account and revision.
export function fingerprintCheck({doc,check,language}){
  const box=doc.createElement('section'),label=doc.createElement('label'),input=doc.createElement('input');
  const digest=doc.createElement('code'),button=doc.createElement('button'),status=doc.createElement('p');
  const t=(zh,en)=>language()==='zh'?zh:en;
  box.hidden=true;box.id='public-key-check';
  digest.id='pq-fingerprint';
  input.id='pq-fingerprint-review';input.autocomplete='off';input.spellcheck=false;
  input.type='text';input.setAttribute('autocapitalize','none');input.setAttribute('maxlength','128');
  label.htmlFor=input.id;button.id='pq-fingerprint-check';button.type='button';
  status.setAttribute('role','status');status.id='pq-fingerprint-result';
  box.append(digest,label,input,button,status);
  let epoch=0,original=null;
  function clear(){
    epoch++;original=null;digest.textContent='';status.textContent='';input.value='';box.hidden=true;
    button.disabled=true;
  }
  function show(value){
    clear();original=value;
    digest.textContent=value;
    label.textContent=t('粘贴审核方独立给出的 64 位登记摘要。只核对账户、YNX 网络和两把公钥。请勿输入助记词或私钥。',
      'Paste the 64-character fingerprint from the reviewer. This checks the account, YNX network and both public keys. Never enter a recovery phrase or private key.');
    button.textContent=t('核对登记摘要','Compare fingerprint');box.hidden=false;
  }
  input.addEventListener('input',()=>{
    epoch++;status.textContent='';button.disabled=!original||!input.value.trim();
  });
  button.addEventListener('click',async()=>{
    if(button.disabled||!original||box.hidden)return;
    const pin=input.value.trim().toLowerCase(),token=++epoch;
    input.value='';button.disabled=true;
    if(!/^[0-9a-f]{64}$/.test(pin)){
      status.textContent=t('需要完整的 64 位十六进制摘要。','Enter all 64 hexadecimal characters.');return;
    }
    status.textContent=t('正在重新核对本机密钥…','Checking local keys again…');
    try{
      const fresh=await check();
      if(token!==epoch)return;
      if(fresh!==original)throw Error('BINDING_CHANGED');
      status.textContent=pin===fresh?
        t('摘要一致。尚未确认身份登记，也未批准任何交易。','Fingerprints match. Registration remains unverified. No transaction approved.'):
        t('摘要不一致。请停止登记，核对账户、网络和两把公钥。','Mismatch. Stop registration and check the account, network and both public keys.');
    }catch{if(token===epoch){clear();box.hidden=false;
      status.textContent=t('本机资料已变化或无法读取，请重新查看公钥。','Local information changed or is unavailable. Read the public keys again.');}}
  });
  return {box,show,clear};
}
