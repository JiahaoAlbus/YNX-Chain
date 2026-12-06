import { parsePaymentRecipientInput, type PaymentRecipient } from "../chain/paymentRequest";
import { reviewWalletConnectQrPayload } from "../walletConnect/qr";
import {walletPayInvoiceID} from "../chain/walletPayInvoice";

export type WalletScanResult = Readonly<{kind:"payment";payment:PaymentRecipient}> | Readonly<{kind:"walletconnect";uri:string}> | Readonly<{kind:"invoice";invoiceID:string}>;
// Match the Desktop bare-reference policy: this is routing protection, not
// key validation. Explicit invoice links remain available for ambiguous IDs.
function ambiguousBareReference(value:string):boolean {
  return /^ynx1/i.test(value)||/^0x/i.test(value)||/^(?:[a-f0-9]{64}|[a-f0-9]{128})$/i.test(value)
    ||/^(?:xprv|tprv|yprv|zprv|Yprv|Zprv|uprv|vprv|Uprv|Vprv)[1-9A-HJ-NP-Za-km-z]{32,}$/.test(value)
    ||/^[5KL9c][1-9A-HJ-NP-Za-km-z]{50,51}$/.test(value)
    ||/^(?:bc1|tb1|bcrt1)[023456789acdefghjklmnpqrstuvwxyz]{14,}$/i.test(value)
    ||/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(value)
    ||/^[13mn2][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(value);
}
/** Classification only: never opens URLs, pairs, signs or broadcasts. */
export function parseWalletScan(value:unknown, at=new Date()):WalletScanResult {
  if(typeof value!=="string"||value.length>2048)throw new Error("INVALID_WALLET_QR");
  if(value.startsWith("wc:"))return Object.freeze({kind:"walletconnect",uri:reviewWalletConnectQrPayload(value,"ready",at)});
  try{return Object.freeze({kind:"payment",payment:parsePaymentRecipientInput(value)})}
  catch(error){
    if(ambiguousBareReference(value))throw error;
    return Object.freeze({kind:"invoice",invoiceID:walletPayInvoiceID(value)});
  }
}
