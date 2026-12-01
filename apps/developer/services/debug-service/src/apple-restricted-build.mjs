import { access, lstat, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { parseAppleClangJob } from './apple-clang-job.mjs';

const root = '/Library/Developer/CommandLineTools/usr/bin', clang = join(root, 'clang'), clangxx = join(root, 'clang++'), linker = join(root, 'ld');

// These checks reject user-writable toolchain locations. They do not pin an
// executable against replacement by a privileged system update.
async function verifyToolchain() {
  if (process.getuid?.() === 0) throw Error('A non-root Apple toolchain owner is required.');
  const paths = ['/', '/Library', '/Library/Developer', '/Library/Developer/CommandLineTools', '/Library/Developer/CommandLineTools/usr', root, clang, linker];
  for (const path of paths) {
    const info = await lstat(path);
    if (info.isSymbolicLink() || info.uid !== 0 || (info.mode & 0o022) || (path === clang || path === linker ? !info.isFile() : !info.isDirectory())) throw Error('Apple toolchain path is not protected.');
    try { await access(path, constants.W_OK); throw Error('Apple toolchain path is writable.'); }
    catch (error) { if (error.code !== 'EACCES' && error.code !== 'EPERM' && error.code !== 'EROFS') throw error; }
  }
  const alias = await lstat(clangxx);
  if (!alias.isSymbolicLink() || alias.uid !== 0 || await realpath(clangxx) !== clang) throw Error('Apple C++ driver alias is not protected.');
  await Promise.all([access(clang, constants.X_OK), access(linker, constants.X_OK)]);
}

export async function prepareRestrictedAppleBuild({ sandbox, workspace, language, source, program, platformArgs, createLaunch, run }) {
  try { await verifyToolchain(); }
  catch (cause) { throw Object.assign(new Error('The protected Apple Command Line Tools are unavailable.'), { code: 'debug_toolchain_unavailable', cause }); }
  const driver = language === 'c' ? clang : clangxx, object = join(workspace, '.ynx-build', 'debug-object.o');
  const launch = (command, args) => createLaunch({ sandbox, workspace, command, args, denyProcessFork: true });
  const perform = async (command, args) => {
    const result = await run(launch(command, args), 30_000);
    if (result.code !== 0) throw Object.assign(new Error('Debug build failed. The workspace is retained for recovery.'), { code: 'debug_build_failed', publicMessage: `Debug build failed. The workspace is retained for recovery:\n${result.output.slice(0, 32000)}` });
    return result.output;
  };
  const common = ['-isysroot', platformArgs[1]].filter(Boolean);
  if (platformArgs.length !== 2 || platformArgs[0] !== '-isysroot' || common.length !== 2) throw Object.assign(new Error('The Apple SDK could not be verified.'), { code: 'debug_toolchain_unavailable' });
  return async () => {
    const plan = await perform(driver, ['-###', language === 'c' ? '-std=c17' : '-std=c++20', ...common, '-g', '-O0', '-fno-omit-frame-pointer', '-c', source, '-o', object]);
    await perform(clang, parseAppleClangJob(plan, clang, '-cc1'));
    const linkPlan = await perform(driver, ['-###', ...common, object, '-o', program]);
    await perform(linker, parseAppleClangJob(linkPlan, linker));
  };
}
