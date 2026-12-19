import {evmAddressFromYNX} from "@ynx-chain/wallet-auth";
import {LabObservations,type LabBridge} from "../chain/isolatedAccount";
import type {WalletOperationLease,WalletOperationScope} from "../security/operationLifecycle";
import {reviewLocalDraft} from "./localDraft";

export const ISOLATED_PREVIEW_MS=30_000;
export type IsolatedDraft=ReturnType<typeof reviewLocalDraft>;
export type IsolatedEstimate=Readonly<{
  balance:string|null;nonce:string|null;nextNonce:string|null;
  sufficient:boolean|null;shortfall:string|null;height:string;
  absent:boolean;observedAt:number;expiresAt:number;
}>;
export type IsolatedPreviewState={kind:"loading"}|{kind:"failed"}|{kind:"ready";value:IsolatedEstimate};

// This checks public DATA only. It neither allocates a nonce nor authorizes a
// transaction. Consensus application.go requires nonce=current+1 (unless U64
// is exhausted), and transaction.go fixes the ordinary transfer fee at 1 YNXT.
export function estimateIsolatedTransfer(draft:IsolatedDraft,snapshot:Awaited<ReturnType<LabObservations["read"]>>,now:number):IsolatedEstimate{
  const checked=reviewLocalDraft(draft.from,draft.to,draft.amount);
  if(snapshot.owner!==evmAddressFromYNX(draft.from)||checked.total!==draft.total||draft.fee!==1||draft.chainId!==checked.chainId||draft.asset!==checked.asset)throw Error("LAB_INVALID_DRAFT");
  const absent=snapshot.absent,balance=snapshot.balance,nonce=snapshot.nonce;
  const sufficient=absent||balance===null?null:BigInt(balance)>=BigInt(checked.total);
  return Object.freeze({balance,nonce,absent,height:snapshot.height,sufficient,
    nextNonce:nonce===null||nonce==="18446744073709551615"?null:String(BigInt(nonce)+BigInt(1)),
    shortfall:sufficient===false?String(BigInt(checked.total)-BigInt(balance!)):null,
    observedAt:now,expiresAt:now+ISOLATED_PREVIEW_MS});
}

export class IsolatedTransferPreview {
  private busy=false;
  constructor(private readonly observations=new LabObservations(),private readonly now:()=>number=Date.now){}
  async refresh(options:{bridge:LabBridge;scope:WalletOperationScope;account:string;draft:IsolatedDraft;
    isCurrent:()=>boolean;publish:(state:IsolatedPreviewState)=>void}):Promise<void>{
    if(this.busy||!options.isCurrent())return;
    let lease:WalletOperationLease|undefined;
    this.busy=true;
    try{
      if(options.draft.from!==options.account)throw Error("LAB_INVALID_DRAFT");
      lease=options.scope.begin({account:options.account,ttlMs:ISOLATED_PREVIEW_MS});
      options.publish({kind:"loading"});
      const snapshot=await this.observations.read(options.bridge,lease);
      lease.assert();
      if(options.isCurrent())options.publish({kind:"ready",value:estimateIsolatedTransfer(options.draft,snapshot,this.now())});
    }catch{
      if(lease?.isCurrent()&&options.isCurrent())options.publish({kind:"failed"});
    }finally{
      lease?.finish();
      // Invalidating a view does not cancel the physical native HTTPS read.
      // Hold single-flight until that original promise actually settles.
      this.busy=false;
    }
  }
}
