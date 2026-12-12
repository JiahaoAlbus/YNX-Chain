import {setWalletCopy} from './wallet-locale.mjs';
import {ownValue,paintReceiveModules} from './native-receive-code-ui.mjs';
export * from './native-receive-code-ui.mjs';
export function drawEVMReceiveCode(canvas,code,expected){
  for(const key of ['family','account','revision','networkId','configRevision','chainId','genesis','rpcUrl'])if(ownValue(code,key)!==expected[key])throw Error('EVM_RECEIVE_INVALID');
  if(expected.family!=='evm'||!/^0x[a-f0-9]{40}$/.test(expected.account)||ownValue(code,'payload')!==expected.account||ownValue(code,'networkVerified')!==false)throw Error('EVM_RECEIVE_INVALID');
  paintReceiveModules(canvas,ownValue(code,'size'),ownValue(code,'modules'));
}
export function drawBitcoinReceiveCode(canvas,code,expected){
  for(const key of ['family','network','vaultAccount','address','revision','configRevision','rpcUrl','genesis'])if(ownValue(code,key)!==expected[key])throw Error('BTC_RECEIVE_INVALID');
  const path=`m/84'/${expected.network==='mainnet'?0:1}'/0'/0/0`;
  if(expected.family!=='bitcoin'||!['mainnet','testnet3','testnet4','signet'].includes(expected.network)||!/^((bc)|(tb))1q[a-z0-9]+$/.test(expected.address)||!expected.address.startsWith(expected.network==='mainnet'?'bc1q':'tb1q')||ownValue(code,'path')!==path||ownValue(code,'payload')!==`bitcoin:${expected.address}`||ownValue(code,'networkVerified')!==false)throw Error('BTC_RECEIVE_INVALID');
  paintReceiveModules(canvas,ownValue(code,'size'),ownValue(code,'modules'));
}
export function createBitcoinReceiveCodeUI({document,parent,api,getContext,getSelection,isOpen,draw=drawBitcoinReceiveCode}){
  const canvas=document.createElement('canvas'),status=document.createElement('p'),label=document.createElement('p'),download=document.createElement('button');
  canvas.id='bitcoin-receive-code';status.id='bitcoin-receive-status';label.id='bitcoin-receive-network';download.id='bitcoin-receive-download';download.type='button';canvas.setAttribute('aria-label','Receiving address');status.setAttribute('role','status');setWalletCopy(download,'Download receiving PNG');parent.append(canvas,label,status,download);
  let epoch=0,rendered=null;
  function invalidate(){epoch++;rendered=null;canvas.hidden=true;canvas.width=canvas.height=1;download.disabled=true;download.hidden=getSelection().family!=='bitcoin';status.textContent=label.textContent='';}
  function live(expected,token){const c=getContext(),s=getSelection();return token===epoch&&isOpen()&&!c.locked&&!c.authenticating&&c.account===expected.vaultAccount&&c.revision===expected.revision&&s.family==='bitcoin'&&s.network===expected.network;}
  function configuration(snapshot,network){const revision=ownValue(snapshot,'revision'),rows=ownValue(snapshot,'networks');if(!Number.isSafeInteger(revision)||revision<0||!Array.isArray(rows))throw Error('BTC_RECEIVE_INVALID');const row=rows.find(n=>ownValue(n,'family')==='bitcoin'&&ownValue(n,'network')===network);if(!row||ownValue(row,'genesis')!==null)throw Error('BTC_RECEIVE_INVALID');const rpcUrl=ownValue(row,'rpcUrl');if(typeof rpcUrl!=='string'||!rpcUrl.startsWith('https://'))throw Error('BTC_RECEIVE_INVALID');return {configRevision:revision,rpcUrl,genesis:null};}
  async function sameNetwork(expected,token){const reply=await api.familyNetworks();return live(expected,token)&&ownValue(reply,'ok')===true&&JSON.stringify(configuration(ownValue(reply,'value'),expected.network))===JSON.stringify({configRevision:expected.configRevision,rpcUrl:expected.rpcUrl,genesis:null});}
  async function refresh(identity){invalidate();if(identity.family!=='bitcoin'||!api.receiveCode||!api.familyNetworks)return;const token=epoch,c={...getContext()},expected={family:'bitcoin',network:identity.network,vaultAccount:identity.vaultAccount,address:identity.address,revision:c.revision};if(!live(expected,token))return;setWalletCopy(status,'Preparing your receiving code…');
    try{const snapshot=await api.familyNetworks();if(!live(expected,token))return;if(ownValue(snapshot,'ok')!==true)throw Error();Object.assign(expected,configuration(ownValue(snapshot,'value'),expected.network));
      const reply=await api.receiveCode({family:'bitcoin',network:expected.network,vaultAccount:expected.vaultAccount,address:expected.address,revision:expected.revision});if(!live(expected,token))return;if(ownValue(reply,'ok')!==true)throw Error();draw(canvas,ownValue(reply,'value'),expected);
      if(!live(expected,token)||!await sameNetwork(expected,token)){if(token===epoch)invalidate();return}rendered={expected,token};canvas.hidden=false;download.disabled=false;label.textContent=`BTC · ${expected.network}`;setWalletCopy(status,'A receiving address does not verify the network or balance. Never send assets on another network.');
    }catch{if(live(expected,token)){canvas.hidden=true;download.disabled=true;setWalletCopy(status,'The receiving code is unavailable. Reopen Receive to try again.')}}
  }
  async function exportPNG(){const original=rendered;if(!original||!live(original.expected,original.token))return;
    try{if(!await sameNetwork(original.expected,original.token)){if(original.token===epoch)invalidate();return}const data=canvas.toDataURL('image/png');if(!live(original.expected,original.token)||rendered!==original)return;
      if(typeof data!=='string'||data.length>8*1024*1024||!/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(data)||!/^[a-z0-9]+$/.test(original.expected.address))throw Error();
      if(!await sameNetwork(original.expected,original.token)){if(original.token===epoch)invalidate();return}if(rendered!==original||!live(original.expected,original.token))return;
      const anchor=document.createElement('a');anchor.href=data;anchor.download=`BTC-${original.expected.network}-receive-${original.expected.address}.png`;document.body.append(anchor);try{anchor.click()}finally{anchor.remove()}if(live(original.expected,original.token))setWalletCopy(status,'Receiving PNG download started. It contains only your public receiving information.');
    }catch{if(live(original.expected,original.token))setWalletCopy(status,'Receiving PNG download could not start. Reopen Receive and try again.')}
  }
  download.addEventListener('click',exportPNG);invalidate();return {invalidate,refresh,exportPNG};
}
