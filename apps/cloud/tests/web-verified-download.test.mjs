import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,webcrypto} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {verifiedDownload,validatedHistory} from '../web/verified-download.js';

test('selected file bytes are pinned, bounded and independently verified',async()=>{
 const bytes=Buffer.from('PUBLIC CONTENT'),hash=algorithm=>createHash(algorithm).update(bytes).digest('hex');
 const binding={bytes:String(bytes.length),sha512:hash('sha512'),sha3_512:hash('sha3-512')};
 const selection={id:'PUBLIC_file',version:2,binding,mime:'text/plain'};
 let mode='good',urlSeen,optionsSeen,current=true;
 const fetcher=async(url,options)=>{urlSeen=url;optionsSeen=options;const headers={'content-length':binding.bytes,'x-object-bytes':binding.bytes,'x-object-version':mode==='version'?'3':'2','x-content-sha512':binding.sha512,'x-content-sha3-512':binding.sha3_512};return new Response(mode==='corrupt'?Buffer.alloc(bytes.length,42):bytes,{headers});};
 const run=()=>verifiedDownload({endpoint:'/cloud/api/v1',token:'PUBLIC_TOKEN',selection,isCurrent:()=>current,fetcher,subtle:webcrypto.subtle});
 assert.equal(await (await run()).text(),bytes.toString());
 assert.equal(urlSeen,'/cloud/api/v1/objects/PUBLIC_file/content?version=2');assert.equal(optionsSeen.redirect,'error');
 for(const failure of ['version','corrupt']){mode=failure;await assert.rejects(run());}
 mode='good';current=false;await assert.rejects(run(),/session changed/);
});

test('a stream longer than the selected version is cancelled',async()=>{
 const bytes=Buffer.from('PUBLIC'),binding={bytes:String(bytes.length),sha512:createHash('sha512').update(bytes).digest('hex'),sha3_512:createHash('sha3-512').update(bytes).digest('hex')};let cancelled=0;
 const stream=new ReadableStream({pull(c){c.enqueue(Buffer.alloc(bytes.length+1));},cancel(){cancelled++;}});
 const fetcher=async()=>new Response(stream,{headers:{'content-length':binding.bytes,'x-object-bytes':binding.bytes,'x-object-version':'1','x-content-sha512':binding.sha512,'x-content-sha3-512':binding.sha3_512}});
 await assert.rejects(verifiedDownload({endpoint:'/api/v1',token:'PUBLIC',selection:{id:'PUBLIC',version:1,binding},isCurrent:()=>true,fetcher,subtle:webcrypto.subtle}),/exceeds selected length/);
 assert.equal(cancelled,1);
});

test('selection is copied before the asynchronous fetch',async()=>{
 const bytes=Buffer.from('PUBLIC'),binding={bytes:String(bytes.length),sha512:createHash('sha512').update(bytes).digest('hex'),sha3_512:createHash('sha3-512').update(bytes).digest('hex')};
 const selected={id:'PUBLIC',version:1,binding:{...binding}},headers={'content-length':binding.bytes,'x-object-bytes':binding.bytes,'x-object-version':'1','x-content-sha512':binding.sha512,'x-content-sha3-512':binding.sha3_512};
 const result=await verifiedDownload({endpoint:'/api/v1',token:'PUBLIC',selection:selected,isCurrent:()=>true,fetcher:async()=>{selected.binding.sha512='0'.repeat(128);return new Response(bytes,{headers});},subtle:webcrypto.subtle});
 assert.equal(await result.text(),'PUBLIC');
});

test('download preserves safe server content type instead of active metadata',async()=>{
 const data=Buffer.from('PUBLIC'),binding={bytes:String(data.length),sha512:createHash('sha512').update(data).digest('hex'),sha3_512:createHash('sha3-512').update(data).digest('hex')};
 const headers={'content-length':binding.bytes,'x-object-bytes':binding.bytes,'x-object-version':'1','x-content-sha512':binding.sha512,'x-content-sha3-512':binding.sha3_512};
 for(const [serverType,expected] of [['application/octet-stream','application/octet-stream'],['text/html','application/octet-stream'],['text/plain; charset=utf-8','text/plain']]){
  const blob=await verifiedDownload({endpoint:'/api/v1',token:'PUBLIC',selection:{id:'PUBLIC',version:1,mime:'text/html',binding},isCurrent:()=>true,fetcher:async()=>new Response(data,{headers:{...headers,'content-type':serverType}}),subtle:webcrypto.subtle});assert.equal(blob.type,expected);assert.equal(await blob.text(),'PUBLIC');
 }
});

