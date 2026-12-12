import {
  canonicalJSON,createSignedPayPaymentResult,parseProductSession,verifyPayPaymentResult,
  type ProductSessionV2,type PayPaymentIntent,type PayPaymentResult,type createPayInvoiceSignerPolicy,
} from "@ynx-chain/wallet-auth";
type ProductSession = ReturnType<typeof parseProductSession>;
import type {WalletOperationLease} from "./operationLifecycle";
import {prepareNativeTransferWithBinding,type NativeTransferReview} from "./prepareNativeTransfer";
import type {NativeChainClient} from "../chain/nativeTransfer";
import type {NativeTransferPrepared} from "../chain/nativeTransferOutbox";
import type {WalletRepository} from "../storage/walletRepository";
import {verifyWalletPayQuote} from "../chain/walletPayQuote";
import type {SignedPayInvoice} from "../chain/walletPaySignedInvoice";
import {sha256} from "@noble/hashes/sha2.js";
import {bytesToHex} from "@noble/hashes/utils.js";

/** Supplied ONLY by A's protected, registered canonical authority adapter.
 * refresh must introspect actor/device/origin/revocation against that authority;
 * assertCurrent must invalidate on any actor/session/device/transport change.
 * Parsing a session, a bearer token, QR or identity-only connection is NOT an
 * implementation of this port. There is intentionally no default adapter. */
export type WalletPayAuthorityLease=Readonly<{
  session:ProductSession;
  assertCurrent:()=>void;
  refresh:()=>Promise<ProductSession>;
  /** Canonical business read/reservation for THIS actor, original intent digest
   * and request ID. Must reject paid/cancelled/expired invoices and conflicting
   * requests. Unsigned invoice status or session introspection alone is NOT
   * this capability. Exact server adapter/reservation contract remains A-owned. */
  verifyInvoicePayable:(invoice:SignedPayInvoice,intent:PayPaymentIntent)=>Promise<void>;
}>;
export type SignedPayTransferPrepared=Readonly<NativeTransferPrepared&{paymentResult:PayPaymentResult}>;
export class SignedPayAuthorityError extends Error{constructor(readonly code:string){super(code);this.name="SignedPayAuthorityError"}}
const fail=(code:string):never=>{throw new SignedPayAuthorityError(code)};
const approvedScopes=["account:read","pay:case:create","pay:settlement:submit"];

/** Structural narrowing of an ALREADY authority-verified full session. This
 * cannot authenticate a session or grant registration from persisted fields. */
export function assertSignedPaySessionBinding(captured:ProductSession,intent:PayPaymentIntent,account:string):asserts captured is ProductSessionV2{
  assertSignedPayProductSession(captured,account);
  if(captured.clientId!==intent.productClientId||captured.applicationId!==intent.bundleId||captured.sessionBinding!==intent.sessionBinding)
    return fail("PAY_CURRENT_SESSION_BINDING_MISMATCH");
  if(Date.parse(intent.quoteIssuedAt)<Date.parse(captured.issuedAt)||Date.parse(intent.quoteExpiresAt)>Date.parse(captured.expiresAt))
    return fail("PAY_QUOTE_EXCEEDS_SESSION_LIFETIME");
}
export function assertSignedPayProductSession(captured:ProductSession,account:string):asserts captured is ProductSessionV2{
  // The legacy Pay invoice/result contract is V2 only. Parsing a PQ V3 session
  // does not adapt its signing domain or grant this classical payment path.
  if(captured.version!=="2")return fail("PAY_SESSION_VERSION_UNSUPPORTED");
  if(captured.account!==account||captured.productId!=="pay"||captured.clientId!=="ynx-pay-v1"||captured.applicationId!=="com.ynxweb4.pay"||
    captured.origin!=="https://pay.ynxweb4.com"||captured.callback!=="ynxpay://wallet-auth/callback"||captured.serviceConsent||
    canonicalJSON([...captured.scopes].sort())!==canonicalJSON([...approvedScopes].sort())||
    Date.parse(captured.expiresAt)-Date.parse(captured.issuedAt)>180_000)
    return fail("PAY_CURRENT_SESSION_BINDING_MISMATCH");
}
export function assertSignedPayExpectedPayer(invoice:SignedPayInvoice,account:string){
  if(invoice.expectedPayerHash&&invoice.expectedPayerHash!==bytesToHex(sha256(new TextEncoder().encode(`YNX_PAY_EXPECTED_PAYER_V1|${account}`))))
    return fail("PAY_SIGNED_EXPECTED_PAYER_MISMATCH");
}

