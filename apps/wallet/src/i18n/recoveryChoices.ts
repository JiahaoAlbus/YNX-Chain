import type {WalletLocale} from "./i18n";
import {recoveryScope} from "./recoveryScope";

// Only the controls are translated. The recovery phrase always uses the
// English word list and the selected word count is passed through unchanged.
type Choices=Readonly<{
  title:string; explain:string; twelve:string; twentyFour:string;
  scope:string; mnemonic:string; legacy:string; reviewed:string; change:string;
}>;
function choices(title:string,explain:string,twelve:string,twentyFour:string,scope:string,
  mnemonic:string,legacy:string,reviewed:string,change:string):Choices{
  return Object.freeze({title,explain,twelve,twentyFour,scope,mnemonic,legacy,reviewed,change});
}

const labels:Record<WalletLocale,Choices>={
  en:choices("Recovery phrase length","Choose how many English words to generate. Write them down and keep them offline.",
    "12 words","24 words","Only the YNX account is restored. App sessions, device approvals and audit history are excluded.",
    "Recovery phrase (12 or 24 words)","Legacy private recovery key","Account to verify","Choose another recovery method"),
  "zh-Hans":choices("选择恢复短语长度","请选择要生成的英文单词数量。生成后请按顺序抄写并离线保存。",
    "12 个单词","24 个单词","仅恢复 YNX 账户。应用会话、设备批准和审计记录不会恢复。",
    "恢复短语（12 或 24 个单词）","旧版恢复私钥","待核对的账户","换一种恢复方式"),
  "zh-Hant":choices("選擇復原短語長度","請選擇要產生的英文單字數量。產生後請依序抄寫並離線保存。",
    "12 個單字","24 個單字","僅復原 YNX 帳戶。應用程式工作階段、裝置核准和稽核記錄不會復原。",
    "復原短語（12 或 24 個單字）","舊版復原私鑰","待核對的帳戶","選擇其他復原方式"),
  ja:choices("復元フレーズの長さ","生成する英単語の数を選んでください。順番に書き留め、オフラインで保管してください。",
    "12 単語","24 単語","復元されるのは YNX アカウントのみです。アプリのセッション、端末の承認、監査履歴は復元されません。",
    "復元フレーズ（12 または 24 単語）","旧形式の復元用秘密鍵","確認するアカウント","別の復元方法を選択"),
  ko:choices("복구 문구 길이","생성할 영어 단어 수를 선택하세요. 단어를 순서대로 적어 오프라인으로 보관하세요.",
    "단어 12개","단어 24개","YNX 계정만 복구됩니다. 앱 세션, 기기 승인 및 감사 기록은 복구되지 않습니다.",
    "복구 문구(단어 12개 또는 24개)","이전 버전 복구 개인 키","확인할 계정","다른 복구 방법 선택"),
  es:choices("Longitud de la frase de recuperación","Elige cuántas palabras en inglés se generarán. Anótalas en orden y guárdalas sin conexión.",
    "12 palabras","24 palabras","Solo se recupera la cuenta YNX. Se excluyen las sesiones de aplicaciones, las aprobaciones de dispositivos y el historial de auditoría.",
    "Frase de recuperación (12 o 24 palabras)","Clave privada de recuperación anterior","Cuenta que debes verificar","Elegir otro método de recuperación"),
  fr:choices("Longueur de la phrase de récupération","Choisissez le nombre de mots anglais à générer. Notez-les dans l’ordre et conservez-les hors ligne.",
    "12 mots","24 mots","Seul le compte YNX est restauré. Les sessions des applications, les approbations des appareils et le journal d’audit sont exclus.",
    "Phrase de récupération (12 ou 24 mots)","Ancienne clé privée de récupération","Compte à vérifier","Choisir une autre méthode"),
  de:choices("Länge der Wiederherstellungsphrase","Wähle die Anzahl der englischen Wörter. Schreibe sie in der richtigen Reihenfolge auf und bewahre sie offline auf.",
    "12 Wörter","24 Wörter","Nur das YNX-Konto wird wiederhergestellt. App-Sitzungen, Gerätefreigaben und Prüfprotokolle bleiben ausgeschlossen.",
    "Wiederherstellungsphrase (12 oder 24 Wörter)","Alter privater Wiederherstellungsschlüssel","Zu prüfendes Konto","Andere Wiederherstellungsmethode wählen"),
  pt:choices("Tamanho da frase de recuperação","Escolha quantas palavras em inglês serão geradas. Anote-as na ordem correta e guarde-as offline.",
    "12 palavras","24 palavras","Somente a conta YNX será restaurada. Sessões de aplicativos, aprovações de dispositivos e histórico de auditoria ficam de fora.",
    "Frase de recuperação (12 ou 24 palavras)","Chave privada de recuperação antiga","Conta a verificar","Escolher outro método de recuperação"),
  ru:choices("Длина фразы восстановления","Выберите количество английских слов. Запишите их по порядку и храните без доступа к сети.",
    "12 слов","24 слова","Восстанавливается только аккаунт YNX. Сеансы приложений, подтверждения устройств и история аудита не восстанавливаются.",
    "Фраза восстановления (12 или 24 слова)","Старый закрытый ключ восстановления","Аккаунт для проверки","Другой способ восстановления"),
  ar:choices("طول عبارة الاسترداد","اختر عدد الكلمات الإنجليزية المراد إنشاؤها. دوّنها بالترتيب واحتفظ بها دون اتصال بالإنترنت.",
    "12 كلمة","24 كلمة","يُسترد حساب YNX فقط. لا تُسترد جلسات التطبيقات أو موافقات الأجهزة أو سجل التدقيق.",
    "عبارة الاسترداد (12 أو 24 كلمة)","مفتاح الاسترداد الخاص القديم","الحساب المراد التحقق منه","اختيار طريقة استرداد أخرى"),
  id:choices("Panjang frasa pemulihan","Pilih jumlah kata bahasa Inggris yang akan dibuat. Catat sesuai urutan dan simpan secara luring.",
    "12 kata","24 kata","Hanya akun YNX yang dipulihkan. Sesi aplikasi, persetujuan perangkat, dan riwayat audit tidak dipulihkan.",
    "Frasa pemulihan (12 atau 24 kata)","Kunci privat pemulihan lama","Akun yang perlu diperiksa","Pilih cara pemulihan lain"),
};
export function recoveryChoices(locale:WalletLocale):Choices{
  const copy=labels[locale],limit=recoveryScope(locale).limit;
  return {...copy,explain:copy.explain+" "+limit,scope:copy.scope+" "+limit};
}
