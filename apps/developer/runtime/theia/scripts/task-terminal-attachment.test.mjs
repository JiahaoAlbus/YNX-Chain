import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile,mkdtemp,realpath,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);require('reflect-metadata');
const {installOn,closeOwnedTerminal,beginOwnedTerminalStart}=require('../../ynx-workbench/lib/task-terminal-attachment');
const {BaseTerminalServer}=require('@theia/terminal/lib/node/base-terminal-server');
const {TaskTerminalProcess}=require('@theia/process/lib/node/task-terminal-process');
const {MultiRingBuffer}=require('@theia/process/lib/node/multi-ring-buffer');
const source=await readFile(require.resolve('@theia/terminal/lib/browser/terminal-widget-impl'),'utf8');
const begin=source.indexOf('    async start(id) {'),end=source.indexOf('    async attachTerminal(',begin);
const actualStart=vm.runInNewContext('({'+source.slice(begin,end)+'})',{base_terminal_protocol_1:require('@theia/terminal/lib/common/base-terminal-protocol')}).start;
const attachBegin=source.indexOf('    async attachTerminal(id) {'),attachEnd=source.indexOf('    async createTerminal()',attachBegin);
const actualAttach=vm.runInNewContext('({'+source.slice(attachBegin,attachEnd)+'})',{base_terminal_protocol_1:require('@theia/terminal/lib/common/base-terminal-protocol')}).attachTerminal;
const createBegin=source.indexOf('    async createTerminal() {'),createEnd=source.indexOf('    processMessage(',createBegin);
const actualCreate=vm.runInNewContext('({'+source.slice(createBegin,createEnd)+'})',{base_terminal_protocol_1:require('@theia/terminal/lib/common/base-terminal-protocol')}).createTerminal;
test('a real Theia PTY close reaches its original terminal exit watcher', {skip:process.platform!=='darwin',timeout:8000},async()=>{
 const {TerminalProcess,ProcessManager,MultiRingBuffer}=require('@theia/process/lib/node'),{TerminalWatcher}=require('@theia/terminal/lib/common/terminal-watcher');
 const root=await realpath(await mkdtemp('/private/tmp/ynx-close-proof-')),logger={debug(){},warn(){},error(){}},manager=new ProcessManager(logger),watcher=new TerminalWatcher(),server=new BaseTerminalServer(manager,logger);
 const terminal=new TerminalProcess({command:'/usr/bin/tail',args:['-f','/dev/null'],options:{cwd:root,env:process.env,cols:80,rows:24}},manager,new MultiRingBuffer({size:4096}),logger);
 const exit=new Promise(resolve=>terminal.terminal.onExit(resolve)),widget={terminalWatcher:watcher};let observed;
 const listener=watcher.onTerminalExit(event=>{observed=event;});server.setClient(watcher.getTerminalClient());server.postCreate(terminal);
 try{await closeOwnedTerminal(widget,server,terminal.id,4000,true);await exit;assert.equal(observed?.terminalId,terminal.id);assert.doesNotThrow(()=>beginOwnedTerminalStart(widget));}
 finally{listener.dispose();if(!observed){terminal.kill();await exit;}await rm(root,{recursive:true,force:true});}
});
test('real Theia startup retires its original PTY after output connection timeout', {skip:process.platform!=='darwin',timeout:8000},async()=>{
 const {TerminalProcess,ProcessManager,MultiRingBuffer}=require('@theia/process/lib/node'),{TerminalWatcher}=require('@theia/terminal/lib/common/terminal-watcher'),{Deferred}=require('@theia/core/lib/common/promise-util');
 const root=await realpath(await mkdtemp('/private/tmp/ynx-start-proof-')),logger={debug(){},info(){},warn(){},error(){}},manager=new ProcessManager(logger),watcher=new TerminalWatcher(),server=new BaseTerminalServer(manager,logger);
 const terminal=new TerminalProcess({command:'/usr/bin/tail',args:['-f','/dev/null'],options:{cwd:root,env:process.env,cols:80,rows:24}},manager,new MultiRingBuffer({size:4096}),logger);
 const exit=new Promise(resolve=>terminal.terminal.onExit(resolve));let observed=false;const listener=watcher.onTerminalExit(event=>{if(event.terminalId===terminal.id)observed=true;});server.setClient(watcher.getTerminalClient());server.postCreate(terminal);
 class Widget{}Widget.prototype.start=actualStart;installOn(Widget.prototype,30);const widget=new Widget();
 Object.assign(widget,{options:{},kind:'user',terminalWatcher:watcher,shellTerminalServer:server,logger,createTerminal:async()=>terminal.id,resizeTerminalProcess(){},connectTerminalProcess(){this.waitForConnection=new Deferred();},onDidOpenEmitter:{fire(){}},onDidOpenFailureEmitter:{fire(){}},onDidDispose(){return{dispose(){}};}});Object.defineProperty(widget,'terminalId',{get(){return this._terminalId;}});
 try{await assert.rejects(widget.start(),/output connection timed out/i);await exit;assert.equal(observed,true);assert.doesNotThrow(()=>beginOwnedTerminalStart(widget));}
 finally{listener.dispose();if(!observed){terminal.kill();await exit;}await rm(root,{recursive:true,force:true});}
});
test('a close request receipt alone does not prove the original shell exited',async()=>{
 const listeners=new Set(),widget={terminalWatcher:{onTerminalExit(fn){listeners.add(fn);return{dispose(){listeners.delete(fn);}};}}},server={async close(){}};
 const closing=closeOwnedTerminal(widget,server,17,10000,true);await new Promise(resolve=>setImmediate(resolve));
 assert.throws(()=>beginOwnedTerminalStart(widget),/unresolved/i);
 for(const listener of listeners)listener({terminalId:18});assert.throws(()=>beginOwnedTerminalStart(widget),/unresolved/i);
 for(const listener of listeners)listener({terminalId:17});await closing;assert.doesNotThrow(()=>beginOwnedTerminalStart(widget));assert.equal(listeners.size,0);
});
test('a shell close without an exit observer remains unconfirmed and is not retried',async()=>{
 const widget={},calls=[],server={async close(id){calls.push(id);}};
 await assert.rejects(closeOwnedTerminal(widget,server,17,10000,true),/exit observation.*unavailable/i);
 await assert.rejects(closeOwnedTerminal(widget,server,17,10000,true),/exit observation.*unavailable/i);
 assert.throws(()=>beginOwnedTerminalStart(widget),/unresolved/i);assert.deepEqual(calls,[17]);
});
test('an original shell exit delivered before its close reply remains bound to the same request',async()=>{
 let listener,release;const widget={terminalWatcher:{onTerminalExit(fn){listener=fn;return{dispose(){listener=undefined;}};}}},server={close(){listener({terminalId:17});return new Promise(resolve=>release=resolve);}};
 const closing=closeOwnedTerminal(widget,server,17,10000,true);await new Promise(resolve=>setImmediate(resolve));assert.throws(()=>beginOwnedTerminalStart(widget),/unresolved/i);release();await closing;assert.doesNotThrow(()=>beginOwnedTerminalStart(widget));assert.equal(listener,undefined);
});
test('a matching terminal id after the original attachment is replaced does not prove its exit',async()=>{
 let listener,current=true;const widget={terminalWatcher:{onTerminalExit(fn){listener=fn;return{dispose(){listener=undefined;}};}}},server={async close(){}};
 const closing=closeOwnedTerminal(widget,server,17,1000,true,()=>current);await new Promise(resolve=>setImmediate(resolve));current=false;listener({terminalId:17});
 await assert.rejects(closing,/original terminal.*changed/i);assert.throws(()=>beginOwnedTerminalStart(widget),/unresolved/i);
});
test('a backend connection loss makes a later matching shell exit unconfirmed',async()=>{
 let onExit,onDisconnect;const widget={terminalWatcher:{onTerminalExit(fn){onExit=fn;return{dispose(){onExit=undefined;}};}}};
 const server={async close(){},onDidCloseConnection(fn){onDisconnect=fn;return{dispose(){onDisconnect=undefined;}};}};
 const closing=closeOwnedTerminal(widget,server,17,1000,true);await new Promise(resolve=>setImmediate(resolve));onDisconnect();onExit({terminalId:17});
 await assert.rejects(closing,/connection changed/i);assert.throws(()=>beginOwnedTerminalStart(widget),/unresolved/i);assert.equal(onDisconnect,undefined);assert.equal(onExit,undefined);
});
test('an unconfirmed shell close expires without replay or a retained exit listener',async()=>{
 const listeners=new Set(),widget={terminalWatcher:{onTerminalExit(fn){listeners.add(fn);return{dispose(){listeners.delete(fn);}};}}};let calls=0,release;
 const server={close(){calls++;return new Promise(resolve=>release=resolve);}},closing=closeOwnedTerminal(widget,server,17,10,true);
 await assert.rejects(closing,/timed out.*unconfirmed/i);assert.equal(listeners.size,0);assert.throws(()=>beginOwnedTerminalStart(widget),/unresolved/i);
 release();await new Promise(resolve=>setImmediate(resolve));assert.throws(()=>beginOwnedTerminalStart(widget),/unresolved/i);await assert.rejects(closeOwnedTerminal(widget,server,17,10,true),/timed out/i);assert.equal(calls,1);
});
test('an earlier close without an exit observer cannot be retroactively certified',async()=>{
 const widget={},calls=[],server={async close(id){calls.push(id);}};await closeOwnedTerminal(widget,server,17);
 await assert.rejects(closeOwnedTerminal(widget,server,17,10,true),/observation.*not started/i);assert.deepEqual(calls,[17]);
});
test('a failed exit observer disposal preserves the unconfirmed close and its original failure',async()=>{
 const original=Error('close failed'),cleanup=Error('observer disposal failed'),widget={terminalWatcher:{onTerminalExit(){return{dispose(){throw cleanup;}};}}},server={async close(){throw original;}};
 await assert.rejects(closeOwnedTerminal(widget,server,17,10000,true),error=>error instanceof AggregateError&&error.cause===original&&error.errors.includes(cleanup));assert.throws(()=>beginOwnedTerminalStart(widget),/unresolved/i);
});
function fixture({patch=true,connect=true,kind='task',timeout=100,existing}={}) {
 const records=existing?.records || new Map(),events=existing?.events || [];
 if(!existing){const terminal=Object.create(TaskTerminalProcess.prototype),ring=new MultiRingBuffer({size:4096});
 terminal.id=17;terminal.exited=true;terminal.unregisterProcess=()=>{events.push('unregister');records.delete(17);};ring.enq('Hello C++ 42\r\n');terminal.createOutputStream=()=>ring.getStream();records.set(17,terminal);}
 const server=new BaseTerminalServer({get:id=>records.get(id),onDelete:()=>({dispose(){}})},{warn(){}});
 const exits=new Set();let close=server.close.bind(server);
 Object.defineProperty(server,'close',{configurable:true,get(){return async id=>{const result=await close(id);for(const listener of exits)listener({terminalId:id});return result;};},set(value){close=value;}});
 class Widget{}Widget.prototype.start=actualStart;if(patch)installOn(Widget.prototype,timeout);
 const widget=new Widget(),listeners=new Set();let open;
 Object.assign(widget,{kind,options:{},shellTerminalServer:server,terminalWatcher:{onTerminalExit(fn){exits.add(fn);return{dispose(){exits.delete(fn);}};}},get terminalId(){return this._terminalId;},resizeTerminalProcess(){},attachTerminal:id=>server.attach(id),onDidOpenEmitter:{fire(){}},onDidOpenFailureEmitter:{fire(){}},onDidDispose:fn=>{listeners.add(fn);return{dispose:()=>listeners.delete(fn)};},connectTerminalProcess(){this.waitForConnection={promise:new Promise(resolve=>{open=()=>{const process=records.get(17);if(process){const stream=process.createOutputStream();stream.on('data',chunk=>events.push(String(chunk)));}resolve();};})};if(connect)setTimeout(()=>open(),10);}});
 Object.defineProperty(widget,'terminalId',{get(){return this._terminalId;}});
 return{widget,events,records,close(){widget.isDisposed=true;for(const fn of listeners)fn();},open:()=>open()};
}
test('actual framework start loses short-task ring before delayed channel without guard; guard delivers it before release',async()=>{
 const old=fixture({patch:false});await old.widget.start(17);await new Promise(r=>setTimeout(r,30));assert.deepEqual(old.events,['unregister']);
 const fixed=fixture();await fixed.widget.start(17);await new Promise(r=>setTimeout(r,30));assert.ok(fixed.events.includes('Hello C++ 42\r\n'));assert.equal(fixed.records.size,0);
});
test('task connection failure retains original output for another attachment',async()=>{
 for(const mode of ['timeout','closed']){
  const original=fixture({connect:false,timeout:10}),pending=original.widget.start(17);if(mode==='closed'){await Promise.resolve();original.close();}
  await assert.rejects(pending,mode==='closed'?/closed/:/timed out/);assert.equal(original.records.size,1);assert.ok(!original.events.includes('unregister'));
  const retry=fixture({existing:original});await retry.widget.start(17);await new Promise(resolve=>setTimeout(resolve,30));
  assert.ok(retry.events.includes('Hello C++ 42\r\n'));assert.equal(retry.records.size,0);
 }
});
test('a mismatched attachment response never closes or releases an unowned process',async()=>{
 const f=fixture({connect:false,timeout:10}),calls=[];let connects=0;const attach=async()=>18;f.widget.attachTerminal=attach;f.widget.connectTerminalProcess=()=>{connects++;};
 f.widget.shellTerminalServer.close=async id=>calls.push(['close',id]);f.widget.shellTerminalServer.onAttachAttempted=async id=>calls.push(['release',id]);
 await assert.rejects(f.widget.start(17),/attachment identity changed/);assert.equal(connects,0);assert.equal(f.widget.attachTerminal,attach);assert.deepEqual(calls,[]);assert.equal(f.records.size,1);
});
test('a lost attachment acknowledgement settles startup without replaying the original task',async()=>{
 const f=fixture({timeout:15});let release,calls=0,closed=0;f.widget.shellTerminalServer.close=async()=>closed++;
 f.widget.shellTerminalServer.onAttachAttempted=()=>{calls++;return new Promise(resolve=>release=resolve);};
 const first=f.widget.start(17),settled=await Promise.race([first.then(()=>({ok:true}),error=>({error})),new Promise(resolve=>setTimeout(()=>resolve({hung:true}),100))]);
 if(settled.hung)release();assert.ok(!settled.hung,'startup should settle when the acknowledgement is lost');assert.match(settled.error?.message||'',/acknowledg.*unconfirmed|acknowledg.*timed out/i);
 await assert.rejects(f.widget.start(17),/acknowledg/i);assert.equal(calls,1);assert.equal(closed,0);release();await new Promise(resolve=>setImmediate(resolve));assert.equal(calls,1);
});
test('a lost existing-task attach reply cannot start a late fallback shell',async()=>{
 const f=fixture({kind:'user',timeout:10}),calls=[];let reply,connected=0;
 f.widget.attachTerminal=actualAttach;f.widget.logger={warn(){}};f.widget.connectTerminalProcess=()=>connected++;
 f.widget.shellTerminalServer.attach=id=>{calls.push(['attach',id]);return new Promise(resolve=>reply=resolve);};
 f.widget.shellTerminalServer.create=async()=>{calls.push(['create']);return 18;};
 const first=f.widget.start(17),settled=await Promise.race([first.then(()=>({ok:true}),error=>({error})),new Promise(resolve=>setTimeout(()=>resolve({hung:true}),100))]);
 if(settled.hung)reply(-1);assert.ok(!settled.hung,'an unavailable attach reply must not block startup');assert.match(settled.error?.message||'',/attach.*unconfirmed|attach.*timed out/i);
 await assert.rejects(f.widget.start(17),/attach/i);reply(-1);await new Promise(resolve=>setImmediate(resolve));assert.equal(connected,0);assert.deepEqual(calls,[['attach',17]]);assert.equal(f.records.size,1);
});
test('a lost owned-shell close acknowledgement does not hang or create another shell',async()=>{
 const f=fixture({kind:'user',connect:false,timeout:10});let release,closes=0,creates=0;
 f.widget.createTerminal=async()=>{creates++;return 17;};f.widget.shellTerminalServer.close=()=>{closes++;return new Promise(resolve=>release=resolve);};
 const first=f.widget.start(),settled=await Promise.race([first.then(()=>({ok:true}),error=>({error})),new Promise(resolve=>setTimeout(()=>resolve({hung:true}),100))]);
 if(settled.hung)release();assert.ok(!settled.hung,'startup should settle when the close acknowledgement is lost');assert.match(settled.error?.message||'',/not fully confirmed/i);
 await assert.rejects(f.widget.start(),/not fully confirmed/i);assert.equal(creates,1);assert.equal(closes,1);release();await new Promise(resolve=>setImmediate(resolve));assert.equal(closes,1);
});
test('closing while an original task attachment is pending never opens its channel',async()=>{
 const f=fixture({connect:false}),calls=[];let release,connects=0;f.widget.attachTerminal=()=>new Promise(resolve=>release=resolve);f.widget.connectTerminalProcess=()=>{connects++;};
 f.widget.shellTerminalServer.close=async id=>calls.push(['close',id]);f.widget.shellTerminalServer.onAttachAttempted=async id=>calls.push(['release',id]);
 const pending=f.widget.start(17);await Promise.resolve();f.close();release(17);
 await assert.rejects(pending,/closed/);assert.equal(connects,0);assert.deepEqual(calls,[]);assert.equal(f.records.size,1);
});
test('a new shell created by the framework after a missing attachment remains owned',async()=>{
 const f=fixture({kind:'user',connect:false,timeout:10}),calls=[];
 f.widget.shellTerminalServer.create=async()=>18;f.widget.attachTerminal=async()=>f.widget.shellTerminalServer.create({});
 f.widget.shellTerminalServer.close=async id=>calls.push(['close',id]);f.widget.shellTerminalServer.onAttachAttempted=async id=>calls.push(['release',id]);
 await assert.rejects(f.widget.start(17),/timed out/);assert.deepEqual(calls,[['close',18],['release',18]]);assert.equal(f.records.size,1);
});
test("interactive and debug shells wait for connection; existing attachment timeout does not close process",async()=>{for(const kind of ["user","debug"]){const f=fixture({kind,connect:false,timeout:10});let closes=0;f.widget.shellTerminalServer.close=async()=>{closes++;};await assert.rejects(f.widget.start(17),/timed out/);assert.equal(closes,0);const good=fixture({kind});await good.widget.start(17);assert.ok(good.events.includes("Hello C++ 42\r\n"));}});
test('new shell timeout closes only own process and late connection cannot continue run',async()=>{
 const f=fixture({kind:'debug',connect:false,timeout:10});let closes=[],runs=0;const output=[];
 f.widget.createTerminal=async()=>17;f.widget.shellTerminalServer.close=async id=>{closes.push(id);};f.widget.writeLine=text=>output.push(text);
 await assert.rejects(f.widget.start().then(()=>{runs++;}),/timed out/);
 f.open();await Promise.resolve();assert.equal(runs,0);assert.deepEqual(closes,[17]);assert.match(output[0],/retry/);
});
test('connection failure reports whether the original shell exit was confirmed before suggesting retry',async()=>{
 for(const fail of [false,true]){
  const f=fixture({kind:'user',connect:false,timeout:10}),messages=[];f.widget.createTerminal=async()=>17;f.widget.writeLine=value=>messages.push(value);
  f.widget.shellTerminalServer.close=async()=>{if(fail)throw Error('original close unavailable');};
  await assert.rejects(f.widget.start());
  assert.match(messages[0],/checking.*original.*before retry/i);
  assert.match(messages.at(-1),fail?/cleanup.*unconfirmed/i:/original terminal exited/i);
 }
});
test('terminal recovery messages follow the active Chinese locale without hiding an unknown result',async()=>{
 const {setMessageLocale}=require('../../ynx-workbench/lib/task-terminal-attachment');setMessageLocale(()=>'zh-CN');
 try{
  for(const fail of [false,true]){
   const f=fixture({kind:'user',connect:false,timeout:10}),messages=[];f.widget.createTerminal=async()=>17;f.widget.writeLine=value=>messages.push(value);f.widget.shellTerminalServer.close=async()=>{if(fail)throw Error('close unknown');};
   await assert.rejects(f.widget.start());assert.match(messages[0],/正在确认原终端/);assert.match(messages.at(-1),fail?/清理结果未确认/:/原终端已退出/);
  }
  const retained=fixture({kind:'task',connect:false,timeout:10}),messages=[];retained.widget.writeLine=value=>messages.push(value);await assert.rejects(retained.widget.start(17));assert.match(messages.at(-1),/原任务已保留/);
 }finally{setMessageLocale(()=>undefined);}
});
test('a replaced connection provider cannot certify the original shell close',async()=>{
 const f=fixture({kind:'user',connect:false,timeout:10});let closes=0;f.widget.connectionProvider={};f.widget.createTerminal=async()=>17;
 f.widget.shellTerminalServer.close=async()=>{closes++;f.widget.connectionProvider={};};
 await assert.rejects(f.widget.start(),error=>error instanceof AggregateError&&error.errors.some(item=>/original terminal.*changed/i.test(item.message)));
 await assert.rejects(f.widget.start(),/not fully confirmed/i);assert.equal(closes,1);
});
test('backend loss after shell creation never closes a possible replacement',async()=>{
 const f=fixture({kind:'user',connect:false,timeout:10});let onDisconnect,closes=0;f.widget.createTerminal=async()=>17;
 f.widget.shellTerminalServer.onDidCloseConnection=fn=>{onDisconnect=fn;return{dispose(){onDisconnect=undefined;}};};
 f.widget.shellTerminalServer.close=async()=>{closes++;};const originalConnect=f.widget.connectTerminalProcess;
 f.widget.connectTerminalProcess=function(){originalConnect.call(this);onDisconnect?.();};
 await assert.rejects(f.widget.start(),error=>error instanceof AggregateError&&error.errors.some(item=>/original terminal.*changed/i.test(item.message)));
 await assert.rejects(f.widget.start(),/not fully confirmed/i);assert.equal(closes,0);
});
test('backend loss while terminal output is connecting cannot admit a late connection',async()=>{
 const f=fixture({kind:'user',connect:false,timeout:100});let onDisconnect,closes=0;f.widget.createTerminal=async()=>17;
 f.widget.shellTerminalServer.onDidCloseConnection=fn=>{onDisconnect=fn;return{dispose(){onDisconnect=undefined;}};};f.widget.shellTerminalServer.close=async()=>{closes++;};
 const start=f.widget.start();await new Promise(resolve=>setImmediate(resolve));onDisconnect();f.open();
 await assert.rejects(start,error=>error instanceof AggregateError&&error.errors.some(item=>/original terminal.*changed/i.test(item.message)));assert.equal(closes,0);
});
test('terminal presentation failures cannot skip cleanup of the original new shell',async()=>{
 for(const failure of ['logger','output']){
  const f=fixture({kind:'user',connect:false,timeout:10}),calls=[];
  f.widget.createTerminal=async()=>17;f.widget.shellTerminalServer.close=async id=>{calls.push(id);};
  if(failure==='logger')f.widget.logger={warn(){throw Error('logger failed');}};
  else f.widget.writeLine=()=>{throw Error('terminal output failed');};
  await assert.rejects(f.widget.start(),/timed out/);assert.deepEqual(calls,[17]);assert.equal(f.records.size,0);
 }
});
test('a logging failure cannot turn a connected original terminal into a failed start',async()=>{
 const f=fixture({kind:'user'});let closes=0;f.widget.createTerminal=async()=>17;f.widget.shellTerminalServer.close=async()=>{closes++;};f.widget.logger={info(){throw Error('logger failed');}};
 await f.widget.start();assert.equal(closes,0);
});
test('asynchronous diagnostic failures do not escape terminal connection or its cleanup',async()=>{
 const connected=fixture({kind:'user'});connected.widget.logger={info:()=>Promise.reject(Error('diagnostic failed'))};
 await connected.widget.start(17);assert.equal(connected.records.size,0);
 const failed=fixture({kind:'user',connect:false,timeout:10});let closes=0;failed.widget.createTerminal=async()=>17;failed.widget.shellTerminalServer.close=async()=>{closes++;};
 failed.widget.logger={warn:()=>Promise.reject(Error('diagnostic failed'))};await assert.rejects(failed.widget.start(),/timed out/);
 await new Promise(resolve=>setImmediate(resolve));assert.equal(closes,1);
});
test('listener disposal failure still releases the original attachment and remains unresolved',async()=>{
 const f=fixture({kind:'user',connect:false,timeout:10}),failure=Error('listener disposal failed');let closes=0;
 f.widget.createTerminal=async()=>17;f.widget.shellTerminalServer.close=async()=>{closes++;};f.widget.onDidDispose=()=>({dispose(){throw failure;}});
 await assert.rejects(f.widget.start(),error=>error instanceof AggregateError&&error.errors.includes(failure)&&/timed out/.test(error.cause.message));
 assert.equal(closes,1);assert.equal(f.records.size,0);
 await assert.rejects(f.widget.start(),error=>error instanceof AggregateError&&error.errors.includes(failure));
});
test('failure notification dismissal never blocks rejection or cleanup',async()=>{
 const {setNotification}=require('../../ynx-workbench/lib/task-terminal-attachment');let notices=0;
 setNotification(()=>{notices++;return new Promise(()=>{});});
 try{const f=fixture({kind:'user',connect:false,timeout:10});await assert.rejects(f.widget.start(17),/timed out/);assert.equal(notices,1);}finally{setNotification(()=>{});}
});
test('real listen open failure reaches Deferred; late successful channel closes without handler',async()=>{
 const {Deferred}=require('@theia/core/lib/common/promise-util');
 for(const late of [false,true]){
  const f=fixture({kind:'debug',connect:false,timeout:10});let handler,closed=0,handled=0;
  f.widget.connectionProvider={openChannel:async(_path,fn)=>{if(!late)throw Error('channel already open');handler=fn;},listen(){throw Error('not used');}};
  f.widget.connectTerminalProcess=function(){this.waitForConnection=new Deferred();this.connectionProvider.listen('/services/terminals/17',()=>{handled++;this.waitForConnection.resolve();},false);};
  await assert.rejects(f.widget.start(17),late?/timed out/:/channel already open/);
  if(late)handler('/services/terminals/17',{close(){closed++;}});
  assert.equal(handled,0);assert.equal(closed,late?1:0);
 }
});
test('a channel opened after backend loss is closed before connecting the original terminal',async()=>{
 const {Deferred}=require('@theia/core/lib/common/promise-util'),f=fixture({kind:'debug',connect:false,timeout:100});let disconnect,handler,closed=0,handled=0;
 f.widget.shellTerminalServer.onDidCloseConnection=fn=>{disconnect=fn;return{dispose(){disconnect=undefined;}};};
 f.widget.connectionProvider={openChannel:async(_path,fn)=>{handler=fn;},listen(){throw Error('not used');}};
 f.widget.connectTerminalProcess=function(){this.waitForConnection=new Deferred();this.connectionProvider.listen('/services/terminals/17',()=>{handled++;this.waitForConnection.resolve();},false);};
 const start=f.widget.start(17);await new Promise(resolve=>setImmediate(resolve));disconnect();handler('/services/terminals/17',{close(){closed++;}});
 await assert.rejects(start,/connection.*changed/i);assert.equal(handled,0);assert.equal(closed,1);assert.equal(f.records.size,1);
});
test('old open rejection cannot reject replacement start Deferred',async()=>{
 const {Deferred}=require('@theia/core/lib/common/promise-util');const f=fixture({kind:'user',connect:false,timeout:10});let rejectOld;let attempt=0;
 f.widget.connectionProvider={openChannel:(_path,handler)=>++attempt===1?new Promise((_r,reject)=>{rejectOld=reject;}):Promise.resolve().then(()=>handler('/services/terminals/17',{close(){}}))};
 f.widget.connectTerminalProcess=function(){this.waitForConnection=new Deferred();this.connectionProvider.listen('/services/terminals/17',()=>this.waitForConnection.resolve(),false);};
 await assert.rejects(f.widget.start(17),/timed out/);f.widget.attachTerminal=async()=>17;const next=f.widget.start(17);rejectOld(Error('late old failure'));await next;assert.equal(attempt,2);
});
const flush=()=>new Promise(resolve=>setImmediate(resolve));
test('a stale connection observer cannot reject a later terminal start',async()=>{
 const f=fixture({kind:'user'}),observers=[];let opens=0,finishSecond;
 f.widget.shellTerminalServer.onDidCloseConnection=fn=>{observers.push(fn);return{dispose(){throw Error('observer disposal failed');}};};
 f.widget.createTerminal=async()=>17;
 f.widget.connectTerminalProcess=function(){
  if(++opens===1)this.waitForConnection={promise:Promise.resolve(),reject(){}};
  else {let reject;const promise=new Promise((resolve,fail)=>{finishSecond=resolve;reject=fail;});this.waitForConnection={promise,reject};}
 };
 await f.widget.start();const next=f.widget.start();await flush();assert.equal(opens,2);
 observers[0]();finishSecond();await next;assert.equal(f.widget.terminalId,17);
});
test('overlapping real starts restore original services and preserve order',async()=>{
 const f=fixture({kind:'user'}),creates=[];const server=f.widget.shellTerminalServer,provider={openChannel:async()=>{}};f.widget.connectionProvider=provider;
 f.widget.createTerminal=()=>new Promise(resolve=>creates.push(resolve));
 const first=f.widget.start(),second=f.widget.start();await flush();assert.equal(creates.length,1);
 creates[0](17);await first;await flush();assert.equal(creates.length,2);creates[1](18);await second;
 assert.equal(f.widget.shellTerminalServer,server);assert.equal(f.widget.connectionProvider,provider);assert.equal(f.widget.terminalId,18);
});
test('failed first real start does not block queued retry',async()=>{
 const f=fixture({kind:'user'});let attempts=0;
 f.widget.createTerminal=async()=>{if(++attempts===1)throw Error('creation failed');return 17;};
 const first=f.widget.start(),second=f.widget.start();await assert.rejects(first,/creation failed/);await second;assert.equal(attempts,2);
});
test('an unconfirmed original shell cleanup blocks a queued second start',async()=>{
 const f=fixture({kind:'user',connect:false,timeout:10}),cleanup=Error('original process close unknown');let creates=0;
 f.widget.createTerminal=async()=>{creates++;return 17;};f.widget.shellTerminalServer.close=async()=>{throw cleanup;};
 const first=f.widget.start(),second=f.widget.start();const results=await Promise.allSettled([first,second]);
 assert.equal(results[0].status,'rejected');assert.ok(results[0].reason instanceof AggregateError);
 assert.equal(results[1].status,'rejected');assert.equal(results[1].reason,results[0].reason);assert.equal(creates,1);
});
for(const failureAt of ['creation acknowledgement','created process metadata'])test(`an unknown ${failureAt} blocks another terminal creation`,async()=>{
 const f=fixture({kind:'user'}),failure=Error(failureAt+' unknown');let creates=0;
 f.widget.shellTerminalServer.create=async()=>{creates++;if(failureAt==='creation acknowledgement')throw failure;return 17;};
 f.widget.shellTerminalServer.getProcessInfo=async()=>{throw failure;};
 f.widget.createTerminal=async function(){const id=await this.shellTerminalServer.create({});await this.shellTerminalServer.getProcessInfo(id);return id;};
 const first=f.widget.start(),second=f.widget.start();const results=await Promise.allSettled([first,second]);
 assert.ok(results.every(row=>row.status==='rejected'&&row.reason===failure));assert.equal(creates,1);
});
test('the real Theia creation path never repeats a process after metadata lookup fails',async()=>{
 const f=fixture({kind:'user'}),failure=Error('created process metadata unknown');let creates=0;
 Object.assign(f.widget,{createTerminal:actualCreate,options:{cwd:{toString:()=> 'file:///project'},shellPath:'/bin/sh',shellArgs:[]},term:{cols:80,rows:24},preferences:{}});
 f.widget.shellTerminalServer.create=async()=>{creates++;return 17;};f.widget.shellTerminalServer.getProcessInfo=async()=>{throw failure;};
 const results=await Promise.allSettled([f.widget.start(),f.widget.start()]);
 assert.ok(results.every(row=>row.status==='rejected'&&row.reason===failure));assert.equal(creates,1);
});
for(const phase of ['create','metadata'])test(`a backend loss before the original ${phase} reply blocks later terminal operations`,async()=>{
 const f=fixture({kind:'user'}),calls=[];let disconnect,release;
 Object.assign(f.widget,{createTerminal:actualCreate,options:{cwd:{toString:()=> 'file:///project'},shellPath:'/bin/sh',shellArgs:[]},term:{cols:80,rows:24},preferences:{},resizeTerminalProcess(){calls.push('resize');},connectTerminalProcess(){calls.push('connect');}});
 f.widget.shellTerminalServer.onDidCloseConnection=fn=>{disconnect=fn;return{dispose(){disconnect=undefined;}};};
 f.widget.shellTerminalServer.create=()=>{calls.push('create');return phase==='create'?new Promise(resolve=>release=resolve):Promise.resolve(17);};
 f.widget.shellTerminalServer.getProcessInfo=()=>{calls.push('metadata');return new Promise(resolve=>release=resolve);};
 const first=f.widget.start();await new Promise(resolve=>setImmediate(resolve));disconnect();release(phase==='create'?17:{executable:'/bin/sh'});
 await assert.rejects(first,/terminal.*connection.*changed/i);await assert.rejects(f.widget.start(),/terminal.*connection.*changed/i);
 assert.deepEqual(calls,phase==='create'?['create']:['create','metadata']);
});
test('a late missing-attachment reply after backend loss cannot create a fallback shell',async()=>{
 const f=fixture({kind:'user'}),calls=[];let disconnect,release;f.widget.attachTerminal=actualAttach;f.widget.logger={warn(){}};
 f.widget.shellTerminalServer.onDidCloseConnection=fn=>{disconnect=fn;return{dispose(){disconnect=undefined;}};};
 f.widget.shellTerminalServer.attach=()=>{calls.push('attach');return new Promise(resolve=>release=resolve);};f.widget.shellTerminalServer.create=async()=>{calls.push('create');return 18;};f.widget.connectTerminalProcess=()=>calls.push('connect');
 const first=f.widget.start(17);await new Promise(resolve=>setImmediate(resolve));disconnect();release(-1);
 await assert.rejects(first,/terminal.*connection.*changed/i);await assert.rejects(f.widget.start(17),/terminal.*connection.*changed/i);assert.deepEqual(calls,['attach']);
});
for(const missing of ['create','metadata'])test(`a lost ${missing} reply cannot hang or replay real terminal creation`,async()=>{
 const f=fixture({kind:'user',timeout:10}),calls=[];let release,connected=0;
 Object.assign(f.widget,{createTerminal:actualCreate,options:{cwd:{toString:()=> 'file:///project'},shellPath:'/bin/sh',shellArgs:[]},term:{cols:80,rows:24},preferences:{}});
 f.widget.connectTerminalProcess=()=>connected++;f.widget.shellTerminalServer.create=()=>{calls.push('create');return missing==='create'?new Promise(resolve=>release=resolve):Promise.resolve(17);};
 f.widget.shellTerminalServer.getProcessInfo=()=>{calls.push('metadata');return new Promise(resolve=>release=resolve);};
 const first=f.widget.start(),settled=await Promise.race([first.then(()=>({ok:true}),error=>({error})),new Promise(resolve=>setTimeout(()=>resolve({hung:true}),100))]);
 if(settled.hung)release(missing==='create'?17:{executable:'/bin/sh'});assert.ok(!settled.hung,'startup must settle after an unavailable original reply');assert.match(settled.error?.message||'',/terminal.*timed out/i);
 await assert.rejects(f.widget.start(),/terminal.*timed out/i);release(missing==='create'?17:{executable:'/bin/sh'});await flush();assert.equal(connected,0);assert.deepEqual(calls,missing==='create'?['create']:['create','metadata']);
});
test('disposed queued start never creates another process; widgets remain independent',async()=>{
 const a=fixture({kind:'user'}),b=fixture({kind:'user'});let releaseA,releaseB,countA=0,countB=0;
 a.widget.createTerminal=()=>{countA++;return new Promise(resolve=>{releaseA=resolve;});};
 b.widget.createTerminal=()=>{countB++;return new Promise(resolve=>{releaseB=resolve;});};
 a.widget.shellTerminalServer.close=async()=>{};
 const first=a.widget.start(),queued=a.widget.start(),other=b.widget.start();
 const rejectedFirst=assert.rejects(first,/closed/),rejectedQueued=assert.rejects(queued,/closed/);
 await flush();assert.equal(countA,1);assert.equal(countB,1);a.close();releaseA(17);releaseB(17);
 await Promise.all([rejectedFirst,rejectedQueued,other]);assert.equal(countA,1);
});
test('first start retains synchronous creation; immediate dispose prevents queued creation',async()=>{
 const f=fixture({kind:'user'});let count=0,release;f.widget.createTerminal=()=>{count++;return new Promise(resolve=>{release=resolve;});};f.widget.shellTerminalServer.close=async()=>{};
 const first=f.widget.start();assert.equal(count,1);const queued=f.widget.start();f.close();
 const rejectedFirst=assert.rejects(first,/closed/),rejectedQueued=assert.rejects(queued,/closed/);release(17);
 await Promise.all([rejectedFirst,rejectedQueued]);assert.equal(count,1);
});
const sendBegin=source.indexOf('    sendText(text) {'),sendEnd=source.indexOf('    async executeCommand(',sendBegin);
const actualSendText=vm.runInNewContext('({'+source.slice(sendBegin,sendEnd)+'})').sendText;
const connectBegin=source.indexOf('    connectTerminalProcess() {'),connectEnd=source.indexOf('    async reconnectTerminalProcess(',connectBegin);
const actualConnect=vm.runInNewContext('({'+source.slice(connectBegin,connectEnd)+'})',{
 promise_util_1:require('@theia/core/lib/common/promise-util'),
 terminal_protocol_1:require('@theia/terminal/lib/common/terminal-protocol'),
 core_1:require('@theia/core/lib/common/disposable'),
}).connectTerminalProcess;
function missingTaskFixture({patch=true}={}){
 const{DisposableCollection}=require('@theia/core/lib/common/disposable');
 const records=new Map(),paths=[],writes=[],attachments=[];let failures=0;
 const server=new BaseTerminalServer({get:id=>records.get(id),onDelete:()=>({dispose(){}})},{warn(){}});
 server.onAttachAttempted=async id=>{attachments.push(id);};
 const channel={onMessage(){},onClose(){},getWriteBuffer:()=>({writeString(text){writes.push(text);return this;},commit(){}})};
 const provider={async openChannel(path,handler){paths.push(path);handler(path,channel);},listen(path,handler){void this.openChannel(path,handler);}};
 class Widget{}Widget.prototype.start=actualStart;Widget.prototype.sendText=actualSendText;Widget.prototype.connectTerminalProcess=actualConnect;
 if(patch)installOn(Widget.prototype);
 const widget=new Widget();Object.assign(widget,{kind:'task',options:{},shellTerminalServer:server,connectionProvider:provider,
  attachTerminal:id=>server.attach(id),resizeTerminalProcess(){},onDidOpenEmitter:{fire(){}},onDidOpenFailureEmitter:{fire(){failures++;}},
  toDispose:[],toDisposeOnConnect:new DisposableCollection(),term:{onData:()=>({dispose(){}}),onBinary:()=>({dispose(){}})},write(){},
 });Object.defineProperty(widget,'terminalId',{get(){return this._terminalId;}});
 return{widget,records,paths,writes,attachments,get failures(){return failures;}};
}
test('retained start negative control opens a channel for a missing task before rejecting',async()=>{
 const f=missingTaskFixture({patch:false});await assert.rejects(f.widget.start(99),/Failed to start terminal/);
 assert.deepEqual(f.paths,['/services/terminals/-1']);assert.equal(f.failures,1);
});
test('missing task attachment opens no invalid channel, settles input and permits a valid retry',async()=>{
 const f=missingTaskFixture();await assert.rejects(f.widget.start(99),/Failed to start terminal/);
 await assert.rejects(f.widget.waitForConnection.promise,/Terminal process was not found/);
 assert.equal(f.failures,1);assert.deepEqual(f.paths,[]);assert.deepEqual(f.attachments,[]);
 f.widget.sendText('must-not-send-to-missing-task');await flush();assert.deepEqual(f.writes,[]);
 const terminal=Object.create(TaskTerminalProcess.prototype);terminal.id=17;f.records.set(17,terminal);
 assert.equal(await f.widget.start(17),17);f.widget.sendText('valid-retry');await flush();
 assert.deepEqual(f.paths,['/services/terminals/17']);assert.deepEqual(f.attachments,[17]);assert.deepEqual(f.writes,['valid-retry']);
});
function textFixture(){class Widget{}Widget.prototype.start=async()=>{};Widget.prototype.sendText=actualSendText;installOn(Widget.prototype);const widget=new Widget();widget.options={};return widget;}
test('tracked input rechecks terminal identity at the synchronous write boundary',async()=>{
 const {beginInputTracking,confirmTrackedInput,endInputTracking}=require('../../ynx-workbench/lib/task-terminal-attachment'),{Deferred}=require('@theia/core/lib/common/promise-util');
 const widget=textFixture(),sent=[];widget.terminalId=456;widget.waitForConnection=new Deferred();const ticket=beginInputTracking(widget,async()=>{queueMicrotask(()=>{widget.terminalId=789;});return true;},()=>widget.terminalId===456);
 widget.sendText('original');widget.waitForConnection.resolve({getWriteBuffer(){let value;return{writeString(text){value=text;return this;},commit(){sent.push(value);}};}});
 try{await assert.rejects(confirmTrackedInput(widget,ticket),/identity|unavailable/i);assert.deepEqual(sent,[]);}finally{endInputTracking(widget,ticket);}
});
test('a connection replaced while preparing input is never committed',async()=>{
 const {beginInputTracking,confirmTrackedInput,endInputTracking}=require('../../ynx-workbench/lib/task-terminal-attachment'),{Deferred}=require('@theia/core/lib/common/promise-util');
 const widget=textFixture(),sent=[];widget.waitForConnection=new Deferred();const ticket=beginInputTracking(widget);widget.sendText('original');
 widget.waitForConnection.resolve({getWriteBuffer(){return{writeString(){widget.waitForConnection=new Deferred();return this;},commit(){sent.push('committed');}};}});
 try{await assert.rejects(confirmTrackedInput(widget,ticket),/identity|unavailable/i);assert.deepEqual(sent,[]);}finally{endInputTracking(widget,ticket);}
});
test('a rejected tracked input disposes its real uncommitted Theia buffer',async()=>{
 const {beginInputTracking,confirmTrackedInput,endInputTracking}=require('../../ynx-workbench/lib/task-terminal-attachment'),{Deferred}=require('@theia/core/lib/common/promise-util'),{Uint8ArrayWriteBuffer}=require('@theia/core/lib/common/message-rpc/uint8-array-message-buffer');
 const widget=textFixture(),buffer=new Uint8ArrayWriteBuffer();let commits=0;buffer.onCommit(()=>commits++);widget.waitForConnection=new Deferred();const ticket=beginInputTracking(widget,()=>true,()=>false);
 widget.sendText('original');widget.waitForConnection.resolve({getWriteBuffer(){return buffer;}});
 try{await assert.rejects(confirmTrackedInput(widget,ticket),/identity|unavailable/i);assert.equal(commits,0);assert.equal(buffer.isDisposed,true);}finally{endInputTracking(widget,ticket);buffer.dispose();}
});
test('an input encoding failure disposes the acquired Theia buffer',async()=>{
 const {beginInputTracking,confirmTrackedInput,endInputTracking}=require('../../ynx-workbench/lib/task-terminal-attachment'),{Deferred}=require('@theia/core/lib/common/promise-util'),{Uint8ArrayWriteBuffer}=require('@theia/core/lib/common/message-rpc/uint8-array-message-buffer');
 const widget=textFixture(),buffer=new Uint8ArrayWriteBuffer(),failure=Error('encoding failed');buffer.writeString=()=>{throw failure;};widget.waitForConnection=new Deferred();const ticket=beginInputTracking(widget);
 widget.sendText('original');widget.waitForConnection.resolve({getWriteBuffer(){return buffer;}});
 try{await assert.rejects(confirmTrackedInput(widget,ticket),error=>error===failure);assert.equal(buffer.isDisposed,true);}finally{endInputTracking(widget,ticket);buffer.dispose();}
});
test('a failed original terminal write prevents subsequent queued text on that connection',async()=>{
 const {Deferred}=require('@theia/core/lib/common/promise-util'),widget=textFixture(),writes=[];
 widget.waitForConnection=new Deferred();widget.sendText('first');widget.sendText('second');
 widget.waitForConnection.resolve({getWriteBuffer(){return{writeString(text){writes.push(text);return this;},commit(){throw Error('original write outcome unknown');}};}});
 await flush();assert.deepEqual(writes,['first']);
 widget.waitForConnection=new Deferred();widget.sendText('new-connection');
 widget.waitForConnection.resolve({getWriteBuffer(){return{writeString(text){writes.push(text);return this;},commit(){}};}});
 await flush();assert.deepEqual(writes,['first','new-connection']);
});
test('input tracking refuses to identify an ambiguous pair of writes as one original command',async()=>{
 const {beginInputTracking,confirmTrackedInput,endInputTracking}=require('../../ynx-workbench/lib/task-terminal-attachment'),{Deferred}=require('@theia/core/lib/common/promise-util');
 const widget=textFixture(),sent=[];widget.waitForConnection=new Deferred();const ticket=beginInputTracking(widget);
 widget.sendText('one');widget.sendText('two');widget.waitForConnection.resolve({getWriteBuffer(){return{writeString(text){sent.push(text);return this;},commit(){}};}});
 await assert.rejects(confirmTrackedInput(widget,ticket),/could not be identified/);await flush();assert.deepEqual(sent,['one','two']);endInputTracking(widget,ticket);
});
test('abandoned tracked input is not written when its connection resolves later',async()=>{
 const {beginInputTracking,endInputTracking}=require('../../ynx-workbench/lib/task-terminal-attachment'),{Deferred}=require('@theia/core/lib/common/promise-util');
 const widget=textFixture(),sent=[];widget.waitForConnection=new Deferred();const ticket=beginInputTracking(widget);
 widget.sendText('original');endInputTracking(widget,ticket);
 widget.waitForConnection.resolve({getWriteBuffer(){return{writeString(text){sent.push(text);return this;},commit(){}};}});
 await flush();assert.deepEqual(sent,[]);
});
test('a stalled tracked terminal input expires without sending through a late connection',async()=>{
 const {beginInputTracking,confirmTrackedInput,endInputTracking}=require('../../ynx-workbench/lib/task-terminal-attachment'),{Deferred}=require('@theia/core/lib/common/promise-util');
 const widget=textFixture(),sent=[];widget.waitForConnection=new Deferred();const ticket=beginInputTracking(widget);widget.sendText('original');
 const pending=confirmTrackedInput(widget,ticket,10),outcome=await Promise.race([pending.then(()=>null,error=>error),new Promise(resolve=>setTimeout(()=>resolve('hung'),80))]);
 if(outcome==='hung')endInputTracking(widget,ticket);assert.notEqual(outcome,'hung');assert.match(outcome?.message||'',/input.*timed out/i);
 widget.waitForConnection.resolve({getWriteBuffer(){return{writeString(text){sent.push(text);return this;},commit(){}};}});await flush();assert.deepEqual(sent,[]);endInputTracking(widget,ticket);
});
test('a timed-out project check cannot send tracked input when its result arrives late',async()=>{
 const {beginInputTracking,confirmTrackedInput,endInputTracking}=require('../../ynx-workbench/lib/task-terminal-attachment');
 const widget=textFixture(),sent=[];let release,entered;const started=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve);
 widget.waitForConnection={promise:Promise.resolve({getWriteBuffer(){return{writeString(text){sent.push(text);return this;},commit(){}};}})};
 const ticket=beginInputTracking(widget,async()=>{entered();return gate;});widget.sendText('original');await started;
 await assert.rejects(confirmTrackedInput(widget,ticket,10),/input.*timed out/i);release(true);await flush();assert.deepEqual(sent,[]);endInputTracking(widget,ticket);
});
test('actual sendText negative control rejects derived promise unhandled',async()=>{
 const{spawnSync}=await import('node:child_process');
 const code=`const send=(${actualSendText.toString().replace('sendText(text)', 'function(text)')});let reject;const promise=new Promise((_r,r)=>reject=r);promise.catch(()=>{});process.once('unhandledRejection',()=>console.log('EXPECTED_UNHANDLED'));send.call({waitForConnection:{promise}},'fixture');reject(Error('failure'));setTimeout(()=>{},10);`;
 const result=spawnSync(process.execPath,['-e',code],{encoding:'utf8'});assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/EXPECTED_UNHANDLED/);
});
test('owned sendText writes once, handles rejection and discards stale/disposed connection text',async()=>{
 const{Deferred}=require('@theia/core/lib/common/promise-util');const sent=[];const channel={getWriteBuffer:()=>({writeString(text){sent.push(text);return this;},commit(){}})};
 const a=textFixture(),b=textFixture();a.waitForConnection=new Deferred();assert.equal(a.sendText('once'),undefined);a.waitForConnection.resolve(channel);await flush();assert.deepEqual(sent,['once']);
 a.waitForConnection=new Deferred();a.sendText('failed');a.waitForConnection.reject(Error('failure'));await flush();assert.deepEqual(sent,['once']);
 const old=a.waitForConnection=new Deferred();a.sendText('stale');a.waitForConnection=new Deferred();old.resolve(channel);await flush();assert.deepEqual(sent,['once']);
 a.sendText('disposed');a.isDisposed=true;a.waitForConnection.resolve(channel);b.waitForConnection=new Deferred();b.sendText('other-widget');b.waitForConnection.resolve(channel);await flush();assert.deepEqual(sent,['once','other-widget']);
});
test('pseudo terminal keeps exact original send behavior',async()=>{
 const widget=textFixture();widget.options.isPseudoTerminal=true;let sent;widget.waitForConnection={promise:Promise.resolve({getWriteBuffer:()=>({writeString(text){sent=text;return this;},commit(){}})})};assert.equal(widget.sendText('pseudo'),undefined);await flush();assert.equal(sent,'pseudo');
});
test('timed-out start never sends its pending text when channel arrives late',async()=>{
 const{Deferred}=require('@theia/core/lib/common/promise-util');class Widget{}Widget.prototype.start=actualStart;Widget.prototype.sendText=actualSendText;installOn(Widget.prototype,10);
 const w=new Widget();let pending,writes=0,onExit;Object.assign(w,{options:{},kind:'user',createTerminal:async()=>17,resizeTerminalProcess(){},connectTerminalProcess(){pending=this.waitForConnection=new Deferred();},terminalWatcher:{onTerminalExit(fn){onExit=fn;return{dispose(){onExit=undefined;}};}},shellTerminalServer:{onAttachAttempted:async()=>{},close:async()=>{onExit?.({terminalId:17});}},onDidOpenEmitter:{fire(){w.sendText('must-not-replay');}},onDidOpenFailureEmitter:{fire(){}}});Object.defineProperty(w,'terminalId',{get(){return this._terminalId;}});
 await assert.rejects(w.start(),/timed out/);pending.resolve({getWriteBuffer(){writes++;return{writeString(){return this;},commit(){}};}});await flush();assert.equal(writes,0);
});
test('backend loss prevents queued terminal input from reaching a late replacement channel',async()=>{
 const {Deferred}=require('@theia/core/lib/common/promise-util');class Widget{}Widget.prototype.start=actualStart;Widget.prototype.sendText=actualSendText;installOn(Widget.prototype,100);
 const w=new Widget();let disconnect,handler,writes=0,closed=0;
 Object.assign(w,{options:{},kind:'debug',attachTerminal:async()=>17,resizeTerminalProcess(){},connectionProvider:{async openChannel(_path,fn){handler=fn;}},
  connectTerminalProcess(){this.waitForConnection=new Deferred();this.connectionProvider.listen('/services/terminals/17',(_path,channel)=>this.waitForConnection.resolve(channel),false);},
  shellTerminalServer:{onDidCloseConnection(fn){disconnect=fn;return{dispose(){disconnect=undefined;}};},async onAttachAttempted(){}},onDidOpenEmitter:{fire(){w.sendText('original input');}},onDidOpenFailureEmitter:{fire(){}}});
 Object.defineProperty(w,'terminalId',{get(){return this._terminalId;}});const start=w.start(17);await new Promise(resolve=>setImmediate(resolve));disconnect();
 handler('/services/terminals/17',{close(){closed++;},getWriteBuffer(){writes++;return{writeString(){return this;},commit(){}};}});
 await assert.rejects(start,/connection.*changed/i);await new Promise(resolve=>setImmediate(resolve));assert.equal(writes,0);assert.equal(closed,1);
});
test('terminal connection failure keeps first cause and both cleanup failures',async()=>{
 const {Deferred}=require('@theia/core/lib/common/promise-util');class Widget{}Widget.prototype.start=actualStart;installOn(Widget.prototype,10);
 const closeError=Error('close failed'),releaseError=Error('release failed'),calls=[];
 const widget=new Widget();Object.assign(widget,{options:{},kind:'user',createTerminal:async()=>17,resizeTerminalProcess(){},connectTerminalProcess(){this.waitForConnection=new Deferred();},shellTerminalServer:{async close(){calls.push('close');throw closeError;},async onAttachAttempted(){calls.push('release');throw releaseError;}},onDidOpenEmitter:{fire(){}},onDidOpenFailureEmitter:{fire(){}}});Object.defineProperty(widget,'terminalId',{get(){return this._terminalId;}});
 await assert.rejects(widget.start(),error=>{assert.ok(error instanceof AggregateError);assert.match(error.errors[0].message,/timed out/);assert.equal(error.errors[1],closeError);assert.equal(error.errors[2],releaseError);assert.equal(error.cause,error.errors[0]);return true;});assert.deepEqual(calls,['close','release']);
});

