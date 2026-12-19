import type {AuthorizationAuditAction} from "../protocol/authorizationAudit";
export type OriginalQueryNotice="unavailable"|"issuer-missing";
// Passive build metadata only. Missing issuer configuration proves neither
// absent enrollment nor an empty operation inventory. No permission is granted.
export function originalQueryNotice(value:unknown):OriginalQueryNotice{
  return value&&typeof value==='object'&&(value as {issuer?:unknown}).issuer==='missing'?"issuer-missing":"unavailable";
}
export function originalQueryNoticeCopy(locale:string,notice:OriginalQueryNotice):string{
  const zh=locale.startsWith('zh');
  const reason=notice==='issuer-missing'?
    (zh?'当前包未包含设备登记验证配置，设备原记录查询暂不可用，尚未核实原交易结果。':'This build does not include enrollment verification configuration. Device original lookup is unavailable; no original outcome was verified.'):
    (zh?'设备原记录查询暂不可用，尚未核实原交易结果。':'Device original lookup is unavailable. No original transfer outcome was verified.');
  return reason+(zh?' 本机保存记录仍可查看；这不代表从未登记或没有原操作。如已有原操作，请勿重复签名或付款。':
    ' Saved local records remain viewable. This does not prove no enrollment or prior operation. If an original operation exists, do not sign or pay again.');
}
export function accountAuditCopy(locale:string,key:"title"|"body"|"empty",offline:boolean):string{
  const zh=locale.startsWith('zh');
  if(key==='title')return zh?'本机审核记录':'History on this device';
  if(key==='empty')return zh?'本机未找到已保存的授权决定记录；未查询远端权限。':'No saved authorization decisions were found on this device. Remote permissions were not checked.';
  if(offline)return zh?'仅显示本机审核决定，不代表应用仍连接或远端权限有效。此实验版未开放已连接应用，本页也不能撤销远端权限。':
    'Local decisions only. They do not prove a current connection or remote permission. Connected Apps is unavailable in this test build; this page cannot revoke remote permissions.';
  return zh?'仅显示本机审核决定，不代表应用目前仍连接。请到“已连接应用”查看连接及可用的撤销操作；本页记录不代表远端撤销已完成。':
    'Local decisions only. They do not prove a current connection. View connections and available revocation actions in Connected Apps; these records do not confirm remote revocation.';
}
export function accountAuditActionCopy(locale:string,action:AuthorizationAuditAction):string{
  const labels={"intent-approved":["Local intent approval recorded","本机意向批准记录"],"approval-returned":["Local approval result returned","本机已返回批准结果"],
    "request-rejected":["Local rejection recorded","本机拒绝记录"],"approval-revoked":["Local approval record disabled","本机批准记录已停用"]} as const;
  return labels[action][locale.startsWith('zh')?1:0];
}
