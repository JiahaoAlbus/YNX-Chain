export function isolatedLabCopy(locale:string,key:"review"|"help"):string{
  const zh=locale.startsWith("zh");
  return key==="review"?(zh?"核对转账":"Check transfer"):
    zh?"可主动核对余额和估算费用，不能签名或发送。":"Check the balance and estimated fee when you choose. No signing or sending.";
}
