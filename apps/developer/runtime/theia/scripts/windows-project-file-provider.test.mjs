import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url), { projectProvider } = require('../../ynx-workbench/lib/windows-project-file-provider.cjs');
test('Theia provider routes project browse, read and existing-file save through the original channel', async () => {
 const calls = [], digest = 'a'.repeat(64), next = 'b'.repeat(64);
 const disk = { capabilities: 2 | 4 | 8 | 16 | 4096 | 16777216 | 33554432, toFilePath: value => value, readFile: async value => `outside:${value}`, stat: async () => ({type:1}) };
 const channel = { async stat(path) { calls.push(['stat',path]); return {directory:path === '',size:3,ctime:1,mtime:2}; }, async list(path) { calls.push(['list',path]); return [{name:'main.cpp',stat:{directory:false}}]; }, async read(path) { calls.push(['read',path]); return {content:Buffer.from('old'),sha256:digest}; }, async save(path,expected,content) { calls.push(['save',path,expected,content.toString()]); return {sha256:next}; } };
 const provider = projectProvider(disk,channel,'C:\\project');
 assert.equal((await provider.stat('C:\\project')).type,2);
 assert.deepEqual(await provider.readdir('C:\\project'),[['main.cpp',1]]);
 assert.equal((await provider.readFile('C:\\project\\main.cpp')).toString(),'old');
 await provider.writeFile('C:\\project\\main.cpp',Buffer.from('new'),{overwrite:true});
 assert.deepEqual(calls.at(-1),['save','main.cpp',digest,'new']); assert.equal(await provider.readFile('C:\\other\\x'),'outside:C:\\other\\x');
 assert.equal(provider.capabilities & (4 | 8 | 16 | 4096 | 33554432),0);
 await assert.rejects(provider.writeFile('C:\\project\\new.cpp',Buffer.from('x'),{}),/read before saving/);
});
test('lost save acknowledgement invalidates the cached digest and is not retried', async () => {
 let saves = 0; const disk={capabilities:2,toFilePath:value=>value};
 const channel={async read(){return {content:Buffer.from('old'),sha256:'a'.repeat(64)};},async save(){saves++;throw Error('reply lost');}};
 const provider=projectProvider(disk,channel,'C:\\project'); await provider.readFile('C:\\project\\a');
 await assert.rejects(provider.writeFile('C:\\project\\a',Buffer.from('new'),{}),/reply lost/);
 await assert.rejects(provider.writeFile('C:\\project\\a',Buffer.from('new'),{}),/read before saving/); assert.equal(saves,1);
});
test('the original Theia filesystem server uses the brokered project provider', async () => {
 const { FileSystemProviderServer } = require('@theia/filesystem/lib/common/remote-file-system-provider');
 const disk={capabilities:2|4|16,toFilePath:uri=>decodeURIComponent(uri.toString().replace(/^file:\/\/\//,'')).replaceAll('/','\\')};
 let saved='';const channel={async list(){return [{name:'main.cpp',stat:{directory:false}}];},async read(){return {content:Buffer.from('old'),sha256:'a'.repeat(64)};},async save(path,expected,data){assert.equal(path,'main.cpp');assert.equal(expected,'a'.repeat(64));saved=data.toString();return {sha256:'b'.repeat(64)};}};
 const server=new FileSystemProviderServer();server.provider=projectProvider(disk,channel,'C:\\project');
 assert.deepEqual(await server.readdir('file:///C:/project'),[['main.cpp',1]]);
 assert.equal(Buffer.from(await server.readFile('file:///C:/project/main.cpp')).toString(),'old');
 await server.writeFile('file:///C:/project/main.cpp',Buffer.from('new'),{overwrite:true});assert.equal(saved,'new');
});
