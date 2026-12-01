import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { access, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { sandboxLaunch } from '../../workspace-agent/src/sandbox.mjs';
import { parseAppleClangJob } from '../src/apple-clang-job.mjs';

test('unsupported sandboxes cannot silently accept a no-fork request', () => {
  assert.throws(() => sandboxLaunch({ sandbox: { kind: 'linux-bubblewrap-prlimit' }, workspace: '/workspace', command: '/bin/true', denyProcessFork: true }), { code: 'sandbox_process_restriction_unavailable' });
});

test('compiler plans reject extra jobs, shell syntax and unexpected executables', () => {
  const parse = value => parseAppleClangJob(value, '/trusted/clang', '-cc1');
  assert.deepEqual(parse('version\n "/trusted/clang" "-cc1" "space \\\"quote\\\""\n'), ['-cc1', 'space "quote"']);
  for (const value of [' "/trusted/clang" "-cc1";echo unsafe', ' "/trusted/clang" "-cc1"\n "/other"', ' "/trusted/clang" "-cc1"\n /other job', ' "/other" "-cc1"', ' "/trusted/clang" "-unknown"']) assert.throws(() => parse(value));
});

test('macOS direct compiler and linker can run without process creation', { timeout: 30000 }, async t => {
  if (process.platform !== 'darwin') { t.skip('Requires macOS sandbox-exec and Apple toolchain'); return; }
  const toolRoot = '/Library/Developer/CommandLineTools/usr/bin', clang = join(toolRoot, 'clang'), clangxx = join(toolRoot, 'clang++'), linker = join(toolRoot, 'ld');
  try { await Promise.all([access(clang), access(clangxx), access(linker)]); } catch { t.skip('Command Line Tools are unavailable'); return; }
  const sdkResult = spawnSync('/usr/bin/xcrun', ['--sdk', 'macosx', '--show-sdk-path'], { encoding: 'utf8', timeout: 5000 });
  assert.equal(sdkResult.status, 0, sdkResult.stderr); const sdk = sdkResult.stdout.trim();
  assert.match(sdk, /^\/(?:Library\/Developer|Applications\/Xcode\.app\/Contents\/Developer)\/[A-Za-z0-9_./+-]+\.sdk$/);
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ynx nofork fixture ')));
  await mkdir(join(root, '.tmp'));
  await mkdir(join(root, '.ynx-build'));
  const isolated = (exe, args) => {
    const launch = sandboxLaunch({ sandbox: { kind: 'macos-sandbox-exec' }, workspace: root, command: exe, args, denyProcessFork: true });
    const result = spawnSync(launch.command, launch.args, { cwd: launch.cwd, env: launch.env, encoding: 'utf8', timeout: 15000 });
    assert.equal(result.status, 0, result.stderr || result.error?.message); return result;
  };
  const plan = (driver, args, executable, firstArgument) => {
    const result = isolated(driver, ['-###', ...args]);
    return parseAppleClangJob(result.stderr, executable, firstArgument);
  };
  try {
    for (const cpp of [false, true]) {
      const source = join(root, cpp ? 'main "file".cpp' : 'main file.c'), object = join(root, '.ynx-build', cpp ? 'cpp.o' : 'c.o'), binary = join(root, '.ynx-build', cpp ? 'cpp-bin' : 'c-bin'), driver = cpp ? clangxx : clang;
      await writeFile(source, cpp ? '#include <iostream>\nint main(){std::cout << "fixture-ok" << std::endl;}\n' : '#include <errno.h>\n#include <unistd.h>\n#include <spawn.h>\n#include <stdio.h>\nextern char **environ;\nint main(void){if(fork()!=-1||errno!=EPERM)return 1;pid_t p;char *args[]={"true",NULL};if(posix_spawn(&p,"/usr/bin/true",NULL,NULL,args,environ)!=EPERM)return 2;puts("fixture-ok");return 0;}\n');
      const compile = plan(driver, ['-g', '-O0', '-isysroot', sdk, '-c', source, '-o', object], clang, '-cc1');
      isolated(clang, compile);
      const link = plan(driver, ['-isysroot', sdk, object, '-o', binary], linker);
      isolated(linker, link);
      assert.equal(isolated(binary, []).stdout, 'fixture-ok\n');
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
