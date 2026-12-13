import * as SecureStore from "expo-secure-store";
import { requireNativeModule } from "expo";
import { Platform } from "react-native";
import { createPlatformSecureStorage } from "./secureStoragePolicy";
import { SecureStorageHealth } from "./secureStorageHealth";
import { assertStrongBiometrics } from "../security/localAuthorization";

export const platformStorageHealth = new SecureStorageHealth();
export const platformSecureStorage = {
  ...createPlatformSecureStorage(SecureStore, platformStorageHealth, Platform.OS === "android"
    ? {
        read:(key,options)=>requireNativeModule("ExpoSecureStore").readInterruptedYNXImportAsync(key,options),
        create:(key,value,options)=>requireNativeModule("ExpoSecureStore").createYNXImportAsync(value,key,options),
      }
    : undefined),
  assertSecretProtectionAvailable: assertStrongBiometrics,
};

export async function assertSecureStorageAvailable(): Promise<void> {
  if (!await SecureStore.isAvailableAsync()) throw new Error("iOS Keychain or Android Keystore-backed secure storage is unavailable");
}
