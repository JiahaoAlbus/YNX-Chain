import type {WalletPayFlow,WalletPayHistory,WalletPayReceipt} from "./walletPayFlow";
import type {WalletPayReview} from "./walletPayReview";

export type PayLocalRead<T>=Readonly<{status:"verified";value:T}>|Readonly<{status:"unavailable"}>;
export type WalletPayLocalRecords=Readonly<{
  recovery:PayLocalRead<WalletPayReview|null>;
  history:PayLocalRead<WalletPayHistory>;
  complete:boolean;
}>;

/** Read the original account through the existing flow's serial queue. A torn
 * retained payment cannot hide separately verified old receipts, and a broken
 * receipt page cannot erase a verified retained payment. This grants no Pay
 * authority and never queries a server, signs, settles, archives or repairs. */
export async function readWalletPayLocalRecords(
  flow:Pick<WalletPayFlow,"recovery"|"history">,account:string,guard:()=>void,
  cursor:string|null=null,prior:readonly WalletPayReceipt[]=[]
):Promise<WalletPayLocalRecords>{
  guard();
  const priorHashes=new Set(prior.map(receipt=>receipt.binding.hash));
  let recovery:PayLocalRead<WalletPayReview|null>;
  try{
    const value=await flow.recovery(account,guard);guard();
    recovery=Object.freeze({status:"verified",value});
  }catch{guard();recovery=Object.freeze({status:"unavailable"});}
  // Deliberately sequential. Never bypass the original storage queue to read a
  // file that may still be owned by a writer. Cancellation stops the next leg.
  guard();
  let history:PayLocalRead<WalletPayHistory>;
  try{
    const value=await flow.history(account,guard,cursor,10);guard();
    if(value.receipts.some(receipt=>priorHashes.has(receipt.binding.hash)))throw Error("PAY_REPEATED_RECEIPT_PAGE");
    history=Object.freeze({status:"verified",value});
  }catch{guard();history=Object.freeze({status:"unavailable"});}
  guard();
  return Object.freeze({recovery,history,complete:recovery.status==="verified"&&history.status==="verified"});
}
