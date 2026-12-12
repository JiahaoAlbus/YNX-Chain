import type {WalletLocale} from './i18n';
const LOCALES=["en", "zh-Hans", "zh-Hant", "ja", "ko", "es", "fr", "de", "pt", "ru", "id", "ar"] as const;
const ROWS={
  accountSaved: ["Account saved. Unlock with system biometrics to continue.", "账户已保存。使用系统生物识别解锁后继续。", "帳戶已儲存。使用系統生物辨識解鎖後繼續。", "アカウントを保存しました。生体認証でロックを解除してください。", "계정이 저장되었습니다. 생체 인증으로 잠금을 해제하세요.", "Cuenta guardada. Desbloquea con biometría para continuar.", "Compte enregistré. Déverrouillez avec la biométrie pour continuer.", "Konto gespeichert. Mit Biometrie entsperren, um fortzufahren.", "Conta salva. Desbloqueie com biometria para continuar.", "Аккаунт сохранён. Для продолжения используйте биометрию.", "Akun disimpan. Buka kunci dengan biometrik untuk melanjutkan.", "تم حفظ الحساب. استخدم المصادقة الحيوية للمتابعة."],
  assets: ["Assets", "资产", "資產", "資産", "자산", "Activos", "Actifs", "Vermögen", "Ativos", "Активы", "Aset", "الأصول"],
  records: ["Records", "记录", "記錄", "履歴", "기록", "Historial", "Historique", "Verlauf", "Histórico", "История", "Riwayat", "السجل"],
  apps: ["Apps", "应用", "應用程式", "アプリ", "앱", "Apps", "Applis", "Apps", "Apps", "Приложения", "Aplikasi", "التطبيقات"],
  localOnly: ["On this device only. No network checks or payments.", "只读本机记录，无法联网核对或付款。", "僅讀取本機記錄，無法連網核對或付款。", "この端末の記録のみ。オンライン照会・支払いはできません。", "기기 내 기록만 표시됩니다. 온라인 조회 및 결제 불가.", "Solo registros locales. Sin consultas de red ni pagos.", "Données locales uniquement. Vérifications en ligne et paiements indisponibles.", "Nur lokale Daten. Keine Online-Prüfung oder Zahlung.", "Apenas registros locais. Sem consultas de rede ou pagamentos.", "Только данные устройства. Проверки в сети и платежи недоступны.", "Hanya catatan lokal. Tidak ada pemeriksaan daring atau pembayaran.", "سجلات الجهاز فقط. لا يمكن التحقق عبر الشبكة أو الدفع."],
  offlineBalance: ["Offline · Balance unavailable", "离线 · 无法查询余额", "離線 · 無法查詢餘額", "オフライン · 残高を確認できません", "오프라인 · 잔액 확인 불가", "Sin conexión · Saldo no disponible", "Hors ligne · Solde indisponible", "Offline · Guthaben nicht verfügbar", "Offline · Saldo indisponível", "Нет сети · Баланс недоступен", "Luring · Saldo tidak tersedia", "غير متصل · الرصيد غير متاح"],
  offlineWarning: ["Offline QA · Test accounts only. Never import a real key or send funds.", "离线测试版 · 仅用测试账户，切勿导入真实密钥或转入资金。", "離線測試版 · 僅限測試帳戶，切勿匯入真實金鑰或轉入資金。", "オフラインテスト用。実際の鍵の入力や送金は禁止です。", "오프라인 테스트 전용. 실제 키를 가져오거나 자금을 보내지 마세요.", "Prueba sin conexión. No importes claves reales ni envíes fondos.", "Test hors ligne. N’importez aucune clé réelle et n’envoyez pas de fonds.", "Offline-Test. Keine echten Schlüssel importieren oder Geld senden.", "Teste offline. Não importe chaves reais nem envie fundos.", "Автономный тест. Не вводите настоящие ключи и не отправляйте средства.", "Uji luring. Jangan impor kunci asli atau kirim dana.", "اختبار دون اتصال فقط. لا تستورد مفاتيح حقيقية ولا ترسل أموالاً."],
  unknown: ["Status unknown. Keep the original. Do not send again.", "状态未知。请保留原记录，切勿重发。", "狀態未知。請保留原記錄，切勿重送。", "状態不明。元の記録を保管し、再送しないでください。", "상태 불명. 원본 기록을 유지하고 다시 보내지 마세요.", "Estado desconocido. Conserva el original. No lo reenvíes.", "État inconnu. Gardez l’original. Ne renvoyez rien.", "Status unbekannt. Original behalten. Nicht erneut senden.", "Estado desconhecido. Guarde o original. Não reenvie.", "Статус неизвестен. Сохраните оригинал. Не отправляйте повторно.", "Status tidak diketahui. Simpan yang asli. Jangan kirim ulang.", "الحالة غير معروفة. احتفظ بالأصل ولا ترسله ثانية."],
  localHistory: ["Local checkpoints only. This is not complete chain history or finality.", "仅显示本机检查点记录，不代表完整链上历史或交易最终确认。", "僅顯示本機檢查點記錄，不代表完整鏈上歷史或交易最終確認。", "端末のチェックポイントのみ。全履歴や最終確定を示すものではありません。", "로컬 체크포인트만 표시합니다. 전체 내역이나 최종 확정이 아닙니다.", "Solo puntos de control locales. No indican historial completo ni firmeza.", "Points de contrôle locaux uniquement. Ni historique complet ni finalité.", "Nur lokale Prüfpunkte. Kein vollständiger Verlauf oder endgültiger Nachweis.", "Apenas registros locais. Não garantem histórico completo nem finalidade.", "Только локальные контрольные точки. Не подтверждают полноту истории или финальность.", "Hanya titik pemeriksaan lokal. Tidak menunjukkan riwayat lengkap atau finalitas.", "نقاط تحقق محلية فقط ولا تضمن السجل الكامل أو التأكيد النهائي."],
  "clipboardUnavailable": [
    "Clipboard unavailable. Open Receive and copy the address manually.",
    "暂时无法复制。请打开收款页面并手动复制地址。",
    "暫時無法複製。請開啟收款頁面並手動複製地址。",
    "コピーできません。受取画面を開き、アドレスを手動でコピーしてください。",
    "복사할 수 없습니다. 받기 화면을 열어 주소를 직접 복사하세요.",
    "No se puede copiar. Abre Recibir y copia la dirección manualmente.",
    "Copie indisponible. Ouvrez Recevoir et copiez l’adresse manuellement.",
    "Kopieren nicht verfügbar. Öffne Empfangen und kopiere die Adresse manuell.",
    "Não é possível copiar. Abra Receber e copie o endereço manualmente.",
    "Копирование недоступно. Откройте получение и скопируйте адрес вручную.",
    "Tidak dapat menyalin. Buka Terima dan salin alamat secara manual.",
    "النسخ غير متاح. افتح الاستلام وانسخ العنوان يدويًا."
  ],
  "scan": [
    "Scan QR code",
    "扫一扫",
    "掃描 QR 碼",
    "QRコードを読み取る",
    "QR 코드 스캔",
    "Escanear QR",
    "Scanner un QR code",
    "QR-Code scannen",
    "Ler código QR",
    "Сканировать QR-код",
    "Pindai kode QR",
    "مسح رمز QR"
  ],
  "contracts": [
    "Read native contracts",
    "查询原生合约",
    "查詢原生合約",
    "ネイティブコントラクトを照会",
    "네이티브 계약 조회",
    "Consultar contratos nativos",
    "Consulter les contrats natifs",
    "Native Verträge abfragen",
    "Consultar contratos nativos",
    "Просмотреть нативные контракты",
    "Baca kontrak native",
    "عرض العقود الأصلية"
  ],
  "confirmedHistory": [
    "Confirmed transfer history",
    "已确认转账记录",
    "已確認轉帳紀錄",
    "確認済み送金履歴",
    "확정된 전송 내역",
    "Transferencias confirmadas",
    "Transferts confirmés",
    "Bestätigte Überweisungen",
    "Transferências confirmadas",
    "Подтверждённые переводы",
    "Riwayat transfer terkonfirmasi",
    "سجل التحويلات المؤكدة"
  ],
  "payReceipts": [
    "Pay payment receipts",
    "Pay 付款收据",
    "Pay 付款收據",
    "Payの支払い明細",
    "Pay 결제 영수증",
    "Recibos de pago Pay",
    "Reçus de paiement Pay",
    "Pay-Zahlungsbelege",
    "Recibos de pagamento Pay",
    "Квитанции Pay",
    "Tanda terima pembayaran Pay",
    "إيصالات الدفع Pay"
  ]
} as const;
export type WalletDashboardMessage=keyof typeof ROWS;
for(const row of Object.values(ROWS))Object.freeze(row);Object.freeze(ROWS);
export function walletDashboardCopy(locale:WalletLocale,message:WalletDashboardMessage):string{
 const index=(LOCALES as readonly string[]).indexOf(locale);
 if(index<0||!Object.prototype.hasOwnProperty.call(ROWS,message))throw Error('Unsupported Wallet dashboard copy');
 return ROWS[message][index]!;
}
