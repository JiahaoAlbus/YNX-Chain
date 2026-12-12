import {parsePaymentRecipient} from './native-payment-recipient.mjs';
import {normalizeWalletPQTransferInput} from './wallet-pq-transfer-input.mjs';

const decimal=value=>typeof value==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(value);
async function compare(observe,security,readStatus,account,total){
  const unavailable=Object.freeze({state:'unavailable'});
  let result;
  try { result=await observe(security,readStatus,{review:true}); } catch { return unavailable; }
  const data=result?.observation;
  if(result?.kind!=='isolated-ledger'||result.account!==account||result.transferEnabled!==false||
     data?.owner!==account||data.accountAuthorized!==false||data.sourceAdmission!==false||
     data.independentFinality!==false||!decimal(data.stateHeight)||data.stateHeight==='0')return unavailable;
  const {balance,nonce,stateHeight:height}=data;
  if(data.accountAbsent===true&&balance===null&&nonce===null)return Object.freeze({state:'absent',height});
  if(data.accountAbsent!==false||!decimal(balance)||!decimal(nonce))return unavailable;
  const difference=BigInt(balance)-total;
  return Object.freeze({state:difference<0n?'insufficient':'covered',balance,nonce,height,
    registration:['absent','recorded'].includes(result.registration)?result.registration:'unknown',
    after:difference<0n?null:difference.toString()});
}

// A point-in-time comparison only. No approval, nonce allocation or signing.
export async function checkLocalTransferDraft(input,security,readStatus,observe=null){
  security.assertUnlocked();
  const before=security.status();
  const draft=normalizeWalletPQTransferInput(input);
  const recipient=parsePaymentRecipient(draft.to);
  function current(account){
    security.assertUnlocked();
    const after=security.status();
    if(!account.initialized||!account.account||account.account!==before.account||account.account!==after.account||
       before.revision!==after.revision||recipient.account===account.account)throw Error('DRAFT_ACCOUNT_MISMATCH');
  }
  current(await readStatus());
  const total=BigInt(draft.amount)+1n;
  const review={from:before.account,to:recipient.ynxAccount,network:recipient.chainId,asset:recipient.asset,
    amount:draft.amount,fee:'1',total:total.toString(),signed:false,submitted:false};
  if(observe){
    review.comparison=await compare(observe,security,readStatus,before.account,total);
    current(await readStatus());
  }
  return Object.freeze(review);
}
