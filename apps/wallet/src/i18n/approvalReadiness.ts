// Mirrors the public phone check. This is not an issuer, key or enrollment decision.
function screenLevel(row:Record<string,unknown>,api:number,level:2|3){
  if(api<30||row.lock==="no"||row.confirmation==="no"||row.strong==="setup"||row.strong==="missing"||
    (level===3&&(api<31||row.strongBox==="no")))return "blocked";
  if(row.lock!=="yes"||row.confirmation!=="yes"||row.strong!=="enrolled"||
    (level===3&&row.strongBox!=="yes"))return "unknown";
  return "met";
}

export function explainDeviceCheck(value:unknown,zh:boolean,
    context:"locked"|"lab"|"firstLaunch"|"account"="account",entryAvailable=true):string {
  const pick=(a:string,b:string)=>zh?a:b;
  const unknown=pick("无法判断，请稍后复查","Unavailable. Check again later");
  if(!value||typeof value!=="object")return unknown;
  const row=value as Record<string,unknown>;
  const sdk=row.api;
  if(typeof sdk!=="number"||!Number.isSafeInteger(sdk)||sdk<1)return unknown;
  const check=(field:string,yes:string,no:string)=>row[field]==="yes"?yes:row[field]==="no"?no:unknown;
  const biometrics=row.strong==="enrolled"?pick("已设置","Set up"):
    row.strong==="setup"?pick("请在系统设置中录入","Enroll in system settings"):
    row.strong==="missing"?pick("缺少兼容传感器","No compatible sensor"):unknown;
  const labels={
    met:pick("初筛满足","Preliminary checks met"),
    unknown:pick("需复查","Check again"),
    blocked:pick("条件未满足","Requirements not met")
  };
  const levels=pick("二级 · ","Level 2 · ")+labels[screenLevel(row,sdk,2)]+"\n"+
    pick("三级 · ","Level 3 · ")+labels[screenLevel(row,sdk,3)];
  const yes=pick("可用","Available");
  const conditions=[
    sdk<30?pick("本机低于 Android 11，无法使用交易凭据。","Transaction credentials require Android 11 or newer."):"",
    pick("屏幕锁 · ","Screen lock · ")+check("lock",pick("已设置","Set up"),pick("请开启屏幕锁","Set up a screen lock")),
    pick("强生物识别 · ","Strong biometrics · ")+biometrics,
    pick("受保护确认 · ","Protected confirmation · ")+check("confirmation",yes,pick("当前不可用，无法批准交易。需要支持受保护确认的设备。","Unavailable. Transfers require a device with protected confirmation")),
    pick("三级保护所需 StrongBox · ","StrongBox for level 3 · ")+check("strongBox",pick("设备报告支持","Reported"),pick("当前不可用","Unavailable")),
    pick("仅检查设备条件。不会创建密钥、登记账户或批准交易。","This check does not create keys, enroll an account or approve a transfer.")
  ].filter(Boolean).join("\n\n");
  // Never read or display the device's enrollment history on the lock screen.
  if(context==="locked")return [levels,conditions,
    pick("二级需 Android 11 及以上，三级还需 Android 12 及以上和 StrongBox。初筛不证明硬件密钥、登记或交易权限。",
      "Level 2 requires Android 11+. Level 3 also requires Android 12+ and StrongBox. This check does not verify a hardware key, enrollment or transfer permissions.")
  ].join("\n\n");
  const issuer=row.issuer==="present"?pick("已内置签发公钥，仍须核验设备","Issuer key included. Device proof still required"):
    row.issuer==="legacy"?pick("仅限指定设备的申请","Device-specific challenge only"):
    row.issuer==="missing"?pick("此安装包缺少签发配置，无法登记","This build has no issuer setup. Enrollment is unavailable"):
    row.issuer==="expired"?pick("挑战已过期，请联系原签发方","Challenge expired. Contact the original issuer"):
    row.issuer==="invalid"?pick("配置无法验证，请联系原签发方","Invalid configuration. Contact the original issuer"):
    row.issuer==="unsupported"?pick("需 Android 9 或更高版本","Requires Android 9 or later"):unknown;
  const hasMinimum=row.issuer==="present"||row.issuer==="legacy";
  const floor=hasMinimum&&row.minimum===3
    ?pick("登记最低要求 · 三级，需 Android 12 以上及 StrongBox","Enrollment minimum · Level 3 requires Android 12+ and StrongBox")
    :hasMinimum&&row.minimum===2
      ?pick("登记最低要求 · 二级，可用 TEE 或 StrongBox。实际挑战或账户可要求三级。",
        "Enrollment minimum · Level 2 accepts TEE or StrongBox. Your challenge or account may require level 3.")
      :pick("登记等级未确定。二级可用 TEE，三级才需要 StrongBox。",
        "Enrollment level unknown. Level 2 accepts TEE. Only level 3 requires StrongBox.");
  // Instructions only. A key in the package and device capabilities are
  // insufficient to infer that there is a current enrolled account.
  const inspect=hasMinimum&&(row.minimum===2||row.minimum===3)&&screenLevel(row,sdk,row.minimum)==="met";
  const retained=row.enrollmentRecords==="present"
    ?pick("本机发现登记相关文件，内容与当前状态尚未核实。请保留数据，向原签发方核对同一原申请；不要重新申请或重置。",
      "Local enrollment files were observed. Their contents and current status are unverified. Preserve Wallet data and check the same original request with its issuer. Do not reapply or reset.")
    :row.enrollmentRecords==="not-observed"
      ?pick("本次未观察到登记文件。这不能证明从未登记、没有原操作或可以重新申请。",
        "No enrollment files were observed in this check. This does not prove no prior enrollment or operation, or permission to reapply.")
      :pick("无法核对本机登记文件。原申请和结果仍可能存在，请保留数据。",
        "Local enrollment files could not be checked. Original requests or outcomes may remain. Preserve Wallet data.");
  const next=row.issuer==="missing"
    ?pick("请使用保留原签名且含签发配置的更新包。不要卸载或清除数据。",
      "Update with a build signed by the same publisher that includes issuer configuration. Do not uninstall or clear Wallet data.")
    :!entryAvailable?""
    :context==="account"&&row.issuer==="present"&&row.enrollmentRecords==="present"&&sdk>=28
      ?pick("在“准备设备审批证明”中选择“核对原申请”，再比对先前保存的申请文件。若没有该选项，请联系原签发方。不要保存新请求或重置密钥。",
        "Open “Prepare device approval proof”, choose “Check original request”, then compare the saved request file. If the option is missing, contact the original issuer. Do not create a new request or reset keys.")
    :context==="firstLaunch"&&canOfferInstallationRequest(row)
      ?pick("如已确认签发方，可在“设备请求”中核对并保存公开申请。请勿重复申请。",
        "Once you have verified the issuer, use “Device request” to check and save the public request. Do not reapply.")
    :context==="account"&&inspect?pick("进入账户页，选择“准备设备审批证明”核对原申请。登记不会批准交易。",
      "In Account, open “Prepare device approval proof” to check for an existing request. Enrollment does not approve transfers."):"";
  const independent=pick("设备检查不能完成自助登记。完成设备登记仍需获授权的独立签发方、其受保护签发设备及原审批；本次检查不能批准交易。没有这些条件时，不能用软件密钥或测试凭据替代。",
    "This check cannot self-enroll the device. Device enrollment requires an authorized independent issuer, its protected signing hardware and the original approval. This check cannot approve transfers. Software keys or test credentials cannot replace them.");
  return [
    issuer,
    levels,
    next,
    conditions,
    retained,
    independent,
    floor
  ].filter(Boolean).join("\n\n");
}

