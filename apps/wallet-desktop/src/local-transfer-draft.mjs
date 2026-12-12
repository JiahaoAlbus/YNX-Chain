import {parsePaymentRecipient} from './native-payment-recipient.mjs';
import {normalizeWalletPQTransferInput} from './wallet-pq-transfer-input.mjs';

// A public draft, never a provider request, signature or account reservation.
export async function checkLocalTransferDraft(input, security, readStatus) {
  security.assertUnlocked();
  const before=security.status();
  const draft=normalizeWalletPQTransferInput(input);
  const recipient=parsePaymentRecipient(draft.to);
  const account=await readStatus();
  security.assertUnlocked();
  const after=security.status();
  if(!account.initialized||!account.account||account.account!==before.account||account.account!==after.account||
     before.revision!==after.revision||recipient.account===account.account)throw Error('DRAFT_ACCOUNT_MISMATCH');
  return Object.freeze({from:account.account,to:recipient.ynxAccount,network:recipient.chainId,asset:recipient.asset,
    amount:draft.amount,fee:'1',total:(BigInt(draft.amount)+1n).toString(),signed:false,submitted:false});
}
