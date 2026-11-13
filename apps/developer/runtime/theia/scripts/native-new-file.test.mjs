import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {install}=require('../../ynx-workbench/lib/native-file-picker');
const URI=require('../node_modules/@theia/core/lib/common/uri').default;
function fixture(native=true){
 const events=[],handlers=new Map(),roots=[{resource:new URI('file:///project')}],listeners=new Set();
 let reply={uris:['file:///project/new.py']},picker;
 class OpenContribution{registerMenus(){}}
 class WorkspaceContribution{
  registerCommands(registry){
   const handler=this.newWorkspaceRootUriAwareCommandHandler({execute:()=>events.push('browser-new')});
   registry.registerCommand({id:'file.newFile'},handler);
   registry.registerCommand({id:'file.newFolder'},{execute:()=>events.push('browser-folder')});
  }
  newWorkspaceRootUriAwareCommandHandler(handler){return {execute:(uri=roots[0]?.resource)=>handler.execute(uri),isEnabled:()=>roots.length>0,isVisible:()=>true};}
  async getDirectory(uri){events.push('directory');return {resource:uri,isDirectory:true};}
  getDefaultFileConfig(){return {fileName:'Untitled',fileExtension:'.txt'};}
  fireCreateNewFile(value){events.push(['created-event',value.parent.toString(),value.uri.toString()]);}
 }
 const target=native?{ynxDesktopFiles:{open:async options=>{events.push(['picker',options]);return picker?await picker():reply;}}}:{};
 install({Contribution:OpenContribution,WorkspaceContribution,URI,open:async(_,uri)=>events.push(['open',uri.toString()]),target,commands:{NEW_FILE:{id:'file.newFile'}},localize:(_,text)=>text});
 const instance=new WorkspaceContribution();
 instance.workspaceService={tryGetRoots:()=>roots,onWorkspaceChanged:callback=>{listeners.add(callback);return {dispose:()=>listeners.delete(callback)};}};
 instance.fileService={exists:async()=>false,create:async(uri,value,options)=>events.push(['create',uri.toString(),value,options]),resolve:async()=>({isFile:true})};
 instance.messageService={error:text=>events.push(['error',text])};
 instance.registerCommands({registerCommand:(command,handler)=>handlers.set(command.id,handler)});
 return {instance,roots,events,listeners,handlers,run:(selected)=>handlers.get('file.newFile').execute(selected),reply(value){reply=value;},picker(value){picker=value;},changed(){for(const callback of listeners)callback();}};
}
test('native Explorer New File uses the OS save picker, exclusive create, notification and normal opener',async()=>{
 const f=fixture();await f.run();
 assert.deepEqual(f.events,[ 'directory',['picker',{kind:'save',name:'Untitled.txt',directoryUri:'file:///project'}],['create','file:///project/new.py',undefined,{overwrite:false}],['created-event','file:///project','file:///project/new.py'],['open','file:///project/new.py'] ]);
 assert.equal(f.listeners.size,0);
});
test('selected Explorer subdirectory becomes the native start directory and opens the new file there',async()=>{
 const f=fixture(),selected=new URI('file:///project/src');
 f.reply({uris:['file:///project/src/new.py'],rootUri:'file:///project'});
 await f.run(selected);
 assert.deepEqual(f.events,[
  'directory',['picker',{kind:'save',name:'Untitled.txt',directoryUri:'file:///project/src'}],
  ['create','file:///project/src/new.py',undefined,{overwrite:false}],['created-event','file:///project/src','file:///project/src/new.py'],
  ['open','file:///project/src/new.py']
 ]);
});
test('foreign, unresolved, or non-directory Explorer selections never open a picker',async()=>{
 for(const directory of [undefined,{resource:new URI('file:///outside'),isDirectory:true},{resource:new URI('file:///project/src.js'),isDirectory:false}]){
  const f=fixture();f.instance.getDirectory=async()=>directory;await f.run(new URI('file:///project/src'));
  assert.deepEqual(f.events,[]);assert.equal(f.listeners.size,0);
 }
});
test('browser creation, folder creation and original command availability are retained',async()=>{
 const f=fixture(false);await f.run();await f.handlers.get('file.newFolder').execute();
 assert.deepEqual(f.events,['browser-new','browser-folder']);
 assert.equal(f.handlers.get('file.newFile').isEnabled(),true);f.roots.length=0;assert.equal(f.handlers.get('file.newFile').isEnabled(),false);
});
test('native cancel performs no filesystem operation and permits a subsequent request',async()=>{
 const f=fixture();f.reply({cancelled:true});f.instance.fileService=new Proxy({},{get(){assert.fail('cancel must not access filesystem');}});
 await f.run();assert.equal(f.events.filter(e=>e[0]==='error').length,0);
 f.reply({cancelled:true});await f.run();assert.equal(f.events.filter(e=>Array.isArray(e)&&e[0]==='picker').length,2);assert.equal(f.listeners.size,0);
});
test('foreign roots, non-file destinations and malformed native replies never create or open',async()=>{
 for(const reply of [{uris:['file:///project-other/new.py']},{uris:['file:///project']},{uris:['https://example.com/new.py']},{uris:['file://foreign/project/new.py']},{uris:['file:///project/new.py','file:///project/other.py']},{uris:[]},{uris:['file:///project/new.py'],rootUri:'file:///different-project'},{uris:['file:///project/new.py'],openedInNewWindow:true},null]){
  const f=fixture();f.reply(reply);await f.run();
  assert.equal(f.events.some(e=>Array.isArray(e)&&['create','open'].includes(e[0])),false);assert.equal(f.listeners.size,0);
  assert.equal(f.events.includes('browser-new'),false);assert.equal(f.events.filter(e=>Array.isArray(e)&&e[0]==='picker').length,1);
 }
});
test('workspace switch during directory lookup opens no picker',async()=>{
 const f=fixture();f.instance.getDirectory=async()=>{f.changed();return {resource:new URI('file:///project'),isDirectory:true};};
 await f.run();assert.deepEqual(f.events,[]);assert.equal(f.listeners.size,0);
});
test('a root switch and switch back while the OS picker is pending cancels the original request',async()=>{
 const f=fixture();let release;f.picker(()=>new Promise(resolve=>{release=resolve;}));const pending=f.run();
 await new Promise(resolve=>setImmediate(resolve));f.changed();release({uris:['file:///project/new.py']});await pending;
 assert.equal(f.events.some(e=>Array.isArray(e)&&['create','open'].includes(e[0])),false);assert.equal(f.listeners.size,0);
});
test('project changes during destination lookup prevent late writes',async()=>{
 const f=fixture();f.instance.fileService.exists=async()=>{f.changed();return false;};await f.run();
 assert.equal(f.events.some(e=>Array.isArray(e)&&['create','open'].includes(e[0])),false);
});
test('an existing file opens without truncation; a directory or denied create stays an error',async()=>{
 const existing=fixture();existing.instance.fileService.exists=async()=>true;await existing.run();
 assert.equal(existing.events.some(e=>Array.isArray(e)&&e[0]==='create'),false);assert.deepEqual(existing.events.at(-1),['open','file:///project/new.py']);
 const folder=fixture();folder.instance.fileService.exists=async()=>true;folder.instance.fileService.resolve=async()=>({isFile:false});await folder.run();
 assert.equal(folder.events.some(e=>Array.isArray(e)&&e[0]==='open'),false);
 const denied=fixture();denied.instance.fileService.create=async()=>{throw Error('EACCES');};await denied.run();
 assert.equal(denied.events.some(e=>Array.isArray(e)&&['created-event','open'].includes(e[0])),false);assert.equal(denied.events.at(-1)[0],'error');
});
test('overlapping clicks share one picker; cancel releases the operation for retry',async()=>{
 const f=fixture();let release;f.picker(()=>new Promise(resolve=>{release=resolve;}));const pending=f.run();await new Promise(resolve=>setImmediate(resolve));await f.run();
 assert.equal(f.events.filter(e=>Array.isArray(e)&&e[0]==='picker').length,1);release({cancelled:true});await pending;
 f.picker(undefined);f.reply({cancelled:true});await f.run();assert.equal(f.events.filter(e=>Array.isArray(e)&&e[0]==='picker').length,2);
});
test('switch during an already admitted create preserves its file but never opens it in another project',async()=>{
 const f=fixture();f.instance.fileService.create=async(uri,_,options)=>{assert.equal(options.overwrite,false);f.events.push(['created-file',uri.toString()]);f.changed();};await f.run();
 assert.deepEqual(f.events.at(-1),['created-file','file:///project/new.py']);assert.equal(f.listeners.size,0);
});
test('a create race cannot overwrite a file made after the picker returned',async()=>{
 const f=fixture();
 f.instance.fileService.create=async(_,value,options)=>{assert.equal(options.overwrite,false);assert.equal(value,undefined);throw Error('FILE_EXISTS');};
 await f.run();assert.equal(f.events.some(e=>Array.isArray(e)&&['created-event','open'].includes(e[0])),false);
});
test('pending error notifications never retain the create operation or block retry',{timeout:1000},async()=>{
 const f=fixture();f.reply(null);f.instance.messageService.error=()=>new Promise(()=>{});await f.run();
 f.reply({cancelled:true});await f.run();assert.equal(f.events.filter(e=>Array.isArray(e)&&e[0]==='picker').length,2);assert.equal(f.listeners.size,0);
});
