// Run the AppKit/WebKit acceptance journey only on a dedicated macOS host.
// A test-only input/output delegate supplies two files in a fresh private root.
import assert from 'node:assert/strict';
import {mkdir,copyFile,mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {join,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
const [backend,target]=process.argv.slice(2);
if(process.platform!=='darwin'||process.arch!=='arm64'||![backend,target].every(p=>p&&isAbsolute(p)))
  throw Error('Usage: local-window-journey.mjs ABS_CLOUDD ABS_FRESH_DIRECTORY');
const cloud=fileURLToPath(new URL('../',import.meta.url));
await mkdir(target,{mode:0o700});
const run=await mkdtemp('/private/tmp/ynx-cloud-window-');
const qa=join(target,'isolated-test-only'),main=join(target,'main.swift'),binary=join(target,'CloudWindowProbe');
console.log('Native test root',run);
await copyFile(join(cloud,'preview/Launcher.swift'),main);
const basic={PATH:'/usr/bin:/bin',TMPDIR:run,HOME:process.env.HOME};
execFileSync('/usr/bin/swiftc',['-swift-version','5','-target','arm64-apple-macosx13.0','-D','CLOUD_WINDOW_TEST',
  '-module-cache-path',join(process.env.TMPDIR||target,'swift-modules'),'-o',binary,main,join(cloud,'preview/WindowJourney.swift')],{stdio:'inherit'});
execFileSync(process.execPath,[join(cloud,'scripts/package-local-preview.mjs'),backend,binary,qa,'--window-test'],{stdio:'inherit'});
const app=join(qa,'Cloud Window Test.app','Contents/MacOS/CloudPreview');
const log=execFileSync(app,['--window-test',run],{encoding:'utf8',env:basic,stdio:['ignore','pipe','inherit'],timeout:90000});
console.log(log);
assert.match(log,/PASS Cloud window journey/);
await writeFile(join(target,'result.txt'),log,{flag:'wx'});
const manifest=JSON.parse(await readFile(join(qa,'BUILD.json'),'utf8'));
assert.equal(manifest.mode,'TEST_WINDOW_ONLY');
