import { walletIdentity, walletIdentityFromPublicKey } from "@ynx-chain/wallet-auth";
import { mobileMnemonicFromEntropy, importMobileMnemonic, MNEMONIC_ACCOUNT_PATH, type MnemonicAccountMaterial } from "../security/mnemonicAccount";

export const MANIFEST_KEY = "ynx.wallet.manifest.v2";
export const LEGACY_IDENTITY_KEY = "ynx.mobile.identity.v1";
export const DELETION_JOURNAL_KEY = "ynx.wallet.deletions.v1";
const SECRET_PREFIX = "ynx.wallet.account.v2.";
const AUTHENTICATED_SECRET_PREFIX = "ynx.wallet.account.auth.v3.";
const PROTECTION_PREFIX = "ynx.wallet.protection.v1.";
const mutationQueues = new WeakMap<SecureStorageAdapter, Promise<unknown>>();
type OperationGuard = () => void;
type PendingDeletion = Readonly<{ account: string; accountPublicKey: string }>;
type SecretProtection = Readonly<{schemaVersion:1;account:string;accountPublicKey:string;source:"created"|"legacy-v2"|"legacy-v1";state:"pending"|"recovery-pending"|"protected"|"complete"}>;

export type AuthenticatedSecretStorageAdapter = {
  /** Null only for an absent slot. Never auto-delete unreadable ciphertext. */
  readInterruptedImport?(key:string):Promise<string|null>;
  createImport?(key:string,value:string):Promise<void>;
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  deleteItem(key: string): Promise<void>;
};

export class WalletSecretRecoveryRequired extends Error {
  readonly code = "WALLET_SECRET_RECOVERY_REQUIRED";
  constructor() { super("This account's protected key is unavailable or biometric enrollment changed. Restore it with its offline recovery key; the public account has been retained."); }
}

export class WalletSecretMigrationRequired extends Error {
  readonly code = "WALLET_SECRET_MIGRATION_REQUIRED";
  constructor() { super("Confirm this Wallet operation with system biometrics to upgrade this account's key protection."); }
}

export type SecureStorageAdapter = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  deleteItem(key: string): Promise<void>;
  authenticatedSecrets?: AuthenticatedSecretStorageAdapter;
  /** Capability preflight only; OS cipher-bound authentication remains mandatory. */
  assertSecretProtectionAvailable?: (assertCurrent?: OperationGuard) => Promise<void>;
};

export type WalletAccount = Readonly<{
  account: string;
  accountPublicKey: string;
  label: string;
  createdAt: string;
  backupConfirmed: boolean;
}>;

export type WalletManifest = Readonly<{
  schemaVersion: 2;
  selectedAccountId: string | null;
  accounts: readonly WalletAccount[];
}>;

export type LoadResult = Readonly<{ manifest: WalletManifest; migrated: boolean }>;
export type CorruptWalletResetReview = Readonly<{kind:"corrupt-wallet-reset"}>;
export type WalletRecoveryMaterial = Readonly<{kind:"private-key";account:string;secretHex:string}> | Readonly<{kind:"mnemonic";material:MnemonicAccountMaterial}>;

export class WalletRepository {
  private readonly resetReviews = new WeakMap<CorruptWalletResetReview,string>();
  constructor(private readonly storage: SecureStorageAdapter) {}

  async load(): Promise<LoadResult> {
    // Public inventory must remain available while locked or if one secret is unavailable.
    // Legacy identity material is read only by the explicit, locally authorized restore API.
    return { manifest: await this.readManifest(), migrated: false };
  }

  async addAccount(input: { secretHex: string; label: string; createdAt: string; backupConfirmed: boolean }, assertCurrent?: OperationGuard): Promise<WalletManifest> {
    return this.addAccountMaterial(input, assertCurrent);
  }

  async addMnemonicAccount(input: { entropyHex: string; label: string; createdAt: string; backupConfirmed: boolean }, assertCurrent: OperationGuard): Promise<WalletManifest> {
    if (typeof assertCurrent !== "function") throw new Error("Mnemonic custody requires a current Wallet operation");
    assertCurrent();
    const {entropyHex,label,createdAt,backupConfirmed}=input;
    if (backupConfirmed !== true) throw new Error("Confirm the recovery phrase backup before saving this account");
    const material = mobileMnemonicFromEntropy(entropyHex, assertCurrent);
    return this.addAccountMaterial({label,createdAt,backupConfirmed,secretHex:material.secretHex}, assertCurrent, material.entropyHex);
  }