test('history selects each original version and rejects duplicates and other objects',()=>{
 const object={id:'PUBLIC',name:'PUBLIC.txt'},binding={bytes:'1',sha512:'1'.repeat(128),sha3_512:'2'.repeat(128)};
 const item={objectId:'PUBLIC',number:2,binding,size:1,createdAt:'2026-01-01T00:00:00Z'};
 const selected=validatedHistory(object,[item]);assert.equal(selected[0].version,2);assert.deepEqual(selected[0].binding,binding);
 item.binding.bytes='2';assert.equal(selected[0].binding.bytes,'1');
 assert.throws(()=>validatedHistory(object,[item,item]),/ambiguous/);
 assert.throws(()=>validatedHistory(object,[{...item,objectId:'OTHER'}]),/ambiguous/);
});

test('a legacy unbound version does not hide other downloadable versions',async()=>{
 const object={id:'PUBLIC',name:'PUBLIC.txt'},data=Buffer.from('PUBLIC'),binding={bytes:String(data.length),sha512:createHash('sha512').update(data).digest('hex'),sha3_512:createHash('sha3-512').update(data).digest('hex')};
 const versions=validatedHistory(object,[{objectId:'PUBLIC',number:1},{objectId:'PUBLIC',number:2,binding}]);
 assert.equal(versions[0].downloadable,false);assert.equal(versions[1].downloadable,true);
 let sent=0;await assert.rejects(verifiedDownload({endpoint:'/api/v1',token:'PUBLIC',selection:versions[0],isCurrent:()=>true,fetcher:async()=>{sent++;},subtle:webcrypto.subtle}),/no verifiable binding/);assert.equal(sent,0);
});

test('preview uses verified bytes and cannot overwrite a different selection',async()=>{
 const source=await readFile(new URL('../web/app.js',import.meta.url),'utf8'),match=source.match(/^async function openDetails\(o\).*$/m);assert.ok(match);
 const elements=new Map(),get=q=>{if(!elements.has(q))elements.set(q,{textContent:'',hidden:true,children:[],replaceChildren(){this.children=[]},append(...x){this.children.push(...x)}});return elements.get(q);};
 const state={current:null},context={token:'PUBLIC'},document={createElement:()=>({textContent:''})};let release,entered;
 const started=new Promise(resolve=>{entered=resolve}),pending=new Promise(resolve=>{release=resolve});
 const verified=async()=>{entered();await pending;return new Blob(['PUBLIC preview']);};
 const open=Function('state','workspaceContext','workspaceCurrent','$','document','verifiedDownload','apiBase',`let detailGeneration=0; return (${match[0]})`)(state,()=>context,()=>true,get,document,verified,'/api/v1');
 const owner={id:'PUBLIC',name:'file',owner:'<img>',version:1,mime:'text/plain',encryption:{clientSide:false}};
 const operation=open(owner);await started;state.current={id:'OTHER'};get('#preview').textContent='new selection';release();await operation;
 assert.equal(get('#preview').textContent,'new selection');assert.equal(get('#metadata').children[1].textContent,'<img>');
});

test('preview decodes the declared legacy text charset',async()=>{
 const source=await readFile(new URL('../web/app.js',import.meta.url),'utf8'),line=source.match(/^async function openDetails\(o\).*$/m)?.[0];assert.ok(line);
 const nodes=new Map(),$=key=>{if(!nodes.has(key))nodes.set(key,{hidden:false,textContent:'',replaceChildren(){},append(){}});return nodes.get(key)},state={current:null},document={createElement:()=>({textContent:''})};let reads=0;
 const open=Function('state','workspaceContext','workspaceCurrent','$','document','verifiedDownload','apiBase',`let detailGeneration=0;return (${line})`)(state,()=>({token:'PUBLIC'}),()=>true,$,document,async()=>{reads++;return new Blob([new Uint8Array([99,97,102,233])])},'/api/v1');
 await open({id:'PUBLIC',name:'PUBLIC.txt',mime:'text/plain; charset=iso-8859-1',kind:'file'});assert.equal(reads,1);assert.equal($('#preview').textContent,'café');
});

