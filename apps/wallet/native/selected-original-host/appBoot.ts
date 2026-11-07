import {initializePQNativeHost} from './runtime';

// Normal application entry, once per JS module lifetime. An unavailable
// matching Native image stays an explicit disabled PQ state; it never falls
// back to classic accounts, JS keys or another NativeModules/cache installer.
export const pqNativeBootStatus=initializePQNativeHost();

// Actual Native module teardown still owns its worker and retained UI debts.
// Do not register global App retirement against background or project close.
