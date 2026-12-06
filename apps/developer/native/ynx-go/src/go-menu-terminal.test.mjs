import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
const { createGoMenuTerminal } = createRequire(import.meta.url)('./go-menu-terminal.cjs');
class Emitter { listeners=[]; event=listener=>{this.listeners.push(listener);return{dispose(){}};}; fire(value){for(const listener of this.listeners)listener(value);} }
const bundle=JSON.parse(await readFile(new URL('../l10n/bundle.l10n.zh-cn.json',import.meta.url),'utf8'));
for(const [name,run,expected,closed] of [
 ['unknown',async()=>({unknown:true}),/构建结果尚未确认/,[]],
 ['not started',async()=>undefined,/构建未启动/,[1]],
 ['rejected without detail',()=>Promise.reject(undefined),/无法确认 Go 构建/,[]],
]) test(`Go build controller reports ${name} in Chinese`,async()=>{
 const output=[],exits=[],terminal=createGoMenuTerminal({EventEmitter:Emitter},run,()=>{},text=>bundle[text]||text);
 terminal.onDidWrite(value=>output.push(value));terminal.onDidClose(value=>exits.push(value));terminal.open();
 await new Promise(resolve=>setImmediate(resolve));assert.match(output.join(''),expected);assert.deepEqual(exits,closed);
});