/** Explicit-review preparation only, called within the original outbox prepare
 * callback. Never broadcasts, settles, creates a session or returns a key. */
export async function prepareSignedPayTransfer(input:Readonly<{
  rawInvoice:unknown;rawIntent:unknown;reviewedIntentDigest:string;review:NativeTransferReview;
  policy:ReturnType<typeof createPayInvoiceSignerPolicy>;authority:WalletPayAuthorityLease|null;
  lease:WalletOperationLease;client:Pick<NativeChainClient,"account"|"requireDurabilityCapability">;
  repository:Pick<WalletRepository,"accountSecret">;authorize:()=>Promise<void>;now?:()=>number;
  /** Retain a verified public original before any late lease assertion.
   * This observer grants no key access or submission authority. */
  retainProduced?:(signed:SignedPayTransferPrepared)=>Promise<void>;
}>):Promise<SignedPayTransferPrepared>{
  const {lease,authority}=input,now=input.now??Date.now;
  lease.assert();if(!authority||typeof authority.refresh!=="function"||typeof authority.assertCurrent!=="function")return fail("PAY_CURRENT_AUTHORITY_REQUIRED");
  if(typeof authority.verifyInvoicePayable!=="function")return fail("PAY_CURRENT_BUSINESS_AUTHORITY_REQUIRED");
  const captured=parseProductSession(authority.session),snapshot=canonicalJSON(captured);
  const quote=verifyWalletPayQuote(input.rawInvoice,input.rawIntent,input.policy,()=>{lease.assert();authority.assertCurrent()},now());
  const review=Object.freeze({...input.review});
  if(input.reviewedIntentDigest!==quote.intentDigest||lease.account!==review.account||review.account!==captured.account||review.to!==quote.intent.payoutAddress||review.amount!==quote.intent.amount)
    return fail("PAY_EXPLICIT_REVIEW_MISMATCH");
  // Original Pay53eb service.go:375,910 domain/order. A signed V4/V5 payer
  // restriction is narrower than a matching session, never an authority grant.
  assertSignedPayExpectedPayer(quote.invoice,review.account);
  // Only the CURRENT approved three-scope/180s Pay policy. Never resurrect the
  // legacy five-scope contract, widen scopes, extend time or grant registration.
  assertSignedPaySessionBinding(captured,quote.intent,review.account);
  const guard=()=>{
    lease.assert();authority.assertCurrent();
    if(canonicalJSON(parseProductSession(authority.session))!==snapshot)return fail("PAY_CURRENT_SESSION_CHANGED");
    const at=now();
    if(!Number.isFinite(at)||at<Date.parse(captured.issuedAt)||at>=Date.parse(captured.expiresAt)||at>=Date.parse(quote.intent.quoteExpiresAt))
      return fail("PAY_CURRENT_AUTHORITY_EXPIRED");
  };
  const refresh=async()=>{guard();const fresh=await authority.refresh();guard();if(canonicalJSON(parseProductSession(fresh))!==snapshot)return fail("PAY_CURRENT_SESSION_CHANGED")};
  const payable=async()=>{guard();await authority.verifyInvoicePayable(quote.invoice,quote.intent);guard()};
  await refresh();await payable();
  const client={
    account:async(account:string)=>{await refresh();const result=await input.client.account(account);guard();await refresh();return result},
    requireDurabilityCapability:async()=>{await refresh();const result=await input.client.requireDurabilityCapability();guard();await refresh();return result},
  };
  return prepareNativeTransferWithBinding(review,lease,client,input.repository,async()=>{await refresh();await input.authorize();guard();await refresh()},guard,
    async(signed,secret,keyGuard)=>{
      // Re-introspect after the protected storage await, before a result is
      // signed. Both signatures use the same existing key read and lease.
      await refresh();await payable();keyGuard();
      const result=createSignedPayPaymentResult({accountSecret:secret,intent:quote.intent,transferPayload:signed.payload,issuedAt:new Date(now()).toISOString()},new Date(now()));
      const paymentResult=verifyPayPaymentResult(result,quote.intent,review.account,new Date(now()));
      if(paymentResult.transactionHash!==signed.hash||paymentResult.accountPublicKey!==review.accountPublicKey)return fail("PAY_SIGNED_RESULT_MISMATCH");
      const prepared=Object.freeze({...signed,paymentResult});
      if(input.retainProduced)await input.retainProduced(prepared);
      keyGuard();return prepared;
    });
}