test('terminal commands without an input connection notify without replaying text', async () => {
 const {setNotification}=require('../../ynx-workbench/lib/task-terminal-attachment'),{Deferred}=require('@theia/core/lib/common/promise-util');
 const widget=textFixture(),notices=[],sent=[];setNotification(reason=>notices.push(reason));
 try {
  widget.sendText('first');widget.sendText('second');await flush();assert.deepEqual(notices,['input']);assert.deepEqual(sent,[]);
  widget.waitForConnection=new Deferred();widget.sendText('third');widget.waitForConnection.resolve({getWriteBuffer(){return{writeString(text){sent.push(text);return this;},commit(){}};}});await flush();
  assert.deepEqual(sent,['third']);widget.waitForConnection=undefined;widget.sendText('fourth');await flush();
  assert.deepEqual(notices,['input','input']);assert.deepEqual(sent,['third']);
 } finally {setNotification(()=>{});}
});

test('failed input channels report input uncertainty once and ignore disposed terminals', async () => {
 const {setNotification}=require('../../ynx-workbench/lib/task-terminal-attachment'),{Deferred}=require('@theia/core/lib/common/promise-util');
 const widget=textFixture(),notices=[];setNotification(reason=>notices.push(reason));
 try {
  widget.waitForConnection=new Deferred();widget.sendText('first');widget.sendText('second');widget.waitForConnection.reject(Error('connection lost'));await flush();
  assert.deepEqual(notices,['input']);const closed=textFixture();closed.isDisposed=true;closed.sendText('discarded');await flush();assert.deepEqual(notices,['input']);
 } finally {setNotification(()=>{});}
});

