// Expo wraps native Keychain/Keystore failures in an outer function exception.
// Do not expose internal module paths in the product or fall back to plaintext.
export function secureStorageNotice(error:unknown,zh:boolean):string|null{
 const message=error instanceof Error?error.message:String(error);
 if(!/SECURE_STORAGE_NOT_READY|KeyChainException|KeychainException|KeyStoreException|KeystoreException|ExpoSecureStore|getValueWithKeyAsync|setValueWithKeyAsync/i.test(message))return null;
 return zh?'设备安全存储不可用，无法恢复或创建登录会话。请检查设备后重试安全存储。':'Secure storage is unavailable. The app cannot restore or create a sign-in session; check the device and retry secure storage.';
}
