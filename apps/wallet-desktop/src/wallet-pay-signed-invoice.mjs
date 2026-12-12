// Desktop parser for the original signed invoice wire and signer policy.
// Uses strict Ed25519 verification consistent with the Native Wallet verifier.
import { ed25519 } from "@noble/curves/ed25519";
import "./wallet-auth-contract.mjs";
import { evmAddressFromYNX, ynxAddressFromEVM } from "@ynx-chain/wallet-auth";
export class SignedPayInvoiceError extends Error {
    code;
    constructor(code) {
        super(code);
        this.code = code;
        this.name = "SignedPayInvoiceError";
    }
}
const fail = (code = "PAY_SIGNED_INVOICE_INVALID") => { throw new SignedPayInvoiceError(code); };
const object = (v) => !!v && typeof v === "object" && !Array.isArray(v);
function text(v, max = 128) { if (typeof v !== "string" || !v || v.trim() !== v || v.length > max || /[|\x00-\x1f\x7f]/.test(v))
    return fail(); return v; }
function natural(v, positive = false) { if (typeof v !== "number" || !Number.isSafeInteger(v) || v < (positive ? 1 : 0))
    return fail(); return v; }
function hash(v, size) { const value = text(v, size); if (!new RegExp(`^[a-f0-9]{${size}}$`).test(value))
    return fail(); return value; }
function date(v) {
    const value = text(v, 40), match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d{1,9})?(Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
    if (!match) return fail();
    const local = Date.parse(match[1] + "Z");
    if (!Number.isFinite(local) || new Date(local).toISOString().slice(0, 19) !== match[1]) return fail();
    if (match[3] === "Z") return value;
    const hours = Number(match[5]), minutes = Number(match[6]);
    if (hours > 23 || minutes > 59) return fail();
    const utc = new Date(local - (match[4] === "+" ? 1 : -1) * (hours * 60 + minutes) * 60_000).toISOString();
    if (!/^\d{4}-/.test(utc)) return fail();
    const digits = (match[2] ?? "").slice(1).replace(/0+$/, "");
    return utc.slice(0, 19) + (digits ? "." + digits : "") + "Z";
}
function patterned(v, pattern) { const value = text(v); if (!pattern.test(value))
    return fail(); return value; }
const invoiceID = (v) => patterned(v, /^inv_[a-f0-9]{20}$/);
function fee(v) { if (!object(v) || v.version !== 1)
    return fail(); return Object.freeze({ networkFee: natural(v.networkFee), providerCost: natural(v.providerCost), protocolFee: natural(v.protocolFee), burn: natural(v.burn), treasury: natural(v.treasury), merchantNet: natural(v.merchantNet, true), sponsorCost: natural(v.sponsorCost), userRebate: natural(v.userRebate), source: text(v.source), asOf: date(v.asOf), version: 1 }); }
/** Exact original Pay signature material at 53eb677c0e41d1ddf73d7faa105958181dc29236.
 * Status/settlement/description are not signed by this wire and are deliberately
 * NOT returned as trusted fields. Nothing here owns a key, session or outbox. */
