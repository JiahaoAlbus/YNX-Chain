// Runs in the dedicated app preview's new private test directory only.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {writeFile} from 'node:fs/promises';

export async function folderJourney({page,run,cdp,delayQuota,waitItem,openFolder,clickItem,milestone}){
  const name='PUBLIC 测试目录';
  const idle=()=>page.waitForFunction(()=>document.querySelector('#files').getAttribute('aria-busy')==='false'&&!document.querySelector('#wallet').disabled);
  const shots=async(label)=>page.screenshot({path:join(run,label+'.png')});
  await idle();
  page.once('dialog',dialog=>dialog.accept(name));
  await page.click('#new-folder');
  await waitItem(name);
  await idle();
  if(!await page.$('.folder-info')){
    await openFolder();
    await idle();
    assert.fail('Only open-folder navigation is available. Folder details and restore are unreachable.');
  }
  await page.click('.folder-info');
  await page.waitForSelector('#details',{visible:true});
  assert.equal(await page.$eval('#detail-name',el=>el.textContent),name);
  for(const selector of ['#download','#versions','#delete','#share'])
    assert.ok(await page.$eval(selector,el=>el.hidden||el.disabled));
  await page.keyboard.press('Escape');
  assert.ok(await page.evaluate(()=>document.activeElement.matches('.folder-info')));
  await openFolder();
  await idle();
  await shots('new-folder-empty');
  await page.click('#folder-up');
  await waitItem(name);
  await idle();
  assert.ok(await page.evaluate(()=>document.activeElement.matches('#files button.file')));
  milestone('folder inspector, safe controls, keyboard return');
  const names=['01-记录.txt','10-项目笔记.txt','02-交接说明.txt','PUBLIC-很长的文件名用来检查窄窗口是否遮住大小和时间-2026-12-26.txt'];
  for(const file of names)await writeFile(join(run,file),file+'\n',{mode:0o600,flag:'wx'});
  const uploader=await page.$('#upload');
  await uploader.uploadFile(...names.map(f=>join(run,f)));
  await waitItem(names.at(-1));await idle();
  const gate=delayQuota();
  await page.click('#refresh');
  await gate.entered;
  const geometry=()=>page.$$eval('#files button.file',nodes=>nodes.map(n=>{
    const box=n.getBoundingClientRect();
    return [n.dataset.id,box.x,box.y,box.width,box.height];
  }));
  let before;
  try{
    await waitItem(name);
    before=await geometry();
    assert.equal(before.length,5);
  }finally{gate.resume()}
  await idle();
  assert.deepEqual(await geometry(),before,'Quota completion moved already selectable entries');
  milestone('late quota does not move the list');
  await page.click('[data-sort="name"]');
  const readNames=()=>page.$$eval('.file-name',nodes=>nodes.map(n=>n.textContent));
  const ascending=await readNames();
  assert.ok(ascending.indexOf(names[2])<ascending.indexOf(names[1]));
  await page.click('[data-sort="name"]');
  assert.deepEqual(await readNames(),ascending.reverse());
  await page.focus('#files button.file');
  await page.keyboard.press('End');
  const selectedName=await page.evaluate(()=>document.activeElement.querySelector('.file-name').textContent);
  assert.equal(selectedName,(await readNames()).at(-1));
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.evaluate(()=>document.activeElement.querySelector('.file-name').textContent),(await readNames())[1]);
  await clickItem(names.at(-1));
  await page.waitForFunction(()=>document.querySelector('#preview').textContent.includes('窄窗口'));
  await page.select('#locale','en');
  assert.equal(await page.$eval('#wallet',n=>n.textContent),'Refresh test session');
  assert.equal(await page.$eval('#download',n=>n.textContent),'Download');
  await page.select('#locale','zh-CN');
  await idle();
  await page.mouse.move(5,5);
  await shots('files-wide');
  for(const width of [1360,1180,1060,980,610,390]){
    await page.setViewport({width,height:810,deviceScaleFactor:1});
    assert.ok(await page.evaluate(()=>{
      const main=document.querySelector('main'),d=document.querySelector('#details');
      const bounds=d.getBoundingClientRect();
      return document.documentElement.scrollWidth<=innerWidth&&bounds.left>=0&&bounds.right<=innerWidth&&
        (innerWidth<=1040?getComputedStyle(main).display==='none':main.getBoundingClientRect().right<=bounds.left+1);
    }),'overlap at '+width);
  }
  await page.keyboard.press('Escape');
  await page.waitForSelector('#details',{hidden:true});
  await shots('files-compact');
  await page.setViewport({width:1180,height:760,deviceScaleFactor:1});
  milestone('natural sorting, keyboard navigation, localized inspector and responsive list');
  await page.click('[data-view="recent"]');
  await waitItem(name);await idle();
  await page.focus('#search');
  await page.keyboard.type('PUBLIC');
  await page.waitForFunction(()=>document.querySelectorAll('.file-name').length===2);
  await idle();
  await openFolder();await idle();
  await page.click('#breadcrumb button');
  await waitItem(name);await idle();
  assert.equal(await page.$eval('#search',el=>el.value),'PUBLIC');
  assert.equal(await page.$eval('[data-view][aria-current=page]',el=>el.dataset.view),'recent');
  assert.equal((await readNames()).length,2);
  milestone('scope, search and selected row restored after leaving folder');
  await page.click('.folder-info');
  const postHeader=page.waitForRequest(r=>r.method()==='POST'&&new URL(r.url()).pathname.endsWith('/trash'));
  await page.click('#trash');
  assert.match((await postHeader).headers()['x-expected-revision'],/^[1-9][0-9]*$/);
  await page.waitForSelector('#details',{hidden:true});
  await idle();
  assert.ok(!(await readNames()).includes(name));
  await page.click('[data-view="trash"]');
  await waitItem(name);await idle();
  await clickItem(name);
  await page.waitForSelector('#details',{visible:true});
  assert.ok(await page.$eval('#trash',el=>el.hasAttribute('data-restore')));
  await page.click('#trash');
  await page.waitForSelector('#details',{hidden:true});
  await idle();
  await page.click('[data-view="files"]');
  await waitItem(name);
  await openFolder();await idle();
  milestone('move folder to trash, inspect without entering, restore and open');
  const drop=async paths=>{
    const {x,y}=await page.$eval('#workspace',el=>{
      const box=el.getBoundingClientRect();
      return {x:box.left+box.width/2,y:box.top+box.height/2};
    });
    const data={items:[],files:paths,dragOperationsMask:1};
    for(const type of ['dragEnter','dragOver','drop'])
      await cdp.send('Input.dispatchDragEvent',{type,x,y,data});
  };
  let posts=0;
  page.on('request',event=>{
    if(event.method()==='POST'&&new URL(event.url()).pathname.endsWith('/objects'))posts++;
  });
  const one=join(run,names[1]);
  await drop([one]);
  await page.waitForSelector('#drop-review[open]');
  assert.ok(await page.$eval('#review-destination',(el,folder)=>el.textContent.includes(folder),name));
  assert.equal(await page.$$eval('#review-list li',items=>items.length),1);
  await page.keyboard.press('Escape');
  await page.waitForFunction(()=>!document.querySelector('#drop-review').open&&!document.querySelector('#review-list li'));
  assert.equal(posts,0,'A canceled drop must not create an upload');
  const oversized=join(run,'PUBLIC-too-large.txt');
  await writeFile(oversized,Buffer.alloc(8*1024*1024+1),{flag:'wx',mode:0o600});
  await drop([one,oversized]);
  await page.waitForFunction(()=>document.querySelector('#status').textContent.includes('未发送任何文件'));
  assert.equal(posts,0,'Reject a mixed batch before its first upload');
  await drop([one]);
  await page.waitForSelector('#drop-review[open]');
  await shots('confirm-selection');
  await page.click('#review-confirm');
  await waitItem(names[1],'v1');await idle();
  assert.equal(posts,1);
  await clickItem(names[1]);
  await page.waitForFunction(()=>document.querySelector('#preview').textContent.includes('项目笔记'));
  await page.keyboard.press('Escape');
  milestone('cancel, oversize and intentional drop into the chosen directory with exactly one submission');
  await page.focus('#search');
  await page.keyboard.type('zzzz');
  await page.waitForFunction(()=>document.querySelector('#empty h2')?.textContent==='没有匹配的文件');
  await page.keyboard.press('Escape');
  await waitItem(names[1]);await idle();
  await page.click('#folder-up');
  await waitItem(name);await idle();
  await page.click('.folder-info');
  await page.click('#trash');
  await page.waitForSelector('#details',{hidden:true});await idle();
  assert.ok(!(await readNames()).includes(name));
  await page.click('[data-view="trash"]');
  await waitItem(name);await idle();
  await clickItem(name);
  await page.click('#trash');
  await page.waitForSelector('#details',{hidden:true});await idle();
  await page.click('[data-view="files"]');
  await waitItem(name);await openFolder();await waitItem(names[1]);await idle();
  await clickItem(names[1]);
  await page.waitForFunction(()=>document.querySelector('#preview').textContent.includes('项目笔记'));
  assert.equal(posts,1);
  milestone('empty-search reset and original nested content survive the folder trash cycle');
}
