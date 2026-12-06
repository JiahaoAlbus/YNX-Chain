import {useEffect,useMemo,useRef,useState} from "react";
import {AppState,Modal,Pressable,ScrollView,StyleSheet,Text,TextInput,View} from "react-native";
import {allowScreenCaptureAsync,preventScreenCaptureAsync} from "expo-screen-capture";
import {mnemonicCopy} from "../i18n/mnemonicCopy";
import {isRTL,type WalletLocale} from "../i18n/i18n";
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
  const copy=mnemonicCopy(locale);
  const rtl=isRTL(locale),textDirection=rtl?styles.rtlText:undefined;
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
    }).catch(()=>{if(owner.current===session&&session.alive)setError(copy.protectionError)});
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
        setError(copy.unresolved);
      }else{await onImport(material,current);current();dismiss()}
    }catch{
      if(owner.current===session&&session.alive)setError(copy.invalid);
    }finally{if(owner.current===session&&session.alive){session.busy=false;setBusy(false)}}
  };
  const protectedView=visible&&ready&&active&&session.protected&&session.alive;
  return <Modal visible={visible} transparent animationType="slide" onRequestClose={dismiss}>
    <View style={styles.overlay}><ScrollView contentContainerStyle={[styles.sheet,rtl&&styles.rtl]} keyboardShouldPersistTaps="handled">
      <Text style={[styles.title,textDirection]}>{mode==="backup"?copy.backupTitle:copy.importTitle}</Text>
      {protectedView?<>
        <Text style={[styles.body,textDirection]}>{mode==="backup"?copy.backupBody:copy.importBody}</Text>
        {mode==="backup"&&backup?<Text selectable={false} style={styles.phrase}>{backup.phrase}</Text>:null}
        <Text style={[styles.body,textDirection]}>{mode==="backup"?copy.confirm:copy.phrase}</Text>
        <TextInput value={input} onChangeText={value=>{if(owner.current===session&&session.alive&&!session.busy)setInput(value)}}
          accessibilityLabel={copy.phrase} editable={!busy} secureTextEntry contextMenuHidden autoCorrect={false} spellCheck={false}
          autoCapitalize="none" autoComplete="off" importantForAutofill="no" style={styles.input}/>
        <Pressable accessibilityRole="button" accessibilityState={{disabled:busy||!input}} disabled={busy||!input} onPress={()=>void run()} style={[styles.button,busy&&styles.disabled]}>
          <Text style={styles.buttonText}>{mode==="backup"?copy.save:copy.review}</Text>
        </Pressable>
      </>:null}
      {error?<Text accessibilityRole="alert" style={[styles.error,textDirection]}>{error}</Text>:null}
      {!protectedView&&!error?<Text style={[styles.body,textDirection]}>{copy.protecting}</Text>:null}
      <Pressable accessibilityRole="button" onPress={dismiss} style={styles.button}><Text style={styles.buttonText}>{copy.close}</Text></Pressable>
    </ScrollView></View>
  </Modal>;
}
const styles=StyleSheet.create({overlay:{flex:1,justifyContent:"center",backgroundColor:"rgba(0,0,0,.65)",padding:20},sheet:{backgroundColor:"#fff",borderRadius:18,padding:20,gap:14},rtl:{direction:"rtl"},rtlText:{writingDirection:"rtl",textAlign:"right"},title:{fontSize:22,fontWeight:"700",color:"#101828"},body:{fontSize:15,lineHeight:22,color:"#344054"},phrase:{fontSize:17,lineHeight:28,color:"#101828",writingDirection:"ltr",textAlign:"left"},input:{borderWidth:1,borderColor:"#667085",borderRadius:8,padding:12,color:"#101828",writingDirection:"ltr",textAlign:"left"},button:{minHeight:48,justifyContent:"center",alignItems:"center",padding:12,backgroundColor:"#0036a5",borderRadius:8},buttonText:{color:"#fff",fontWeight:"700"},disabled:{opacity:.5},error:{color:"#b42318"}});
