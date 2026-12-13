// Shared pure review grammar. Importing this does not initialize a sender,
// a history codec, a provider or an application permissions service.
import {createHash} from 'node:crypto';
import {encodePQNativeTransfer} from '@ynx-chain/wallet-auth/pq-wallet-authorization';
const fail = code => { throw Object.assign(Error(code), {code}); };
export function exactData(value, fields, code = 'PQ_TRANSACTION_INPUT_INVALID') {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype) fail(code);
  const descriptors = Object.getOwnPropertyDescriptors(value), keys = Reflect.ownKeys(descriptors);
  if (keys.length !== fields.length || keys.some(key => !fields.includes(key) || !descriptors[key].enumerable || !Object.hasOwn(descriptors[key], 'value'))) fail(code);
}
const accountPattern = /^0x[0-9a-f]{40}$/, networkPattern = /^[0-9a-f]{64}$/;
export function networkBinding(account, networkId) {
  if (typeof account !== 'string' || !accountPattern.test(account) || typeof networkId !== 'string' || !networkPattern.test(networkId)) fail('PQ_TRANSACTION_NETWORK_BINDING');
}
export function bindTransfer(transfer, account, networkId) {
  networkBinding(account, networkId);
  const bytes = encodePQNativeTransfer(transfer);
  if (transfer.from !== account || transfer.chainId !== networkId || transfer.nativeChainId !== '6423' || transfer.fee !== '1') fail('PQ_TRANSACTION_NETWORK_BINDING');
  // This digest is correlation DATA only. The existing dual signer still signs
  // the complete canonical message, never this digest in place of that message.
  return Object.freeze({...transfer, intentSha256: createHash('sha256').update(bytes).digest('hex')});
}

/** Bind an original main pending review, before any keys or permission. */
export function pqTransferReviewBinding(request, {account, networkId}) {
  exactData(request, ['id', 'origin', 'method', 'params', 'createdAt', 'review']);
  if (typeof request.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(request.id) || request.origin !== 'ynx-wallet:local-pq' || request.method !== 'ynx_signPQNativeTransfer' || !Array.isArray(request.params) || request.params.length !== 0) fail('PQ_TRANSACTION_REVIEW_BINDING');
  const r = request.review;
  exactData(r, ['title','account','chainId','nativeChainId','from','to','amount','fee','nonce','policyRevision','expiresAt','warning']);
  if (r.account !== account || typeof r.policyRevision !== 'string' || !/^[1-9][0-9]*$/.test(r.policyRevision)) fail('PQ_TRANSACTION_REVIEW_BINDING');
  for (const time of [request.createdAt, r.expiresAt]) if (typeof time !== 'string' || !Number.isFinite(Date.parse(time)) || new Date(time).toISOString() !== time) fail('PQ_TRANSACTION_REVIEW_BINDING');
  if (request.createdAt >= r.expiresAt) fail('PQ_TRANSACTION_REVIEW_BINDING');
  const transfer = bindTransfer(Object.fromEntries(['chainId','nativeChainId','from','to','amount','fee','nonce'].map(key => [key,r[key]])), account, networkId);
  return Object.freeze({operationId: request.id, account, ...transfer, policyRevision:r.policyRevision, createdAt:request.createdAt, expiresAt:r.expiresAt});
}
