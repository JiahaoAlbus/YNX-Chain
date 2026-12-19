import {ynxAddressFromEVM} from "@ynx-chain/wallet-auth";
import type {NativeTransferOutbox,NativeTransferOutboxEntry} from "../chain/nativeTransferOutbox";

export type SavedNativeTransferReference=Readonly<{account:string;hash:string;origin:string}>;
export type SavedNativeTransferDetails=Readonly<SavedNativeTransferReference&{
  to:string;amount:string;fee:string;nonce:string;
  localPhase:NativeTransferOutboxEntry["phase"];createdAt:string;updatedAt:string;
  retention:"process-only"|"local-record";
}>;
// Read the exact original through its existing serial owner. This projection
// deliberately excludes payload, signature fields, exceptions and evidence.
// A local phase never proves submission, persistence or chain finality.
export async function readSavedNativeTransferDetails(owner:Pick<NativeTransferOutbox,"readOriginal">,
    reference:SavedNativeTransferReference,guard:()=>void):Promise<SavedNativeTransferDetails>{
  const expected=Object.freeze({account:reference.account,hash:reference.hash,origin:reference.origin});
  guard();
  const record=await owner.readOriginal(expected.account,expected.hash);
  guard();
  if(!record||record.account!==expected.account||record.hash!==expected.hash||record.origin!==expected.origin)
    throw Error("SAVED_NATIVE_ORIGINAL_UNAVAILABLE");
  return Object.freeze({account:record.account,hash:record.hash,origin:record.origin,
    to:ynxAddressFromEVM(record.transaction.to),amount:String(record.transaction.amount),fee:String(record.transaction.fee),nonce:String(record.transaction.nonce),
    localPhase:record.phase,createdAt:record.createdAt,updatedAt:record.updatedAt,
    retention:record.localRetention?"process-only":"local-record"});
}
const copy={
  open:["View saved original","查看本机原件"],title:["Saved original · Read only","本机原件 · 只读"],
  note:["Read from this device only. Local status is not a chain result. No signing, sending or record changes.","仅读取本机记录。本机状态不代表链上结果，不签名、不发送、不修改记录。"],
  failed:["Could not read this same original. Keep the record; its result is still unknown.","暂时无法读取同一原件，请保留记录；结果仍未知。"],
  status:["Saved local status","保存的本机状态"],source:["Record source","记录来源"],
  process:["Current process only · Persistence unverified","仅当前进程持有 · 尚未核实持久保存"],
  stored:["Saved local record · No chain query","本机保存记录 · 未查询链上结果"],
  created:["Original created at","原记录创建时间"],updated:["Local record updated at","本机记录更新时间"],
  hide:["Hide details","收起详情"],
} as const;
export function savedNativeTransferCopy(locale:string,key:keyof typeof copy):string{return copy[key][locale.startsWith("zh")?1:0];}
export function savedNativeTransferPhase(locale:string,phase:NativeTransferOutboxEntry["phase"]):string{
  const labels={prepared:["Signature record retained","已保留签名记录"],unknown:["Submission outcome unknown","提交结果未知"],
    observed:["A response was observed locally","本机曾观察到响应"],accepted:["Local acceptance snapshot retained","已保留本机接收快照"],
    done:["Previously checked local snapshot","先前已核对的本机快照"],pending_durable:["Persistence check pending","等待持久性核对"],
    uncertain:["Original result uncertain","原结果不确定"],memory_only:["Process-held original","进程内保留的原件"],
    not_found:["Earlier lookup did not find the original","此前查询未找到原件"],unsupported:["Earlier lookup unsupported","此前查询不受支持"]} as const;
  return labels[phase][locale.startsWith("zh")?1:0];
}
