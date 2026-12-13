// Service-side readback only. The caller is the original Auth process, not
// the renderer or a callback URL. The daemon retains ownership of its lease.
import {createHash} from 'node:crypto';
import registry from '../../../../../packages/wallet-auth/product-session-registry.json' with {type:'json'};
import {canonicalJSON,exactFields} from '../../../../../packages/wallet-auth/src/canonical.js';
import {evmAddressFromYNX} from '../../../../../packages/wallet-auth/src/crypto.js';
import {parseProductSessionRequest,parseProductSession,productSessionRequestDigest}
  from '../../../../../packages/wallet-auth/src/product-session-v2.js';
import {inspectProductSessionDeviceRegistrationOriginalV4Data}
  from '../../../../../packages/wallet-auth/src/product-session-device-registration-v4.js';
import {parseProductSessionRegistry,productPlatformBinding} from '../../../../../packages/wallet-auth/src/product-session-registry.js';
import {PRODUCT_SESSION_DEVICE_V4_EXPECTED_FIELDS} from '../../../../../packages/wallet-auth/src/product-session-device-v4.js';
import {inspectStoredProductSessionV4IssueOriginalDATA} from '../../../../../packages/wallet-auth/src/product-session-pq-v4-codec.js';

const application = ['productId','clientId','platform','applicationId','bundleId','packageId','origin','callback'];
const networkId = '16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f';
const registryDigest = '3a14a20e835778b1baa690367256d5dff0a6457df20571a1a6042845a7dfed68';
const digest = text => createHash('sha256').update(text).digest('hex');
const fail = code => {throw Object.assign(Error(code), {code, retryAuthorized:false});};
function canonicalOriginal(raw, max) {
  if (typeof raw !== 'string' || !raw.length || raw.length > max ||
      Buffer.byteLength(raw) > max || !raw.isWellFormed()) fail('WALLET_CURRENT_ORIGINAL_REQUIRED');
  let value;
  try { value = JSON.parse(raw); } catch { fail('WALLET_CURRENT_ORIGINAL_INVALID'); }
  if (canonicalJSON(value) !== raw) fail('WALLET_CURRENT_ORIGINAL_INVALID');
  return value;
}

// Parse only the independently selected server tuple. Never derive the caller's
// selection from an incoming callback, an account label or a submission result.
function selection(raw) {
  const expected = canonicalOriginal(raw, 16384);
  exactFields(expected, PRODUCT_SESSION_DEVICE_V4_EXPECTED_FIELDS, 'Wallet V4 current selection');
  const binding = productPlatformBinding(registry, 'wallet', 'macos');
  if (digest(canonicalJSON(parseProductSessionRegistry(registry))) !== registryDigest ||
      digest(canonicalJSON(registry)) !== registryDigest ||
      application.some(k => binding[k] !== expected[k])) fail('WALLET_CURRENT_CLIENT_SCOPE');
  const hex = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
  const positive = v => typeof v === 'string' && /^[1-9][0-9]{0,19}$/.test(v) && BigInt(v) < (1n<<64n);
  if (typeof expected.account !== 'string' || evmAddressFromYNX(expected.account) !== expected.canonicalOwner ||
      !hex(expected.sessionBinding) || !hex(expected.registrationDigest) || expected.networkId !== networkId ||
      !positive(expected.generation) || !positive(expected.revision) ||
      typeof expected.registrationId !== 'string' ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(expected.registrationId) ||
      typeof expected.deviceId !== 'string' || !/^[A-Za-z0-9._:-]{8,128}$/.test(expected.deviceId))
    fail('WALLET_CURRENT_SELECTION');
  return Object.freeze(expected);
}

function inspect(expected, issueRaw) {
  const input = canonicalOriginal(issueRaw, 2097152);
  const history = inspectStoredProductSessionV4IssueOriginalDATA(registry, input);
  if (history.signatureVerified !== true || history.registrationPoPVerified !== true ||
      history.deviceCompletionVerified !== true || history.accountApprovalsVerified !== 2 ||
      history.historical !== true || history.dataOnly !== true || history.authorized !== false)
    fail('WALLET_CURRENT_ISSUE_MATH');
  const {session, registration} = history;
  for (const k of [...application, 'deviceId']) {
    if (registration[k] !== expected[k] || [history.pairRequest, history.request, session]
      .some(row => row[k] !== expected[k])) fail('WALLET_CURRENT_ISSUE_DEVICE');
  }
  for (const k of ['networkId','canonicalOwner','generation','registrationId','revision'])
    if (registration[k] !== expected[k]) fail('WALLET_CURRENT_ISSUE_REGISTRATION');
  if (history.registrationDigest !== expected.registrationDigest || registration.revokedAt !== null ||
      session.sessionBinding !== expected.sessionBinding || session.account !== expected.account ||
      session.deviceRegistrationDigest !== expected.registrationDigest ||
      session.accountAuthorization.networkId !== expected.networkId ||
      session.accountAuthorization.canonicalOwner !== expected.canonicalOwner ||
      canonicalJSON(session.scopes) !== canonicalJSON(['account:read']))
    fail('WALLET_CURRENT_ISSUE_BINDING');
  return history;
}

const boundaries = Object.freeze({
  dataOnly:true, authorized:false, newSession:false, nativeAdmission:false, sourceAdmission:false,
  transactionAuthorized:false, revocationAuthorized:false, retryAuthorized:false,
});

