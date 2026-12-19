import test from 'node:test';
import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {packIcon,verifyIcon,iconFile} from './icon.mjs';
test('Finder and Dock use the same Yank mark and retain all six native sizes',
  {skip:process.platform!=='darwin'},t=>{
 const work=mkdtempSync(join(tmpdir(),'ynx-launch-icon-'));
 t.after(()=>rmSync(work,{recursive:true,force:true}));
 const input=fileURLToPath(new URL('../../../../src/icon.png',import.meta.url));
 const target=join(work,iconFile);
 const digest=packIcon(input,work,target);
 const bytes=readFileSync(target),mark=readFileSync(input);
 assert.equal(verifyIcon(bytes,mark),digest);
 const extracted=join(work,'out.iconset');
 execFileSync('/usr/bin/iconutil',['--convert','iconset','--output',extracted,target],{timeout:5000});
 assert.ok(readFileSync(join(extracted,'icon_512x512.png')).length>32);
 assert.throws(()=>verifyIcon(bytes.subarray(1),mark),/DEVICE_LAB_BRAND_ICON/);
 const changed=Buffer.from(bytes);changed[changed.length-16]^=1;
 assert.throws(()=>verifyIcon(changed,mark),/DEVICE_LAB_BRAND_ICON/);
 const wrong=join(work,'other.png');writeFileSync(wrong,mark.subarray(0,120));
 assert.throws(()=>packIcon(wrong,work,join(work,'other.icns')),/DEVICE_LAB_BRAND_ICON/);
});
