export type BiometricProtectionReason = "hardware-unavailable" | "enrollment-required" | "strong-enrollment-required" | "temporarily-unavailable";
export class BiometricProtectionRequired extends Error {
  constructor(readonly reason: BiometricProtectionReason) {
    super(reason === "temporarily-unavailable" ? "System biometrics are unavailable. Try again later." : reason === "hardware-unavailable" ? "System biometric hardware is unavailable" : reason === "enrollment-required" ? "Enroll Face ID or a strong fingerprint before using Wallet keys" : "Strong system biometrics are required");
    this.name = "BiometricProtectionRequired";
  }
}
export interface BiometricCapabilities {
  hasHardwareAsync(): Promise<boolean>;
  isEnrolledAsync(): Promise<boolean>;
  getEnrolledLevelAsync(): Promise<number>;
  SecurityLevel: { BIOMETRIC_STRONG: number };
}
export type BiometricProtectionStatus = BiometricProtectionReason | "ready" | "checking";
export interface AndroidBiometricAvailability { strong:number; weak?:number }

// AndroidX BiometricManager.canAuthenticate result codes. Only an explicit
// strong success may proceed to the original Expo checks and actual prompt.
const SUCCESS=0, NONE_ENROLLED=11, NO_HARDWARE=12;
export function androidProtectionReason(result: AndroidBiometricAvailability): BiometricProtectionReason | null {
  if (result.strong === SUCCESS) return null;
  if (result.strong === NONE_ENROLLED || result.strong === NO_HARDWARE) {
    if (result.weak === SUCCESS) return "strong-enrollment-required";
    if (result.strong === NO_HARDWARE) return "hardware-unavailable";
    if (result.weak === NONE_ENROLLED) return "enrollment-required";
  }
  return "temporarily-unavailable";
}

export async function readProtectionStatus(check:()=>Promise<void>):Promise<BiometricProtectionStatus>{
  try { await check(); return "ready"; }
  catch (error) { return error instanceof BiometricProtectionRequired ? error.reason : "temporarily-unavailable"; }
}

/** A capability check, never an approval or a substitute for cipher-bound authentication. */
export async function checkBiometricProtection(api: BiometricCapabilities, assertCurrent: () => void = () => {}, androidAvailability?:()=>Promise<AndroidBiometricAvailability>): Promise<void> {
  assertCurrent();
  if (androidAvailability) {
    let reason:BiometricProtectionReason|null;
    try { reason=androidProtectionReason(await androidAvailability()); }
    catch { reason="temporarily-unavailable"; }
    assertCurrent();
    if (reason) throw new BiometricProtectionRequired(reason);
  }
  const hardware = await api.hasHardwareAsync(); assertCurrent();
  if (!hardware) throw new BiometricProtectionRequired("hardware-unavailable");
  const enrolled = await api.isEnrolledAsync(); assertCurrent();
  if (!enrolled) throw new BiometricProtectionRequired("enrollment-required");
  const level = await api.getEnrolledLevelAsync(); assertCurrent();
  if (level !== api.SecurityLevel.BIOMETRIC_STRONG) throw new BiometricProtectionRequired("strong-enrollment-required");
}
/** Check before generating recovery material; returning from Settings never invokes this by itself. */
export async function prepareProtectedWallet<T>(check: () => Promise<void>, generate: () => Promise<T>, assertCurrent: () => void, dispose: (value:T) => void = () => {}): Promise<T> {
  assertCurrent(); await check(); assertCurrent();
  const value = await generate();
  try { assertCurrent(); return value; } catch (caught) { dispose(value); throw caught; }
}