// Public comparison fields only. Do not print arbitrary bridge values or infer
// registration, release qualification, a request or an approval from them.
export function explainInstallation(value:unknown,zh:boolean):string|null {
  if(!value||typeof value!=="object")return null;
  const row=value as Record<string,unknown>;
  const hash=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v)&&!/^0+$/.test(v);
  if(typeof row.build!=="string"||!/^[1-9][0-9]{0,18}$/.test(row.build)||!hash(row.appSigner))return null;
  const issuer=row.issuer==="present"&&hash(row.issuerFingerprint)
    ? (zh?"签发公钥 SHA-256":"Issuer SPKI SHA-256")+"\n"+row.issuerFingerprint
    : row.issuer==="missing"?(zh?"未配置签发公钥":"No issuer key included")
    : (zh?"签发公钥未核实":"Issuer key not verified");
  return [
    "com.ynxweb4.wallet · Build "+row.build,
    hash(row.apkSha256) ? (zh?"已安装 APK SHA-256":"Installed APK SHA-256")+"\n"+row.apkSha256
      : (zh?"未能核对完整安装包":"Full APK digest unavailable"),
    (zh?"应用签名证书 SHA-256":"App signer certificate SHA-256")+"\n"+row.appSigner,
    issuer,
    zh?"请通过独立渠道与发行方核对，切勿提供私钥或恢复材料。这些信息不代表已登记。":
      "Compare independently with the publisher. Never share private keys or recovery material. This does not prove enrollment."
  ].join("\n\n");
}

// UI affordance only. The native request screen repeats the package,
// hardware and original-request checks before exporting any bytes.
export function canOfferInstallationRequest(value:unknown):boolean {
  if(!value||typeof value!=="object"||!explainInstallation(value,false))return false;
  const row=value as Record<string,unknown>;
  const api=row.api;
  return typeof api==="number"&&Number.isSafeInteger(api)&&api>=30&&
    row.lock==="yes"&&row.strong==="enrolled"&&row.confirmation==="yes"&&
    row.issuer==="present"&&typeof row.issuerFingerprint==="string"&&
    /^[a-f0-9]{64}$/.test(row.issuerFingerprint)&&!/^0+$/.test(row.issuerFingerprint)&&
    (row.minimum===2||row.minimum===3&&api>=31&&row.strongBox==="yes");
}
