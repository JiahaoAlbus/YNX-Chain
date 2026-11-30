import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as supervisor from './local-debug-session.mjs';
const { debugSessionPolicy, dapDecoder, resolveDebugWorkingDirectory } = supervisor;

test('Python terminal is not spawned when its session closes during path verification',async()=>{
 let release,entered,live=true,spawned=0;
 const waiting=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve);
 const start=supervisor.launchVerifiedDebugTerminal({verify:async()=>{entered();await gate;},active:()=>live,spawn:()=>++spawned});
 await waiting;live=false;release();await assert.rejects(start,/ended|closed|cancel/i);assert.equal(spawned,0);
 live=true;assert.equal(await supervisor.launchVerifiedDebugTerminal({verify:async()=>{},active:()=>live,spawn:()=>++spawned}),1);
});

test('Python debug cwd resolves relative to the original project and rejects escapes',async()=>{
 const base=await realpath(await mkdtemp(join(tmpdir(),'ynx-python-cwd-'))),root=join(base,'project'),outside=join(base,'outside');
 try {
  await mkdir(root);await mkdir(outside);await mkdir(join(root,'子 # %'));
  assert.equal(await resolveDebugWorkingDirectory(root,root,'.'),root);
  assert.equal(await resolveDebugWorkingDirectory(root,root,'子 # %'),join(root,'子 # %'));
  assert.equal(await resolveDebugWorkingDirectory(root,root,join(root,'子 # %')),join(root,'子 # %'));
  assert.equal(await resolveDebugWorkingDirectory(root,join(root,'子 # %'),'..'),root);
  await assert.rejects(resolveDebugWorkingDirectory(root,root,'../outside'),/outside/);
  await assert.rejects(resolveDebugWorkingDirectory(root,join(root,'子 # %'),'../../outside'),/outside/);
  await symlink(outside,join(root,'linked'));await assert.rejects(resolveDebugWorkingDirectory(root,root,'linked'),/canonical|outside/);
 } finally {await rm(base,{recursive:true,force:true});}
});

test('debug policy escapes quotes and backslashes consistently in bootstrap ancestor paths', () => {
  const bootstrap = '/private/tmp/YNX\\work "project"/nested/bootstrap.py';
  const policy = debugSessionPolicy('(version 1)(allow default)', [30101, 30102, 30103], bootstrap);
  const escaped = value => value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
  for (const ancestor of ['/private/tmp/YNX\\work "project"', '/private/tmp/YNX\\work "project"/nested'])
    assert.ok(policy.includes(`(allow file-read-metadata (literal "${escaped(ancestor)}"))`), policy);
  assert.ok(policy.includes(`(allow file-read* (literal "${escaped(bootstrap)}"))`));
  if (process.platform === 'darwin') {
    const parsed = spawnSync('/usr/bin/sandbox-exec', ['-p', policy, '/usr/bin/true'], { encoding: 'utf8' });
    assert.equal(parsed.status, 0, parsed.stderr);
  }
});

test('debug protocol rejects an oversized header regardless of chunk boundaries', () => {
  const oversized = Buffer.from(`Content-Length: 2\r\nX-Filler: ${'x'.repeat(8192)}\r\n\r\n{}`);
  for (const chunks of [[oversized], [oversized.subarray(0, 200), oversized.subarray(200)]]) {
    let received = 0; const decode = dapDecoder(() => received++);
    assert.throws(() => { for (const chunk of chunks) decode(chunk); }, /header/i);
    assert.equal(received, 0);
  }
  const messages = [], decode = dapDecoder(value => messages.push(value)), valid = Buffer.from('Content-Length: 2\r\n\r\n{}');
  decode(valid.subarray(0, 8)); decode(valid.subarray(8)); assert.deepEqual(messages, [{}]);
  const prefix = 'Content-Length: 2\r\nX-Filler: ', boundary = Buffer.from(prefix + 'x'.repeat(8192 - prefix.length) + '\r\n\r\n{}');
  for (const split of [8192, 8193, 8194, 8195, 8196]) {
    const received = [], parse = dapDecoder(value => received.push(value));
    parse(boundary.subarray(0, split)); parse(boundary.subarray(split)); assert.deepEqual(received, [{}]);
  }
});