  private async addAccountMaterial(input: { secretHex: string; label: string; createdAt: string; backupConfirmed: boolean }, assertCurrent?: OperationGuard, mnemonicEntropy?: string): Promise<WalletManifest> {
    return this.mutate(async () => {
      assertCurrent?.();
      const current = (await this.load()).manifest;
      assertCurrent?.();
      const identity = walletIdentity(input.secretHex);
      if (current.accounts.some((account) => account.account === identity.account)) throw new Error("This YNX account already exists in Wallet");
      if (current.accounts.length >= 20) throw new Error("Wallet supports at most 20 local accounts");
      const account = Object.freeze({
        ...identity,
        label: validLabel(input.label),
        createdAt: validTime(input.createdAt),
        backupConfirmed: input.backupConfirmed === true,
      });
      const pending = await this.readDeletionJournal();
      assertCurrent?.();
      if (pending.some((item) => item.account === identity.account)) throw new Error("Complete the pending account removal before importing this account again");
      const marker=await this.readProtection(account,assertCurrent);
      let retained=false;
      if (marker) {
        // Manifest publication may have been interrupted after an authenticated
        // write. Never run migration, cleanup or blind replacement on re-entry.
        if (!assertCurrent || marker.source!=="created" || !["pending","complete"].includes(marker.state)) {
          throw new WalletSecretRecoveryRequired();
        }
        await this.storage.assertSecretProtectionAvailable?.(assertCurrent);
        assertCurrent();
        const secrets=this.secrets(),key=authenticatedSecretKey(account.account);
        const raw=secrets.readInterruptedImport
          ? await secrets.readInterruptedImport(key) : await secrets.getItem(key);
        assertCurrent();
        const latest=await this.readProtection(account,assertCurrent);
        const inventory=await this.readManifest();
        assertCurrent();
        const removals=await this.readDeletionJournal();
        assertCurrent();
        if (latest?.state!==marker.state || latest.source!==marker.source ||
            JSON.stringify(inventory)!==JSON.stringify(current) || removals.some(item=>item.account===account.account)) {
          throw new WalletSecretRecoveryRequired();
        }
        if (raw!==null) {
          if (decodeSecret(raw,account,3)!==input.secretHex ||
              (mnemonicEntropy!==undefined && raw!==encodeMnemonicSecret(account.account,input.secretHex,mnemonicEntropy))) {
            throw new WalletSecretRecoveryRequired();
          }
          assertCurrent();
          // A private-key import can prove the same identity but must not
          // downgrade an existing authenticated phrase to a raw key.
          if (marker.state==="pending") await this.saveProtection({...marker,state:"complete"},assertCurrent);
          retained=true;
        } else if (!secrets.readInterruptedImport || marker.state!=="pending") {
          throw new WalletSecretRecoveryRequired();
        }
      }
      if (!retained) await this.writeProtectedSecret(account, input.secretHex, "created", assertCurrent, false, false, mnemonicEntropy);
      assertCurrent?.();
      const manifest = freezeManifest({
        schemaVersion: 2,
        selectedAccountId: identity.account,
        accounts: [...current.accounts, account],
      });
      await this.saveManifest(manifest, assertCurrent);
      return manifest;
    });
  }

  async confirmBackup(account: string): Promise<WalletManifest> {
    return this.mutate(async () => {
      const current = (await this.load()).manifest;
      if (!current.accounts.some((item) => item.account === account)) throw new Error("Account is not stored in Wallet");
      return this.replaceManifest(current, {
        ...current,
        accounts: current.accounts.map((item) => item.account === account ? Object.freeze({ ...item, backupConfirmed: true }) : item),
      });
    });
  }

  async selectAccount(account: string): Promise<WalletManifest> {
    return this.mutate(async () => {
      const current = (await this.load()).manifest;
      if (!current.accounts.some((item) => item.account === account)) throw new Error("Account is not stored in Wallet");
      return this.replaceManifest(current, { ...current, selectedAccountId: account });
    });
  }

  async renameAccount(account: string, label: string): Promise<WalletManifest> {
    return this.mutate(async () => {
      const current = (await this.load()).manifest;
      if (!current.accounts.some((item) => item.account === account)) throw new Error("Account is not stored in Wallet");
      return this.replaceManifest(current, { ...current, accounts: current.accounts.map((item) => item.account === account ? Object.freeze({ ...item, label: validLabel(label) }) : item) });
    });
  }

  async deleteAccount(account: string, assertCurrent?: OperationGuard): Promise<WalletManifest> {
    return this.mutate(async () => {
      assertCurrent?.();
      const current = (await this.load()).manifest;
      assertCurrent?.();
      const pending = await this.readDeletionJournal();
      assertCurrent?.();
      const stored = current.accounts.find((item) => item.account === account);
      const existing = pending.find((item) => item.account === account);
      if (!stored && !existing) throw new Error("Account is not stored in Wallet");
      if (stored && existing && stored.accountPublicKey !== existing.accountPublicKey) throw new Error("Pending account removal failed public identity verification");
      const journal = existing ? pending : [...pending, { account: stored!.account, accountPublicKey: stored!.accountPublicKey }];
      // Record public intent first. Cancellation stops further deletion; the journal lets a
      // later explicitly authorized retry complete an interrupted removal without secrets.
      await this.saveDeletionJournal(journal, assertCurrent);
      assertCurrent?.();
      const accounts = current.accounts.filter((item) => item.account !== account);
      const selectedAccountId = current.selectedAccountId === account ? accounts[0]?.account ?? null : current.selectedAccountId;
      const next = freezeManifest({ ...current, selectedAccountId, accounts });
      if (stored) await this.saveManifest(next, assertCurrent);
      assertCurrent?.();
      await this.deleteAccountMaterial(account, assertCurrent, (stored ?? existing)!.accountPublicKey);
      assertCurrent?.();
      await this.saveDeletionJournal(journal.filter((item) => item.account !== account), assertCurrent);
      return next;
    });
  }

