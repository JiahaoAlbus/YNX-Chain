import { readFile, readdir, lstat, realpath, mkdir, cp, writeFile } from 'node:fs/promises';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { composedTreeDigest } from '../../../services/codeoss-service/src/composed-runtime.mjs';
import { adaptPythonSaveConfirmation } from './python-save-confirmation.mjs';
const require = createRequire(import.meta.url), semver = require('semver');
const apiVersion = require('@theia/plugin-ext-vscode/lib/common/plugin-vscode-types').VSCODE_DEFAULT_API_VERSION;
const developer = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const [destination, baseInput, extensionsInput, appInput, mitInput] = process.argv.slice(2), candidates = join(developer, '.ynx-developer-candidates') + '/';
if (!destination?.startsWith(candidates) || resolve(destination) !== destination) throw Error('Use a new owned candidate destination.');
const base = await realpath(baseInput), extensions = await realpath(extensionsInput), app = await realpath(appInput);
if (app !== appInput) throw Error('Use canonical installed syntax inputs.');
if (!base.startsWith(candidates) || extensions !== extensionsInput) throw Error('Use canonical retained inputs.');
async function regular(root) {
  for (const name of await readdir(root)) {
    const path = join(root, name), stat = await lstat(path);
    if (stat.isSymbolicLink() || !stat.isFile() && !stat.isDirectory()) throw Error('Nonregular extension entry.');
    if (stat.isDirectory()) await regular(path);
  }
}
const receipts = JSON.parse(await readFile(join(base, 'extension-inputs.json')));
await mkdir(destination, { mode: 0o700 });
for (const input of receipts) {
  const name = `${input.namespace}.${input.name}-${input.version}`;
  if (!/^[\w.-]+$/.test(name)) throw Error('Invalid inherited identity.');
  const source = join(base, name), bytes = await readFile(join(base, name + '.vsix'));
  if (createHash('sha256').update(bytes).digest('hex') !== input.sha256) throw Error('Inherited archive changed.');
  await regular(source); const digest = await composedTreeDigest(source);
  if (input.payloadTreeSha256 && input.payloadTreeSha256 !== digest) throw Error('Inherited payload changed.');
  await cp(source, join(destination, name), { recursive: true, errorOnExist: true, force: false });
  if (await composedTreeDigest(join(destination, name)) !== digest) throw Error('Copied payload differs.');
  await writeFile(join(destination, name + '.vsix'), bytes, { flag: 'wx' });
  input.inheritedPayload = input.installedPayload; input.installedPayload = join(destination, name); input.payloadTreeSha256 = digest;
}
for (const [publisher, id, version, source] of [
  ['ms-python', 'python', '2026.6.0', join(extensions, 'ms-python.python-2026.6.0-darwin-arm64')],
  ['ms-python', 'debugpy', '2026.6.0', join(extensions, 'ms-python.debugpy-2026.6.0-darwin-arm64')],
  ['vscode', 'python', '10.0.0', join(app, 'extensions/python')],
]) {
  const metadata = JSON.parse(await readFile(join(source, 'package.json')));
  if (metadata.publisher !== publisher || metadata.name !== id || metadata.version !== version || metadata.license !== 'MIT'
    || !semver.satisfies(apiVersion, metadata.engines.vscode)) throw Error('Python identity, license or engine mismatch.');
  const license = await readFile(publisher === 'vscode' ? mitInput : join(source, 'LICENSE.txt'), 'utf8');
  if (!license.includes('Microsoft Corporation') || !license.includes('Permission is hereby granted')) throw Error('Original MIT notice required.');
  await regular(source); const digest = await composedTreeDigest(source), name = `${publisher}.${id}-${metadata.version}`, target = join(destination, name);
  await cp(source, target, { recursive: true, errorOnExist: true, force: false });
  if (await composedTreeDigest(target) !== digest || await composedTreeDigest(source) !== digest) throw Error('Installed component changed during copy.');
  if (publisher === 'ms-python' && id === 'python') {
    const bundle = join(target, 'out/client/extension.js'), originalBundle = await readFile(bundle);
    if (createHash('sha256').update(originalBundle).digest('hex') !== 'c310f28e15b193fa92c1f1a61343e4ef089f82da68a882c7dfbb92ec837a0531')
      throw Error('Retained Python extension bundle changed.');
    const adaptedBundle = Buffer.from(adaptPythonSaveConfirmation(originalBundle.toString('utf8')));
    await writeFile(join(target, 'out/client/extension.upstream.js'), originalBundle, { flag: 'wx' });
    await writeFile(bundle, adaptedBundle);
    await writeFile(join(target, 'YNX-PYTHON-SAVE-ADAPTATION.json'), JSON.stringify({ upstreamSha256: createHash('sha256').update(originalBundle).digest('hex'),
      derivedSha256: createHash('sha256').update(adaptedBundle).digest('hex'),
      modification: 'Stop file execution when a dirty document save is unconfirmed; retain the original bundle.',
      licensing: 'Original MIT license and component notices retained.' }, null, 2) + '\n', { flag: 'wx' });
    const runner = join(target, 'python_files/run-jedi-language-server.py'), bytes = await readFile(runner);
    if (createHash('sha256').update(bytes).digest('hex') !== 'f203bf320e958c92c9e62e7f2d331b12d7a9a61b6e17dc648de7a203ba2493c5')
      throw Error('Retained Jedi launcher changed.');
    const text = bytes.toString('utf8'), anchor = 'from jedi_language_server.cli import cli  # noqa: E402';
    if (text.split(anchor).length !== 2) throw Error('Unexpected Jedi launcher.');
    await writeFile(join(target, 'python_files/run-jedi-language-server.upstream.py'), bytes, { flag: 'wx' });
    await writeFile(runner, text.replace(anchor, anchor + '\n\n# YNX: cache stays inside the supervisor-selected project temporary directory.\nimport jedi\njedi.settings.cache_directory = os.path.join(os.environ["TMPDIR"], "ynx-jedi-cache")'));
    await writeFile(join(target, 'YNX-JEDI-CACHE-ADAPTATION.json'), JSON.stringify({ upstreamSha256: createHash('sha256').update(bytes).digest('hex'),
      derivedSha256: createHash('sha256').update(await readFile(runner)).digest('hex'),
      modification: 'Only Jedi cache_directory uses the existing supervisor-provided project TMPDIR; original launcher retained.',
      licensing: 'Original MIT license and component notices retained. No network or sandbox policy change.' }, null, 2) + '\n', { flag: 'wx' });
  }
  if (publisher === 'vscode') {
    await cp(mitInput, join(target, 'MICROSOFT-MIT-NOTICE.txt'), { errorOnExist: true, force: false });
    await cp(join(app, 'ThirdPartyNotices.txt'), join(target, 'ThirdPartyNotices.txt'), { errorOnExist: true, force: false });
  }
  const assembly = join(destination, 'archive-assembly', name); await mkdir(assembly, { recursive: true });
  await cp(target, join(assembly, 'extension'), { recursive: true, errorOnExist: true, force: false });
  await writeFile(join(assembly, '[Content_Types].xml'), '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="json" ContentType="application/json"/><Default Extension="vsixmanifest" ContentType="text/xml"/></Types>', { flag: 'wx' });
  await writeFile(join(assembly, 'extension.vsixmanifest'), `<?xml version="1.0"?><PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011"><Metadata><Identity Language="en-US" Id="${id}" Version="${metadata.version}" Publisher="${publisher}"/><DisplayName>${id}</DisplayName><Description>Locally assembled retained MIT Python component</Description></Metadata><Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation><Dependencies/><Assets><Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/></Assets></PackageManifest>`, { flag: 'wx' });
  const archive = join(destination, name + '.vsix');
  execFileSync('/usr/bin/zip', ['-X', '-q', '-r', archive, '.'], { cwd: assembly, env: { PATH: '/usr/bin:/bin', COPYFILE_DISABLE: '1' } });
  const bytes = await readFile(archive);
  receipts.push({ namespace: publisher, name: id, version: metadata.version, license: metadata.license, engines: metadata.engines,
    installedPayload: target, sourceTreeSha256: digest, payloadTreeSha256: await composedTreeDigest(target), bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'), source: 'Locally assembled retained MIT extension; Python cache and save-confirmation adaptations are declared; not a registry archive.',
    lifecycleScriptsExecuted: false, activationVerified: false, apiVersionRangeMatched: apiVersion });
}
await writeFile(join(destination, 'extension-inputs.json'), JSON.stringify(receipts, null, 2) + '\n', { flag: 'wx' });
await writeFile(join(destination, 'python-scope.json'), JSON.stringify({ included: ['vscode.python', 'ms-python.python', 'ms-python.debugpy'], excluded: ['ms-python.vscode-pylance', 'ms-python.vscode-python-envs'],
  policy: 'No downloads, lifecycle execution, API-version spoofing or network isolation changes. Python Jedi cache adaptation is declared and retains original launcher.',
  acceptance: 'Engine range and byte copy only; runtime activation, language service and debugging require separate real-flow evidence.' }, null, 2) + '\n');
console.log(JSON.stringify(receipts.slice(-3)));
