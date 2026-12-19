// These two provider reviews come through Main's WalletConnectRequestInbox.
// Its own earlier deadline (including a restored request) still retires the
// exact ID via onProviderRequestExpired. Do not start a new TTL at display.
const loginInboxLimitMs = 120_000;
function originalTime(value) {
  if (typeof value !== "string") return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value ? ms : NaN;
}
function loginDeadline(item, now) {
  const created = originalTime(item.createdAt);
  if (!Number.isFinite(created) || created > now) return NaN;
  const login = item.method === "ynx_requestCentralBrowserSignIn" ? item.review : item.review?.request;
  let end = Math.min(originalTime(login?.expiresAt), created + loginInboxLimitMs);
  if (Object.hasOwn(item, "expiresAt")) end = Math.min(end, originalTime(item.expiresAt));
  if (Object.hasOwn(item.request ?? {}, "expiresAt")) end = Math.min(end, originalTime(item.request.expiresAt));
  return end;
}

export class ApprovalReviewQueue {
  #items = [];
  #inFlight = null;
  constructor({ now = () => Date.now(), onChange = () => {} } = {}) {
    this.now = now;
    this.onChange = onChange;
  }
  clear() { this.#items = []; this.#inFlight = null; this.onChange(); }
  suspend() { this.sweep(); this.onChange(); }
  get current() { return this.#inFlight ?? this.#items[0] ?? null; }
  get busy() { return this.#inFlight !== null; }
  get count() { return this.#items.length; }
  // Read-only scoped UI count; no claim, decision or authority. Unassigned
  // requests stay distinct from requests known to belong to another account.
  summaryForAccount(account) {
    let matchingCount=0,unassignedCount=0;const now=this.now();
    const visible=this.#inFlight&&!this.#items.includes(this.#inFlight)?[...this.#items,this.#inFlight]:this.#items;
    for(const item of visible){if(item!==this.#inFlight&&item.expiresAt<=now)continue;const r=item.review?.review??item.review,owners=[...new Set([r?.account,r?.canonicalOwner].filter(x=>typeof x==='string'&&/^0x[a-f0-9]{40}$/.test(x)))],owner=owners.length===1?owners[0]:null;
      if(typeof owner==='string'&&/^0x[a-f0-9]{40}$/.test(owner)){if(owner===account)matchingCount++;}else unassignedCount++;
    }
    return Object.freeze({account,matchingCount,unassignedCount});
  }
  enqueue(type, review) {
    if (!review || !["authorization", "proposal", "provider"].includes(type) || !["string", "number"].includes(typeof review.id)) return false;
    const key = `${type}:${review.id}`;
    if (this.#items.some(item => item.key === key) || this.#inFlight?.key === key) return true;
    const now = this.now();
    let expiresAt;
    if (type === "provider" && (review.method === "ynx_requestCentralBrowserSignIn" || review.method === "ynx_requestProductSessionV2")) {
      expiresAt = loginDeadline(review, now);
      if (!Number.isFinite(expiresAt)) return false;
    } else {
      // Main's local PQ transfer carries its original review deadline nested
      // under review. Never extend it using the generic UI fallback.
      const localPQTransfer=type==='provider'&&review.origin==='ynx-wallet:local-pq'&&review.method==='ynx_signPQNativeTransfer';
      const expiry = Date.parse(localPQTransfer||review.method==='ynx_viewPQEthereumValue' ? review.review?.expiresAt ?? '' : review.expiresAt ?? review.request?.expiresAt ?? '');
      if(localPQTransfer&&(typeof review.review?.expiresAt!=='string'||!Number.isFinite(expiry)))return false;
      expiresAt = Number.isFinite(expiry) ? expiry : now + 300_000;
    }
    if (expiresAt <= now || this.#items.length >= 64) return false;
    this.#items.push(Object.freeze({ key, type, review, expiresAt }));
    this.onChange();
    return true;
  }
  begin(key) {
    this.sweep();
    if (this.busy || !this.current || this.current.key !== key) return null;
    this.#inFlight = this.current;
    this.onChange();
    return this.#inFlight;
  }
  refreshAuthorization(review) {
    const key = `authorization:${review.id}`;
    const index = this.#items.findIndex(item => item.key === key);
    if (index < 0 || this.#inFlight?.key === key || JSON.stringify(this.#items[index].review.request) !== JSON.stringify(review.request)) return false;
    this.#items[index] = Object.freeze({ ...this.#items[index], review });
    this.onChange();
    return true;
  }
  finish(key, { remove = true } = {}) {
    if (this.#inFlight?.key !== key) return false;
    if (remove) this.#items = this.#items.filter(item => item.key !== key);
    this.#inFlight = null;
    this.sweep();
    this.onChange();
    return true;
  }
  remove(type, id) {
    const key = `${type}:${id}`;
    const before = this.#items.length;
    this.#items = this.#items.filter(item => item.key !== key);
    if (this.#items.length !== before) this.onChange();
  }
  sweep() {
    const before = this.#items.length;
    this.#items = this.#items.filter(item => item.expiresAt > this.now());
    if (this.#items.length !== before) this.onChange();
  }
}
