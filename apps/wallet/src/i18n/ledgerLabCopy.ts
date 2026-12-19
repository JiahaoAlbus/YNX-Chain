import type {WalletLocale} from "./i18n";

import {walletDashboardCopy} from "./dashboardCopy";

const controls={
  en:["Tap to check. Results expire after 30 seconds.","Check balance","Refresh","Valid until {time} local time"],
  "zh-Hans":["点按查询，结果仅保留 30 秒。","查询余额","刷新余额","有效至本地时间 {time}"],
  "zh-Hant":["點選查詢，結果僅保留 30 秒。","查詢餘額","重新整理","有效至本機時間 {time}"],
  ja:["タップして確認。結果は30秒で失効します。","残高を確認","更新","現地時間 {time} まで有効"],
  ko:["눌러서 확인하세요. 결과는 30초 후 만료됩니다.","잔액 확인","새로고침","현지 시간 {time}까지 유효"],
  es:["Toca para consultar. El resultado caduca a los 30 s.","Ver saldo","Actualizar","Válido hasta las {time} (hora local)"],
  fr:["Touchez pour vérifier. Résultat valide 30 secondes.","Voir le solde","Actualiser","Valide jusqu’à {time} (heure locale)"],
  de:["Zum Prüfen tippen. Ergebnis gilt 30 Sekunden.","Guthaben prüfen","Aktualisieren","Gültig bis {time} Ortszeit"],
  pt:["Toque para consultar. O resultado expira em 30 s.","Ver saldo","Atualizar","Válido até às {time} (hora local)"],
  ru:["Нажмите для проверки. Результат виден 30 секунд.","Проверить баланс","Обновить","До {time} по местному времени"],
  ar:["اضغط للتحقق. تنتهي صلاحية النتيجة بعد 30 ثانية.","عرض الرصيد","تحديث","صالح حتى {time} بالتوقيت المحلي"],
  id:["Ketuk untuk memeriksa. Hasil berlaku selama 30 detik.","Cek saldo","Segarkan","Berlaku hingga {time} waktu lokal"],
} as const satisfies Record<WalletLocale,readonly [string,string,string,string]>;

const copy={
  banner:["Local ledger QA · Test accounts only. No signing or payments.","本机观测测试版 · 仅限测试账户，不签名、不付款。","本機觀測測試版 · 僅限測試帳戶，不簽名、不付款。"],
  title:["Isolated YNX · ynx_6423-1","隔离测试链 · ynx_6423-1","隔離測試鏈 · ynx_6423-1"],
  hint:["Read this public address on the local test network. No funds can be spent.","在本机测试链读取此公开地址。观测值不可用于转账。","在本機測試鏈讀取此公開地址。觀測值不可用於轉帳。"],
  direct:["Local gateway · V2 library loaded · Read only","本机网关 · 已加载 V2 库 · 只读","本機閘道 · 已載入 V2 程式庫 · 唯讀"],
  tlsHint:["Read this public address over a pinned HTTPS connection. Test only.","使用已绑定证书的 HTTPS 连接读取此公开地址。仅供测试。","使用已綁定憑證的 HTTPS 連線讀取此公開地址。僅供測試。"],
  tlsVerified:["HTTPS certificate verified · V2 library loaded · Read only","HTTPS 证书已核对 · 已加载 V2 库 · 只读","HTTPS 憑證已核對 · 已載入 V2 程式庫 · 唯讀"],
  tlsRejected:["Could not verify the ledger certificate. No balance available.","无法核对节点证书，余额未知。","無法核對節點憑證，餘額未知。"],
  noEndpoint:["No approved ledger for this device. Balance and nonce are unknown.","此设备暂无已核准的节点，余额和 nonce 未知。","此裝置暫無已核准的節點，餘額和 nonce 未知。"],
  runtime:["V2 test library unavailable. Check the installed build.","V2 测试库不可用，请核对安装版本。","V2 測試程式庫無法使用，請核對安裝版本。"],
  note:["Test observation only · No independent finality","仅供测试观测 · 未独立验证最终性","僅供測試觀測 · 未獨立驗證最終性"],
  height:["Height","高度","高度"],
  absent:["Account not recorded at this height. Balance and nonce unknown.","此高度尚未收录该账户，余额和 nonce 未知。","此高度尚未收錄該帳戶，餘額和 nonce 未知。"],
  disconnected:["Local ledger unavailable. Reconnect and refresh.","本机测试链不可用，请重新连接并刷新。","本機測試鏈不可用，請重新連接並重新整理。"],
  timeout:["Read timed out. Refresh to try again.","读取超时，请刷新重试。","讀取逾時，請重新整理再試。"],
  invalid:["Could not verify this observation. Check the lab network.","无法核对此次观测，请检查测试链配置。","無法核對此次觀測，請檢查測試鏈設定。"],
  refresh:["Read balance and nonce","读取余额和 nonce","讀取餘額和 nonce"],
  expired:["Observation expired. Refresh to check balance and nonce.","观测已过期，请重新查询余额。","觀測已過期，請重新查詢餘額。"],
  draining:["Read expired. Waiting for it to finish before refresh.","本次读取已超时，请等读取结束后再刷新。","本次讀取已逾時，請等待讀取結束後再重新整理。"],
  retry:["Refresh observation","刷新观测","重新整理觀測"],
  loading:["Reading…","读取中…","讀取中…"],
} as const;
export function labCopy(locale:WalletLocale,key:keyof typeof copy|"balance"|"idle"|"check"|"reread"): string {
  if(key==="balance")return walletDashboardCopy(locale,"balance");
  if(key==="idle"||key==="check"||key==="reread")return controls[locale][key==="idle"?0:key==="check"?1:2];
  return copy[key][locale==="zh-Hans"?1:locale==="zh-Hant"?2:0];
}

// The displayed clock is advisory only. LabReadWindow owns the cutoff.
// Keep the local time together in RTL copy and never round into a later second.
export function labFreshness(locale:WalletLocale,expiresAtMs:number):string {
  const localTime=new Intl.DateTimeFormat(locale,{
    hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23",
  }).format(Math.floor(expiresAtMs/1000)*1000);
  return controls[locale][3].replace("{time}",locale==="ar"?"\u2066"+localTime+"\u2069":localTime);
}
