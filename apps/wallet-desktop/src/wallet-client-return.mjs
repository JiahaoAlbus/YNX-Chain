// Main-only, untrusted return data. No session mutation, token or network I/O.
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {types} from 'node:util';
import {
  canonicalJSON, createProductSessionReturnURL, inspectProductSessionReturnEnvelope,
  parseProductSessionRegistry, parseProductSessionRequest, productPlatformBinding,
  productSessionRequestDigest, WALLET_ROUTE_STATUS,
} from '@ynx-chain/wallet-auth';
import {inspectProductSessionDeviceRegistrationOriginalV4Data}
  from '@ynx-chain/wallet-auth/product-session-device-registration-v4';

const callback = 'ynxwallet://wallet-auth/callback';
// Same network as original-policy-supplier/operator-projection.mjs. A different
// deployment must review its own network AND product registration.
const networkId = '16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f';
const registryHash = '5f2ea2546573903d684c2d19f0b568185f043130e44d50e537612deeac579bb6';
const application = ['productId','clientId','platform','applicationId','bundleId','packageId','origin','callback'];
const fields = ['requestOriginal','requestDigest','registrationOriginal','account','networkId','assertCurrent'];
const result = (code, matched=false) => Object.freeze({
  code, matched, dataOnly:true, authorityGranted:false, transactionAuthorized:false,
  sessionCreated:false, retryAuthorized:false, outcomeUnknown:true,
});

// Reserve the entire authority, including malformed paths. Never fall through
// to an inbound Wallet authorization request or a different product handler.
export function isWalletClientReturn(raw) {
  if (typeof raw !== 'string') return false;
  try {
    const url = new URL(raw);
    return url.protocol === 'ynxwallet:' && url.hostname.toLowerCase() === 'wallet-auth';
  } catch { return false; }
}

function installedRegistry() {
  const bytes = readFileSync(new URL('../product-session-registry.json', import.meta.resolve('@ynx-chain/wallet-auth')));
  if (createHash('sha256').update(bytes).digest('hex') !== registryHash) return null;
  return parseProductSessionRegistry(JSON.parse(bytes));
}

function snapshot(pending) {
  if (!pending || typeof pending !== 'object' || types.isProxy(pending) ||
      ![null,Object.prototype].includes(Object.getPrototypeOf(pending)) ||
      Reflect.ownKeys(pending).length !== fields.length) return null;
  const saved = {};
  for (const key of fields) {
    const d = Object.getOwnPropertyDescriptor(pending,key);
    if (!d || typeof d.value !== (key === 'assertCurrent' ? 'function' : 'string')) return null;
    saved[key] = d.value;
  }
  return saved;
}

function current(pending, original) {
  try {
    const observed = original.assertCurrent.call(pending);
    if (types.isPromise(observed)) Promise.prototype.catch.call(observed, () => {});
    if (observed !== undefined) return false;
    const latest = snapshot(pending);
    return latest !== null && fields.every(key => latest[key] === original[key]);
  } catch { return false; }
}

function inspect(raw, original, registry, at) {
  const {requestOriginal, requestDigest, registrationOriginal, account} = original;
  if (original.networkId !== networkId || !/^0x[0-9a-f]{40}$/.test(account) ||
      Buffer.byteLength(requestOriginal) > 16384 || Buffer.byteLength(registrationOriginal) > 16384 ||
      !registrationOriginal.isWellFormed()) return null;
  const request = parseProductSessionRequest(registry,JSON.parse(requestOriginal),at);
  const binding = productPlatformBinding(registry,'wallet','macos');
  const {record,registrationDigest} =
    inspectProductSessionDeviceRegistrationOriginalV4Data(Buffer.from(registrationOriginal));
  if (request.version !== '4' || request.issuedAt > at.toISOString() ||
      canonicalJSON(request) !== requestOriginal || canonicalJSON(request.scopes) !== '["account:read"]' ||
      requestDigest !== productSessionRequestDigest(registry, request, at) ||
      request.callback !== callback || request.chainId !== 'ynx_6423-1' ||
      application.some(k => request[k] !== binding[k] || record[k] !== binding[k]) ||
      record.canonicalOwner !== account || record.networkId !== networkId ||
      record.registeredAt > request.issuedAt || record.expiresAt < request.expiresAt ||
      record.revokedAt !== null || record.deviceId !== request.deviceId ||
      record.registrationId !== request.deviceRegistrationId || record.revision !== request.deviceRegistrationRevision ||
      registrationDigest !== request.deviceRegistrationDigest) return null;
  const envelope = inspectProductSessionReturnEnvelope(registry,request,raw,at);
  if (envelope.status === WALLET_ROUTE_STATUS.USER_REJECTED &&
      createProductSessionReturnURL(registry,request,{result:'rejected',reason:'user_rejected'},at) === raw)
    return {code:'WALLET_CLIENT_REJECTION_REPORTED',matched:true,expires:Date.parse(request.expiresAt)};
  // A reference contains no approval, expiry or V4 retrieval proof. Preserve
  // UNKNOWN. Never send it to the V2 approval or P-256 completion handler.
  if (envelope.status === 'reference-unverified') {
    const url = new URL(callback);
    url.search = new URLSearchParams({result:'reference',reference:envelope.reference,
      nonce:request.nonce,state:request.state}).toString();
    if (url.href === raw) return {code:'WALLET_CLIENT_REFERENCE_UNKNOWN',matched:false,expires:Date.parse(request.expiresAt)};
  }
  return null;
}

// pending is an independently retained Main object. assertCurrent must throw
// synchronously on any change of owner, request, device, revocation or epoch.
export async function consumeWalletClientReturn(raw, pending) {
  const invalid = () => result('WALLET_CLIENT_RETURN_INVALID');
  if (!isWalletClientReturn(raw) || !raw.startsWith(callback+'?') || Buffer.byteLength(raw) > 4096)
    return invalid();
  const original = snapshot(pending);
  if (!original) return result('WALLET_CLIENT_ORIGINAL_REQUIRED');
  if (!current(pending, original)) return result('WALLET_CLIENT_NOT_CURRENT');
  let registry;
  try { registry = installedRegistry(); } catch {}
  if (!registry) return result('WALLET_CLIENT_REGISTRY_UNAVAILABLE');
  const at = new Date();
  let data;
  try { data = inspect(raw,original,registry,at); } catch { return invalid(); }
  if (!data) return invalid();
  await Promise.resolve();
  if (!current(pending,original)) return result('WALLET_CLIENT_NOT_CURRENT');
  const now = Date.now();
  if (now < at.getTime() || now >= data.expires) return invalid();
  return result(data.code,data.matched);
}
