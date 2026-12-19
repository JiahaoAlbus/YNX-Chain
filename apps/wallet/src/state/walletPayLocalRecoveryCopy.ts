import type {WalletLocale} from "../i18n/i18n";

const unavailable={
  en:"Payment records could not all be checked. Any records shown were checked separately and are read-only. Keep the original payment; do not pay again.",
  "zh-Hans":"尚有付款记录无法核对。下方如有记录，已单独核对，仅供查看。请保留原付款，勿再次支付。",
  "zh-Hant":"尚有付款記錄無法核對。下方如有記錄，已單獨核對，僅供查看。請保留原付款，勿再次支付。",
  ja:"すべての支払い記録を確認できませんでした。表示された記録は個別に確認済みで、閲覧専用です。元の支払いを保持し、再度支払わないでください。",
  ko:"모든 결제 기록을 확인하지 못했습니다. 표시된 기록은 개별 확인되었으며 읽기 전용입니다. 원래 결제를 보존하고 다시 결제하지 마세요.",
  es:"No se pudieron comprobar todos los registros de pago. Los registros mostrados se comprobaron por separado y son de solo lectura. Conserve el pago original; no vuelva a pagar.",
  fr:"Tous les enregistrements de paiement n’ont pas pu être vérifiés. Les enregistrements affichés ont été vérifiés séparément et sont en lecture seule. Conservez le paiement initial ; ne payez pas à nouveau.",
  de:"Nicht alle Zahlungsaufzeichnungen konnten geprüft werden. Angezeigte Einträge wurden separat geprüft und sind schreibgeschützt. Bewahren Sie die ursprüngliche Zahlung auf; zahlen Sie nicht erneut.",
  pt:"Não foi possível verificar todos os registos de pagamento. Os registos apresentados foram verificados separadamente e são apenas de leitura. Preserve o pagamento original; não pague novamente.",
  ru:"Не все записи платежей удалось проверить. Показанные записи проверены отдельно и доступны только для чтения. Сохраните исходный платёж; не платите повторно.",
  ar:"تعذر التحقق من جميع سجلات الدفع. تم التحقق من السجلات المعروضة بشكل منفصل وهي للقراءة فقط. احتفظ بالدفع الأصلي ولا تدفع مرة أخرى.",
  id:"Tidak semua catatan pembayaran dapat diperiksa. Catatan yang ditampilkan telah diperiksa terpisah dan hanya dapat dibaca. Simpan pembayaran asli; jangan membayar lagi.",
} as const satisfies Record<WalletLocale,string>;

export function walletPayLocalRecoveryCopy(locale:WalletLocale):string{
  const text=unavailable[locale];
  if(typeof text!=="string")throw Error("PAY_RECOVERY_COPY_UNAVAILABLE");
  return text;
}
