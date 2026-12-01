import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('macOS direct compiler and linker can run without process creation', { timeout: 30000 }, async t => {
  if (process.platform !== 'darwin') { t.skip('Requires macOS sandbox-exec and Apple toolchain'); return; }
  const toolRoot = '/Library/Developer/CommandLineTools/usr/bin', clang = join(toolRoot, 'clang'), clangxx = join(toolRoot, 'clang++'), linker = join(toolRoot, 'ld');
  try { await Promise.all([access(clang), access(clangxx), access(linker)]); } catch { t.skip('Command Line Tools are unavailable'); return; }
  const sdkResult = spawnSync('/usr/bin/xcrun', ['--sdk', 'macosx', '--show-sdk-path'], { encoding: 'utf8', timeout: 5000 });
  assert.equal(sdkResult.status, 0, sdkResult.stderr); const sdk = sdkResult.stdout.trim();
  assert.match(sdk, /^\/(?:Library\/Developer|Applications\/Xcode\.app\/Contents\/Developer)\/[A-Za-z0-9_./+-]+\.sdk$/);
  const root = await mkdtemp(join(tmpdir(), 'ynx nofork fixture ')), profile = '(version 1)(allow default)(deny process-fork)';
  const isolated = (exe, args) => {
    const result = spawnSync('/usr/bin/sandbox-exec', ['-p', profile, exe, ...args], { encoding: 'utf8', timeout: 15000 });
    assert.equal(result.status, 0, result.stderr || result.error?.message); return result;
  };
  const plan = (driver, args) => {
    const result = isolated(driver, ['-###', ...args]);
    const lines = result.stderr.split('\n').filter(line => /^\s*"/.test(line));
    assert.equal(lines.length, 1, result.stderr);
    return [...lines[0].matchAll(/"(?:\\.|[^"\\])*"/g)].map(match => JSON.parse(match[0]));
  };
  try {
    for (const cpp of [false, true]) {
      const source = join(root, cpp ? 'main file.cpp' : 'main file.c'), object = join(root, cpp ? 'cpp.o' : 'c.o'), binary = join(root, cpp ? 'cpp-bin' : 'c-bin'), driver = cpp ? clangxx : clang;
      await writeFile(source, cpp ? '#include <iostream>\nint main(){std::cout << "fixture-ok" << std::endl;}\n' : '#include <errno.h>\n#include <unistd.h>\n#include <stdio.h>\nint main(void){if(fork()!=-1||errno!=EPERM)return 1;puts("fixture-ok");return 0;}\n');
      const compile = plan(driver, ['-g', '-O0', '-isysroot', sdk, '-c', source, '-o', object]);
      assert.equal(compile[0], clang); assert.equal(compile[1], '-cc1'); isolated(compile[0], compile.slice(1));
      const link = plan(driver, ['-isysroot', sdk, object, '-o', binary]);
      assert.equal(link[0], linker); isolated(link[0], link.slice(1));
      assert.equal(isolated(binary, []).stdout, 'fixture-ok\n');
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
