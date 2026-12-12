import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
for(const mode of ['same-context','close-during-read','close-during-http'])test(`normal launcher original read ${mode}`,()=>{
 const r=spawnSync(process.execPath,[fileURLToPath(new URL('./deployment-launcher-read.fixture.mjs',import.meta.url)),mode],{encoding:'utf8',timeout:10000});
 assert.equal(r.status,0,r.stderr||r.stdout);const j=JSON.parse(r.stdout);assert.equal(j.RootAdmission,false);assert.equal(j.PUBLICStandIns,true);
});
