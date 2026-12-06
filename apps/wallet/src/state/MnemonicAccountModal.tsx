import {useEffect,useMemo,useRef,useState} from "react";
import {AppState,Modal,Pressable,ScrollView,StyleSheet,Text,TextInput,View} from "react-native";
import {allowScreenCaptureAsync,preventScreenCaptureAsync} from "expo-screen-capture";
import {setupCopy} from "../i18n/setupCopy";
import type {WalletLocale} from "../i18n/i18n";
import {RECOVERY_DISPLAY_MS} from "../security/operationLifecycle";
import {importMobileMnemonic,type MnemonicAccountMaterial} from "../security/mnemonicAccount";

type Props=Readonly<{
  visible:boolean;mode:"backup"|"import";locale:WalletLocale;accountBinding:string;operationRevision:number;
  assertCurrent:()=>void;backup?:MnemonicAccountMaterial;
  onImport:(material:MnemonicAccountMaterial,check:()=>void)=>Promise<void>;
  onConfirmBackup:(material:MnemonicAccountMaterial,check:()=>void)=>Promise<void>;
  onClose:()=>void;
}>;
let nextCaptureKey=0;

/** Local recovery view. It neither persists nor transmits recovery material;
 * the parent supplies the current account lease and the protected save path. */
export function MnemonicAccountModal({visible,mode,locale,accountBinding,operationRevision,assertCurrent,backup,onImport,onConfirmBackup,onClose}:Props){
  const session=useMemo(()=>({alive:visible,protected:false,busy:false,key:`wallet-mnemonic-${++nextCaptureKey}`}),[visible,mode,accountBinding,operationRevision,backup]);
  const owner=useRef(session);
  if(owner.current!==session){owner.current.alive=false;owner.current=session}
  const [ready,setReady]=useState(false),[input,setInput]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null);
  const [active,setActive]=useState(AppState.currentState==="active");
  const copy=(en:string,hans:string,hant:string)=>locale==="zh-Hant"?hant:locale==="zh-Hans"?hans:en;
  const current=()=>{
    if(owner.current!==session||!session.alive||!session.protected||!visible||AppState.currentState!=="active")throw Error("Recovery view expired");
    assertCurrent();
  };
  const dismiss=()=>{
    if(owner.current!==session||!session.alive)return;
    session.alive=false;session.busy=false;setReady(false);setInput("");setError(null);onClose();
  };
  useEffect(()=>{
    if(!visible)return;
    setReady(false);setInput("");setError(null);setBusy(false);setActive(AppState.currentState==="active");
    const timer=setTimeout(dismiss,RECOVERY_DISPLAY_MS);
    const subscription=AppState.addEventListener("change",state=>{
      if(owner.current!==session||!session.alive)return;
      setActive(state==="active");if(state==="background")dismiss();
    });
    void preventScreenCaptureAsync(session.key).then(()=>{
      if(owner.current===session&&session.alive){session.protected=true;setReady(true)}
      else void allowScreenCaptureAsync(session.key).catch(()=>{});
    }).catch(()=>{if(owner.current===session&&session.alive)setError(copy("Screen protection is unavailable. Close this view and try again.","屏幕保护不可用。请关闭此页面后重试。","螢幕保護無法使用。請關閉此頁面後再試。"))});
    return()=>{session.alive=false;session.protected=false;clearTimeout(timer);subscription.remove();void allowScreenCaptureAsync(session.key).catch(()=>{})};
  },[session,visible]);
  const run=async()=>{
    if(owner.current!==session||!session.alive||session.busy)return;
    session.busy=true;setBusy(true);setError(null);
    try{
      current();
      const material=mode==="backup"?backup:importMobileMnemonic({phrase:input},current);
      if(!material)throw Error("Recovery material is unavailable");
      if(mode==="backup"&&input.normalize("NFKD").trim().split(/\s+/u).join(" ")!==material.phrase)throw Error("Confirmation does not match");
      if(mode==="backup"){
        // The owner closes on a confirmed save. A callback can also return
        // after handling a failure, so its return alone is not proof of saving.
        await onConfirmBackup(material,current);current();setInput("");
        setError(copy("If Wallet did not finish saving, close this view to check its status.","如果 Wallet 尚未完成保存，请关闭此页面查看状态。","如果 Wallet 尚未完成儲存，請關閉此頁面查看狀態。"));
      }else{await onImport(material,current);current();dismiss()}
    }catch{
      if(owner.current===session&&session.alive)setError(copy("The phrase could not be verified or saved. Check it and try again.","无法核对或保存恢复短语。请检查后重试。","無法驗證或儲存復原詞組。請檢查後再試。"));
    }finally{if(owner.current===session&&session.alive){session.busy=false;setBusy(false)}}
  };
  const protectedView=visible&&ready&&active&&session.protected&&session.alive;
  return <Modal visible={visible} transparent animationType="slide" onRequestClose={dismiss}>
    <View style={styles.overlay}><ScrollView contentContainerStyle={styles.sheet} keyboardShouldPersistTaps="handled">
      <Text style={styles.title}>{mode==="backup"?(locale==="zh-Hant"?"儲存前先備份":setupCopy(locale,"backupTitle")):copy("Import recovery phrase","导入恢复短语","匯入復原詞組")}</Text>
      {protectedView?<>
        <Text style={styles.body}>{mode==="backup"?(locale==="zh-Hant"?"請將此復原詞組離線抄寫保存，切勿提供給客服、AI 或網站。已停用剪貼簿匯出，YNX 無法找回詞組。此頁面會在 60 秒後或 Wallet 進入背景時關閉。":setupCopy(locale,"backupBody")):copy("Enter your English recovery phrase. Passphrase-protected phrases are not supported.","请输入英文恢复短语。此版本不支持附加密码的短语。","請輸入英文復原詞組。此版本不支援附加密碼的詞組。")}</Text>
        {mode==="backup"&&backup?<Text selectable={false} style={styles.phrase}>{backup.phrase}</Text>:null}
        <Text style={styles.body}>{mode==="backup"?copy("Re-enter the phrase to confirm your backup.","请重新输入短语以确认备份。","請重新輸入詞組以確認備份。"):copy("Recovery phrase","恢复短语","復原詞組")}</Text>
        <TextInput value={input} onChangeText={value=>{if(owner.current===session&&session.alive&&!session.busy)setInput(value)}}
          accessibilityLabel={copy("Recovery phrase","恢复短语","復原詞組")} editable={!busy} secureTextEntry contextMenuHidden autoCorrect={false} spellCheck={false}
          autoCapitalize="none" autoComplete="off" importantForAutofill="no" style={styles.input}/>
        <Pressable accessibilityRole="button" accessibilityState={{disabled:busy||!input}} disabled={busy||!input} onPress={()=>void run()} style={[styles.button,busy&&styles.disabled]}>
          <Text style={styles.buttonText}>{mode==="backup"?(locale==="zh-Hant"?"確認備份並儲存":setupCopy(locale,"save")):copy("Review account","核对账户","檢查帳戶")}</Text>
        </Pressable>
      </>:null}
      {error?<Text accessibilityRole="alert" style={styles.error}>{error}</Text>:null}
      {!protectedView&&!error?<Text style={styles.body}>{copy("Protecting this recovery view…","正在保护恢复页面…","正在保護復原頁面…")}</Text>:null}
      <Pressable accessibilityRole="button" onPress={dismiss} style={styles.button}><Text style={styles.buttonText}>{copy("Close","关闭","關閉")}</Text></Pressable>
    </ScrollView></View>
  </Modal>;
}
const styles=StyleSheet.create({overlay:{flex:1,justifyContent:"center",backgroundColor:"rgba(0,0,0,.65)",padding:20},sheet:{backgroundColor:"#fff",borderRadius:18,padding:20,gap:14},title:{fontSize:22,fontWeight:"700",color:"#101828"},body:{fontSize:15,lineHeight:22,color:"#344054"},phrase:{fontSize:17,lineHeight:28,color:"#101828"},input:{borderWidth:1,borderColor:"#667085",borderRadius:8,padding:12,color:"#101828"},button:{minHeight:48,justifyContent:"center",alignItems:"center",padding:12,backgroundColor:"#0036a5",borderRadius:8},buttonText:{color:"#fff",fontWeight:"700"},disabled:{opacity:.5},error:{color:"#b42318"}});
