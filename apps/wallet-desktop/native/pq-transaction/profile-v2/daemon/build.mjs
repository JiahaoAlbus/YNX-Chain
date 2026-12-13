// Isolated Darwin C++ artifacts only. Never installs, provisions, signs or starts a daemon.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync,
         writeFileSync, constants } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const fail = reason => { throw new Error(reason); };
const cwd = dirname(dirname(fileURLToPath(import.meta.url)));
if (process.platform !== 'darwin' || process.arch !== 'arm64' || !process.getuid() ||
  process.getuid() !== process.geteuid()) fail('Requires unprivileged macOS arm64');
if (process.argv.length !== 3 || !isAbsolute(process.argv[2])) fail('Use node daemon/build.mjs /private/tmp/NEW-NAME');
const out = resolve(process.argv[2]);
if (dirname(out) !== '/private/tmp' || out !== process.argv[2] || realpathSync(dirname(out)) !== dirname(out))
  fail('Expected a fresh canonical output under /private/tmp');
process.umask(0o077);
mkdirSync(out, { mode: 0o700 });
const config = { cwd, encoding: 'utf8', timeout: 120000, env: {
  PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'C', TMPDIR: out,
}};
const run = (command, args) => execFileSync(command, args, config).trim();
const digest = file => {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n || stat.size > 67108864n) fail('Invalid source or artifact');
    const bytes = readFileSync(fd);
    const after = lstatSync(file, { bigint: true });
    if (stat.ino !== after.ino || stat.dev !== after.dev || stat.ctimeNs !== after.ctimeNs ||
      BigInt(bytes.length) !== stat.size) fail('File changed during measurement');
    return createHash('sha256').update(bytes).digest('hex');
  } finally {
    closeSync(fd);
  }
};
const names = ['../tx_original.h', '../tx_batch.h', '../NativePQCustody.h',
  'Profile.cpp', 'Platform.hpp', 'Wire.hpp', 'ProfilePublish.h', 'Public.cpp', 'PublicPublish.cpp',
  'daemon/Runtime.hpp', 'daemon/Launch.hpp', 'daemon/LaunchPlan.cpp', 'daemon/Service.cpp', 'daemon/Measure.cpp', 'daemon/Public.cpp', 'daemon/build.mjs'];
const inputs = () => Object.fromEntries(names.map(name => [name, digest(join(cwd, name))]));
const source = inputs();
const sdk = run('/usr/bin/xcrun', ['--sdk', 'macosx', '--show-sdk-path']);
const compiler = run('/usr/bin/xcrun', ['--sdk', 'macosx', '--find', 'clang++']);
const toolchain = { compiler, sdk, clang: run(compiler, ['--version']), node: process.version };
const flags = ['-arch', 'arm64', '-mmacosx-version-min=13.0', '-isysroot', sdk, '-std=c++17',
  '-O2', '-Wall', '-Wextra', '-Werror', '-fstack-protector-strong'];
const libraries = ['-framework', 'CoreFoundation', '-framework', 'Security'];
const original = '-DYNX_TRANSACTION_ORIGINAL_NATIVE_V2=1';
const commands = [], tests = {};
function compile(name, args) {
  const command = [...flags, ...args, '-o', join(out, name)];
  commands.push(command);
  run(compiler, command);
}
compile('Profile.o', [original, '-c', 'Profile.cpp']);
compile('profile-launch-plan', ['daemon/LaunchPlan.cpp', ...libraries]);
compile('profile-measure', ['daemon/Measure.cpp', ...libraries]);
const abi = run('/usr/bin/nm', ['-g', join(out, 'Profile.o')]).split('\n')
  .filter(line => line.includes(' T _ynx_auth_pq_profile_')).map(line => line.split(' T _')[1]).sort();
if (abi.join() !== ['acquire', 'current', 'publish', 'release'].map(x => 'ynx_auth_pq_profile_' + x + '_v2').join())
  fail('Missing C ABI');
compile('profiled', ['daemon/Service.cpp', '-Wl,-no_adhoc_codesign', ...libraries]);
if (run('/usr/bin/otool', ['-l', join(out, 'profiled')]).includes('LC_CODE_SIGNATURE'))
  fail('Uncommissioned output must not be signed');
for (const [name, args] of [['client-public', [original, 'Public.cpp']],
  ['daemon-public', ['daemon/Public.cpp']], ['publish-public', [original, 'PublicPublish.cpp']]]) {
  compile(name, [...args, ...libraries]);
  tests[name] = run(join(out, name), []);
  if (!tests[name].startsWith('PASS ')) fail('Missing public control result');
}
if (JSON.stringify(source) !== JSON.stringify(inputs())) fail('Input changed during build');
const artifacts = Object.fromEntries(['Profile.o', 'profiled', 'profile-measure', 'profile-launch-plan', ...Object.keys(tests)]
  .map(name => [name, digest(join(out, name))]));
const receipt = { stage:'isolated-unsigned', serviceIdentifier:'com.ynxweb4.wallet.isolated.profile-v2',
  signed:false, installed:false, registrationAccepted:false, activation:false,
  source, toolchain, commands, abi, artifacts, tests };
const report = join(out, 'BUILD.json');
writeFileSync(report, JSON.stringify(receipt, null, 2) + '\n', { flag:'wx', mode:0o600 });
console.log(JSON.stringify({ report, reportSHA256:digest(report), artifacts, tests }, null, 2));
