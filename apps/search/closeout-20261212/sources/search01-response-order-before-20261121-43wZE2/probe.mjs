import { chromium } from '/Users/YNX_ARCHIVE_OWNER/Desktop/YNX Final Worktrees/23-search/apps/search/node_modules/@playwright/test/index.mjs';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';

const output=dirname(fileURLToPath(import.meta.url));
process.env.YNX_SEARCH_DATA_PATH=join(output,'isolated-index.json');
process.env.YNX_SEARCH_ADMIN_TOKEN=randomBytes(32).toString('hex');
process.env.YNX_SEARCH_STRUCTURED_LOGS='off';
const {server,store}=await import('/Users/YNX_ARCHIVE_OWNER/Desktop/YNX Final Worktrees/23-search/apps/search/src/server.js');
await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
const origin=`http://127.0.0.1:${server.address().port}`;
let browser;
try {
 const source=JSON.parse(await readFile(join(output,'source.json'),'utf8'));
 const registered=await store.registerSource(source);
 await store.indexDocument(registered.id,{url:source.url,title:'Amberresponse owned sample',text:'Amberresponse is owned local harmless text used only to check response order after removal.'});
 browser=await chromium.launch({headless:true});
 const context=await browser.newContext({serviceWorkers:'block'});
 const page=await context.newPage();
 let release,notify,resolveDone;
 const held=new Promise(resolve=>notify=resolve),resume=new Promise(resolve=>release=resolve),fulfilled=new Promise(resolve=>resolveDone=resolve);
 let requests=0;
 await page.route('**/api/search?**',async route=>{
  requests++;
  if(requests!==1)return route.continue();
  const response=await route.fetch();
  const body=await response.json();
  assert.equal(body.total,1);
  notify();await resume;
  try{await route.fulfill({response,json:body})}catch(error){if(!String(error).includes('closed'))throw error}finally{resolveDone()}
 });
 await page.goto(origin);
 await page.locator('#query').fill('amberresponse');
 await page.locator('#query').press('Enter');
 await held;
 const item=await (await fetch(origin+'/api/removal',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({sourceUrl:source.url,reason:'The local owner requests removal while an older response is held'})})).json();
 const removed=await fetch(origin+'/api/admin/cases/'+item.case.id+'/decision',{method:'POST',headers:{'content-type':'application/json','authorization':'Bearer '+process.env.YNX_SEARCH_ADMIN_TOKEN},body:JSON.stringify({status:'removed',note:'Approved local sample only'})});
 assert.equal(removed.status,200);
 await page.locator('#query').press('Enter');
 await page.locator('#state h3').filter({hasText:'No indexed match'}).waitFor();
 assert.equal(await page.locator('#results .result').count(),0);
 release();await fulfilled;
 await page.waitForTimeout(100);
 const lateCount=await page.locator('#results .result').count();
 const live=await(await fetch(origin+'/api/search?q=amberresponse')).json();
 assert.equal(live.total,0);
 await page.screenshot({path:join(output,'late-response.png')});
 const result={status:lateCount===1?'CONFIRMED_STALE_RESPONSE_RESURRECTION':'PASS_STALE_RESPONSE_IGNORED',
  lateVisibleRows:lateCount,currentServiceHits:live.total,
  mechanism:'Delayed the first actual HTTP snapshot only; newer real query after approved removal returned0; released old response afterwards',
  pageCode:'original current app.js','dataScope':'owned local sample only','visibleGUI':false,'publicWrites':0};
 await writeFile(join(output,'RESULT.json'),JSON.stringify(result,null,2)+'\n');
 console.log(JSON.stringify(result));
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve))}
