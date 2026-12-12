import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { inspectRegistrationSources, compareRole } from '../check-native-registration-inputs.mjs';

const prefix = 'apps/wallet-desktop/native/';
const entry = prefix + 'original-auth-identity-node.mm';
const files = new Map([entry, prefix + 'original-product-device-v5-source-stage.inc.mm', prefix + 'original-device-registered-finalization-source.inc.mm']
  .map(path => [path, readFileSync(new URL('../../native/' + path.slice(prefix.length), import.meta.url), 'utf8')]));
const http = JSON.parse(readFileSync(new URL('../../native/http-v5-normal-build-inputs.json', import.meta.url)));
const inspect = (tu = files.get(entry)) => inspectRegistrationSources(p => p === entry ? tu : files.get(p) ?? '');
const selected = report => report.groups.filter(g => g.register.includes('ProductDevice'));

test('Wallet registers both original producers using their existing V4 Source prerequisites and HTTP V5 flags', () => {
  const report = inspect();
  const stages = selected(report);
  assert.equal(stages.length, 2);
  const tu = files.get(entry);
  for (const {register, missing} of stages) {
    assert.deepEqual(missing, []);
    const v5 = register.includes('V5');
    const macro = 'YNX_ORIGINAL_PRODUCT_DEVICE_' + (v5 ? 'V5_SOURCE_STAGE' : 'V4_REGISTERED_FINALIZATION_STAGE');
    const file = v5 ? 'original-product-device-v5-source-stage.inc.mm' : 'original-device-registered-finalization-source.inc.mm';
    const header = '#include "' + file + '"';
    const anchor = '#ifdef ' + macro;
    assert.ok(tu.indexOf(header) > tu.indexOf('#include "original-product-device-v4-source.inc.mm"'));
    assert.ok(tu.includes(anchor + '\n#ifndef YNX_ORIGINAL_PRODUCT_DEVICE_V4_SOURCE_STAGE\n#error '));
    assert.ok(tu.includes(anchor + '\n if(!' + register + '(env,exports))return nullptr;\n#endif'));
    const pin = http.files.find(row => row.path === prefix + file);
    assert.equal(createHash('sha256').update(files.get(pin.path)).digest('hex'), pin.sha256);
  }
  const role = compareRole(report, http.files, http.commands, 'path');
  assert.deepEqual(role.missingFlags, []);
  assert.ok(role.different.includes(entry)); // The prior HTTP V5 build cannot qualify this TU.
  assert.deepEqual(role.missing, ['packages/wallet-auth/native/pay_native_namespace_bootstrap.cpp', 'packages/wallet-auth/native/pay_native_stage.cpp']);
});

test('Removing or duplicating a registration prevents counting its declared producer as connected', () => {
  for (const {register, required} of selected(inspect())) {
    const call = register + '(env,exports)';
    for (const replacement of ['', call + call]) {
      const result = inspect(files.get(entry).replace(call, replacement));
      assert.deepEqual(selected(result).find(g => g.register === register).missing, required);
      assert.deepEqual(selected(result).find(g => g.register !== register).missing, []);
    }
  }
});

test('Only the node translation unit command may select a stage, and conflicting source rows fail the comparison', () => {
  const report = inspect();
  const flag = 'YNX_ORIGINAL_PRODUCT_DEVICE_V5_SOURCE_STAGE';
  const commands = http.commands.map(c => !c.argv.some(x => x.endsWith('/' + entry)) ? c :
    { argv: c.argv.filter(x => !x.includes(flag)) });
  const role = compareRole(report, [...report.inputs, report.inputs[0]], commands, 'path');
  assert.deepEqual(role.missingFlags, [flag]);
  assert.deepEqual(role.missing, [entry]);
});
