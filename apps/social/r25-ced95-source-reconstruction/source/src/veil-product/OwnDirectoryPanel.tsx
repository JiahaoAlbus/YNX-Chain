import React,{useEffect,useMemo,useSyncExternalStore} from 'react';
import {AppState,Pressable,Text,View} from 'react-native';
import {ownDirectoryGate} from './ownDirectory';
import {ownerLifecycleGate} from './ownerLifecycle';
import {useProductTheme} from './useProductTheme';
import type {VeilLocale} from './copy';
// UI instance ownership only; never an authority or a Native operation token.
let selectedPanel: object | null = null;
export function OwnDirectoryPanel({account,scope,locale,isCurrent}:{account:string|null;scope:string|null;locale:VeilLocale;isCurrent?:()=>boolean}){
 const {styles}=useProductTheme();
 const panel=useMemo(()=>({}),[scope,account]);
 const mayObserve=()=>{const owner=ownerLifecycleGate.getSnapshot();return selectedPanel===panel&&!!scope&&!!account&&AppState.currentState==='active'&&!owner.selected&&(!owner.result||owner.result.closeStatus==='NOT_SELECTED')&&ownDirectoryGate.getSnapshot().scope===scope&&(!isCurrent||isCurrent());};
 const snapshot=useSyncExternalStore(ownDirectoryGate.subscribe,ownDirectoryGate.getSnapshot,ownDirectoryGate.getSnapshot);
 const ownerSnapshot=useSyncExternalStore(ownerLifecycleGate.subscribe,ownerLifecycleGate.getSnapshot,ownerLifecycleGate.getSnapshot);
 const ownerBlocked=ownerSnapshot.selected || (!!ownerSnapshot.result && ownerSnapshot.result.closeStatus!=='NOT_SELECTED');
 useEffect(()=>{
  selectedPanel=panel;
  ownDirectoryGate.select(scope,account);
  let wasActive=AppState.currentState==='active';
  if(wasActive&&mayObserve())ownDirectoryGate.observeCurrent(mayObserve);
  const appState=AppState.addEventListener('change',state=>{
   const returned=state==='active'&&!wasActive;wasActive=state==='active';
   if(!wasActive && selectedPanel===panel && ownDirectoryGate.getSnapshot().scope===scope)ownDirectoryGate.hide();
   if(returned&&mayObserve())ownDirectoryGate.observeCurrent(mayObserve);
  });
  return()=>{appState.remove();if(selectedPanel!==panel)return;selectedPanel=null;if(ownDirectoryGate.getSnapshot().scope===scope)ownDirectoryGate.select(null,null);};
 },[scope,account,panel]);
 const active=!!scope&&!!account&&snapshot.scope===scope&&snapshot.account===account;
 const result=active?snapshot.result:null;
 const en=locale==='en',traditional=locale==='zh-Hant';
 const t=(english:string,chinese:string,other=chinese)=>en?english:traditional?other:chinese;
 const state=result?.state??'NOT_REQUESTED';
 const detail={
  NOT_REQUESTED:t('The device directory has not been read.','尚未读取设备目录。','尚未讀取裝置目錄。'),
  OBSERVED:t('Directory data was read for this account.','已读取此账户的目录数据。','已讀取此帳戶的目錄資料。'),
  RETAINED:t('The original read could not be confirmed. Check its state or close it; it has not been restarted.','原读取暂时无法确认。可查看原状态或关闭；不会重新发起。','原讀取暫時無法確認。可查看原狀態或關閉；不會重新發起。'),
  CLOSING:t('The original read is still being closed. Its references are retained.','原读取仍在关闭中，引用保持保留。','原讀取仍在關閉中，引用保持保留。'),
  CLOSED:t('The local read was closed.','本地读取已关闭。','本地讀取已關閉。'),
  CLOSED_ERROR:t('The local read was released with its original failure retained.','本地读取引用已释放，原失败记录仍保留。','本地讀取引用已釋放，原失敗記錄仍保留。'),
  UNAVAILABLE:t('The account’s device directory is currently unavailable.','当前无法读取此账户的设备目录。','目前無法讀取此帳戶的裝置目錄。'),
 }[state];
 const current=()=>active&&!snapshot.pending&&ownDirectoryGate.getSnapshot()===snapshot&&mayObserve();
 const run=(action:'read'|'observe'|'close'|'current')=>{
  if(!current()||(action==='read'&&state!=='NOT_REQUESTED'&&state!=='UNAVAILABLE')||
     (action==='close'&&(state==='NOT_REQUESTED'||state==='CLOSED'||state==='CLOSED_ERROR')))return;
  void ownDirectoryGate.run(action,mayObserve);
 };
 const visible=active&&!ownerBlocked&&!snapshot.pending&&AppState.currentState==='active'&&(!isCurrent||isCurrent());
 const data=visible&&result?.accountViewRef===account ? result.data : null;
 const removed=data?.devices.filter(row=>row.state==='revoked').length??0;
 const localLabel=t('Check this device','检查本机状态','檢查本機狀態');
 return <View style={{gap:10}}>
  {active&&<View style={{gap:6}}>
   <Text style={styles.strong}>{t('This device','本机','本機')}</Text>
   <Pressable accessibilityRole="button" accessibilityLabel={localLabel}
     disabled={ownerBlocked||snapshot.pending} onPress={()=>run('current')}>
    <Text style={styles.strong}>{localLabel}</Text>
   </Pressable>
   <Text accessibilityLiveRegion="polite" style={styles.caption}>{snapshot.checkingLocal
    ?t('Checking this device…','正在检查本机…','正在檢查本機…')
    :visible&&snapshot.localCheck==='CURRENT_AT_CHECK'
    ?t('This device passed the last check for this account. Management access is checked separately.',
       '本机已通过此账号的上次核验。管理权限需单独核实。','本機已通過此帳戶的上次核驗。管理權限需單獨核實。')
    :visible&&snapshot.localCheck==='UNCONFIRMED'
    ?t('Could not verify this device. Its access may have changed.',
       '未能核实本机状态，访问权限可能已变化。','未能核實本機狀態，存取權限可能已變更。')
    :t('Check this device without starting a new directory read.',
       '检查本机不会发起新的目录读取。','檢查本機不會發起新的目錄讀取。')}</Text>
  </View>}
  <Text style={styles.strong}>{t('Device directory','设备目录','裝置目錄')}</Text>
  <Text accessibilityLiveRegion="polite" style={styles.caption}>{snapshot.pending&&!snapshot.checkingLocal?t('Waiting for the same original read…','正在等待同一原读取…','正在等待同一原讀取…'):detail}</Text>
  {!active&&<Text style={styles.caption}>{t('Sign in and authorize this device to read the account’s directory.','登录并完成此设备授权后，可读取账户目录。','登入並完成此裝置授權後，可讀取帳戶目錄。')}</Text>}
  {active&&ownerBlocked&&<Text accessibilityLiveRegion="polite" style={styles.caption}>{t('Directory actions are unavailable while the local owner is not open.','本机 owner 不处于开放状态，目录操作不可用。','本機 owner 未處於開放狀態，目錄操作不可用。')}</Text>}
  <View style={styles.wrapRow}>
   <Pressable accessibilityRole="button" accessibilityLabel={t('Read device directory','读取设备目录','讀取裝置目錄')} disabled={!active||ownerBlocked||snapshot.pending||(state!=='NOT_REQUESTED'&&state!=='UNAVAILABLE')} onPress={()=>run('read')}><Text style={styles.strong}>{t('Read device directory','读取设备目录','讀取裝置目錄')}</Text></Pressable>
   <Pressable accessibilityRole="button" accessibilityLabel={t('Check original directory read','查看原目录读取','查看原目錄讀取')} disabled={!active||ownerBlocked||snapshot.pending} onPress={()=>run('observe')}><Text style={styles.strong}>{t('Check state','查看状态','查看狀態')}</Text></Pressable>
   <Pressable accessibilityRole="button" accessibilityLabel={t('Close directory read','关闭目录读取','關閉目錄讀取')} disabled={!active||ownerBlocked||snapshot.pending||state==='NOT_REQUESTED'||state==='CLOSED'||state==='CLOSED_ERROR'} onPress={()=>run('close')}><Text style={styles.strong}>{t(state==='CLOSING'?'Continue closing':'Close read',state==='CLOSING'?'继续关闭':'关闭读取',state==='CLOSING'?'繼續關閉':'關閉讀取')}</Text></Pressable>
  </View>
  {data&&<Text accessibilityLiveRegion="polite" style={styles.caption}>
   {t(`${data.devices.length-removed} registered · ${removed} removed · counted by generation`,
      `按登记代次统计，已登记 ${data.devices.length-removed} 条，已移除 ${removed} 条`,
      `按登記代次統計，已登記 ${data.devices.length-removed} 筆，已移除 ${removed} 筆`)}
  </Text>}
  {data&&snapshot.detail==='changed'&&<Text accessibilityLiveRegion="polite" style={styles.caption}>
   {t('The directory record changed. Select a record again to see its details.','目录记录已变化，请重新选择要查看的记录。','目錄記錄已變更，請重新選擇要查看的記錄。')}
  </Text>}
  {data?.devices.map(row=>{
   const expanded=snapshot.detail===row;
   const status=row.state==='committed'?t('Registered','已登记','已登記'):t('Removed','已移除','已移除');
   return <View key={row.device+':'+row.generation} style={{gap:6}}>
    <Pressable accessibilityRole="button" accessibilityState={{expanded}}
      accessibilityLabel={t('View directory record: ','查看目录记录：','查看目錄記錄：')+row.device+' #'+row.generation}
      accessibilityValue={{text:status}} style={styles.wrapRow}
      onPress={()=>{if(current())ownDirectoryGate.toggleDetail(snapshot,row);}}>
     <Text style={[styles.text,styles.grow]}>{row.device} #{row.generation}</Text>
     <Text style={styles.caption}>{status}</Text>
     <Text style={styles.strong}>{expanded?t('Hide details','收起','收起'):t('Details','详情','詳情')}</Text>
    </Pressable>
    {expanded&&<View style={{gap:4}}>
     <Text selectable style={styles.text}>{row.device}</Text>
     <Text style={styles.caption}>{t('Generation ','登记代次 ','登記代次 ')+row.generation}</Text>
     <Text style={styles.caption}>{row.state==='revoked'
      ?t('The directory records this registration as revoked.','此代登记在目录中已撤销。','此代登記在目錄中已撤銷。')
      :t('This registration appears in the directory. Online status is unknown.','目录已记录此代登记，无法据此判断是否在线。','目錄已記錄此代登記，無法據此判斷是否在線。')}</Text>
     <Text style={styles.caption}>{t('Directory epoch ','目录周期 ','目錄週期 ')+data.epoch}</Text>
     <Text style={styles.caption}>{t('Sequence ','序号 ','序號 ')+data.sequence}</Text>
     <Text style={styles.caption}>{t('Check state verifies the original read. It does not fetch a new directory.','查看状态只复核原读取结果，不重新获取目录。','查看狀態只複核原讀取結果，不重新取得目錄。')}</Text>
    </View>}
   </View>;
  })}
  <Text style={styles.caption}>{t('Directory registration is separate from device approval and secure chat. Removal here does not confirm that every message session has been revoked.','目录登记与设备授权、安全聊天分别确认。此处移除记录不代表所有消息会话均已撤销。','目錄登記與裝置授權、安全聊天分別確認。此處移除紀錄不代表所有訊息會話均已撤銷。')}</Text>
 </View>;
}