test('an unavailable input notice cannot throw or hold a later connection', async () => {
 const {setNotification}=require('../../ynx-workbench/lib/task-terminal-attachment'),{Deferred}=require('@theia/core/lib/common/promise-util');
 const widget=textFixture(),sent=[];setNotification(()=>Promise.reject(Error('notice unavailable')));
 try {
  assert.doesNotThrow(()=>widget.sendText('not sent'));await flush();widget.waitForConnection=new Deferred();widget.sendText('new input');
  widget.waitForConnection.resolve({getWriteBuffer(){return{writeString(text){sent.push(text);return this;},commit(){}};}});await flush();assert.deepEqual(sent,['new input']);
 } finally {setNotification(()=>{});}
});

test('actual Theia keyboard input reports a failed original channel without replay', async () => {
 const {setNotification}=require('../../ynx-workbench/lib/task-terminal-attachment');const f=missingTaskFixture(),notices=[],writes=[];let key;
 f.records.set(17,Object.assign(Object.create(TaskTerminalProcess.prototype),{id:17}));f.widget.deviceStatusCodes=new Set();f.widget.disableEnterWhenAttachCloseListener=()=>false;
 f.widget.term.onData=fn=>{key=fn;return{dispose(){key=undefined;}};};
 f.widget.connectionProvider.openChannel=async(path,handler)=>handler(path,{onMessage(){},onClose(){},getWriteBuffer(){let text;return{writeString(value){text=value;return this;},commit(){writes.push(text);throw Error('original write result unknown');},dispose(){}};}});
 setNotification(reason=>notices.push(reason));
 try {await f.widget.start(17);assert.equal(typeof key,'function');assert.throws(()=>key('original'),/unknown/);await flush();assert.deepEqual(writes,['original']);assert.deepEqual(notices,['input']);
  assert.throws(()=>key('later'),/unavailable|unconfirmed/i);assert.deepEqual(writes,['original']);
 } finally {setNotification(()=>{});}
});

