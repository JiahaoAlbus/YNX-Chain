// Local, isolated UI acceptance only. Never supply an existing profile or a seed.
// No transaction, approval or wallet contents are exported to the test log.
const { _electron: electron } = require('playwright');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {randomBytes}=require('node:crypto');
const assert=require('node:assert/strict');
const jsqr=require('jsqr');
const cwd=process.argv[2]?path.resolve(process.argv[2]):path.resolve(__dirname,'..');
const profiles=[0,1].map(()=>fs.mkdtempSync(path.join(os.tmpdir(),'ynx-local-account-')));
const passwords=profiles.map(()=>randomBytes(26).toString('hex')+'Aa9!');
let words=[],address,step='startup';
async function exercise(mode){
  const index=mode==='restore'?1:0;
  const app=await electron.launch({cwd,executablePath:process.argv[3]||require('electron'),args:['.','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost'],env:{...process.env,YNX_WALLET_PROFILE_PATH:profiles[index],YNX_WALLET_LEGACY_DEVELOPMENT:'0',YNX_WALLET_LOCAL_ACCOUNT_QA:'1'},timeout:40000});
  try{
    const page=await app.firstWindow({timeout:18000});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.name));
    page.setDefaultTimeout(15000);
    await page.waitForLoadState('domcontentloaded');
    const click=async selector=>{step=mode+' '+selector;console.log(step);await page.locator(selector).click()};
    const visible=selector=>page.locator(selector).waitFor({state:'visible'});
    const fill=async(selector,value)=>page.locator(selector).fill(value);
    const password=async setup=>{
      await fill('#local-password',passwords[index]);
      if(setup)await fill('#local-confirm',passwords[index]);
      await click('#submit-password');
      await page.locator('#password-sheet').waitFor({state:'hidden'});
    };
    assert.equal(fs.realpathSync(await app.evaluate(({app})=>app.getPath('userData'))),fs.realpathSync(profiles[index]));
    assert.deepEqual(await page.evaluate(()=>Object.keys(window.ynxWallet).filter(k=>/^(?:family|multichain)|^crossChain$/.test(k))),[]);
    assert.equal(await page.evaluate(async()=> (await window.ynxWallet.balance()).error.code),'LOCAL_ACCOUNT_QA');
    const newAccount=async button=>{
        await click(button);await click('#mnemonic-create button');await visible('#mnemonic-next');
        const phrase=await page.locator('#mnemonic-words li').allTextContents();
        assert.equal(phrase.length,12);
        await click('#mnemonic-next');
        for(let i=0;i<3;i++){
          const label=await page.locator('#mnemonic-label-'+i).textContent();
          await fill('#mnemonic-answer-'+i,phrase[Number(label.match(/[0-9]+/)[0])-1]);
        }
        await click('#mnemonic-confirmation button');
        return phrase;
    };
    if(mode!=='cold'){
      await page.waitForFunction(()=>!document.querySelector('#unlock-wallet').disabled);
      const setupLabel=await page.locator('#unlock-wallet').textContent();
      await click('#desktop-start-ynx');await password(true);
      await page.waitForFunction(label=>!document.querySelector('#unlock-wallet').disabled&&document.querySelector('#unlock-wallet').textContent!==label,setupLabel);
      await click('#unlock-wallet');await password(false);
      if(mode==='create'){
        words=await newAccount("#create-account");
      }else{
        await click('#open-import');await page.locator('#import-kind').selectOption('recovery-phrase');
        for(let i=0;i<words.length;i++)await fill('#import-word-'+(i+1),words[i]);
        await click('#import-submit');
      }
    }
    await click('#desktop-unlock');await password(false);
    await page.waitForFunction(()=>!document.querySelector('#lock-wallet').disabled);
    const receive=async()=>{
    await click('[data-view="overview"]');await click('#refresh-balance');
    await page.waitForFunction(()=>['balance-value','asset-balance'].every(id=>document.getElementById(id).textContent==='—')&&/unavailable|不可用|无法|暂时|失败/.test(document.getElementById('balance-status').textContent));
    await click('#open-receive');await visible('#receive-qr');
    const account=await page.locator('#receive-address').inputValue();
    assert.match(account,/^ynx1[a-z0-9]+$/);

    const img=await page.locator('#receive-qr').evaluate(canvas=>({width:canvas.width,height:canvas.height,data:Array.from(canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data)}));
    const qr=jsqr(Uint8ClampedArray.from(img.data),img.width,img.height);
    assert.ok(qr?.data==='ynx:'+account+'?chainId=ynx_6423-1&asset=YNXT');
    await click('[data-close="receive-sheet"]');
    return account;
    };
    const first=await receive();
    if(mode==='create')address=first;
    assert.ok(address===first);
    if(mode==='cold'){
      await click('.nav-item[data-view="accounts"]');
      const extra=await newAccount('#add-account');
      extra.fill('');
      await click('#desktop-unlock');await password(false);
      assert.ok((await receive())!==first);
      await click('.nav-item[data-view="accounts"]');
      await click('#account-list button:not(:disabled)');
      await click('#desktop-unlock');await password(false);
      assert.ok((await receive())===first);
      console.log('account switch A -> B -> A: distinct decoded QR, restored original, no offline zero');
    }
    await click('[data-view="history"]');
    await visible('#original-transfer-recovery');await click('#lock-wallet');await visible('#desktop-unlock');
    assert.deepEqual(errors,[]);
    console.log(mode,'OK: locked, unlocked, same YNX address and decoded QR, history, relocked');
  }catch(error){
    const win=app.windows()[0];
    if(win)console.log('public state', await win.evaluate(async()=>{
      const s=await window.ynxWallet.securityStatus();
      return {locked:s.locked,authenticating:s.authenticating,revision:s.revision,lockReason:s.lockReason,focus:document.hasFocus(),
        notice:!!document.getElementById('password-result')?.textContent,mode:document.getElementById('local-password')?.autocomplete};
    }));
    if(win)console.log('visible controls',await win.locator('button:visible').evaluateAll(nodes=>nodes.map(n=>[n.id,n.disabled]).filter(([id])=>id).slice(-14)));
    throw error;
  }finally{await app.close()}
}
(async()=>{for(const m of ['create','cold','restore'])await exercise(m)})()
  .catch(e=>{console.error('QA failed at',step,e.name);process.exitCode=1})
  .finally(()=>{words.fill('');passwords.fill('')});
