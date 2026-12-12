import {createPaymentRecipientUI as ynxInput,createRecipientInput} from './native-payment-recipient-ui.mjs';
export function createPaymentRecipientUI(options){
  const {target}=options;
  if(!target||target==='ynx')return ynxInput(options);
  if(!['bitcoin','tron','evm'].includes(target))throw Error('Unsupported recipient');
  return createRecipientInput({...options,bound:true,
    unavailable:['bitcoin','tron'].includes(target)?'{family} recipient unavailable. Check the QR address, selected network and unresolved operations.':target==='evm'?'EVM recipient unavailable. Use a QR image containing only a nonzero EVM address.':"Recipient unavailable. Use a YNX Testnet address, receiving link or its QR image.",
    accept(result,getContext,apply,report){
      if(target==='bitcoin'||target==='tron'){
        const value=result?.value,c=getContext(),valid=target==='bitcoin'?/^(bc1|tb1)[a-z0-9]+$/.test(value?.account??''):/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(value?.account??'');
        if(result?.ok!==true||value?.family!==target||value.network!==c.networkId||value.networkVerified!==false||!valid)throw Error('invalid');
        apply(value.account);report('{family} recipient filled. Verify the selected network, enter an amount, then review.');return;
      }
      if(target==='evm'){
        const c=getContext(),value=result?.value;if(result?.ok!==true||value?.family!=='evm'||!/^0x[0-9a-f]{40}$/.test(value.account??'')||/^0x0{40}$/.test(value.account)||value.networkId!==c.networkId||value.configRevision!==c.configRevision||value.networkVerified!==false)throw Error('invalid');
        apply(value.account);report('EVM recipient filled. Verify the selected network, enter an amount, then review.');return;
      }
    }
  });
}
