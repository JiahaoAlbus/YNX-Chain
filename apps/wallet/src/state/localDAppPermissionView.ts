import type {LocalGrant} from "../walletConnect/securityStore";

// Display only. The original security store checks account, YNX namespace and
// integrity before any row reaches this view. No session/revocation authority
// or WalletKit instance is created here.
export function localDAppPermissionView(row:LocalGrant,now:number){
  const addressMethods=new Set(["eth_accounts","eth_requestAccounts","eth_chainId","wallet_switchEthereumChain","wallet_addEthereumChain"]);
  const expires=Date.parse(row.expiresAt);
  return Object.freeze({
    scope:row.methods.every(method=>addressMethods.has(method))?"address-network" as const:"individual-review" as const,
    expiry:!Number.isFinite(expires)||!Number.isFinite(now)?"unknown" as const:expires<=now?"expired" as const:"retained" as const,
  });
}
const copy={
  title:["Saved app permissions","本机应用授权记录"],
  help:["Saved on this device for this account. These records do not prove a current connection or remote permission.","仅为本机保存的当前账户记录，不代表应用目前仍连接或持有远端授权。"],
  noRemote:["Remote status was not checked. This read-only build cannot connect, approve or revoke permissions.","未查询远端状态。此只读版不能连接、批准或撤销授权。"],
  empty:["No saved permissions for this account. This does not confirm remote revocation.","未找到此账户的本机授权记录，不代表远端授权已撤销。"],
  failed:["Could not read saved permissions. No remote status was checked.","无法读取本机授权记录，未查询远端状态。"],
  loading:["Reading…","读取中…"],
  address:["Public address and network only. No signing or transfer approval.","仅公开地址和网络，不包含签名或转账批准。"],
  review:["Saved request scope only. Each supported action still needs its own approval; availability has not been checked.","以下仅为保存的申请范围；受支持的操作仍须逐笔批准，当前可用性未核实。"],
  expired:["Expired when read","读取时已过原期限"],
  retained:["Not expired when read · Current permission unverified","读取时原期限未过 · 当前权限未核实"],
  unknown:["Saved expiry unavailable","原保存期限不可用"],
  refresh:["Read saved permissions","读取本机授权记录"],
} as const;
export function localDAppCopy(locale:string,key:keyof typeof copy):string{return copy[key][locale.startsWith("zh")?1:0];}
