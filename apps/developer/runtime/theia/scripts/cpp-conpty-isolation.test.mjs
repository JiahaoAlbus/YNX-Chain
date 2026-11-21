import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { transformConptyIsolation, transformConptyBuildConfig } from './cpp-conpty-isolation.mjs';
import { buildWindowsIsolatedConpty } from './build-windows-conpty-isolated.mjs';

test('the pinned ConPTY source creates the original target suspended and verifies its isolation before resume', async () => {
 const original = await readFile(new URL('../node_modules/node-pty/src/win/conpty.cc', import.meta.url), 'utf8');
 const source = transformConptyIsolation(original), begin = source.indexOf('fSuccess = !!CreateProcessW('), checked = source.indexOf('if (!ynx_same_isolated_token(piClient.hProcess))', begin), resumed = source.indexOf('ResumeThread(piClient.hThread)', checked), returned = source.indexOf('marshal.Set("pid"', resumed);
 assert.ok(begin > 0 && checked > begin && resumed > checked && returned > resumed);
 assert.match(source.slice(begin, checked), /CREATE_SUSPENDED/);
 assert.match(source, /TokenIsAppContainer/); assert.match(source, /TokenAppContainerSid/); assert.match(source, /EqualSid/); assert.match(source, /IsProcessInJob/);
 assert.match(source.slice(checked, resumed), /TerminateProcess\(piClient.hProcess/); assert.match(source, /previousSuspendCount != 1/);
 assert.throws(() => transformConptyIsolation(original + '\n'), /source changed/);
 const binding = await readFile(new URL('../node_modules/node-pty/binding.gyp', import.meta.url), 'utf8');
 assert.match(transformConptyBuildConfig(binding), /-ladvapi32/); assert.throws(() => transformConptyBuildConfig(binding + '\n'), /configuration changed/);
});
test('a non-Windows host cannot produce a Windows isolated ConPTY build', { skip: process.platform === 'win32' && process.arch === 'x64' }, async () => {
 await assert.rejects(buildWindowsIsolatedConpty({}), /Windows x64 producer/);
});
