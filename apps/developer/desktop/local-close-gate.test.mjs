import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const sourceUrl=new URL('./macos/main.m',import.meta.url);
test('native close deadline gate preserves an interactive decision and invalidates stale timers',{skip:process.platform!=='darwin'},async t=>{
 const source=await readFile(sourceUrl,'utf8'),begin=source.indexOf('// YNX_CLOSE_GATE_BEGIN'),end=source.indexOf('// YNX_CLOSE_GATE_END',begin);assert.ok(begin>=0&&end>begin);
 const directory=await mkdtemp(join(tmpdir(),'ynx-close-gate-'));t.after(()=>rm(directory,{recursive:true,force:true}));const file=join(directory,'gate.c'),binary=join(directory,'gate');
 const program=`#include <assert.h>\n#include <stdbool.h>\n#include <stdint.h>\n${source.slice(begin,end)}\nint main(void){YNXLocalCloseGate g={0};uint64_t first=YNXCloseGateBegin(&g),next=0;assert(YNXCloseGateExpired(&g,first));assert(YNXCloseGateInteractive(&g));assert(!YNXCloseGateExpired(&g,first));uint64_t interactive=g.epoch;assert(YNXCloseGateInteractive(&g)&&g.epoch==interactive);assert(YNXCloseGateBackground(&g,&next));assert(next!=first&&YNXCloseGateExpired(&g,next));uint64_t same=next;assert(!YNXCloseGateBackground(&g,&next)&&next==same);YNXCloseGateEnd(&g);assert(!YNXCloseGateExpired(&g,same));uint64_t second=YNXCloseGateBegin(&g);assert(second!=same&&!YNXCloseGateExpired(&g,same)&&YNXCloseGateExpired(&g,second));YNXCloseGateEnd(&g);assert(!YNXCloseGateInteractive(&g));return 0;}\n`;
 await writeFile(file,program);
 // xcrun resolves either the selected Xcode toolchain or Command Line Tools;
 // do not require a separate Command Line Tools installation on build hosts.
 const built=spawnSync('xcrun',['--sdk','macosx','clang','-std=c17','-Wall','-Wextra','-Werror',file,'-o',binary],{encoding:'utf8'});assert.equal(built.status,0,built.stderr||built.error?.message);
 const run=spawnSync(binary,[],{encoding:'utf8',timeout:5000});assert.equal(run.status,0,run.stderr);
});
test('native close messages bind the current document and request before granting interaction',async()=>{
 const source=await readFile(sourceUrl,'utf8'),start=source.indexOf('if(!_localCloseRequest||!YNXLocalEditorDocumentURL(message.frameInfo.request.URL,_port)'),end=source.indexOf('- (BOOL)windowShouldClose:',start);assert.ok(start>=0&&end>start);const handler=source.slice(start,end);
 assert.match(handler,/YNXLocalEditorDocumentURL\(_webView\.URL,_port\)/);assert.match(handler,/body\.count!=3/);assert.match(handler,/body\[@"requestId"\] isEqual:_localCloseRequest/);
 assert.ok(handler.indexOf('YNXCloseGateInteractive(&_localCloseGate)')<handler.indexOf('__ynxLocalCloseGateAck'));assert.match(handler,/YNXCloseGateBackground\(&_localCloseGate,&deadline\)/);assert.match(handler,/YNXCloseGateEnd\(&_localCloseGate\)/);
 const termination=source.slice(source.indexOf('- (NSApplicationTerminateReply)applicationShouldTerminate:'),source.indexOf('- (void)applicationWillTerminate:'));
 assert.match(termination,/location\.pathname!=='\/'/);assert.match(termination,/__ynxLocalWorkbenchClose\(requestId,true\)/);assert.match(source,/didStartProvisionalNavigation:[\s\S]*?_localCloseRequest\)\[self cancelLocalCloseRequest\]/);assert.match(source,/webViewWebContentProcessDidTerminate:[\s\S]*?_localCloseRequest\)\[self cancelLocalCloseRequest\]/);
});