  async accountSecret(account: string, assertCurrent?: OperationGuard, authorization?: Readonly<{allowLegacyMigration: true; authorizeLegacyMigration?: () => Promise<void>}>): Promise<string> {
    assertCurrent?.();
    const expected = (await this.readManifest()).accounts.find((item) => item.account === account);
    assertCurrent?.();
    if (!expected) throw new Error("Account is missing from the public Wallet manifest");
    const protection = await this.readProtection(expected, assertCurrent);
    const serialized = await this.secrets().getItem(authenticatedSecretKey(account));
    assertCurrent?.();
    if (serialized !== null) {
      const secret = decodeSecret(serialized, expected, 3);
      await this.assertStoredAccount(expected, assertCurrent);
      if (!protection) throw new Error("Protected Wallet key has no verified protection record; explicit offline recovery is required");
      if (protection?.state === "pending") {
        if (!authorization?.allowLegacyMigration) throw new WalletSecretMigrationRequired();
        await this.saveProtection({...protection,state:"protected"}, assertCurrent);
      }
      if (protection.state !== "complete" && authorization?.allowLegacyMigration) {
        await this.cleanupLegacySecret({...protection,state:"protected"}, assertCurrent);
      }
      return secret;
    }
    // Never downgrade an already verified protected account after key invalidation.
    if (protection && protection.state !== "pending") throw new WalletSecretRecoveryRequired();
    if (!authorization?.allowLegacyMigration) throw new WalletSecretMigrationRequired();
    await this.assertStoredAccount(expected, assertCurrent);
    // Product sign-in relies on the cipher-bound OS prompt for protected v3 keys.
    // A legacy v2 record has no such protection until migration, so obtain its
    // separate explicit authorization before reading any legacy key material.
    await authorization.authorizeLegacyMigration?.();
    assertCurrent?.();
    await this.assertStoredAccount(expected, assertCurrent);
    const afterAuthorization = await this.readProtection(expected, assertCurrent);
    if (afterAuthorization && afterAuthorization.state !== "pending") throw new Error("Wallet key protection changed during legacy authorization. Review and authorize again.");
    const legacy = await this.storage.getItem(secretKey(account));
    assertCurrent?.();
    if (legacy === null) throw new WalletSecretRecoveryRequired();
    const secret = decodeSecret(legacy, expected, 2);
    await this.assertStoredAccount(expected, assertCurrent);
    await this.writeProtectedSecret(expected, secret, "legacy-v2", assertCurrent, true);
    await this.cleanupLegacySecret({schemaVersion:1,...publicIdentity(expected),source:"legacy-v2",state:"protected"}, assertCurrent);
    return secret;
  }

  async retryPendingDeletions(assertCurrent?: OperationGuard): Promise<WalletManifest> {
    return this.mutate(async () => {
      assertCurrent?.();
      const current = await this.readManifest();
      assertCurrent?.();
      const pending = await this.readDeletionJournal();
      assertCurrent?.();
      let remaining = pending;
      for (const item of pending) {
        // An entry still in the manifest never committed removal: leave its key intact.
        assertCurrent?.();
        if (!current.accounts.some((account) => account.account === item.account)) await this.deleteAccountMaterial(item.account, assertCurrent, item.accountPublicKey);
        assertCurrent?.();
        remaining = remaining.filter((record) => record.account !== item.account);
        await this.saveDeletionJournal(remaining, assertCurrent);
      }
      return current;
    });
  }

  async reviewCorruptStorageReset(assertCurrent:OperationGuard): Promise<CorruptWalletResetReview> {
    if(typeof assertCurrent!=="function")throw new Error("Wallet reset requires a current authorization");
    return this.mutate(async()=>{
      assertCurrent();const raw=await this.storage.getItem(MANIFEST_KEY);assertCurrent();
      if(raw===null)throw new Error("Wallet storage is readable. Reload it instead of resetting.");
      let readable=false;try{this.decodeManifest(raw);readable=true}catch{/* Capture only an unreadable manifest. */}
      if(readable)throw new Error("Wallet storage is readable. Reload it instead of resetting.");
      const review=Object.freeze({kind:"corrupt-wallet-reset" as const});this.resetReviews.set(review,raw);return review;
    });
  }

