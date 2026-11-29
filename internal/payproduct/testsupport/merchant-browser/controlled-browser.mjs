import {createRequire} from 'node:module';
if(!process.env.YNX_QA_PLAYWRIGHT_PACKAGE_JSON)throw Error('controlled Playwright package path required');
const require=createRequire(process.env.YNX_QA_PLAYWRIGHT_PACKAGE_JSON);
const {chromium}=require('@playwright/test');
const browser=await chromium.launch({headless:true});
const page=await browser.newPage();page.setDefaultTimeout(5000);page.on('pageerror',e=>console.error('PAGE_ERROR',e.message));
try{
 await page.goto(process.env.QA_URL+'/merchant/',{waitUntil:'networkidle'});
 await page.getByText('Merchant net',{exact:true}).waitFor();if(!await page.evaluate(()=>globalThis.__YNX_CONTROLLED_ADAPTER__===true))throw Error('controlled adapter marker missing');
 const body=await page.locator('body').innerText();if(!body.includes('70 YNXT')||!body.includes('Gross 100')||!body.includes('refunded 30'))throw Error('same invoice totals absent');
 await page.getByRole('button',{name:'View invoice',exact:true}).first().click();const dialog=page.locator('#invoice-review');await dialog.waitFor();const details=await dialog.innerText();if(!details.includes('100 YNXT')||!details.includes('committed')||!details.includes('Invoice creation is not a payment'))throw Error('original invoice details absent');await dialog.getByRole('button',{name:'Close',exact:true}).click();
 await page.locator('[data-view="cases"]').first().click();await page.getByText(/Block #101/).waitFor();
 await page.getByRole('button',{name:'Reconciliation',exact:true}).first().click();
 const download=page.waitForEvent('download');await page.getByRole('button',{name:'Export CSV',exact:true}).click();const file=await download;const content=await (await file.createReadStream()).toArray();if(!Buffer.concat(content).toString().includes(',30,70,'))throw Error('original CSV totals absent');
 await page.evaluate(()=>fetch('/__controlled/unknown',{method:'POST'}));await page.locator('[data-view="cases"]').first().click();await page.getByRole('button',{name:'Refresh',exact:true}).first().click();await page.getByRole('button',{name:'Check original status',exact:true}).click();await page.getByText(/original refund outcome is still unknown/i).waitFor();
 await page.reload({waitUntil:'networkidle'});await page.locator('[data-view="cases"]').first().click();await page.getByRole('button',{name:'Check original status',exact:true}).click();await page.getByText(/original refund outcome is still unknown/i).waitFor();
 await page.locator('[data-view="reconciliation"]').first().click();await page.getByRole('button',{name:'Export CSV',exact:true}).click();await page.getByText(/refund outcome is unconfirmed/i).waitFor();
 if(await page.getByText('Merchant net',{exact:true}).count()||await page.getByRole('button',{name:'Export CSV',exact:true}).count())throw Error('unconfirmed export left stale merchant records visible');
 await page.evaluate(()=>fetch('/__controlled/mismatch',{method:'POST'}));await page.getByRole('button',{name:'Retry',exact:true}).first().click();await page.getByText(/original refund evidence does not match/i).waitFor();if(await page.getByText('Merchant net',{exact:true}).count())throw Error('stale merchant totals remained visible after evidence conflict');
 console.log('CONTROLLED_BROWSER_UI_STORE_API PASS; original100 refund30 net70; unknown and mismatch refused; no real holder');
}catch(e){console.error('VISIBLE_TEXT', (await page.locator('body').innerText()).slice(0,3000));throw e}finally{await browser.close()}
