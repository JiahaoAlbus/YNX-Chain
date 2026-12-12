import React, {useEffect, useState} from 'react';
import {AppState, Platform, Text, View} from 'react-native';
import {requireOptionalNativeModule} from 'expo-modules-core';
import {DeviceNetworkObserver, type DeviceNetworkStatus} from './deviceNetwork';
import {useProductTheme} from './useProductTheme';
import type {VeilLocale} from './copy';
export function DeviceNetworkPanel({locale}: {locale: VeilLocale}) {
  const {styles} = useProductTheme();
  const [status, setStatus] = useState<DeviceNetworkStatus>('UNKNOWN');
  useEffect(() => {
    let mounted = true;
    const observer = new DeviceNetworkObserver(async () => {
      if (Platform.OS !== 'android') return 'UNKNOWN';
      const module = requireOptionalNativeModule<{readDeviceNetwork(): Promise<unknown>}>('YNXSocialDeviceNetwork');
      return module && typeof module.readDeviceNetwork === 'function' ? module.readDeviceNetwork() : 'UNKNOWN';
    }, value => { if (mounted && (value === 'UNKNOWN' || AppState.currentState === 'active')) setStatus(value); });
    if (AppState.currentState === 'active') observer.start();
    const listener = AppState.addEventListener('change', value => { if (!mounted) return; if (value === 'active') observer.start(); else observer.stop(); });
    const timer = setInterval(() => { if (mounted && AppState.currentState === 'active') void observer.refresh(); }, 5000);
    return () => { mounted = false; clearInterval(timer); listener.remove(); observer.stop(); };
  }, []);
  const en = locale === 'en', traditional = locale === 'zh-Hant';
  const labels = en ? {UNKNOWN:'Device network: unknown', OFFLINE:'Device network: offline', LOCAL_ONLY:'Device network: local network only', INTERNET_UNVALIDATED:'Device network: internet not validated by system', INTERNET_VALIDATED:'Device network: internet validated by system'} : traditional ? {UNKNOWN:'裝置網路：未知', OFFLINE:'裝置網路：離線', LOCAL_ONLY:'裝置網路：僅本地網路', INTERNET_UNVALIDATED:'裝置網路：系統尚未驗證網際網路', INTERNET_VALIDATED:'裝置網路：系統已驗證網際網路'} : {UNKNOWN:'设备网络：未知', OFFLINE:'设备网络：离线', LOCAL_ONLY:'设备网络：仅本地网络', INTERNET_UNVALIDATED:'设备网络：系统尚未验证互联网', INTERNET_VALIDATED:'设备网络：系统已验证互联网'};
  return <View style={styles.card}><Text accessibilityLiveRegion="polite" style={styles.strong}>{labels[status]}</Text><Text style={styles.text}>{en ? 'This is the device’s default network, not a test of Social service connectivity. Alternative paths are unavailable in this version.' : traditional ? '這是裝置的預設網路狀態，並非 Social 服務連線測試。此版本尚無備用路徑。' : '这是设备的默认网络状态，并非 Social 服务连通性测试。此版本尚无备用路径。'}</Text></View>;
}