  discardCorruptStorageReset(review:CorruptWalletResetReview):void {this.resetReviews.delete(review)}

  async resetCorruptStorage(review:CorruptWalletResetReview,assertCurrent:OperationGuard): Promise<void> {
    if(typeof assertCurrent!=="function")throw new Error("Wallet reset requires a current authorization");
    return this.mutate(async()=>{
      assertCurrent();const raw=this.resetReviews.get(review);
      if(raw===undefined)throw new Error("Review this unreadable Wallet again before resetting.");
      this.resetReviews.delete(review);
      const unchanged=async()=>{assertCurrent();const current=await this.storage.getItem(MANIFEST_KEY);assertCurrent();if(current!==raw)throw new Error("Wallet storage changed. Reload and review it again before resetting.")};
      await unchanged();
      let parsed:{accounts?:unknown}|undefined;try{parsed=JSON.parse(raw)}catch{/* No identifiers can be trusted in unreadable JSON. */}
      const accounts=Array.isArray(parsed?.accounts)?parsed.accounts:[];
      if(accounts.length>20)throw new Error("Unreadable Wallet contains too many account records to reset safely.");
      // Only identity-verified public entries may select protected records for deletion.
      const targets=accounts.map((item,index)=>decodeAccount(item,index));
      for(const account of targets){await unchanged();await this.deleteAccountMaterial(account.account,assertCurrent,account.accountPublicKey);assertCurrent()}
      await unchanged();await this.storage.deleteItem(MANIFEST_KEY);assertCurrent();
      await this.storage.deleteItem(LEGACY_IDENTITY_KEY);assertCurrent();
    });
  }

  async migrateLegacyIdentity(assertCurrent?: OperationGuard): Promise<LoadResult> {
    return this.mutate(async () => {
      assertCurrent?.();
      const current = await this.readManifest();
      assertCurrent?.();
      if (current.accounts.length) {
        const account = current.accounts.length === 1 ? current.accounts[0]! : null;
        const protection = account ? await this.readProtection(account, assertCurrent) : null;
        if (!account || protection?.source !== "legacy-v1" || protection.state === "complete") throw new Error("Existing Wallet accounts cannot be overwritten by legacy restore; import the offline recovery key to add an account");
        const serialized = await this.secrets().getItem(authenticatedSecretKey(account.account));
        assertCurrent?.();
        if (serialized === null) throw new WalletSecretRecoveryRequired();
        decodeSecret(serialized, account, 3);
        await this.assertStoredAccount(account, assertCurrent);
        await this.cleanupLegacySecret({...protection,state:"protected"}, assertCurrent);
        return {manifest:current,migrated:true};
      }
      const serialized = await this.storage.getItem(LEGACY_IDENTITY_KEY);
      assertCurrent?.();
      if (serialized === null) return { manifest: current, migrated: false };
      const value = parseObject(serialized, "Legacy secure identity record");
      exactKeys(value, ["schemaVersion", "account", "accountSecret", "deviceSecret"], "Legacy secure identity record");
      if (value.schemaVersion !== 1 || typeof value.account !== "string" || typeof value.accountSecret !== "string" || typeof value.deviceSecret !== "string" || !/^[0-9a-f]{64}$/.test(value.deviceSecret)) throw new Error("Legacy secure identity record is invalid");
      const identity = walletIdentity(value.accountSecret);
      if (identity.account !== value.account) throw new Error("Legacy secure identity record failed account verification");
      const account = Object.freeze({ ...identity, label: "Migrated account", createdAt: "1970-01-01T00:00:00.000Z", backupConfirmed: true });
      const pending = await this.readDeletionJournal();
      assertCurrent?.();
      if (pending.some((item) => item.account === identity.account)) throw new Error("Complete the pending account removal before restoring this identity");
      await this.writeProtectedSecret(account, value.accountSecret, "legacy-v1", assertCurrent);
      assertCurrent?.();
      const manifest = freezeManifest({ schemaVersion: 2, selectedAccountId: identity.account, accounts: [account] });
      await this.saveManifest(manifest, assertCurrent);
      assertCurrent?.();
      await this.cleanupLegacySecret({schemaVersion:1,...publicIdentity(account),source:"legacy-v1",state:"protected"}, assertCurrent);
      return { manifest, migrated: true };
    });
  }

  /** Only an explicit offline-key import may replace an unavailable protected key.
   * This never removes the public account or silently falls back to legacy material. */
  async restoreAccountSecret(account: string, secretHex: string, assertCurrent?: OperationGuard): Promise<WalletManifest> {
    return this.restoreAccountMaterial(account, secretHex, assertCurrent);
  }

  async restoreAccountMnemonic(account: string, phrase: string, assertCurrent: OperationGuard, passphrase = ""): Promise<WalletManifest> {
    if (typeof assertCurrent !== "function") throw new Error("Mnemonic recovery requires a current Wallet operation");
    const material=importMobileMnemonic({phrase, passphrase}, assertCurrent);
    if(material.account!==account) throw new Error("Recovery phrase does not match this stored public account");
    return this.restoreAccountMaterial(account,material.secretHex,assertCurrent,material.entropyHex);
  }

