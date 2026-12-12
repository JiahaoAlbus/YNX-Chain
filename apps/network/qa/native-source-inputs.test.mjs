import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import './native-node-input.test.mjs';

// The compiler follows quoted local imports, so the reproducible source plan
// must pin those same bytes. No App, compiler, helper or GUI is started here.
test('normal QA source plan pins the complete local native import graph',()=>{
  const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../..');
  const source=fs.readFileSync(path.join(root,'apps/network/qa/build.mjs'),'utf8');
  const literal=source.match(/const files=new Set\((\[[^\n;]*\])\);/u)?.[1];
  assert.ok(literal,'normal builder explicit source inputs');
  assert.match(literal,/^\[(?:'[A-Za-z0-9_./-]+'\s*,?\s*)*\]$/u,'source inputs are bounded literal repository paths');
  const planned=new Set(JSON.parse(literal.replaceAll("'",'"'))),visited=new Set();
  function visit(relative){
    assert.ok(relative.startsWith('apps/network/qa/'),'local native include stays in its owned source directory');
    if(visited.has(relative))return;visited.add(relative);
    const file=path.join(root,relative),info=fs.lstatSync(file);assert.ok(info.isFile()&&!info.isSymbolicLink());
    for(const match of fs.readFileSync(file,'utf8').matchAll(/^\s*#\s*(?:include|import)\s*"([A-Za-z0-9_.-]+)"/gmu))
      visit(path.posix.join(path.posix.dirname(relative),match[1]));
  }
  for(const entry of ['launcher.m','proof_profile.m','native_consent_main.m','resource_monitor.c'])visit('apps/network/qa/'+entry);
  const missing=[...visited].filter(file=>!planned.has(file));
  assert.deepEqual(missing,[],'normal bundle provenance must include all actual local native source dependencies');
});
