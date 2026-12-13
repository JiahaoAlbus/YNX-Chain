// Installed at the root of the approved profile runtime.
import {serve} from './apps/wallet-desktop/scripts/auth-service/transaction-profile/entry.mjs';
try{await serve();}catch{process.exitCode=1;}
