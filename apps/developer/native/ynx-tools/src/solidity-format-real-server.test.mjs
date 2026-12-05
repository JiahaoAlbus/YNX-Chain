import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const developerRequire = createRequire(new URL('../../../package.json', import.meta.url));
const theiaRequire = createRequire(new URL('../../../runtime/theia/package.json', import.meta.url));

test('retained Solidity language server formats an isolated document', { timeout: 20000 }, async t => {
  let entry, rpc;
  try {
    entry = developerRequire.resolve('@nomicfoundation/solidity-language-server');
    rpc = theiaRequire('vscode-jsonrpc/node');
  } catch (error) {
    if (error.code === 'MODULE_NOT_FOUND') return t.skip('Retained language server or JSON-RPC dependency is unavailable.');
    throw error;
  }
  const serverVersion = developerRequire('@nomicfoundation/solidity-language-server/package.json').version;
  const rpcVersion = theiaRequire('vscode-jsonrpc/package.json').version;
  const root = await mkdtemp(join(tmpdir(), 'ynx-solidity-real-'));
  const uri = pathToFileURL(root + '/').href;
  const file = pathToFileURL(join(root, 'Example.sol')).href;
  let child, connection;
  try {
    child = spawn(process.execPath, [entry, '--stdio'], {
      cwd: root, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, NODE_OPTIONS: '--no-experimental-global-navigator --max-old-space-size=512' },
    });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk.toString(); });
    connection = rpc.createMessageConnection(new rpc.StreamMessageReader(child.stdout), new rpc.StreamMessageWriter(child.stdin));
    connection.onRequest('workspace/configuration', params => params.items.map(() => ({ formatter: 'prettier' })));
    connection.listen();
    const timeout = new Promise((_, reject) => { const timer = setTimeout(() => reject(Error('Language server did not respond.')), 15000); timer.unref(); });
    await Promise.race([connection.sendRequest('initialize', {
      processId: null, rootUri: uri, workspaceFolders: [{ uri, name: 'isolated' }], capabilities: {},
      initializationOptions: { telemetryEnabled: false, extensionName: 'YNX Developer', extensionConfig: { formatter: 'prettier' } },
    }), timeout]);
    await connection.sendNotification('initialized', {});
    await connection.sendNotification('textDocument/didOpen', { textDocument: {
      uri: file, languageId: 'solidity', version: 1,
      text: 'pragma solidity ^0.8.20;\ncontract C{function f() public pure returns(uint){return 1;}}\n',
    } });
    const edits = await Promise.race([connection.sendRequest('textDocument/formatting', {
      textDocument: { uri: file }, options: { tabSize: 2, insertSpaces: true },
    }), timeout]);
    assert.ok(Array.isArray(edits) && edits.length > 0, `No formatting edits returned; stderr: ${stderr}`);
    assert.match(edits[0].newText, /contract C[\s\S]*return 1;/);
    t.diagnostic(`Node ${process.version}; retained server ${serverVersion}; JSON-RPC ${rpcVersion}; direct language-server test only`);
  } finally {
    connection?.dispose();
    if (child && child.exitCode === null && child.signalCode === null) {
      const stopped = new Promise(resolve => child.once('close', resolve));
      child.kill('SIGTERM');
      await stopped;
    }
    await rm(root, { recursive: true, force: true });
  }
});
