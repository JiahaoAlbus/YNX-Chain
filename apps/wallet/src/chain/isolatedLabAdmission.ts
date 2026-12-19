// Public build/transport metadata only. Native transport still owns its pinned
// endpoint/certificate and device checks; this grants no account authority.
export type IsolatedLabMode="emulator"|"phone";
export function admitIsolatedLab(input:{platform:unknown;applicationId:unknown;versionName:unknown;versionCode:unknown;buildType:unknown;transport:unknown}):IsolatedLabMode|null{
  if(input.platform!=="android"||input.applicationId!=="com.ynxweb4.wallet")return null;
  if(input.versionName==="1.0.59-testnet-preview-device-lab"&&input.versionCode==="65"&&input.buildType==="deviceLab"&&input.transport==="tlsPhoneLab")return "phone";
  // Keep emulator and phone build numbers distinct. A supplied conflicting
  // native type must never be accepted as the emulator transport.
  if(input.versionName==="1.0.58-testnet-preview-custody-lab"&&input.versionCode==="64"&&input.transport==="tlsLab"&&
    (input.buildType===undefined||input.buildType==="custodyLab"))return "emulator";
  return null;
}
export function phoneLabNotice(locale:string):string{
  return locale.startsWith("zh")?"仅限指定局域网，离开该网络后不可用。只读，不发送。":"Works only on the configured local network. Read only; no sending.";
}
