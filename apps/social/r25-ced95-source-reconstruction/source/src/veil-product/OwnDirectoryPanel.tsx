import React,{useEffect,useMemo,useSyncExternalStore} from 'react';
import {AppState,Pressable,Text,View} from 'react-native';
import {ownDirectoryGate} from './ownDirectory';
import {ownerLifecycleGate} from './ownerLifecycle';
import {useProductTheme} from './useProductTheme';
import type {VeilLocale} from './copy';
// UI instance ownership only; never an authority or a Native operation token.
let selectedPanel: object | null = null;
export function OwnDirectoryPanel({account,scope,locale,viewRevision,windowKey,isCurrent}:{
 account:string|null;scope:string|null;locale:VeilLocale;
 viewRevision?:string;windowKey?:symbol;isCurrent?:()=>boolean;
}){
 const {styles}=useProductTheme();
 const panel=useMemo(()=>({}),[scope,account,viewRevision,windowKey]);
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
  OBSERVED:t('Showing the last check for this account.','以下是此账号上次核对的结果。','以下是此帳戶上次核對的結果。'),
  RETAINED:t('The original read could not be confirmed. Check its state or close it; it has not been restarted.','原读取暂时无法确认。可查看原状态或关闭；不会重新发起。','原讀取暫時無法確認。可查看原狀態或關閉；不會重新發起。'),
  CLOSING:t('The previous check is still closing.','上次检查仍在关闭中。','上次檢查仍在關閉中。'),
  CLOSED:t('The local read was closed.','本地读取已关闭。','本地讀取已關閉。'),
  CLOSED_ERROR:t('The check ended with an error. Its result is still unknown.','检查出错，结果仍未确认。','檢查出錯，結果仍未確認。'),
  UNAVAILABLE:t('The account’s device directory is currently unavailable.','当前无法读取此账户的设备目录。','目前無法讀取此帳戶的裝置目錄。'),
 }[state];
 const current=()=>active&&!snapshot.pending&&ownDirectoryGate.getSnapshot()===snapshot&&mayObserve();
 const run=(action:'read'|'observe'|'close'|'current')=>{
  if(!current()||(action==='read'&&state!=='NOT_REQUESTED'&&state!=='UNAVAILABLE')||
     (action==='close'&&(state==='NOT_REQUESTED'||state==='CLOSED'||state==='CLOSED_ERROR')))return;
  void ownDirectoryGate.run(action,mayObserve);
 };
 const visible=active&&selectedPanel===panel&&!ownerBlocked&&!snapshot.pending&&AppState.currentState==='active'&&(!isCurrent||isCurrent());
 // The registration list is scoped to a checked Android account view.
 // A legacy history response cannot become a current device list.
 const checked=visible&&result?.accountViewRef===account ? result : null;
 const data=viewRevision===undefined && checked?.version===1 ? checked.data : null;
 const registrations=viewRevision!==undefined && checked?.checkedViewRevision===viewRevision
   ? checked.registrations : undefined;
 const mismatch=viewRevision!==undefined && checked?.state==='OBSERVED' && !registrations;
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
  <Text accessibilityLiveRegion="polite" style={styles.caption}>{snapshot.pending&&!snapshot.checkingLocal
    ?t('Checking the device list…','正在检查设备列表…','正在檢查裝置清單…')
    :mismatch?t('The list could not be verified for this account. Check its status again.',
       '暂时无法核对此账号的设备列表，请再次查看状态。','暫時無法核對此帳戶的裝置清單，請再次查看狀態。'):detail}</Text>
  {!active&&<Text style={styles.caption}>{t('Sign in and authorize this device to read the account’s directory.','登录并完成此设备授权后，可读取账户目录。','登入並完成此裝置授權後，可讀取帳戶目錄。')}</Text>}
  {active&&ownerBlocked&&<Text accessibilityLiveRegion="polite" style={styles.caption}>{t('The device list is unavailable while access on this device is closing.','本机访问正在关闭，暂时无法查看设备。','本機存取正在關閉，暫時無法查看裝置。')}</Text>}
  <View style={styles.wrapRow}>
   <Pressable accessibilityRole="button" accessibilityLabel={t('Read device directory','读取设备目录','讀取裝置目錄')} disabled={!active||ownerBlocked||snapshot.pending||(state!=='NOT_REQUESTED'&&state!=='UNAVAILABLE')} onPress={()=>run('read')}><Text style={styles.strong}>{t('Read device directory','读取设备目录','讀取裝置目錄')}</Text></Pressable>
   <Pressable accessibilityRole="button" accessibilityLabel={t('Check original directory read','查看原目录读取','查看原目錄讀取')} disabled={!active||ownerBlocked||snapshot.pending} onPress={()=>run('observe')}><Text style={styles.strong}>{t('Check state','查看状态','查看狀態')}</Text></Pressable>
   <Pressable accessibilityRole="button" accessibilityLabel={t('Close directory read','关闭目录读取','關閉目錄讀取')} disabled={!active||ownerBlocked||snapshot.pending||state==='NOT_REQUESTED'||state==='CLOSED'||state==='CLOSED_ERROR'} onPress={()=>run('close')}><Text style={styles.strong}>{t(state==='CLOSING'?'Continue closing':'Close read',state==='CLOSING'?'继续关闭':'关闭读取',state==='CLOSING'?'繼續關閉':'關閉讀取')}</Text></Pressable>
  </View>
  {registrations && <View style={{gap:8}}>
   <Text accessibilityLiveRegion="polite" style={styles.strong}>{registrations.length
     ?t(`${registrations.length} registered device${registrations.length===1?'':'s'}`,
        `已登记设备（${registrations.length}）`,`已登記裝置（${registrations.length}）`)
     :t('No registrations could be verified.','目前没有可核实的设备登记。','目前沒有可核實的裝置登記。')}</Text>
   <Text style={styles.caption}>{t('This list does not identify this device or show which devices are online.',
    '此列表不区分本机和其他设备，也不显示在线状态。','此清單不區分本機和其他裝置，也不顯示上線狀態。')}</Text>
   {snapshot.detail==='changed'&&<Text accessibilityLiveRegion="polite" style={styles.caption}>
    {t('The registration changed. Check the list before selecting again.',
      '设备登记已变化，请核对列表后重新选择。','裝置登記已變更，請核對清單後重新選擇。')}
   </Text>}
   {registrations.map(row=>{
    const expanded=snapshot.detail===row;
    return <View key={row.device+':'+row.generation} style={{gap:6}}>
     <Pressable accessibilityRole="button" accessibilityState={{expanded}}
       accessibilityLabel={t('View registration: ','查看设备登记：','查看裝置登記：')+row.device}
       style={styles.wrapRow} onPress={()=>{if(current())ownDirectoryGate.toggleDetail(snapshot,row);}}>
      <Text style={[styles.text,styles.grow]}>{row.device}</Text>
      <Text style={styles.strong}>{expanded?t('Hide details','收起'):t('Details','详情','詳情')}</Text>
     </Pressable>
     {expanded && <View style={{gap:6}}>
      <Text selectable style={styles.text}>{row.device}</Text>
      {snapshot.registrationRechecked && <Text accessibilityLiveRegion="polite" style={styles.strong}>
       {t('Checked again. This device is still listed in the same registration.',
        '已再次核对，此设备仍在上次的登记列表中。','已再次核對，此裝置仍在上次的登記清單中。')}
      </Text>}
      <Text style={styles.caption}>{t('Registered at the last check. Checking again verifies the same list without requesting a new one.',
       '上次检查时已登记。再次检查只核对上次读取的列表，不会获取新列表。',
       '上次檢查時已登記。再次檢查只核對上次讀取的清單，不會取得新清單。')}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={t('Check registration again','再次核对登记','再次核對登記')}
        onPress={()=>{if(current())ownDirectoryGate.recheckRegistration(snapshot,row,mayObserve);}}>
       <Text style={styles.strong}>{t('Check registration again','再次核对登记','再次核對登記')}</Text>
      </Pressable>
     </View>}
    </View>;
   })}
  </View>}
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
  <Text style={styles.caption}>{t('Device registration alone does not give access to chats.','仅凭设备登记不能访问聊天。','僅憑裝置登記不能存取聊天。')}</Text>
 </View>;
}
