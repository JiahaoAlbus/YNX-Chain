import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('real launcher retains valid terminal size through transient zero dimensions', {skip:process.platform !== 'darwin'}, async () => {
  const root = await mkdtemp('/private/tmp/yi-');
  const socketPath = join(root, 'supervisor.sock'), preload = join(root, 'tty.cjs');
  const messages = [], sockets = new Set();
  const server = createServer(socket => {
    sockets.add(socket); socket.on('close', () => sockets.delete(socket));
    let buffer = '';
    socket.on('data', data => {
      buffer += data;
      for (let end; (end = buffer.indexOf('\n')) >= 0;) {
        const message = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1); messages.push(message);
        if (message.op === 'start') socket.write('{"kind":"ready"}\n');
        if (message.op === 'resize' && message.columns === 80) socket.end('{"kind":"exit","code":0}\n');
      }
    });
  });
  await writeFile(preload, `Object.defineProperties(process.stdout,{isTTY:{value:true,configurable:true},columns:{value:0,writable:true,configurable:true},rows:{value:0,writable:true,configurable:true}});process.on('message',()=>{for(const [columns,rows] of [[-1,24],[5000,24],[80,24]]){process.stdout.columns=columns;process.stdout.rows=rows;process.stdout.emit('resize')}process.disconnect()});`);
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(socketPath, resolve); });
  const child = spawn(process.execPath, ['--require', preload, fileURLToPath(new URL('./local-js-debug-launcher.mjs', import.meta.url))], {
    env: {...process.env, YNX_WORKSPACE_MODE:'local',YNX_JS_DEBUG_SOCKET:socketPath,YNX_JS_DEBUG_CREDENTIAL:'a'.repeat(64),YNX_LOCAL_PROJECT_ID:'f5bb5263-d725-4cc9-9813-1e6a52dc93f0',YNX_JS_DEBUG_LAUNCH:'6b059717-80f9-4d94-83e7-af6cd017a063'},
    stdio:['pipe','pipe','pipe','ipc'],
  });
  try {
    await new Promise((resolve, reject) => { const deadline=Date.now()+3000;let timer = setInterval(() => { if (messages.some(message => message.op === 'start')) {clearInterval(timer);resolve();} else if(Date.now()>deadline){clearInterval(timer);reject(Error('Launcher admission timed out'));} }, 5); child.once('error', reject); child.once('exit', () => {clearInterval(timer);reject(Error('Launcher exited before admission'));}); });
    await new Promise(resolve => setTimeout(resolve, 50)); child.send('valid-size');
    const result = await new Promise((resolve, reject) => { const timer=setTimeout(()=>reject(Error('Launcher did not exit')),3000); child.once('error',reject);child.once('close',(code,signal)=>{clearTimeout(timer);resolve({code,signal});}); });
    assert.deepEqual(result,{code:0,signal:null});
    assert.deepEqual(messages.filter(message => message.op === 'resize'),[{op:'resize',columns:1000,rows:24},{op:'resize',columns:80,rows:24}]);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve)); await rm(root,{recursive:true,force:true});
  }
});