export function parseSignedPayInvoice(value, expectedInvoiceID) {
    if (!object(value) || ![1, 2, 3, 4, 5].includes(Number(value.version)) || typeof value.version !== "number" || value.asset !== "YNXT" || value.network !== "ynx_6423-1" || value.fee !== 1 || value.signatureAlgorithm !== "ed25519")
        return fail();
    const version = value.version, id = invoiceID(value.id);
    if (id !== invoiceID(expectedInvoiceID))
        return fail("PAY_SIGNED_INVOICE_ID_MISMATCH");
    const payoutAddress = text(value.payoutAddress);
    try {
        if (ynxAddressFromEVM(evmAddressFromYNX(payoutAddress)) !== payoutAddress)
            return fail();
    }
    catch {
        return fail();
    }
    const amount = natural(value.amount, true);
    if (!Number.isSafeInteger(amount + 1))
        return fail();
    const fees = version >= 2 ? fee(value.feeBreakdown) : undefined;
    if (fees && (fees.networkFee !== 1 || fees.merchantNet !== amount))
        return fail("PAY_SIGNED_FEE_MISMATCH");
    // The original Go JSON wire omits a zero tip; its signature still binds
    // the numeric zero. Present null/undefined/malformed values remain invalid.
    const baseAmount = version >= 3 ? natural(value.baseAmount, true) : undefined, tipAmount = version >= 3 ? ('tipAmount' in value ? natural(value.tipAmount) : 0) : undefined;
    if (baseAmount !== undefined && tipAmount !== undefined && (baseAmount + tipAmount !== amount || tipAmount > baseAmount))
        return fail("PAY_SIGNED_TIP_MISMATCH");
    const createdAt = date(value.createdAt), expiresAt = date(value.expiresAt);
    if (Date.parse(expiresAt) <= Date.parse(createdAt))
        return fail();
    return Object.freeze({ version, id, centralInvoiceId: text(value.centralInvoiceId), intentId: text(value.intentId), merchantId: text(value.merchantId), merchantName: text(value.merchantName, 256), payoutAddress, amount, asset: "YNXT", network: "ynx_6423-1", fee: 1,
        ...(fees ? { feeBreakdown: fees } : {}), ...(baseAmount === undefined ? {} : { baseAmount, tipAmount: tipAmount }),
        ...(version === 4 ? { splitPaymentId: patterned(value.splitPaymentId, /^spl_[a-f0-9]{20}$/), splitShareId: patterned(value.splitShareId, /^shr_[a-f0-9]{16}$/) } : {}),
        ...(version === 5 ? { serviceBillId: patterned(value.serviceBillId, /^qbl_[a-f0-9]{20}$/), serviceEvidenceDigest: hash(value.serviceEvidenceDigest, 64) } : {}),
        ...(version === 4 || version === 5 ? { expectedPayerHash: hash(value.expectedPayerHash, 64) } : {}), createdAt, expiresAt, signature: hash(value.signature, 128), signatureKeyId: text(value.signatureKeyId), signingPublicKey: hash(value.signingPublicKey, 64), signatureAlgorithm: "ed25519" });
}
export function signedPayInvoiceMaterial(invoice) {
    const v = parseSignedPayInvoice(invoice, invoice.id), base = [String(v.version), v.id, v.centralInvoiceId, v.intentId, v.merchantId, v.merchantName, v.payoutAddress, String(v.amount), v.asset, v.network, String(v.fee)];
    const fees = v.feeBreakdown;
    const feeParts = fees ? [String(fees.networkFee), String(fees.providerCost), String(fees.protocolFee), String(fees.burn), String(fees.treasury), String(fees.merchantNet), String(fees.sponsorCost), String(fees.userRebate), fees.source, fees.asOf, String(fees.version)] : [];
    const tail = [v.expiresAt, v.createdAt, v.signatureKeyId, v.signingPublicKey, v.signatureAlgorithm];
    return [`YNX_PAY_INVOICE_V${v.version}`, ...base, ...feeParts, ...(v.version >= 3 ? [String(v.baseAmount), String(v.tipAmount)] : []), ...tail,
        ...(v.version === 4 ? [v.splitPaymentId, v.splitShareId, v.expectedPayerHash] : []), ...(v.version === 5 ? [v.serviceBillId, v.serviceEvidenceDigest, v.expectedPayerHash] : [])].join("|");
}
/** Policy MUST come from protected operator/provenance-verified release input,
 * never invoice, QR or merchant response. This result is signature-only: an
 * account-bound Pay session, current quote/status, review, original transfer and
 * settlement remain separate mandatory gates before any payment is possible. */
export function verifySignedPayInvoice(value, expectedInvoiceID, policy, guard, now = Date.now()) {
    guard();
    const invoice = parseSignedPayInvoice(value, expectedInvoiceID);
    if (!policy || typeof policy.resolve !== "function")
        return fail("PAY_SIGNED_TRUST_POLICY_REQUIRED");
    const signer = policy.resolve({ signatureKeyId: invoice.signatureKeyId, signingPublicKey: invoice.signingPublicKey, signatureAlgorithm: invoice.signatureAlgorithm, merchantId: invoice.merchantId });
    if (signer.keyId !== invoice.signatureKeyId || signer.publicKey !== invoice.signingPublicKey || signer.algorithm !== "ed25519")
        return fail("PAY_SIGNED_SIGNER_MISMATCH");
    let valid = false;
    try {
        valid = ed25519.verify(Buffer.from(invoice.signature, "hex"), Buffer.from(signedPayInvoiceMaterial(invoice)), Buffer.from(signer.publicKey, "hex"), {zip215:false});
    }
    catch { }
    if (!valid)
        return fail("PAY_SIGNED_SIGNATURE_INVALID");
    guard();
    if (!Number.isSafeInteger(now) || now < 0 || now > 8_640_000_000_000_000)
        return fail();
    return Object.freeze({ invoice, signatureVerified: true, checkedAt: new Date(now).toISOString(), quoteTimeCurrent: Date.parse(invoice.createdAt) <= now && now < Date.parse(invoice.expiresAt),
        paymentAuthorized: false, accountSessionVerified: false, settlementVerified: false, truthfulStatus: "pinned-merchant-signature-only-not-payment-authorization" });
}