test('preview does not silently replace invalid bytes or accept an unknown charset',async()=>{
 const source=await readFile(new URL('../web/app.js',import.meta.url),'utf8'),line=source.match(/^async function openDetails\(o\).*$/m)?.[0];assert.ok(line);
 const nodes=new Map(),$=key=>{if(!nodes.has(key))nodes.set(key,{hidden:false,textContent:'',replaceChildren(){},append(){}});return nodes.get(key)},state={current:null},document={createElement:()=>({textContent:''})};
 const open=Function('state','workspaceContext','workspaceCurrent','$','document','verifiedDownload','apiBase',`let detailGeneration=0;return (${line})`)(state,()=>({token:'PUBLIC'}),()=>true,$,document,async()=>new Blob([new Uint8Array([255])]),'/api/v1');
 for(const mime of ['text/plain; charset=utf-8','text/plain; charset=unknown-public']){await open({id:'PUBLIC',name:'PUBLIC.txt',mime,kind:'file'});assert.notEqual($('#preview').textContent,'�');assert.notEqual($('#preview').textContent,'Loading verified preview…');assert.ok($('#preview').textContent)}
});

test('closing file details invalidates the original selection',async()=>{
 const source=await readFile(new URL('../web/app.js',import.meta.url),'utf8');
 const callback=source.match(/\$\('#details-close'\)\.onclick=(.*?);\$\('#download'\)/);assert.ok(callback);
 const state={current:{id:'PUBLIC'}},details={hidden:false};
 Function('state','$',`let detailGeneration=0; return (${callback[1]})`)(state,()=>details)();
 assert.equal(details.hidden,true);assert.equal(state.current,null);
});

test('closing and reopening the same file does not finish the old download',async()=>{
 const source=await readFile(new URL('../web/app.js',import.meta.url),'utf8');
 const download=source.match(/^async function downloadSelection\(selection,owner,context\).*$/m),close=source.match(/\$\('#details-close'\)\.onclick=(.*?);\$\('#download'\)/);assert.ok(download&&close);
 const owner={id:'PUBLIC',name:'public.txt'},state={current:owner},details={hidden:false};let release,started,clicks=0;
 const pending=new Promise(resolve=>release=resolve),entered=new Promise(resolve=>started=resolve);
 const verified=async()=>{started();await pending;return new Blob(['PUBLIC'])};
 const controls=Function('state','$','workspaceCurrent','verifiedDownload','apiBase','URL','document','setTimeout','status',`let detailGeneration=0;return {download:${download[0]},close:${close[1]}}`)(state,()=>details,()=>true,verified,'/api/v1',{createObjectURL:()=> 'blob:PUBLIC'}, {createElement:()=>({click(){clicks++}})},()=>{},()=>{});
 const running=controls.download(owner,owner,{token:'PUBLIC'});await entered;controls.close();state.current=owner;release();await running;assert.equal(clicks,0);
});

test('opening a different file clears previously displayed version history',async()=>{
 const source=await readFile(new URL('../web/app.js',import.meta.url),'utf8'),line=source.match(/^async function openDetails\(o\).*$/m)?.[0];assert.ok(line);
 const nodes=new Map(),$=key=>{if(!nodes.has(key))nodes.set(key,{hidden:false,textContent:'OLD HISTORY',children:['OLD'],replaceChildren(){this.children=[];this.textContent=''},append(...values){this.children.push(...values)}});return nodes.get(key)};
 const state={current:null},doc={createElement:()=>({textContent:''})};
 const open=Function('state','workspaceContext','workspaceCurrent','$','document','verifiedDownload','apiBase',`let detailGeneration=0;return (${line})`)(state,()=>({token:'PUBLIC'}),()=>true,$,doc,async()=>new Blob(),'/api/v1');
 $('#detail-panel');await open({id:'PUBLIC_B',name:'B',mime:'application/octet-stream'});assert.deepEqual($('#detail-panel').children,[]);assert.equal($('#detail-panel').textContent,'');
});

test('pinned download reads selected bytes through a loopback HTTP endpoint',async()=>{
 const bytes=Buffer.from('PUBLIC loopback version'),binding={bytes:String(bytes.length),sha512:createHash('sha512').update(bytes).digest('hex'),sha3_512:createHash('sha3-512').update(bytes).digest('hex')};let observed='';
 const server=createServer((req,res)=>{observed=req.url;res.writeHead(200,{'content-length':binding.bytes,'x-object-bytes':binding.bytes,'x-object-version':'2','x-content-sha512':binding.sha512,'x-content-sha3-512':binding.sha3_512});res.end(bytes);});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 try{const endpoint=`http://127.0.0.1:${server.address().port}/api/v1`,blob=await verifiedDownload({endpoint,token:'PUBLIC',selection:{id:'PUBLIC',version:2,binding},isCurrent:()=>true,subtle:webcrypto.subtle});assert.equal(await blob.text(),bytes.toString());assert.equal(observed,'/api/v1/objects/PUBLIC/content?version=2');}
 finally{await new Promise(resolve=>server.close(resolve));}
});