  /** Strong cipher-bound OS storage still authenticates this read. The caller
   * also supplies its account/focus-bound operation; public load never reads it. */
  async accountMnemonic(account: string, assertCurrent: OperationGuard): Promise<MnemonicAccountMaterial> {
    const recovery=await this.accountRecoveryMaterial(account,assertCurrent);
    if(recovery.kind!=="mnemonic")throw new Error("This account uses a private-key backup, not a recovery phrase. It cannot be converted without changing its identity.");
    return recovery.material;
  }

  /** One cipher-bound read selects the actual backup kind. UI must not first
   * try phrase export and then trigger another authentication for a legacy key. */
  async accountRecoveryMaterial(account: string, assertCurrent: OperationGuard): Promise<WalletRecoveryMaterial> {
    if(typeof assertCurrent!=="function")throw new Error("Mnemonic export requires a current Wallet operation");
    assertCurrent();
    const expected=(await this.readManifest()).accounts.find(item=>item.account===account);assertCurrent();
    if(!expected)throw new Error("Account is missing from the public Wallet manifest");
    const protection=await this.readProtection(expected,assertCurrent);
    const raw=await this.secrets().getItem(authenticatedSecretKey(account));assertCurrent();
    if(raw===null)throw new WalletSecretRecoveryRequired();
    const secretHex=decodeSecret(raw,expected,3);
    await this.assertStoredAccount(expected,assertCurrent);
    if(!protection||!["protected","complete"].includes(protection.state))throw new WalletSecretMigrationRequired();
    const record=parseObject(raw,"Secure Wallet account record");
    if(record.schemaVersion!==4){assertCurrent();return Object.freeze({kind:"private-key",account,secretHex});}
    const material=mobileMnemonicFromEntropy(record.entropyHex as string,assertCurrent);
    await this.assertStoredAccount(expected,assertCurrent);assertCurrent();
    return Object.freeze({kind:"mnemonic",material});
  }

  private async restoreAccountMaterial(account: string, secretHex: string, assertCurrent?: OperationGuard, mnemonicEntropy?: string): Promise<WalletManifest> {
    return this.mutate(async()=>{
      assertCurrent?.();
      const current = await this.readManifest();
      assertCurrent?.();
      const expected = current.accounts.find(item=>item.account===account);
      if (!expected) throw new Error("Account is missing from the public Wallet manifest");
      decodeSecret(encodeSecret(account,secretHex,3),expected,3);
      const previousProtection = await this.readProtection(expected,assertCurrent);
      // A failed v1 cleanup may still hold the original recovery record. Retain
      // its verified source through restore so that copy is removed after the
      // replacement protected key has been authenticated and read back.
      const source = previousProtection?.source === "legacy-v1" ? "legacy-v1" : "legacy-v2";
      const pending = await this.readDeletionJournal();
      assertCurrent?.();
      if (pending.some(item=>item.account===account)) throw new Error("Complete the pending account removal before restoring this account");
      // A legacy caller supplying the same private key must not erase an
      // available phrase backup. Unavailable/corrupt entropy cannot be invented;
      // explicit phrase recovery remains the route to recreate that backup.
      let retainedMnemonic=mnemonicEntropy;
      if(retainedMnemonic===undefined){
        const prior=await this.secrets().getItem(authenticatedSecretKey(account));assertCurrent?.();
        let priorRecord:Record<string,unknown>|undefined;
        if(prior!==null){try{priorRecord=parseObject(prior,"Secure Wallet account record");}catch{/* Explicit raw-key recovery can replace an unreadable old raw-key record. */}}
        if(priorRecord?.schemaVersion===4){decodeSecret(prior!,expected,3);retainedMnemonic=priorRecord.entropyHex as string;}
      }
      // The explicit supplied recovery key is authoritative for this exact public identity.
      await this.writeProtectedSecret(expected,secretHex,source,assertCurrent,true,true,retainedMnemonic);
      await this.cleanupLegacySecret({schemaVersion:1,...publicIdentity(expected),source,state:"protected"},assertCurrent);
      return current;
    });
  }

  private secrets(): AuthenticatedSecretStorageAdapter {
    if (!this.storage.authenticatedSecrets) throw new Error("OS-authenticated Wallet secret storage is unavailable");
    return this.storage.authenticatedSecrets;
  }

  private async assertStoredAccount(expected: Pick<WalletAccount,"account"|"accountPublicKey">, assertCurrent?: OperationGuard): Promise<void> {
    assertCurrent?.();
    const current = (await this.readManifest()).accounts.find((item) => item.account === expected.account);
    assertCurrent?.();
    if (!current || current.accountPublicKey !== expected.accountPublicKey) throw new Error("Wallet account changed while reading its secure material");
  }

