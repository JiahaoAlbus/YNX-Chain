// Offline component-package smoke check. No private Source or signing calls.
import {strict as assert} from 'node:assert';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const [root, artifactPath, publicVectorPath] = process.argv.slice(2);
const hash = b => createHash('sha256').update(b).digest('hex');
assert.equal(hash(readFileSync(process.execPath)),'0f12fe7fbbaf1731081371967148b3de6e4bc585cabe23489599045e56954aea');
const artifact = readFileSync(artifactPath);
assert.equal(hash(artifact),'a05b61ff555c796adb284b69450e8360920418b511e5bb86fded7c1a4b2b18eb');
const publicVector = readFileSync(publicVectorPath);
assert.equal(hash(publicVector),'bfff21c8195e2c1a81d46060caa04e73f756b1cb2a1dc164813aa9c6a6b86ecb');
const {manifest} = JSON.parse(publicVector);
const bridge = join(root, 'bridge');
const protocol = join(bridge,'node_modules/@ynx-chain/open-protocol/src/deployment-v2.js');
const {createDeploymentManifestV2DATA, bindDeploymentV2Bytes} = await import(pathToFileURL(protocol));
manifest.artifact.size = String(artifact.length);
manifest.artifact.content = bindDeploymentV2Bytes(artifact);
const {payloadOriginal, binding} = createDeploymentManifestV2DATA(manifest,artifact);
const input = JSON.stringify({payloadOriginal:Buffer.from(payloadOriginal).toString('base64'),
  expectedBinding:binding,artifact:artifact.toString('base64')});
const output = JSON.parse(execFileSync(process.execPath,[join(bridge,'deployment-v2-bridge.mjs')],
  {cwd:root, env:{PATH:'/usr/bin:/bin'},input,timeout:20000}));
assert.deepEqual(output.manifestBinding,binding);
assert.deepEqual(output.contentBinding,manifest.artifact.content);
assert.equal(output.manifest.artifact.size,String(artifact.length));
console.log(JSON.stringify({artifactSHA256:hash(artifact),payloadSHA256:hash(payloadOriginal),
  publicManifest:true,submitted:false,signature:false,approved:false}));
