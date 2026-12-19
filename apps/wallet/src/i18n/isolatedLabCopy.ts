import type {WalletLocale} from "./i18n";

const copy = {
  "en":["Check transfer","Check the balance and estimated fee when you choose. No signing or sending."],
  "zh-Hans":["核对转账","可核对余额和预估手续费，不会签名或发送。"],
  "zh-Hant":["核對轉帳","可核對餘額和預估手續費，不會簽署或傳送。"],
  ja:["送金内容を確認","残高と概算手数料を確認できます。署名も送金もしません。"],
  ko:["송금 검토","잔액과 예상 수수료를 확인할 수 있습니다. 서명하거나 송금하지 않습니다."],
  es:["Revisar envío","Consulta el saldo y la comisión estimada. Sin firma ni envío."],
  fr:["Vérifier le virement","Consultez le solde et les frais estimés. Aucune signature ni envoi."],
  de:["Überweisung prüfen","Guthaben und geschätzte Gebühr prüfen. Keine Signatur oder Überweisung."],
  pt:["Rever envio","Consulte o saldo e a taxa prevista. Sem assinatura nem envio."],
  ru:["Проверить перевод","Проверьте баланс и расчёт комиссии. Подписи и отправки нет."],
  ar:["مراجعة التحويل","تحقّق من الرصيد والرسوم المقدّرة دون توقيع أو إرسال."],
  id:["Periksa transfer","Periksa saldo dan estimasi biaya. Tanpa tanda tangan atau pengiriman."],
} as const satisfies Record<WalletLocale, readonly [string,string]>;

export function isolatedLabCopy(locale:string,key:"review"|"help"):string{
  const pair=locale==="zh"?copy["zh-Hans"]:Object.hasOwn(copy,locale)?copy[locale as WalletLocale]:copy.en;
  return pair[key==="review"?0:1];
}
