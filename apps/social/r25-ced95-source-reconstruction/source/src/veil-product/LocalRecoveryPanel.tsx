import React, {useEffect, useRef, useSyncExternalStore} from 'react';
import {AppState, Pressable, Text, View} from 'react-native';
import {localRecoveryGate, type RecoveryStatus} from './localRecovery';
import {useProductTheme} from './useProductTheme';

const messages: Record<'en' | 'zh' | 'zh-Hant', Record<RecoveryStatus, string>> = {
  en: {
    NO_ORIGINAL_OPERATION: 'This check found no local ciphertext available for recovery. It cannot confirm an earlier setup outcome or device authorization. Keep your local data.',
    PREPARED_LOCAL_UNVERIFIED: 'A previous local setup record is retained. The outcome of its system prompt is not confirmed. Keep your local data; device access is not authorized.',
    CIPHERTEXT_HELD_UNVERIFIED: 'Existing local ciphertext is held but unverified. Recovery is not complete; device authorization and chat access remain unavailable.',
    UNKNOWN_RETAINED: 'The outcome is unknown. The original operation is retained; no replacement or automatic retry.',
    REFUSED_RETAINED: 'The check was refused. The original operation remains retained.',
    RECOVERY_REQUIRED: 'The original operation needs further recovery. No device authorization was granted.',
    UNAVAILABLE: 'The retained local operation or required native interface is unavailable. No new operation was created.',
    OBSERVATION_PENDING: 'Still observing the same local check. Waiting does not cancel or retry it.',
  },
  zh: {
    NO_ORIGINAL_OPERATION: '本次检查未发现可供恢复的本机密文，不能确认先前的设置结果或设备授权。请保留本机数据。',
    PREPARED_LOCAL_UNVERIFIED: '已保留先前的本机设置记录，但无法确认当时系统提示的结果。请保留本机数据；设备尚未获得授权。',
    CIPHERTEXT_HELD_UNVERIFIED: '已有本机密文被保留，但尚未验证。恢复未完成，设备未获授权，聊天未解锁。',
    UNKNOWN_RETAINED: '结果未知，原操作继续保留；不会替换或自动重试。',
    REFUSED_RETAINED: '检查被拒绝，原操作仍被保留。',
    RECOVERY_REQUIRED: '原操作仍需恢复处理；没有授予设备权限。',
    UNAVAILABLE: '原本机操作或必要原生接口不可用，没有创建新操作。',
    OBSERVATION_PENDING: '仍在观察同一次本机检查。等待不会取消或重试它。',
  },

'zh-Hant': {
    NO_ORIGINAL_OPERATION: '本次檢查未發現可供恢復的本機密文，不能確認先前的設定結果或裝置授權。請保留本機資料。',
    PREPARED_LOCAL_UNVERIFIED: '已保留先前的本機設定記錄，但無法確認當時系統提示的結果。請保留本機資料；裝置尚未獲授權。',
    CIPHERTEXT_HELD_UNVERIFIED: '已有本機密文被保留，但尚未驗證。恢復未完成，裝置未獲授權，聊天未解鎖。',
    UNKNOWN_RETAINED: '結果未知，原操作繼續保留；不會替換或自動重試。',
    REFUSED_RETAINED: '檢查被拒絕，原操作仍被保留。',
    RECOVERY_REQUIRED: '原操作仍需恢復處理；沒有授予裝置權限。',
    UNAVAILABLE: '原本機操作或必要原生接口不可用，沒有創建新操作。',
    OBSERVATION_PENDING: '仍在觀察同一次本機檢查。等待不會取消或重試它。',
  },
};
export function LocalRecoveryPanel({locale, disabled}: {locale: 'en' | 'zh' | 'zh-Hant'; disabled: boolean}) {
  const {styles, colors} = useProductTheme();
  const live = useRef({mounted: false, disabled});
  live.current.disabled = disabled;
  useEffect(() => {
    live.current.mounted = true;
    return () => { live.current.mounted = false; };
  }, []);
  const canAct = () => live.current.mounted && !live.current.disabled && AppState.currentState === 'active';
  const state = useSyncExternalStore(localRecoveryGate.subscribe, localRecoveryGate.getSnapshot, localRecoveryGate.getSnapshot);
  const terminal = state.result !== null && state.result.status !== 'OBSERVATION_PENDING';
  const blocked = disabled || state.pending || terminal;
  return <View style={styles.card}>
    <Text style={styles.strong}>{(locale === 'zh-Hant' ? '本機恢復檢查' : locale === 'zh' ? '本机恢复检查' : 'Local recovery check')}</Text>
    <Text style={styles.text}>{(locale === 'zh-Hant' ? '僅檢查原本機操作，不登入帳號、不批准裝置，也不會生成新金鑰。' : locale === 'zh' ? '仅检查原本机操作，不登录账号、不批准设备，也不会生成新密钥。' : 'Inspect only the original local operation. This does not sign in, approve a device, or generate new keys.')}</Text>
    <Pressable accessibilityRole="button" disabled={blocked} accessibilityState={{disabled: blocked}} style={[styles.button, blocked && styles.buttonDisabled]}
      onPress={() => {
        const current = localRecoveryGate.getSnapshot();
        if (!canAct() || current.pending || (current.result !== null && current.result.status !== 'OBSERVATION_PENDING')) return;
        void localRecoveryGate.inspect();
      }}>
      <Text style={[styles.buttonText, blocked && styles.buttonDisabledText]}>{(locale === 'zh-Hant' ? (state.started ? '觀察原檢查' : '檢查原本機操作') : locale === 'zh' ? (state.started ? '观察原检查' : '检查原本机操作') : (state.started ? 'Observe original check' : 'Check original local operation'))}</Text>
    </Pressable>
    {state.canRetryLoad && <Pressable accessibilityRole="button" disabled={disabled || state.pending} accessibilityState={{disabled: disabled || state.pending}}
      style={[styles.button, (disabled || state.pending) && styles.buttonDisabled]} onPress={() => {
        const current = localRecoveryGate.getSnapshot();
        if (!canAct() || current.pending || !current.canRetryLoad) return;
        void localRecoveryGate.retryFailedLoad();
      }}>
      <Text style={[styles.buttonText, (disabled || state.pending) && styles.buttonDisabledText]}>{locale === 'zh-Hant' ? '重新載入恢復檢查' : locale === 'zh' ? '重新加载恢复检查' : 'Reload recovery check'}</Text>
    </Pressable>}
    {(state.pending || state.result) && <Text accessibilityLiveRegion="polite" style={styles.text}>{messages[locale][state.pending ? 'OBSERVATION_PENDING' : state.result!.status]}</Text>}
  </View>;
}
