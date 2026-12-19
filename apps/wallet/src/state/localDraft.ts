import {createPaymentURI, parsePaymentRecipientInput, PAYMENT_ASSET, PAYMENT_CHAIN_ID} from "../chain/paymentRequest";

// The on-device test build does not fetch balances, nonces or fee quotes.
// Its review is intentionally not a Native transfer or a signing request.
export function reviewLocalDraft(from:string,input:string,amount:string){
  const sender=parsePaymentRecipientInput(from), target=parsePaymentRecipientInput(input);
  if(sender.kind!=="address"||sender.recipient===target.recipient)throw Error("INVALID_DRAFT_RECIPIENT");
  if(!/^[1-9][0-9]{0,15}$/.test(amount)||!Number.isSafeInteger(Number(amount)+1))throw Error("INVALID_DRAFT_AMOUNT");
  const fee=1;
  return Object.freeze({
    from,to:target.recipient,amount,fee,total:String(Number(amount)+fee),
    chainId:PAYMENT_CHAIN_ID,asset:PAYMENT_ASSET,estimateOnly:true as const,
  });
}

export type LocalCode=Readonly<{account:string;recipient:string}>;
/**
 * The Android document picker can background and lock the app. Carry only
 * a canonical public address across this transition, never a lease, draft,
 * encoded file or intent. A change of account invalidates even an A→B→A
 * completion. An explicit new selection is required after cancellation.
 */
export class LocalCodeSelection {
  private active:object|null=null;
  private held:LocalCode|null=null;
  cancel(){this.active=null;this.held=null}
  // An old React handler can survive a clear or a second import of the same
  // address. Only this exact selection may prefill the editable draft.
  take(account:string,selection:LocalCode):string|null{
    if(this.active||this.held!==selection||selection.account!==account)return null;
    this.held=null;
    return selection.recipient;
  }
  async select(account:string,pick:()=>Promise<unknown>):Promise<LocalCode|null>{
    if(this.active||parsePaymentRecipientInput(account).kind!=="address")throw Error("INVALID_QR_SELECTION");
    const owner={};
    this.held=null;
    this.active=owner;
    try {
      const raw=await pick();
      if(this.active!==owner||raw===null)return null;
      const code=parsePaymentRecipientInput(raw);
      if(code.kind!=="payment-uri"||createPaymentURI(code.recipient)!==raw||code.recipient===account)
        throw Error("INVALID_QR_RECIPIENT");
      this.held=Object.freeze({account,recipient:code.recipient});
      return this.held;
    } catch {
      if(this.active!==owner)return null;
      throw Error("INVALID_QR_RECIPIENT");
    } finally {
      if(this.active===owner)this.active=null;
    }
  }
}