  private async readProtection(expected: Pick<WalletAccount,"account"|"accountPublicKey">, assertCurrent?: OperationGuard): Promise<SecretProtection|null> {
    assertCurrent?.();
    const raw = await this.storage.getItem(protectionKey(expected.account));
    assertCurrent?.();
    if (raw === null) return null;
    const value = parseObject(raw,"Wallet key protection record");
    exactKeys(value,["schemaVersion","account","accountPublicKey","source","state"],"Wallet key protection record");
    if (value.schemaVersion !== 1 || value.account !== expected.account || value.accountPublicKey !== expected.accountPublicKey || !["created","legacy-v2","legacy-v1"].includes(value.source as string) || !["pending","recovery-pending","protected","complete"].includes(value.state as string)) throw new Error("Wallet key protection record failed account verification");
    return value as SecretProtection;
  }

  private async saveProtection(value: SecretProtection, assertCurrent?: OperationGuard): Promise<void> {
    assertCurrent?.();
    const key=protectionKey(value.account),encoded=JSON.stringify(value);
    await this.storage.setItem(key,encoded);
    assertCurrent?.();
    const readback=await this.storage.getItem(key);
    assertCurrent?.();
    if(readback!==encoded)throw new Error("Wallet key protection write readback did not match the reviewed account state");
  }

  private async writeProtectedSecret(expected: Pick<WalletAccount,"account"|"accountPublicKey">, secret: string, source: SecretProtection["source"], assertCurrent?: OperationGuard, requireStored = false, recovering = false, mnemonicEntropy?: string): Promise<void> {
    // A failed explicit recovery must not downgrade an account back into the
    // ordinary legacy migration path when its protected key is unavailable.
    const protection: SecretProtection = {schemaVersion:1,...publicIdentity(expected),source,state:recovering ? "recovery-pending" : "pending"};
    this.secrets();
    assertCurrent?.();
    const encoded=mnemonicEntropy===undefined?encodeSecret(expected.account,secret,3):encodeMnemonicSecret(expected.account,secret,mnemonicEntropy);
    decodeSecret(encoded,expected,3);
    await this.storage.assertSecretProtectionAvailable?.(assertCurrent);
    assertCurrent?.();
    await this.saveProtection(protection,assertCurrent);
    if (requireStored) await this.assertStoredAccount(expected,assertCurrent);
    const secrets=this.secrets(),key=authenticatedSecretKey(expected.account);
    if(source==="created" && secrets.createImport)await secrets.createImport(key,encoded);
    else await secrets.setItem(key,encoded);
    assertCurrent?.();
    const readback = source==="created" && secrets.readInterruptedImport
      ? await secrets.readInterruptedImport(key) : await secrets.getItem(key);
    assertCurrent?.();
    if (readback === null) throw new WalletSecretRecoveryRequired();
    if (decodeSecret(readback,expected,3) !== secret || mnemonicEntropy!==undefined&&readback !== encoded) throw new Error("Protected Wallet key readback did not match the reviewed account");
    if (requireStored) await this.assertStoredAccount(expected,assertCurrent);
    await this.saveProtection({...protection,state:source === "created" ? "complete" : "protected"},assertCurrent);
  }

  private async cleanupLegacySecret(protection: SecretProtection, assertCurrent?: OperationGuard): Promise<void> {
    await this.assertStoredAccount(protection,assertCurrent);
    if (protection.source !== "created") {
      await this.storage.deleteItem(protection.source === "legacy-v1" ? LEGACY_IDENTITY_KEY : secretKey(protection.account));
      assertCurrent?.();
    }
    await this.saveProtection({...protection,state:"complete"},assertCurrent);
  }

  private async deleteAccountMaterial(account: string, assertCurrent?: OperationGuard, accountPublicKey?:string): Promise<void> {
    assertCurrent?.();
    const protection = accountPublicKey ? await this.readProtection({account,accountPublicKey},assertCurrent) : null;
    await this.secrets().deleteItem(authenticatedSecretKey(account));
    assertCurrent?.();
    await this.storage.deleteItem(secretKey(account));
    assertCurrent?.();
    if (protection?.source === "legacy-v1") {
      // This public marker was identity-verified by explicit v1 migration. Do not leave
      // its old unprotected copy behind after the user removes the migrated account.
      await this.storage.deleteItem(LEGACY_IDENTITY_KEY);
      assertCurrent?.();
    }
    await this.storage.deleteItem(protectionKey(account));
    assertCurrent?.();
  }

  private async readManifest(): Promise<WalletManifest> {
    const serialized = await this.storage.getItem(MANIFEST_KEY);
    return serialized === null ? emptyManifest() : this.decodeManifest(serialized);
  }

