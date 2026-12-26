// Explicit local development QA. A fresh Mac app data root and a fresh Chrome
// profile per run. No Wallet, account data, public hosts or reused operations.
import {randomBytes} from 'node:crypto';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,mkdir,readFile,writeFile} from 'node:fs/promises';
import {join,isAbsolute} from 'node:path';
import {createInterface} from 'node:readline';
import {createRequire} from 'node:module';
import {setTimeout as delay} from 'node:timers/promises';

const [app,chrome,output,scenario]=process.argv.slice(2);
if(![app,chrome,output].every(a=>a&&isAbsolute(a)))throw Error('usage: local-preview-journey.mjs APP CHROME PRIVATE_TEST_ROOT');
const puppeteer=createRequire(import.meta.url)('puppeteer-core');
const run=await mkdtemp(join(output,'public-preview-'));
const downloads=join(run,'downloads');
await mkdir(downloads,{mode:0o700});
const file='云盘演示.txt', content=Buffer.from('Cloud PUBLIC preview\n本机目录与版本回读 ✓\n');
await writeFile(join(run,file),content,{mode:0o600});
const result={mode:'local-public-preview-only',run,steps:[],statusCounts:{},requests:0};
function milestone(stage){result.steps.push(stage);console.log('PASS',stage)}
let application,closed,browser,page,base,local,cdp,quotaDelay;
const launch=async()=>{
  application=spawn(join(app,'Contents/MacOS/CloudPreview'),['--local-qa',run],{env:{PATH:'/usr/bin:/bin',TMPDIR:run},stdio:['pipe','pipe','inherit']});
  closed=once(application,'close');
  const binding=randomBytes(32);
  application.stdin.write(binding);
  local=binding.toString('hex');
  const lines=createInterface({input:application.stdout});
  const ready=await Promise.race([once(lines,'line'),closed.then(()=>[]),delay(45000,[],{ref:false})]);
  lines.close();
  if(!ready[0])throw Error('App launcher did not publish a local address');
  base=new URL(ready[0]);
  assert.equal(base.hostname,'127.0.0.1');assert.equal(base.protocol,'http:');assert.ok(base.port);
};
const stop=async()=>{
  if(!application)return;
  application.stdin.end('quit\n');
  const [code]=await Promise.race([closed,delay(30000,[],{ref:false})]);
  assert.equal(code,0,'Native launcher and Go service must stop cleanly');
  application=undefined;
};
const errors=[];
async function openWorkspace(){
  await browser.defaultBrowserContext().overridePermissions(base.origin,[]);
  page=await browser.newPage();
  page.setDefaultTimeout(14000);
  page.on('pageerror',e=>errors.push(String(e.message).slice(0,110)));
  page.on('response',r=>{
    const url=new URL(r.url());
    if(url.origin!==base.origin||!url.pathname.startsWith('/cloud/api/v1/'))return;
    const key=r.request().method()+' '+r.status();
    result.statusCounts[key]=(result.statusCounts[key]||0)+1;
    result.requests++;
  });
  await page.setCookie({name:'ynx_cloud_local',value:local,url:base.origin+'/cloud/',path:'/cloud/',httpOnly:true,sameSite:'Strict'});
  await page.setRequestInterception(true);
  page.on('request',request=>{
    const url=new URL(request.url());
    if(url.origin===base.origin&&url.pathname==='/cloud/api/v1/quota'&&quotaDelay){
      const hold=quotaDelay;
      quotaDelay=undefined;
      hold.enter();
      void hold.release.then(()=>request.continue()).catch(()=>{});
    }else if(url.origin===base.origin||['data:','blob:'].includes(url.protocol))request.continue();
    else request.abort();
  });
  cdp=await page.createCDPSession();
  await cdp.send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:downloads,eventsEnabled:true});
  const res=await page.goto(base.href,{waitUntil:'domcontentloaded'});
  assert.equal(res.status(),200);
  await page.waitForSelector('.local-notice');
  await page.click('#wallet');
  await page.waitForFunction(()=>document.querySelector('#wallet')?.dataset.connected==='true'||document.querySelector('#status')?.classList.contains('danger'));
  assert.equal(await page.$eval('#wallet',el=>el.dataset.connected),'true','local test session did not open');
  await page.waitForFunction(()=>!document.querySelector('.shell').inert);
}
const waitItem=async(name,fragment='')=>{
  await page.waitForFunction((name,fragment)=>[...document.querySelectorAll('#files .file')].some(el=>el.querySelector('.file-name')?.textContent===name&&el.textContent.includes(fragment)),{},name,fragment);
};
const clickItem=async name=>{
  await waitItem(name);
  for(const tile of await page.$$('#files .file')){
    if(await tile.$eval('.file-name',s=>s.textContent)===name){await tile.click();return}
  }
  throw Error('File tile changed during selection');
};
const openFolder=async()=>{
  await clickItem('PUBLIC 测试目录');
  await page.waitForSelector('#folder-up',{visible:true});
};
const selectFile=async()=>{
  await clickItem(file);
  await page.waitForSelector('#details',{visible:true});
};
try{
  await launch();
  const privateOnly={headers:{Cookie:'ynx_cloud_local='+local},redirect:'error'};
  const health=await fetch(base.origin+'/health/live',privateOnly);assert.equal(health.status,200);
  const closedSession=await fetch(base.origin+'/cloud/api/v1/session',privateOnly);assert.equal(closedSession.status,401);
  assert.equal((await fetch(base.href)).status,403);
  assert.equal((await fetch(base.origin+'/cloud/api/v1/objects')).status,403);
  milestone('packaged Mac launcher, loopback service, no anonymous files');
  browser=await puppeteer.launch({executablePath:chrome,headless:true,pipe:true,userDataDir:join(run,'chrome'),
    defaultViewport:{width:1360,height:890,deviceScaleFactor:1},
    args:['--disable-sync','--disable-background-networking','--no-first-run','--no-default-browser-check','--disable-component-update']});
  result.browser=await browser.version();
  await openWorkspace();milestone('PUBLIC local browser challenge and session current');
  if(scenario==='--conflicts'){
    const idle=()=>page.waitForFunction(()=>document.querySelector('#files').getAttribute('aria-busy')==='false');
    const versionRestore='#detail-panel .grant-row button:last-child';
    await idle();
    await (await page.$('#upload')).uploadFile(join(run,file));
    await waitItem(file,'v1');await idle();await selectFile();
    const original=page,firstID=await page.$eval('#files button.file',el=>el.dataset.id);
    assert.ok(firstID);
    const changes=[];
    original.on('request',r=>{
      if(r.method()==='POST'&&new URL(r.url()).pathname.endsWith('/trash'))changes.push(r.headers()['x-expected-revision']);
    });
    // A concurrent session restores an older version as a new revision.
    // Use the normal inspector controls in both views and the actual service.
    await openWorkspace();
    await waitItem(file,'v1');await idle();await selectFile();
    assert.equal(await page.$eval('#files button.file',el=>el.dataset.id),firstID);
    await page.click('#versions');
    await page.waitForSelector(versionRestore,{visible:true});
    const write=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/versions/1/restore')&&r.request().method()==='POST');
    await page.click(versionRestore);
    const written=await write;
    assert.ok(written.ok());
    assert.equal(written.request().headers()['x-expected-revision'],'1');
    await waitItem(file,'v2');await idle();
    await page.close();
    page=original;
    await page.bringToFront();
    milestone('same file in two sessions, second session restored v1 as v2');
    const stale=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/trash')&&r.request().method()==='POST');
    await page.click('#trash');
    assert.equal((await stale).status(),409);
    await page.waitForFunction(()=>document.querySelector('#status').textContent.includes('已发生变化'));
    assert.deepEqual(changes,['1']);
    await page.keyboard.press('Escape');
    await page.click('#refresh');
    await waitItem(file,'v2');await idle();await selectFile();
    await page.waitForFunction(()=>document.querySelector('#preview').textContent.includes('本机目录'));
    assert.equal(await page.$eval('#files button.file',el=>el.dataset.id),firstID);
    assert.deepEqual(changes,['1']);
    milestone('stale trash rejected, explicit refresh recovered the original object and new version without a retry');
    assert.deepEqual(errors,[]);
  }else if(scenario==='--folders'){
    const {folderJourney}=await import('./local-preview-files.mjs');
    const delayQuota=()=>{
      let enter,resume;
      const entered=new Promise(resolve=>{enter=resolve});
      const release=new Promise(resolve=>{resume=resolve});
      quotaDelay={enter,release};
      return {entered:Promise.race([entered,delay(12000,null,{ref:false}).then(()=>{throw Error('No quota call observed')})]),resume};
    };
    await folderJourney({page,run,cdp,waitItem,openFolder,clickItem,milestone,delayQuota});
    assert.deepEqual(errors,[]);
  }else{
  page.once('dialog',async dialog=>{if(dialog.type()==='prompt')await dialog.accept('PUBLIC 测试目录');else await dialog.dismiss()});
  await page.click('#new-folder');await openFolder();
  milestone('folder create and open');
  const input=await page.$('#upload');await input.uploadFile(join(run,file));
  await waitItem(file,'v1');await selectFile();
  milestone('file uploaded inside directory');
  await page.waitForFunction(()=>document.querySelector('#preview').textContent.includes('本机目录'));
  await page.screenshot({path:join(run,'file-preview.png')});
  const downloaded=new Promise((resolve,reject)=>{
    const update=event=>{
      if(event.state==='inProgress')return;
      cdp.off('Browser.downloadProgress',update);
      if(event.state==='completed'&&event.receivedBytes===content.length)resolve();
      else reject(Error('The selected download did not complete with the exact byte count'));
    };
    cdp.on('Browser.downloadProgress',update);
  });
  await page.click('#download');
  await Promise.race([downloaded,delay(14000,null,{ref:false}).then(()=>{throw Error('Download completion was not observed')})]);
  assert.deepEqual(await readFile(join(downloads,file)),content);
  milestone('actual browser preview and verified byte download');
  await page.click('#versions');
  await page.waitForSelector('#detail-panel .grant-row button:last-child');
  await page.click('#detail-panel .grant-row button:last-child');
  await waitItem(file,'v2');await selectFile();milestone('restore as new version');
  await page.click('#star');await page.waitForSelector('#files .file[data-starred=true]');await selectFile();
  milestone('star and readback');
  await page.click('#share');await page.waitForSelector('#share-dialog[open]');
  const created=page.waitForResponse(response=>response.request().method()==='POST'&&new URL(response.url()).pathname.endsWith('/links'));
  await page.click('#link-create');
  const newLink=await created;
  assert.equal(newLink.status(),201);
  const capability=(await newLink.json()).token;
  assert.ok(/^share_[0-9a-f]{24}$/.test(capability));
  await page.waitForSelector('#link-result input[readonly]',{visible:true});
  const href=await page.$eval('#link-result input',node=>node.value);
  assert.ok(href===base.origin+'/cloud/api/v1/shares/'+capability+'/content','share URL does not match the received original');
  const readLink=()=>fetch(base.origin+new URL(href).pathname, {redirect:'error'});
  const shareBody=await readLink();assert.equal(shareBody.status,200);
  assert.deepEqual(Buffer.from(await shareBody.arrayBuffer()),content);
  await page.click('#share-dialog .close');
  await page.waitForFunction(()=>!document.querySelector('#link-result input'));
  await page.click('#share');
  await page.waitForSelector('#grant-list button');
  const revoked=page.waitForResponse(response=>response.request().method()==='DELETE'&&new URL(response.url()).pathname.includes('/links/'));
  await page.click('#grant-list button');assert.ok((await revoked).ok());
  assert.ok([403,404,410].includes((await readLink()).status));
  milestone('share, anonymous byte read, revoke, denied after revoke');
  await page.click('#share-dialog .close');await page.click('#trash');
  await page.waitForSelector('#details',{hidden:true});
  await page.click('[data-view="trash"]');await selectFile();
  await page.click('#trash');await page.waitForSelector('#details',{hidden:true});
  await page.click('[data-view="files"]');await openFolder();await waitItem(file,'v2');
  milestone('trash and restore to original directory');
  await page.close();page=null;await stop();
  const previous=local;
  await launch();
  assert.ok(previous!==local,'A cold start must receive a new launcher binding');
  const denied=await fetch(base.href,{headers:{Cookie:'ynx_cloud_local='+previous},redirect:'error'});
  assert.equal(denied.status,403);
  await openWorkspace();await openFolder();await waitItem(file,'v2');
  await selectFile();
  await page.waitForFunction(()=>document.querySelector('#preview').textContent.includes('本机目录'));
  assert.ok([403,404,410].includes((await readLink()).status));
  assert.deepEqual(errors,[]);
  milestone('cold reopen of original workspace, contents, history and revocation');
  }
  result.outcome='PASS';
}catch(error){
  result.outcome='FAIL';
  result.error=String(error.message).replace(/share_[a-z0-9]+/gi,'[redacted]').slice(0,200);
  if(page&&!page.isClosed()){
    result.visible=await page.evaluate(()=>({status:document.querySelector('#status')?.textContent?.split('http')[0]?.slice(0,150),fileCount:document.querySelectorAll('#files .file').length,dialog:document.querySelector('dialog[open]')?.id})).catch(()=>({}));
    if(!result.steps.includes('star and readback'))await page.screenshot({path:join(run,'before-failure.png')}).catch(()=>{});
  }
  result.clientErrors=errors;
  process.exitCode=1;
}finally{
  if(browser)await browser.close();
  await stop();
  await writeFile(join(run,'journey.json'),JSON.stringify(result,null,2)+'\n',{mode:0o600});
  console.log(JSON.stringify(result));
}
