// PUBLIC local IndexedDB/WebCrypto model; no browser installation or live Source.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createBrowserProductSessionClient } from '../src/product-session-browser.js';
import { ProductSessionGatewayFetchAdapter } from '../src/product-session-gateway-client.js';
import { browserEnvironment } from './helpers/browser-policy-public-model.mjs';

const registry = JSON.parse(readFileSync(new URL('../product-session-registry.json', import.meta.url), 'utf8'));
const expectedError = { code: 'ACCOUNT_POLICY_SOURCE_NOT_SUPPLIED' };

function fixture() {
  const model = browserEnvironment('https://social.ynxweb4.com');
  const effects = { gateway: 0, configuration: 0 };
  const unexpectedGateway = () => { effects.gateway++; throw Error('PUBLIC_UNEXPECTED_GATEWAY'); };
  const gateway = new ProductSessionGatewayFetchAdapter({
    endpoint: 'https://wallet-auth.ynxweb4.com', fetch: unexpectedGateway,
    walletInstalled: unexpectedGateway, schemeRegistered: unexpectedGateway, timeoutMs: 1000,
  });
  const config = {
    registry, productId: 'social', scopes: ['social.profile'],
    purpose: 'PUBLIC browser account policy refusal', gateway,
    environment: model.environment, clock: () => new Date('2026-10-18T00:00:00.000Z'),
  };
  return { model, effects, config };
}

function guardedConfig(f, descriptor, inherited) {
  const owner = {};
  Object.defineProperty(owner, 'accountPolicy', { configurable: true, ...descriptor });
  const config = inherited ? Object.create(Object.create(owner)) : owner;
  for (const key of [...Object.keys(f.config), 'finiteServiceSeconds']) {
    Object.defineProperty(config, key, {
      enumerable: true, configurable: true,
      get() { f.effects.configuration++; throw Error('PUBLIC_UNEXPECTED_CONFIGURATION_READ'); },
    });
  }
  return config;
}

function assertUntouched(f) {
  assert.deepEqual(f.effects, { gateway: 0, configuration: 0 });
  assert.deepEqual(f.model.counts, { open: 0, generateKey: 0, commits: 0, close: 0 });
  assert.equal(f.model.stores.size, 0);
}

test('every own or inherited accountPolicy value refuses before other configuration getters or effects', async () => {
  let portCalls = 0;
  const ports = { acquire() { portCalls++; }, verifyCompletion() { portCalls++; } };
  for (const inherited of [false, true]) {
    for (const value of [undefined, null, false, {}, ports]) {
      const f = fixture();
      await assert.rejects(createBrowserProductSessionClient(guardedConfig(f, { value }, inherited)), expectedError);
      assertUntouched(f);
    }
  }
  assert.equal(portCalls, 0);
});

test('own and inherited accountPolicy getters are never evaluated', async () => {
  let reads = 0;
  for (const inherited of [false, true]) {
    const f = fixture();
    const config = guardedConfig(f, {
      enumerable: true,
      get() { reads++; throw Error('PUBLIC_UNEXPECTED_POLICY_GETTER'); },
    }, inherited);
    await assert.rejects(createBrowserProductSessionClient(config), expectedError);
    assertUntouched(f);
  }
  assert.equal(reads, 0);
});

test('an accountPolicy proxy value refuses without executing any proxy trap', async () => {
  let traps = 0;
  const unexpected = () => { traps++; throw Error('PUBLIC_UNEXPECTED_POLICY_PROXY'); };
  const ports = new Proxy({}, {
    get: unexpected, has: unexpected, ownKeys: unexpected,
    getOwnPropertyDescriptor: unexpected, getPrototypeOf: unexpected,
  });
  for (const inherited of [false, true]) {
    const f = fixture();
    await assert.rejects(createBrowserProductSessionClient(guardedConfig(f, { value: ports }, inherited)), expectedError);
    assertUntouched(f);
  }
  assert.equal(traps, 0);
});

test('a configuration proxy hiding accountPolicy cannot make the factory read or forward the port', async () => {
  const f = fixture();
  let portReads = 0;
  const hidden = { ...f.config };
  Object.defineProperty(hidden, 'accountPolicy', {
    enumerable: true, configurable: true,
    get() { portReads++; throw Error('PUBLIC_HIDDEN_POLICY_READ'); },
  });
  const config = new Proxy(hidden, {
    has(target, key) { return key === 'accountPolicy' ? false : Reflect.has(target, key); },
    ownKeys(target) { return Reflect.ownKeys(target).filter(key => key !== 'accountPolicy'); },
    getOwnPropertyDescriptor(target, key) {
      return key === 'accountPolicy' ? undefined : Reflect.getOwnPropertyDescriptor(target, key);
    },
    get(target, key, receiver) { return Reflect.get(target, key, receiver); },
  });
  const adapter = await createBrowserProductSessionClient(config);
  try {
    assert.equal(typeof adapter.client.restore, 'function');
    assert.equal(adapter.capabilities.securityLevel, 'webcrypto-nonextractable');
    assert.equal(portReads, 0);
    assert.equal(f.effects.gateway, 0);
  } finally { adapter.close(); }
  assert.equal(portReads, 0);
});

test('absent accountPolicy preserves the same stored device and original state through close and reopen', async () => {
  const f = fixture();
  let first, reopened;
  try {
    first = await createBrowserProductSessionClient(f.config);
    const original = { id: first.device.id, key: first.device.key };
    const stateKey = `${first.client.storageKey}:return`;
    const retained = 'PUBLIC original return retained for reconciliation';
    await first.storage.set(stateKey, retained);
    first.close(); first = null;
    reopened = await createBrowserProductSessionClient(f.config);
    assert.deepEqual({ id: reopened.device.id, key: reopened.device.key }, original);
    assert.equal(await reopened.storage.get(stateKey), retained);
    assert.equal(f.model.counts.generateKey, 1);
    assert.equal(f.model.stores.get('devices').size, 1);
    assert.equal(f.model.stores.get('state').size, 1);
    assert.equal(reopened.capabilities.osProtected, false);
    assert.equal(reopened.capabilities.hardwareBacked, false);
    assert.equal(f.effects.gateway, 0);
  } finally { first?.close(); reopened?.close(); }
});