  private decodeManifest(serialized: string): WalletManifest {
    const value = parseObject(serialized, "Secure Wallet manifest");
    exactKeys(value, ["schemaVersion", "selectedAccountId", "accounts"], "Secure Wallet manifest");
    if (value.schemaVersion !== 2 || !(value.selectedAccountId === null || typeof value.selectedAccountId === "string") || !Array.isArray(value.accounts) || value.accounts.length > 20) throw new Error("Secure Wallet manifest is invalid");
    const accounts = value.accounts.map((raw, index) => decodeAccount(raw, index));
    if (new Set(accounts.map((item) => item.account)).size !== accounts.length) throw new Error("Secure Wallet manifest contains duplicate accounts");
    const sorted = sortAccounts(accounts);
    if (JSON.stringify(accounts) !== JSON.stringify(sorted)) throw new Error("Secure Wallet manifest account order is not deterministic");
    if (value.selectedAccountId !== null && !accounts.some((item) => item.account === value.selectedAccountId)) throw new Error("Secure Wallet manifest selected account is missing");
    return freezeManifest({ schemaVersion: 2, selectedAccountId: value.selectedAccountId, accounts });
  }

  private async readDeletionJournal(): Promise<PendingDeletion[]> {
    const raw = await this.storage.getItem(DELETION_JOURNAL_KEY);
    if (raw === null) return [];
    const value = parseObject(raw, "Wallet deletion journal");
    exactKeys(value, ["schemaVersion", "accounts"], "Wallet deletion journal");
    if (value.schemaVersion !== 1 || !Array.isArray(value.accounts) || value.accounts.length > 20) throw new Error("Wallet deletion journal is invalid");
    const accounts = value.accounts.map((item) => {
      if (!isObject(item)) throw new Error("Wallet deletion journal is invalid");
      exactKeys(item, ["account", "accountPublicKey"], "Wallet deletion journal entry");
      verifyPublicIdentity(item.account, item.accountPublicKey);
      return { account: item.account as string, accountPublicKey: item.accountPublicKey as string };
    });
    if (new Set(accounts.map((item) => item.account)).size !== accounts.length) throw new Error("Wallet deletion journal contains duplicate accounts");
    return accounts;
  }

  private async saveDeletionJournal(accounts: readonly PendingDeletion[], assertCurrent?: OperationGuard): Promise<void> {
    if (accounts.length > 20) throw new Error("Complete pending account removals before deleting another account");
    assertCurrent?.();
    const encoded = accounts.length ? JSON.stringify({ schemaVersion: 1, accounts: [...accounts].sort((a, b) => a.account.localeCompare(b.account)) }) : null;
    if (encoded === null) await this.storage.deleteItem(DELETION_JOURNAL_KEY);
    else await this.storage.setItem(DELETION_JOURNAL_KEY, encoded);
    assertCurrent?.();
    // Confirm both intent/progress writes and the final deletion. A resolved
    // call alone cannot authorize further key cleanup or a successful return.
    // This is readback under the existing mutation queue, not cross-process CAS.
    const readback = await this.storage.getItem(DELETION_JOURNAL_KEY);
    assertCurrent?.();
    if (readback !== encoded) throw new Error("Wallet deletion journal readback did not match the reviewed removal. Preserve Wallet data and retry the original removal explicitly.");
  }

  private mutate<T>(operation: () => Promise<T>): Promise<T> {
    const previous = mutationQueues.get(this.storage) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(operation);
    mutationQueues.set(this.storage, next);
    return next;
  }

  private async replaceManifest(_current: WalletManifest, next: {schemaVersion:2;selectedAccountId:string|null;accounts:readonly WalletAccount[]}): Promise<WalletManifest> {
    const manifest = freezeManifest(next);
    await this.saveManifest(manifest);
    return manifest;
  }

  private async saveManifest(manifest: WalletManifest, assertCurrent?: OperationGuard): Promise<void> {
    assertCurrent?.();
    const encoded = JSON.stringify(manifest);
    await this.storage.setItem(MANIFEST_KEY, encoded);
    assertCurrent?.();
    // A resolved storage write is not proof that the reviewed inventory was
    // retained. Verify it before reporting success or deleting original keys.
    // On failure keep all original/replacement secret and recovery material;
    // blind rollback could overwrite a newer inventory from another reader.
    const readback = await this.storage.getItem(MANIFEST_KEY);
    assertCurrent?.();
    if (readback !== encoded) throw new Error("Wallet manifest readback did not match the reviewed account inventory. Preserve Wallet data and reload it before continuing.");
  }
}

