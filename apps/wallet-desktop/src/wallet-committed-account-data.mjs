// Chain a44d6ff288cfdcb5b02c02d472eb1bfbb70032ae HTTP DATA contract.
// This is not a Source, account authorization, finality proof, or transport.
const invalid = () => { throw Object.assign(Error('COMMITTED_ACCOUNT_OBSERVATION_INVALID'), { code: 'COMMITTED_ACCOUNT_OBSERVATION_INVALID' }); };
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) && !/^0{64}$/.test(value);
const owner = value => typeof value === 'string' && /^0x[a-f0-9]{40}$/.test(value);
function exact(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype || Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) invalid();
}
function uint(value, max) {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(value)) invalid();
  const n = BigInt(value); if (n > max) invalid(); return n;
}
const I64 = 9223372036854775807n, U64 = 18446744073709551615n;
// Scan before JSON.parse so duplicate decoded names cannot be overwritten.
export function parseAccountJSON(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > 65536) invalid();
  let at = 0;
  const space = () => { while (at < text.length && /[ \t\r\n]/.test(text[at])) at++; };
  const string = () => {
    const start = at; if (text[at++] !== '"') invalid();
    while (at < text.length) {
      const c = text.charCodeAt(at++); if (c < 32) invalid();
      if (c === 92) { if (at >= text.length) invalid(); at++; continue; }
      if (c === 34) { try { return JSON.parse(text.slice(start, at)); } catch { invalid(); } }
    }
    invalid();
  };
  const object = depth => {
    if (depth > 1 || text[at++] !== '{') invalid();
    const seen = new Set(); space();
    if (text[at] !== '}') for (;;) {
      space(); const key = string();
      if (seen.has(key) || ['__proto__', 'constructor', 'prototype'].includes(key)) invalid();
      seen.add(key); space(); if (text[at++] !== ':') invalid(); space();
      if (text[at] === '{') object(depth + 1);
      else if (text[at] === '"') string();
      else if (text.startsWith('true', at)) at += 4;
      else if (text.startsWith('false', at) || text.startsWith('null', at)) at += text[at] === 'f' ? 5 : 4;
      else invalid();
      space(); if (text[at] === '}') break; if (text[at++] !== ',') invalid();
    }
    if (text[at++] !== '}') invalid();
  };
  space(); object(0); space(); if (at !== text.length) invalid();
  try { return JSON.parse(text); } catch { invalid(); }
}

export function inspectCommittedAccountDATA({ status, text }, expected) {
  exact(expected, ['owner', 'nativeGenesisHash', 'cometGenesisSHA256', 'migrationStateHash']);
  if (!owner(expected.owner) || !digest(expected.nativeGenesisHash) || !digest(expected.cometGenesisSHA256) || !digest(expected.migrationStateHash)) invalid();
  if (status !== 200 || typeof text !== 'string' || Buffer.byteLength(text) > 16384) invalid();
  const value = parseAccountJSON(text);
  const absent = Object.hasOwn(value ?? {}, 'absent');
  exact(value, ['identity', 'owner', 'balance', 'nonce', ...(absent ? ['absent'] : [])]);
  const id = value.identity;
  exact(id, ['version', 'source', 'recordsView', 'hashAlgorithm', 'nativeChainId', 'nativeGenesisHash', 'cometChainId', 'cometGenesisSHA256', 'migrationStateHash', 'migrationHeight', 'initialHeight', 'currentStateHeight', 'currentStateAppHash']);
  if (id.version !== 'ynx-pq-wallet-identity-v1' || id.source !== 'configured-abci-bootstrap' || id.recordsView !== 'committed' || id.hashAlgorithm !== 'sha256' || id.nativeChainId !== '6423' || id.cometChainId !== 'ynx_6423-1' || value.owner !== expected.owner || id.nativeGenesisHash !== expected.nativeGenesisHash || id.cometGenesisSHA256 !== expected.cometGenesisSHA256 || id.migrationStateHash !== expected.migrationStateHash || !digest(id.currentStateAppHash)) invalid();
  const migration = uint(id.migrationHeight, I64 - 1n), initial = uint(id.initialHeight, I64), height = uint(id.currentStateHeight, I64 - 1n);
  if (initial !== migration + 1n || height === 0n || height < migration) invalid();
  if (absent) { if (value.absent !== true || value.balance !== null || value.nonce !== null) invalid(); }
  else { uint(value.balance, I64); uint(value.nonce, U64); }
  return Object.freeze({ owner: value.owner, balance: value.balance, nonce: value.nonce, accountAbsent: absent, stateHeight: id.currentStateHeight, stateAppHash: id.currentStateAppHash, source: 'configured-rpc', independentFinality: false, accountAuthorized: false, sourceAdmission: false });
}
