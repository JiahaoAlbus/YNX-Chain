import type {WalletLocale} from "./i18n";

const copy={
  banner:["Local ledger QA · Test accounts only. No signing or payments.","本机观测测试版 · 仅限测试账户，不签名、不付款。","本機觀測測試版 · 僅限測試帳戶，不簽名、不付款。"],
  title:["Isolated YNX · ynx_6423-1","隔离测试链 · ynx_6423-1","隔離測試鏈 · ynx_6423-1"],
  hint:["Read this public address via the local testing bridge. No funds can be spent.","仅经本机测试桥读取此公开地址。观测值不可用于转账。","僅經本機測試橋讀取此公開地址。觀測值不可用於轉帳。"],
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