export function emptyManifest(): WalletManifest { return freezeManifest({ schemaVersion: 2, selectedAccountId: null, accounts: [] }); }
function secretKey(account: string) { return `${SECRET_PREFIX}${account}`; }
function authenticatedSecretKey(account: string) { return `${AUTHENTICATED_SECRET_PREFIX}${account}`; }
function protectionKey(account: string) { return `${PROTECTION_PREFIX}${account}`; }
function publicIdentity(value: Pick<WalletAccount,"account"|"accountPublicKey">) { return {account:value.account,accountPublicKey:value.accountPublicKey}; }
function encodeSecret(account: string, secretHex: string, schemaVersion: 2|3) { walletIdentity(secretHex); return JSON.stringify({ schemaVersion, account, secretHex }); }
// Schema 4 stays in the existing cipher-bound authenticated namespace. Entropy
// is NOT a public manifest field or an ordinary-storage side record. Old clients
// reject the new record instead of silently discarding recovery material.
function encodeMnemonicSecret(account: string, secretHex: string, entropyHex: string) {
  const material=mobileMnemonicFromEntropy(entropyHex);
  if(material.account!==account||material.secretHex!==secretHex)throw new Error("Mnemonic custody failed account verification");
  return JSON.stringify({schemaVersion:4,account,secretHex,entropyHex,derivationPath:MNEMONIC_ACCOUNT_PATH});
}
function decodeSecret(serialized: string, expected: Pick<WalletAccount,"account"|"accountPublicKey">, schemaVersion: 2|3): string {
  const value = parseObject(serialized,"Secure Wallet account record");
  const mnemonic=schemaVersion===3&&value.schemaVersion===4;
  exactKeys(value,mnemonic?["schemaVersion","account","secretHex","entropyHex","derivationPath"]:["schemaVersion","account","secretHex"],"Secure Wallet account record");
  if ((!mnemonic&&value.schemaVersion !== schemaVersion) || value.account !== expected.account || typeof value.secretHex !== "string") throw new Error("Secure Wallet account record is invalid");
  if(mnemonic){const material=mobileMnemonicFromEntropy(value.entropyHex as string);if(value.derivationPath!==MNEMONIC_ACCOUNT_PATH||material.secretHex!==value.secretHex||material.account!==expected.account)throw new Error("Mnemonic custody failed account verification");}
  const identity = walletIdentity(value.secretHex);
  if (identity.account !== expected.account || identity.accountPublicKey !== expected.accountPublicKey) throw new Error("Secure Wallet account record failed account verification");
  return value.secretHex;
}
function freezeManifest(value: {schemaVersion:2;selectedAccountId:string|null;accounts:readonly WalletAccount[]}): WalletManifest {
  const accounts = Object.freeze(sortAccounts(value.accounts).map((item) => Object.freeze({ ...item })));
  return Object.freeze({ schemaVersion: 2, selectedAccountId: value.selectedAccountId, accounts });
}
function sortAccounts(accounts: readonly WalletAccount[]): WalletAccount[] { return [...accounts].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.account.localeCompare(b.account)); }
function decodeAccount(raw: unknown, index: number): WalletAccount {
  if (!isObject(raw)) throw new Error(`Secure Wallet account ${index} is invalid`);
  exactKeys(raw, ["account", "accountPublicKey", "label", "createdAt", "backupConfirmed"], `Secure Wallet account ${index}`);
  if (typeof raw.account !== "string" || !/^ynx1[023456789acdefghjklmnpqrstuvwxyz]{38}$/.test(raw.account) || typeof raw.accountPublicKey !== "string" || !/^(02|03)[0-9a-f]{64}$/.test(raw.accountPublicKey) || typeof raw.backupConfirmed !== "boolean") throw new Error(`Secure Wallet account ${index} is invalid`);
  verifyPublicIdentity(raw.account, raw.accountPublicKey);
  return Object.freeze({ account: raw.account, accountPublicKey: raw.accountPublicKey, label: validLabel(raw.label), createdAt: validTime(raw.createdAt), backupConfirmed: raw.backupConfirmed });
}
function verifyPublicIdentity(account: unknown, publicKey: unknown): void {
  try {
    if (typeof account !== "string" || typeof publicKey !== "string" || !/^(02|03)[0-9a-f]{64}$/.test(publicKey) || walletIdentityFromPublicKey(publicKey) !== account) throw new Error("mismatch");
  } catch { throw new Error("Wallet public account identity failed verification"); }
}
function validLabel(value: unknown): string { if (typeof value !== "string" || value.trim() !== value || value.length < 1 || value.length > 40) throw new Error("Account label must contain 1 to 40 characters"); return value; }
function validTime(value: unknown): string { if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) || new Date(value).toISOString() !== value) throw new Error("Account time is invalid"); return value; }
function parseObject(serialized: string, label: string): Record<string, unknown> { let value: unknown; try { value = JSON.parse(serialized); } catch { throw new Error(`${label} is unreadable`); } if (!isObject(value)) throw new Error(`${label} is invalid`); return value; }
function isObject(value: unknown): value is Record<string, any> { return typeof value === "object" && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype; }
function exactKeys(value: Record<string, unknown>, keys: readonly string[], label: string) { if (Object.keys(value).sort().join(",") !== [...keys].sort().join(",")) throw new Error(`${label} has unknown or missing fields`); }
