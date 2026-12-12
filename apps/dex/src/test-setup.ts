import "@testing-library/jest-dom/vitest";

// Node 24+ can expose a disabled localStorage global that shadows jsdom's
// storage. Keep test data in memory and isolate it with the existing clear().
const values = new Map<string, string>();
const storage: Storage = {
  get length() { return values.size; },
  clear() { values.clear(); },
  getItem(key) { return values.get(String(key)) ?? null; },
  key(index) { return Array.from(values.keys())[index] ?? null; },
  removeItem(key) { values.delete(String(key)); },
  setItem(key, value) { values.set(String(key), String(value)); },
};
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: storage,
});
