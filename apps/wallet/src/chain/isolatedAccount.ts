import {evmAddressFromYNX} from "@ynx-chain/wallet-auth";
import type {WalletOperationLease} from "../security/operationLifecycle";

export type LabBridge = {observe:(owner:string)=>Promise<unknown>};
type Snapshot = Readonly<{
  owner:string;
  height:string;
  appHash:string;
  balance:string|null;
  nonce:string|null;
  absent:boolean;
  pins:string;
}>;

type RecordValue = Record<string,unknown>;
function invalid():never {throw Error("LAB_INVALID")}
function exact(raw:unknown,keys:string[]):RecordValue {
  if(!raw || typeof raw!=="object" || Array.isArray(raw) || Object.getPrototypeOf(raw)!==Object.prototype ||
    Object.keys(raw).length!==keys.length || keys.some(k=>!Object.prototype.hasOwnProperty.call(raw,k)))invalid();
  return raw as RecordValue;
}

const I64="9223372036854775807",U64="18446744073709551615";
function decimal(raw:unknown,max=I64):string {
  if(typeof raw!=="string"||!/^(0|[1-9][0-9]{0,19})$/.test(raw)||BigInt(raw)>BigInt(max))invalid();
  return raw;
}
function digest(raw:unknown):string {
  if(typeof raw!=="string"||!/^[0-9a-f]{64}$/.test(raw)||/^0+$/.test(raw))invalid();
  return raw;
}

// Same public DATA contract as the desktop isolated ledger. Keep observation
// amounts as decimal strings. They are not a spendable balance or fee quote.
function inspect(raw:unknown,owner:string):Snapshot {
  const {pins,value}=exact(raw,["pins","value"]);
  if(typeof pins!=="string" || pins.length!==192)invalid();
  const absent=Object.prototype.hasOwnProperty.call(value??{},"absent");
  const account=exact(value,["identity","owner","balance","nonce",...(absent?["absent"]:[])]);
  const id=exact(account.identity,["version","source","recordsView","hashAlgorithm","nativeChainId","nativeGenesisHash",
    "cometChainId","cometGenesisSHA256","migrationStateHash","migrationHeight","initialHeight","currentStateHeight","currentStateAppHash"]);
  if(account.owner!==owner || id.version!=="ynx-pq-wallet-identity-v1" || id.source!=="configured-abci-bootstrap" ||
    id.recordsView!=="committed" || id.hashAlgorithm!=="sha256" || id.nativeChainId!=="6423" || id.cometChainId!=="ynx_6423-1" ||
    digest(id.nativeGenesisHash)+digest(id.cometGenesisSHA256)+digest(id.migrationStateHash)!==pins)invalid();
  const migration=BigInt(decimal(id.migrationHeight)),initial=BigInt(decimal(id.initialHeight));
  const height=decimal(id.currentStateHeight,"9223372036854775806");
  if(initial!==migration+BigInt(1)||height==="0"||BigInt(height)<migration)invalid();
  if(absent && (account.absent!==true || account.balance!==null || account.nonce!==null))invalid();
  return Object.freeze({owner,pins,absent,height,appHash:digest(id.currentStateAppHash),
    balance:absent?null:decimal(account.balance),nonce:absent?null:decimal(account.nonce,U64)});
}

export class LabObservations {
  // In-process rollback check only. Never cache the observed balance or nonce.
  private highest?:Pick<Snapshot,"pins"|"height"|"appHash">;
  async read(bridge:LabBridge,lease:WalletOperationLease){
    lease.assert();
    if(!lease.account)invalid();
    const owner=evmAddressFromYNX(lease.account);
    if(!/^0x[0-9a-f]{40}$/.test(owner))invalid();
    const observation=inspect(await lease.step(()=>bridge.observe(owner)),owner);
    lease.assert();
    const {height,pins,appHash}=observation;
    if(this.highest && (pins!==this.highest.pins || BigInt(height)<BigInt(this.highest.height) ||
      (height===this.highest.height && appHash!==this.highest.appHash)))invalid();
    this.highest={height,pins,appHash};
    return observation;
  }
}
