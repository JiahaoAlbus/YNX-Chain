import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {A, appSource, environment, settle, view} from './test-support.mjs';

const i18n = readFileSync(new URL('./i18n.js', import.meta.url), 'utf8');
const diagnostics = new Map([
  ['EXPIRED', /checkpoint has expired/],
  ['TRUST_CONTEXT_INVALID', /context failed validation/],
  ['TRUST_SOURCE_INVALID', /Restore the original files/],
  ['TRUST_CLOCK_UNAVAILABLE', /Check your system clock/],
  ['INVALID_PROOF_REQUEST', /complete original proof matching/],
]);

test('proof-file import keeps RPC_ONLY and shows the bound reason in every locale', async () => {
  const env = environment({source: i18n + '\n' + appSource});
  await settle();
  const locale = env.window.NetworkI18n;
  for (const [reason, instruction] of diagnostics) {
    const contents = '{ "proof" : 9007199254740993 }';
    env.node('proof-file').files = [{
      size: contents.length, name: 'public-proof.json',
      arrayBuffer: async () => new TextEncoder().encode(contents).buffer,
    }];
    const request = env.emit('proof-file', 'change');
    await settle();
    const lookup = env.take('/api/verify');
    assert.ok(lookup.options.body.endsWith('"proof":' + contents + '}'));
    lookup.resolve(view(A, 'RPC_ONLY', {reason, detail:'untrusted fixture text'}));
    await request;
    assert.match(env.node('meta-level').textContent, /RPC_ONLY/);
    for (const tag of locale.locales) {
      assert.equal(locale.setLocale(tag), true);
      env.client.rerenderLocale();
      const notice = env.node('notice').textContent;
      assert.equal(env.node('meta-reason').textContent, reason + ' · ' + notice);
      assert.doesNotMatch(notice, /untrusted fixture text/);
      if (tag === 'en') assert.match(notice, instruction);
    }
  }
});
