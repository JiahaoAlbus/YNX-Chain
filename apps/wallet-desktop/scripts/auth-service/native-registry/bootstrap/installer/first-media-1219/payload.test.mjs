// Read the exact review bytes. All changes are confined to new scratch files,
// never the review medium, system directory, data, or signing process.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {file,sha} from '../../../../commissioning/stage.mjs';
import {hosts,manifest,transferGraph,checkedDirectory} from './media.mjs';
import {plan,readback,verifyRole} from './payload.mjs';
import {protectedVolumes,pins} from '../device-media-1219/media.mjs';
const [out,work,...unexpected]=process.argv.slice(2);
assert.equal(unexpected.length,0);
protectedVolumes([out,work]);
checkedDirectory(work,true);
assert.ok(work!==out&&!work.startsWith(out+'/'));
const rows=plan().roles;
assert.equal(sha(manifest),pins.media);
const observation=readback(out);
assert.deepEqual(observation,{
 payloadSHA256:'368d601cbea83b0d1618752eb585717ed38a870c4026b49525e10e3bb97808c6',
 roles:5,releaseFiles:52169,programFiles:20,installed:false,reviewedByOperator:false,approved:false,
 keychainUsed:false,roleCreated:false,registered:false,serviceRunning:false,transactionAuthority:false});
assert.deepEqual(rows.map(r=>r.systemName),['_ynxwroot','_ynxwprofile','_ynxwcurrent','_ynxwdprofile','_ynxwdcurrent']);
const scratch=fs.mkdtempSync(join(work,'role-check-'));
const touch=(path,data)=>fs.writeFileSync(path,data,{mode:0o400,flag:'wx'});
const mkdir=p=>fs.mkdirSync(p,{mode:0o700});
const expect=(fn,code)=>assert.throws(fn,e=>e.code===code);
for(const r of rows){
 const actual=join(out,r.subpath);
 assert.equal(r.target,'/Library/Application Support/YNX Wallet QA/'+r.subpath);
 assert.deepEqual(r.files.map(x=>x.mode),['0500','0555','0444','0444']);
 assert.equal(r.launchSHA256,sha(r.files.slice(0,3).map(x=>sha(file(join(actual,x.name)))).join('\n')+'\n'));
 for(const name of ['launch.sha256','sealed','first-approval.json','selection.json'])assert.equal(fs.existsSync(join(actual,name)),false);
}
const slot=rows[3],prototype=join(out,slot.subpath);
// Clone the public Node image rather than duplicating it on a constrained host.
const local=join(scratch,'copy');mkdir(local);mkdir(join(local,'release'));
for(const {name} of slot.files){
 const p=join(local,name);
 fs.copyFileSync(join(prototype,name),p,fs.constants.COPYFILE_EXCL|fs.constants.COPYFILE_FICLONE);
 fs.chmodSync(p,0o400);
}
const read=()=>verifyRole(local,slot);
const host=join(local,'mac-keychain'),hold=join(scratch,'held');
expect(read,'MEDIA_EMPTY_BRANCH');
touch(join(local,'release','wrong-purpose'),Buffer.from('public'));
expect(read,'MEDIA_RELEASE');
fs.renameSync(host,hold);
const sibling=join(out,rows[1].subpath,'mac-keychain');
assert.equal(sha(file(sibling)),hosts.profile);
touch(host,file(sibling));expect(read,'ROLE_MEDIA_PIN');
fs.renameSync(host,join(scratch,'wrong-broker'));
fs.symlinkSync(hold,host);expect(read,'ROLE_MEDIA_ACCESS');
fs.renameSync(host,join(scratch,'link'));fs.linkSync(hold,host);
expect(read,'ROLE_MEDIA_ACCESS');
fs.renameSync(host,join(scratch,'linked'));fs.unlinkSync(join(scratch,'linked'));
fs.renameSync(hold,host);
fs.chmodSync(host,0o500);expect(read,'ROLE_MEDIA_ACCESS');
fs.chmodSync(host,0o400);touch(join(local,'launch.sha256'),Buffer.from('public'));
expect(read,'ROLE_MEDIA_INVENTORY');
const home=join(scratch,'incomplete');mkdir(home);
expect(()=>readback(home),'ROLE_MEDIA_INVENTORY');
const tiny=join(scratch,'tree'),dest=join(scratch,'duplicate');mkdir(tiny);touch(join(tiny,'one'),'a');mkdir(dest);
expect(()=>transferGraph(tiny,dest),'EEXIST');
console.log(JSON.stringify({original:observation.payloadSHA256,wrongPurposeDenied:true,
 uncommittedDenied:true,linkDenied:true,extraLaunchDenied:true,authorization:false}));
