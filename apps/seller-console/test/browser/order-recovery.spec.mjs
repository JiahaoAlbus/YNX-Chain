import {test,expect} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {build} from 'esbuild';
import {prepareCurrentWalletSDK} from '../../scripts/current-wallet-sdk.mjs';

// Actual Seller page and recovery journal, with isolated authority/network
// responses. This is not a registered Seller session or real order.
test('advanced order recovers its original return without a new transition',async({page})=>{
 const sdk=await prepareCurrentWalletSDK({dependencies:resolve('node_modules')});
 const mock={name:'controlled-seller-session',setup(build){
  build.onResolve({filter:/^\.\/wallet-auth\.js$/},()=>({path:'controlled',namespace:'seller-test'}));
  build.onLoad({filter:/.*/,namespace:'seller-test'},()=>({loader:'js',contents:`
   export const token=()=> 'controlled-binding', privateSession=()=>({account:'seller-test'}), privateSignoutPending=()=>false;
   export const authorizeBusinessRequest=async(_url,options)=>options, onPrivateSessionChange=()=>{}, clearWalletSession=async()=>{};
   export const startWalletAuth=async()=>{}, completeWalletCallback=async()=>({account:'seller-test'});
  `}));
 }};
 const contents=`import {createMutationIntents} from './mutation-intents.js';
  const j=createMutationIntents(()=> 'seller-test');
  const body={Action:'return_approved',Carrier:'',TrackingNumber:'',Explanation:'',OriginalReturnID:'return-old'};
  try{await j.execute('POST','/seller/orders/order-original/transition',body,()=>{},async(_value,mark)=>{mark();throw Error('controlled lost reply')});}catch{}
  await import('./app.js');`;
 const bundle=await build({stdin:{contents,resolveDir:resolve('.'),sourcefile:'controlled-recovery-entry.js'},bundle:true,format:'esm',platform:'browser',target:'es2022',plugins:[mock,...sdk.buildOptions.plugins],write:false});
 const html=await readFile('index.html','utf8');let transitions=0,lookups=0;
 const order={ID:'order-original',StoreID:'store-a',Buyer:'buyer-test',Status:'refunded',TotalYNXT:8,Lines:[],Timeline:[{ID:'return-old',Status:'return_requested',At:'2026-01-01T00:00:00Z'},{ID:'decision',Status:'return_approved',At:'2026-01-02T00:00:00Z'},{ID:'return-new',Status:'return_requested',At:'2026-01-03T00:00:00Z'}]};
 await page.route('**/*',async route=>{const req=route.request(),u=new URL(req.url());let body;
  if(u.pathname==='/seller/'||u.pathname==='/')return route.fulfill({contentType:'text/html',body:html});
  if(u.pathname==='/seller/app.js')return route.fulfill({contentType:'text/javascript',body:bundle.outputFiles[0].text});
  if(u.pathname==='/api/seller/stores')body={stores:[{ID:'store-a',Name:'Store A',Status:'active'}],access:{'store-a':{role:'support',permissions:['seller.read','returns.resolve']}}};
  else if(u.pathname==='/api/seller/orders')body={orders:[order]};
  else if(u.pathname==='/api/seller/products/read')body={StoreID:'store-a',QueryOnly:true,products:[]};
  else if(u.pathname==='/api/seller/mutations/lookup'){lookups++;const input=req.postDataJSON(),original=JSON.parse(input.OriginalBody);expect(input.Path).toBe('/seller/orders/order-original/transition');expect(original.OriginalReturnID).toBe('return-old');body={Actor:'seller-test',Method:'POST',Path:input.Path,IdempotencyKey:original.IdempotencyKey,Result:order};}
  else if(u.pathname.endsWith('/transition')){transitions++;return route.fulfill({status:500,body:'unexpected transition'});}
  else return route.fulfill({status:404,body:''});
  return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(body)});
 });
 await page.goto('https://seller-ui.qa/seller/');
 await expect(page.locator('#storeSelect')).toHaveValue('store-a');
 await page.locator('[data-view="orders"]').click();
 await page.getByText('Check pending original request').click();
 await page.getByRole('button',{name:'Check original return approval'}).click();
 await expect(page.locator('#orderForm button.primary')).toBeHidden();
 await page.locator('[name="returnReference"]').selectOption('return-old');
 await page.locator('#orderForm').evaluate(form=>form.requestSubmit(form.querySelector('button.primary')));
 await expect(page.locator('#orderState')).toContainText('Use Check original request');
 expect(transitions).toBe(0);expect(lookups).toBe(0);
 await page.getByRole('button',{name:'Check original request',exact:true}).click();
 await expect.poll(()=>lookups).toBe(1);await expect(page.locator('#orderDialog')).not.toBeVisible();
 expect(transitions).toBe(0);
});