test('actual Theia keyboard callbacks reach the original PTY and reject a stale callback after reattach', {skip:process.platform!=='darwin',timeout:8000}, async () => {
 const {TerminalProcess,ProcessManager,MultiRingBuffer}=require('@theia/process/lib/node');
 const root=await realpath(await mkdtemp('/private/tmp/ynx-keyboard-pty-')),logger={debug(){},info(){},warn(){},error(){}},manager=new ProcessManager(logger);
 const terminal=new TerminalProcess({command:'/bin/cat',args:[],options:{cwd:root,env:process.env,cols:80,rows:24}},manager,new MultiRingBuffer({size:4096}),logger);
 const exit=new Promise(resolve=>terminal.terminal.onExit(resolve));let output='',signalOutput;terminal.terminal.onData(data=>{output+=data;signalOutput?.();});
 const waitFor=async text=>{const deadline=Date.now()+3000;while(!output.includes(text)){if(Date.now()>deadline)throw Error('PTY output timed out');await new Promise((resolve,reject)=>{let timer=setTimeout(()=>{signalOutput=undefined;reject(Error('PTY output timed out'));},3000);signalOutput=()=>{clearTimeout(timer);signalOutput=undefined;resolve();};});}};
 const f=missingTaskFixture();f.records.set(terminal.id,terminal);f.widget.deviceStatusCodes=new Set();f.widget.disableEnterWhenAttachCloseListener=()=>false;
 const {BasicChannel}=require('@theia/core/lib/common/message-rpc/channel'),{Uint8ArrayWriteBuffer,Uint8ArrayReadBuffer}=require('@theia/core/lib/common/message-rpc/uint8-array-message-buffer');
 let key,channel,writes=[];f.widget.term.onData=fn=>{key=fn;return{dispose(){if(key===fn)key=undefined;}};};
 f.widget.connectionProvider.openChannel=async(path,handler)=>{channel=new BasicChannel(()=>{const buffer=new Uint8ArrayWriteBuffer();buffer.onCommit(bytes=>{const value=new Uint8ArrayReadBuffer(bytes).readString();writes.push(value);terminal.write(value);});return buffer;});handler(path,channel);};
 try {
  await f.widget.start(terminal.id);const oldKey=key;oldKey('first-pty-line\n');await waitFor('first-pty-line');channel.onCloseEmitter.fire({reason:'test disconnect'});channel.close();assert.equal(key,undefined);
  await f.widget.start(terminal.id);assert.equal(typeof key,'function');assert.throws(()=>oldKey('stale-pty-line\n'),/unavailable|unconfirmed/i);
  key('second-pty-line\n');await waitFor('second-pty-line');assert.deepEqual(writes,['first-pty-line\n','second-pty-line\n']);assert.doesNotMatch(output,/stale-pty-line/);
 } finally {terminal.kill();await exit;await rm(root,{recursive:true,force:true});}
});

test('a failed shared terminal buffer is disposed once on the actual sendText path', async () => {
 const {setNotification}=require('../../ynx-workbench/lib/task-terminal-attachment');const f=missingTaskFixture();let disposals=0;
 f.records.set(17,Object.assign(Object.create(TaskTerminalProcess.prototype),{id:17}));
 f.widget.connectionProvider.openChannel=async(path,handler)=>handler(path,{onMessage(){},onClose(){},getWriteBuffer(){return{writeString(){return this;},commit(){throw Error('commit failed');},dispose(){disposals++;}};}});
 setNotification(()=>{});try {await f.widget.start(17);f.widget.sendText('original');await flush();assert.equal(disposals,1);} finally {setNotification(()=>{});}
});
