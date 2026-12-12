#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {spawnSync} = require('node:child_process');
const tests = ['src/contactCamera.test.ts', 'src/contactPreview.test.ts', 'src/contactRetry.test.ts'];
const required = ['--android-root', '--android-node-modules', '--web-root', '--web-node-modules', '--manifest', '--donor-manifest'];
function fail(message) { throw new Error(message); }
function run(args) {
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!required.includes(args[i]) || !args[i + 1] || options[args[i]]) fail('Invalid arguments');
    options[args[i]] = path.resolve(args[i + 1]);
  }
  for (const key of required) if (!options[key]) fail(`Missing ${key}`);
  const ar = fs.realpathSync(options['--android-root']);
  const wr = fs.realpathSync(options['--web-root']);
  const ad = fs.realpathSync(options['--android-node-modules']);
  const wd = fs.realpathSync(options['--web-node-modules']);
  if (fs.realpathSync(path.join(ar, 'node_modules')) !== ad || fs.realpathSync(path.join(wr, 'node_modules')) !== wd) fail('Node dependencies do not match the project roots');
  const manifest = JSON.parse(fs.readFileSync(options['--manifest'], 'utf8'));
  if (fs.realpathSync(manifest.root) !== ar || !Array.isArray(manifest.files)) fail('Manifest root or files invalid');
  const hash = p => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
  function verifyTests() { for (const file of tests) {
    const found = manifest.files.filter(entry => entry.path === file);
    if (found.length !== 1 || hash(path.join(ar, file)) !== found[0].sha256 || hash(path.join(wr, file)) !== found[0].sha256) fail(`Test mismatch: ${file}`);
  }}
  verifyTests();
  for (const p of [path.join(ad,'typescript/bin/tsc'), path.join(wd,'typescript/bin/tsc'), path.join(wd,'tsx/dist/cli.mjs'), path.join(wd,'@types/node'), path.join(wr,'tsconfig.json'), path.join(ar,'tsconfig.android-check.json')]) if (!fs.existsSync(p)) fail(`Missing dependency: ${p}`);
  const donorManifest = options['--donor-manifest'];
  if (hash(donorManifest) !== 'f3e191be280fb025e745fe075013cc7d3d34dfe2063000d71115f3e6ddc1d267') fail('Donor manifest does not match historical input');
  const donor = JSON.parse(fs.readFileSync(donorManifest, 'utf8'));
  const baseRows = donor.files.filter(v => v.relative === 'expo/tsconfig.base.json' && v.type === 'file');
  if (baseRows.length !== 1) fail('Expo base config missing from donor manifest');
  function manifestFile(name) {
    const rows = manifest.files.filter(v => v.path === name);
    if (rows.length !== 1) fail(`Manifest missing: ${name}`);
    return rows[0].sha256;
  }
  const pinned = [[path.join(ar,'tsconfig.android-check.json'),manifestFile('tsconfig.android-check.json')],
    [path.join(wr,'tsconfig.json'),manifestFile('tsconfig.json')],
    [path.join(ad,'expo/tsconfig.base.json'),baseRows[0].sha256], [path.join(wd,'expo/tsconfig.base.json'),baseRows[0].sha256]];
  const critical = [path.join(ad,'typescript/bin/tsc'),path.join(ad,'typescript/lib/_tsc.js'),path.join(ad,'typescript/package.json'),
    path.join(wd,'typescript/bin/tsc'),path.join(wd,'typescript/lib/_tsc.js'),path.join(wd,'typescript/package.json'),
    path.join(wd,'tsx/dist/cli.mjs'),path.join(wd,'tsx/package.json'),path.join(wr,'web/contact-camera.mjs'),
    path.join(wr,'web/contact-retry.mjs'),path.join(wr,'web/chat-workspace.ts'),path.join(wr,'src/api.ts'),path.join(wr,'src/durableOutbox.ts')];
  for (const [p, expected] of pinned) if (hash(p) !== expected) fail(`Config does not match pinned source: ${p}`);
  const snapshots = [...pinned.map(([p])=>p),...critical,donorManifest,options['--manifest']].map(p=>[p,hash(p)]);
  function verifyInputs() { verifyTests(); for(const [p, expected] of snapshots) if(hash(p)!==expected) fail(`Input changed during checks: ${p}`); }
  const temp = fs.mkdtempSync(path.join(fs.existsSync('/tmp') ? '/tmp' : os.tmpdir(), 'ynx-check-'));
  try {
    const config = path.join(temp, 'web-tsconfig.json');
    fs.writeFileSync(config, JSON.stringify({extends:path.join(wr,'tsconfig.json'), compilerOptions:{typeRoots:[path.join(wd,'@types')]}, files:tests.map(f=>path.join(wr,f)), include:[], exclude:[]}));
    const env = {...process.env, TMPDIR:temp, CI:'1'};
    function inspectConfig(title, cwd, configPath, expectedFiles) {
      verifyInputs();
      const child = spawnSync(process.execPath, [path.join(cwd === ar ? ad : wd,'typescript/bin/tsc'), '--project', configPath, '--showConfig'], {cwd,env,encoding:'utf8',maxBuffer:16*1024*1024});
      if (child.error || child.status !== 0) fail(`${title} showConfig failed: ${child.stderr || child.stdout || child.error?.message}`);
      const shown = JSON.parse(child.stdout);
      if (shown.compilerOptions?.strict !== true || shown.compilerOptions?.noUncheckedIndexedAccess !== true) fail(`${title} strict options missing`);
      const included = new Set((shown.files || []).map(f=>path.resolve(path.dirname(configPath),f)));
      for (const file of expectedFiles) if (!included.has(path.resolve(file))) fail(`${title} excludes expected source: ${file}`);
      verifyInputs();
      console.log(`${title} strict options and ${expectedFiles.length} expected sources verified`);
    }
    const androidFiles = manifest.files.filter(v=>(v.path === 'index.ts' || v.path.startsWith('src/')) && /\.(?:ts|tsx)$/.test(v.path) && !tests.includes(v.path)).map(v=>path.join(ar,v.path));
    if (!androidFiles.length) fail('Android source manifest has no expected sources');
    inspectConfig('Android',ar,path.join(ar,'tsconfig.android-check.json'),androidFiles);
    inspectConfig('Web',wr,config,tests.map(f=>path.join(wr,f)));
    function execute(title, cwd, args) {
      verifyInputs();
      console.log(`\n${title}`);
      const child = spawnSync(process.execPath, args, {cwd, env, stdio:'inherit'});
      if (child.error || child.status !== 0) fail(`${title} failed: ${child.error?.message ?? child.status ?? child.signal}`);
      verifyInputs();
    }
    execute('Android strict type check', ar, [path.join(ad,'typescript/bin/tsc'), '--project', path.join(ar,'tsconfig.android-check.json'), '--noEmit']);
    execute('Original Web strict type check', wr, [path.join(wd,'typescript/bin/tsc'), '--project', config, '--noEmit']);
    execute('Original Web tests', wr, [path.join(wd,'tsx/dist/cli.mjs'), '--test', ...tests.map(f=>path.join(wr,f))]);
    verifyInputs();
    console.log('\nBoth checks completed; these checks did not bundle Web.');
  } finally { fs.rmSync(temp,{recursive:true,force:true}); }
}
try { run(process.argv.slice(2)); } catch (error) { console.error(`CHECK FAILED: ${error.message}`); process.exitCode = 1; }
