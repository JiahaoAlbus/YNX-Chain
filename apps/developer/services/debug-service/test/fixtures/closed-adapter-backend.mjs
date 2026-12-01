import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createDebugService } from '../../src/service.mjs';

const adapter = `require('node:fs').closeSync(0);const s=JSON.stringify({type:'event',event:'initialized'});process.stdout.write('Content-Length: '+Buffer.byteLength(s)+'\\r\\n\\r\\n'+s);setTimeout(()=>process.exit(0),2500);`;
const debug = createDebugService({ ownerForRequest: () => 'owner-a', workspaceStore: { get: () => ({ files: { 'main.py': 'print(1)' } }) }, containerDebugBroker: { async openContainerDebugProcess() { return { child: spawn(process.execPath, ['-e', adapter], { stdio: ['pipe', 'pipe', 'pipe'] }), program: '/workspace/main.py', visibleRoot: '/workspace', sandbox: { kind: 'fixture' }, adapterId: 'fixture', cleanup: async () => {} }; } } });
const server = createServer((request, response) => { if (!debug.handler(request, response)) response.writeHead(404).end(); }); server.on('upgrade', debug.handleUpgrade);
server.listen(0, '127.0.0.1', () => process.send({ port: server.address().port }));
