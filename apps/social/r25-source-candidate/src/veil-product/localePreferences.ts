import {VEIL_PRODUCT_LOCALES, type VeilLocale} from './copy';

export const VEIL_LOCALE_KEY = 'ynx.social.veil-product.locale.v1';
export interface VeilLocaleStorage {
  read(key: string): Promise<string | null>;
  write(key: string, value: string): Promise<void>;
}

/** This namespace stores only an explicit supported language preference, never product data. */
export function createLocalePreferences(storage: VeilLocaleStorage) {
  let pending: Promise<void> = Promise.resolve();
  let unconfirmed = false;
  let firstFailure: unknown;
  let selected: VeilLocale | null = null;
  return Object.freeze({
    hasUnconfirmedWrite: () => unconfirmed,
    getFirstWriteFailure: () => firstFailure,
    selectedLocale: () => selected,
    async read(): Promise<VeilLocale | null> {
      // A remount can read while the previous screen's explicit choice is
      // still being written. Observe the queued writes before restoring.
      let observed: Promise<void>;
      do { observed = pending; await observed.catch(() => {}); } while (observed !== pending);
      if (unconfirmed) throw firstFailure;
      const value = await storage.read(VEIL_LOCALE_KEY);
      return VEIL_PRODUCT_LOCALES.includes(value as VeilLocale) ? value as VeilLocale : null;
    },
    write(value: VeilLocale): Promise<void> {
      if (!VEIL_PRODUCT_LOCALES.includes(value)) return Promise.reject(new TypeError('VEIL_PRODUCT_LOCALE_INVALID'));
      selected = value;
      const next = pending.catch(() => {}).then(async () => {
        if (unconfirmed) throw firstFailure;
        try { await storage.write(VEIL_LOCALE_KEY, value); }
        catch (error) { unconfirmed = true; firstFailure = error; throw error; }
      });
      pending = next;
      return next;
    },
  });
}
