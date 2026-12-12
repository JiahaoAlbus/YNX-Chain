import type {WalletLocale} from "./i18n";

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
  retry:["Refresh observation","刷新观测","重新整理觀測"],
  loading:["Reading…","读取中…","讀取中…"],
} as const;
export const labCopy=(locale:WalletLocale,key:keyof typeof copy)=>copy[key][locale==="zh-Hans"?1:locale==="zh-Hant"?2:0];