export function inspectWalletIssueHistoryDATA(expectedRaw, issueRaw) {
  const history = inspect(selection(expectedRaw), issueRaw);
  return Object.freeze({...boundaries, historyVerified:true, currentObserved:false,
    pairOperationId:history.pairOperationId, completeOperationId:history.completeOperationId});
}

// Only the original same-instance daemon startup reference can obtain the
// provider. The server's own readCurrent also verifies the retained PAIR and
// COMPLETE history, current policy, local revocations and global device head.
async function originalProvider(reference) {
  const launcher = await import('../../../../../packages/wallet-auth/scripts/original-device-v4-server-current-launcher.mjs');
  const provider = () => {
    const source = launcher.originalDeviceV4ServerCurrentHostOptions(reference).deviceCurrent;
    if (!source) fail('WALLET_CURRENT_NOT_SUPPLIED');
    return source;
  };
  const source = provider();
  return {source,provider};
}

async function observe({source,provider}, expected, abortContext, verify) {
  if (provider() !== source) fail('WALLET_CURRENT_CHANGED');
  const held = await source.readCurrent(expected, abortContext);
  const current = async () => {
    if (provider() !== source || await source.assertCurrent(held, abortContext) !== undefined ||
        provider() !== source) fail('WALLET_CURRENT_CHANGED');
  };
  await current();
  const sessionOriginal = source.readSessionOriginal(held);
  const registrationOriginal = source.readRegistrationOriginal(held);
  verify(sessionOriginal, registrationOriginal);
  await current();
  if (source.readSessionOriginal(held) !== sessionOriginal ||
      !Buffer.from(source.readRegistrationOriginal(held)).equals(Buffer.from(registrationOriginal)))
    fail('WALLET_CURRENT_ORIGINAL_CHANGED');
}

export async function readWalletCurrentDATA(reference, expectedRaw, issueRaw, abortContext) {
  const owner = await originalProvider(reference);
  const expected = selection(expectedRaw);
  const history = inspect(expected, issueRaw);
  await observe(owner, expected, abortContext, (session, registration) => {
    if (session !== history.originals.sessionOriginal ||
        !Buffer.from(registration).equals(Buffer.from(history.registrationOriginal)))
      fail('WALLET_CURRENT_ORIGINAL_CHANGED');
  });
  return Object.freeze({...boundaries, historyVerified:true, currentObserved:true,
    pairOperationId:history.pairOperationId, completeOperationId:history.completeOperationId});
}

// This lookup is private to the original Auth process. Resolve expectedRaw
// independently from that process's retained operation, NEVER from a URL.
// The current provider loads the PAIR and COMPLETE rows in its own actor.
export async function readWalletRequestCurrentDATA(reference, expectedRaw, requestOriginal,
    requestDigest, abortContext) {
  const expected = selection(expectedRaw);
  const at = new Date();
  const request = parseProductSessionRequest(registry,canonicalOriginal(requestOriginal,16384),at);
  if (request.version !== '4' || request.issuedAt > at.toISOString() ||
      requestOriginal !== canonicalJSON(request) ||
      productSessionRequestDigest(registry,request,at) !== requestDigest ||
      canonicalJSON(request.scopes) !== canonicalJSON(['account:read']) ||
      [...application,'deviceId'].some(k => request[k] !== expected[k]) ||
      request.deviceRegistrationId !== expected.registrationId ||
      request.deviceRegistrationRevision !== expected.revision ||
      request.deviceRegistrationDigest !== expected.registrationDigest)
    fail('WALLET_CURRENT_REQUEST_CHANGED');
  const owner = await originalProvider(reference);
  let expires;
  await observe(owner,expected,abortContext,(sessionOriginal,registrationOriginal) => {
    const session = parseProductSession(canonicalOriginal(sessionOriginal,16384));
    const {record,registrationDigest} =
      inspectProductSessionDeviceRegistrationOriginalV4Data(registrationOriginal);
    if (canonicalJSON(session) !== sessionOriginal || session.version !== '4' ||
        session.requestDigest !== requestDigest || session.sessionBinding !== expected.sessionBinding ||
        session.account !== expected.account || session.chainId !== request.chainId ||
        session.nonce !== request.nonce || session.state !== request.state ||
        session.accountAuthorization.networkId !== networkId ||
        session.accountAuthorization.canonicalOwner !== expected.canonicalOwner ||
        session.deviceRegistrationDigest !== expected.registrationDigest ||
        session.deviceRegistrationId !== expected.registrationId ||
        session.deviceRegistrationRevision !== expected.revision ||
        canonicalJSON(session.scopes) !== canonicalJSON(request.scopes) ||
        [...application,'deviceId'].some(k=>session[k]!==expected[k] || record[k]!==expected[k]) ||
        ['registrationId','generation','revision','networkId','canonicalOwner'].some(k=>record[k]!==expected[k]) ||
        record.revokedAt !== null || registrationDigest !== expected.registrationDigest ||
        request.issuedAt < record.registeredAt || request.expiresAt > record.expiresAt ||
        session.issuedAt < request.issuedAt || session.expiresAt > request.expiresAt)
      fail('WALLET_CURRENT_ORIGINAL_CHANGED');
    expires = Date.parse(session.expiresAt);
  });
  const now = Date.now();
  if (now < at.getTime() || !(now < expires)) fail('WALLET_CURRENT_CHANGED');
  return Object.freeze({...boundaries,currentObserved:true,originalRequestMatched:true});
}
