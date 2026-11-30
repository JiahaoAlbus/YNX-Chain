import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { runCppLanguageRequest } from '../services/language-service/src/cpp-lsp.mjs';
import { languageRenameTargets } from '../frontend/src/editor/language-resource.ts';

const server = String.raw`
let buffer=Buffer.alloc(0);
const send=value=>{const body=JSON.stringify(value);process.stdout.write('Content-Length: '+Buffer.byteLength(body)+'\r\n\r\n'+body)};
process.stdin.on('data',chunk=>{buffer=Buffer.concat([buffer,chunk]);for(;;){const at=buffer.indexOf('\r\n\r\n');if(at<0)return;const length=Number(/Content-Length:\s*(\d+)/i.exec(buffer.subarray(0,at).toString())[1]);if(buffer.length<at+4+length)return;const message=JSON.parse(buffer.subarray(at+4,at+4+length));buffer=buffer.subarray(at+4+length);if(message.id!==undefined){let result=null;if(message.method==='initialize')result={capabilities:{}};if(message.method==='textDocument/rename'){const range={start:{line:0,character:4},end:{line:0,character:7}};result={changes:{'file:///fixture/a.cpp':[{range,newText:'renamed'}],'file:///fixture/src/a.cpp':[{range,newText:'renamed'}]}}}send({jsonrpc:'2.0',id:message.id,result})}if(message.method==='exit')process.exit(0)}});
`;

test('service response maps same-name rename targets by its actual workspace root', async () => {
  const files = { 'a.cpp': 'int old;', 'src/a.cpp': 'int old;' };
  const response = await runCppLanguageRequest({ files, activePath: 'a.cpp', operation: 'rename', position: { line: 0, character: 4 }, newName: 'renamed' }, {
    processFactory: async () => ({ child: spawn(process.execPath, ['-e', server], { stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' }), visibleRoot: '/fixture', executable: process.execPath, sandbox: { kind: 'fixture' } }),
  });
  assert.equal(response.workspaceRootUri, 'file:///fixture');
  assert.deepEqual(languageRenameTargets(response.result, response.workspaceRootUri, files).map(target => target.path), ['a.cpp', 'src/a.cpp']);
  response.result.changes['file:///other/src/a.cpp'] = [{ newText: 'unexpected' }];
  assert.throws(() => languageRenameTargets(response.result, response.workspaceRootUri, files), /outside the current project/);
});
