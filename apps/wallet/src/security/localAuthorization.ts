import {localPrompt} from "./localPrompt";
import * as LocalAuthentication from "expo-local-authentication";
import { NativeModules, Platform } from "react-native";
import { checkBiometricProtection, type AndroidBiometricAvailability } from "./biometricProtection";

export type AuthorizationPurpose = "unlock" | "wallet-authorization" | "transaction-sign" | "transaction-retry" | "recovery-view" | "account-import" | "account-delete" | "pending-removal-retry" | "wallet-reset" | "wallet-sessions-view" | "wallet-session-revoke";

interface AndroidBiometricSettings {
  readAvailability():Promise<AndroidBiometricAvailability>;
  openEnrollment():Promise<void>;
}
function androidSettings():AndroidBiometricSettings { return NativeModules.YNXWalletBiometricSettings; }
export async function openAndroidBiometricSettings():Promise<void> {
  await androidSettings().openEnrollment();
}

export async function assertStrongBiometrics(assertCurrent: () => void = () => {}): Promise<void> {
  await checkBiometricProtection(LocalAuthentication, assertCurrent, Platform.OS==="android" ? ()=>androidSettings().readAvailability() : undefined);
}

export async function authorizeLocalKeyUse(purpose: AuthorizationPurpose): Promise<void> {
  await assertStrongBiometrics();
  const result = await LocalAuthentication.authenticateAsync({
    promptMessage: localPrompt(purpose),
    cancelLabel: localPrompt("cancel"),
    disableDeviceFallback: true,
    fallbackLabel: "",
    requireConfirmation: true,
    biometricsSecurityLevel: "strong",
  });
  if (!result.success) throw new Error(result.error === "user_cancel" ? "Biometric authorization was cancelled" : "Biometric authorization failed");
}
