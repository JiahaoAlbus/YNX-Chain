import { createServer } from 'node:http';
import { join } from 'node:path';
import { createWorkspaceStore } from '../../../workspace-manager/src/store.mjs';
import { createTerminalService } from '../../src/service.mjs';

const root = process.argv[2], store = createWorkspaceStore({ filename: join(root, 'workspace.sqlite') });
const service = createTerminalService({ root: join(root, 'sessions'), workspaceStore: store, ownerForRequest: () => 'owner-a', sandbox: { kind: 'macos-sandbox-exec', ready: true } });
const server = createServer((request, response) => { void service.handler(request, response); });
server.on('upgrade', service.handleUpgrade);
server.listen(0, '127.0.0.1', () => process.send({ port: server.address().port }));
