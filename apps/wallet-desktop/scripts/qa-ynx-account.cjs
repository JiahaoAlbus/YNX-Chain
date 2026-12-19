// Local, isolated UI acceptance only. Never supply an existing profile or a seed.
// No transaction, approval or wallet contents are exported to the test log.
const { _electron: electron } = require('playwright');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {randomBytes}=require('node:crypto');
const assert=require('node:assert/strict');
const jsqr=require('jsqr');
// --bundle points at a fresh extraction. Playwright runs the contained
// executable with its own debug flags, not the user's installed launcher.
const bundle=process.argv[2]==='--bundle'?fs.realpathSync(process.argv[3]):null;
const resources=bundle&&path.join(bundle,'Contents/Resources');
let deviceLabVersion,priorBuildNumber;
const packagedLab=process.argv.includes('--packaged-device-lab');
if(packagedLab)assert.ok(resources&&process.argv.includes('--sealed-observation')&&
  !process.argv.includes('--upgrade-from')&&process.env.YNX_QA_REQUIRE_NATIVE==='1'&&process.env.YNX_QA_REQUIRE_MANIFEST==='1');
// Opt-in only. Run once on the verified new Device Lab, never on its
// predecessor, the account-QA launcher or an existing user's profile.
const verifyLayout=process.argv.includes('--verify-yank-layout');
if(verifyLayout)assert.ok(packagedLab&&process.argv.indexOf('--verify-yank-layout')===process.argv.lastIndexOf('--verify-yank-layout'),
  'Use --verify-yank-layout once with a sealed Device Lab bundle.');
let layoutChecked=false;
const intakeRun=process.argv.includes('--verify-intake');
const reviewExport=process.argv.includes('--review-export');
if(reviewExport)assert.ok(intakeRun&&bundle);
const embeddedInbox=process.argv.includes('--embedded-inbox');
if(embeddedInbox)assert.ok(reviewExport&&intakeRun&&bundle);
let checkOnly=false,originalApplication=null,originalPacket=null;
async function localInbox(profile){
  const {spawn}=require('node:child_process');
  const child=spawn(process.execPath,['--no-global-search-paths',path.join(resources,'apps/wallet-desktop/scripts/auth-service/client-intake/receive.mjs'),'start','isolated',fs.realpathSync(profile)],
    {stdio:['ignore','pipe','pipe'],env:{PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8'}});
  const done=new Promise((r,j)=>{child.once('error',j);child.once('exit',(code,signal)=>r({code,signal}));});
  await new Promise((yes,no)=>{
    const t=setTimeout(()=>{child.kill('SIGTERM');no(Error('Inbox startup timeout'));},8000);
    done.then(()=>{clearTimeout(t);no(Error('Inbox exited before ready'));},no);
    child.stdout.once('data',data=>{clearTimeout(t);try{assert.deepEqual(JSON.parse(data),{listening:true,mode:'isolated',authority:false});yes();}catch(e){no(e);}});
  });
  return async()=>{child.kill('SIGTERM');assert.deepEqual(await done,{code:0,signal:null});};
}
const pairRun=process.argv.includes('--pair-backup');
let recoveryCode;
const verifyRemoval=process.argv.includes('--verify-removal');
let savedPermission,selectedAccount;
const retired='https://retired.invalid';
const compareRegistration=process.argv.includes('--verify-registration');
const sealedIndex=process.argv.indexOf('--sealed-observation');
const fromThirteen=process.argv.includes('--from-build-thirteen');
// An actual installed Device Lab upgrade uses a different bundle on each
// side of the cold restart, with the same disposable home. Never open an
// existing profile or accept a caller's account-QA bundle in its place.
const devicePriorIndex=process.argv.indexOf('--previous-device-lab');
const devicePrior=devicePriorIndex<0?null:fs.realpathSync(process.argv[devicePriorIndex+1]);
if(devicePrior){
  assert.ok(packagedLab&&devicePrior!==bundle&&devicePriorIndex===process.argv.lastIndexOf('--previous-device-lab')&&
    embeddedInbox&&pairRun&&compareRegistration&&intakeRun&&verifyRemoval&&reviewExport&&
    !process.argv.some(v=>v.startsWith('--from-build-')||['--bind-pq','--run-bound','--lab'].includes(v)));
}
async function verifyPriorLab(config){
  const {verifyLocalSeal,adhocOnly}=await import('./qa-mac/local-seal.mjs');
  const {verifyInstalledDevNative}=await import('./install-dev-native-component.mjs');
  const {auditBase,clientNodePath}=await import('./auth-service/client-record/compiled-release-1219/graph.mjs');
  const c=path.join(devicePrior,'Contents'),r=path.join(c,'Resources');
  const build19={
    "MacOS/YNX Wallet Device Lab": "c0396d18668da5883314b446f0e38a16e3f48368134c7e036e5a6499c24577d8",
    "Info.plist": "30fd8a26e874eeeb270aa01ff3e9ecb6ac7f2b40338cb122344ced749a372b08",
    "_CodeSignature/CodeResources": "7fa30ab9882b38db88009fd260184441cef58aa5ecd7ec9446457495f6ae7b62",
    "Resources/app/main.mjs": "c268a1a92fed7534fbdaa820c94c05818a4db7667e381dd9a601b692b7d5cb5e",
    "Resources/app/package.json": "8c9062683177ba0404003a8f71bd82218b512d9bd5060d3d0cacb31df2d83555",
    "Resources/apps/wallet-desktop/src/main.mjs": "fa8827c5b9da3069e2c75df2fc5adbe333c7a6bb34c17713047e73fa33c6c8e8"
  };
  // Match one complete installed revision. Every resource, including the
  // entire locally sealed resource list, is bound to that same revision.
  priorBuildNumber=require('node:crypto').createHash('sha256').update(fs.readFileSync(path.join(c,'Info.plist'))).digest('hex')===build19['Info.plist']?19:16;
  const expected=priorBuildNumber===19?build19:{
    'MacOS/YNX Wallet Device Lab':'5cd9e44d661e842cd579387452cfb825824ed942cdcc843bfcef9ab8dd4ba587',
    'Info.plist':'0863e73ff719512919ad41431fd794a01fc63f516619f686403e21d7640378a0',
    '_CodeSignature/CodeResources':'f60097af0e764ea422b15b5d6f49a5659177de6548a07cca94b38267cba5c69b',
    'Resources/app/main.mjs':'cf887d4ec7dd1386666951af69254f0655bdaec4f583a162f928078c2d5d76a2',
    'Resources/app/package.json':'07fe29f58af6153c1b7f1e3196492878d2891d3717701d2d6f4b09c2af6c9613',
    'Resources/apps/wallet-desktop/src/main.mjs':'fa8827c5b9da3069e2c75df2fc5adbe333c7a6bb34c17713047e73fa33c6c8e8'
  };
  for(const [file,hash] of Object.entries(expected)){
    const p=path.join(c,file);
    assert.equal(fs.realpathSync.native(p),p);
    assert.equal(require('node:crypto').createHash('sha256').update(fs.readFileSync(p)).digest('hex'),hash);
  }
  verifyLocalSeal(devicePrior);adhocOnly(devicePrior);
  assert.equal(fs.readFileSync(path.join(r,'device-lab.observation'),'utf8'),config);
  assert.equal(verifyInstalledDevNative(path.join(r,'apps/wallet-desktop/native')).admitted,false);
  assert.equal(auditBase(r,path.join(r,clientNodePath)).approvalEnabled,false);
  console.log('Verified installed build',priorBuildNumber,'code seal, SDK, observation and native bytes');
}
const previousIndex=process.argv.indexOf('--upgrade-from');
const previous=previousIndex===-1?null:fs.realpathSync(process.argv[previousIndex+1]);
if(previous){
  assert.ok(bundle&&previous!==bundle);
  const fromNine=process.argv.includes('--from-build-nine');
  const fromTen=process.argv.includes('--from-build-ten');
  const fromEleven=process.argv.includes('--from-build-eleven');
  const fromTwelve=process.argv.includes('--from-build-twelve');
  if(fromThirteen)assert.ok(!fromTwelve&&!fromNine&&!fromTen&&!fromEleven&&!process.argv.includes('--from-build-eight')&&
    embeddedInbox&&pairRun&&compareRegistration&&intakeRun&&verifyRemoval&&reviewExport&&process.env.YNX_QA_REQUIRE_NATIVE==='1');
  if(fromTwelve)assert.ok(!fromNine&&!fromTen&&!fromEleven&&!process.argv.includes('--from-build-eight')&&embeddedInbox&&
    pairRun&&compareRegistration&&intakeRun&&verifyRemoval&&reviewExport&&process.env.YNX_QA_REQUIRE_NATIVE==='1');
  if(fromEleven)assert.ok(!fromNine&&!fromTen&&embeddedInbox&&pairRun&&compareRegistration&&process.env.YNX_QA_REQUIRE_NATIVE==='1');
  if(fromTen)assert.ok(!fromNine&&reviewExport&&pairRun&&compareRegistration&&process.env.YNX_QA_REQUIRE_NATIVE==='1');
  if(fromNine)assert.ok(pairRun&&compareRegistration&&intakeRun&&process.env.YNX_QA_REQUIRE_NATIVE==='1');
  const fromEight=process.argv.includes('--from-build-eight');
  if(fromEight)assert.ok(pairRun&&compareRegistration&&verifyRemoval&&process.env.YNX_QA_REQUIRE_NATIVE==='1');
  const oldMain=path.join(previous,'Contents/Resources/apps/wallet-desktop/src/main.mjs');
  assert.equal(require('node:crypto').createHash('sha256').update(fs.readFileSync(oldMain)).digest('hex'),fromThirteen?'096897c43e4d3e4783b3029c3364a6115c000c68c6dc4d22a03556734b7caa93':fromTwelve?'99f441aaf134faa95c28c3b0164846f6b2fd0755680f448bcd898c8f8747f7e0':fromEleven?'0d59819fbad35b0e68908af07543f82fcb3cfcfd8be32b70e13b5fd23a3c745b':fromTen?'52384e1f3985fd30caee3a7778bcb66ecca7a6653b9b9c6395ec08fef32c2ed3':fromNine?'ae519d67c5eb6762e8cc33582bad488e00219880956096fbbcad6bcd6edc210f':fromEight?'34f09a64e07a50e9d225582f1731e31b790d7f28d20df2b6eeb2040f21dae40a':process.env.YNX_QA_REQUIRE_NATIVE==='1'?
    (pairRun&&compareRegistration?'15049b007931a49bebbc82d466eae7b72d02f4704d1bb0516a450eaf00dc18a8':pairRun?'8b9a242f4f38f924296bbc2306fd4bdbc0ee33ac8c9e12ecf37ca3ac45537886':'f7821696603647e323fead3747fba7fb1e3522196175cd281891fcb4dbf18cf5'):'5a410335cee1335052a264f47975466608cbd8d75053219d742f04fb660ea7d2');
}
const homes=[0,1].map(()=>fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'ynx-local-account-')));
const profiles=homes.map(home=>{
  fs.mkdirSync(path.join(home,'tmp'),{mode:0o700});
  const profile=path.join(home,'Library/Application Support',packagedLab?'YNX Wallet Device Lab':'YNX Wallet Account QA');
  fs.mkdirSync(profile,{recursive:true,mode:0o700});
  return profile;
});
const passwords=profiles.map(()=>randomBytes(26).toString('hex')+'Aa9!');
const bind=process.argv.indexOf('--bind-pq');
let words=[],address,lab,publicProposal,receiver,quorum,step='startup';
async function verifyYankLayout(app,page,expectedAddress){
  // All actions below use the actual isolated app, its normal controls and
  // permitted window sizes. No injected styles, balances, locale or credentials.
  step='Yank narrow window and language';
  const main=await app.browserWindow(page);
  const requireFocus=async()=>{
    assert.ok(await main.evaluate(w=>!w.isDestroyed()&&w.isFocused()&&w.isVisible()));
    assert.ok(await page.evaluate(()=>document.hasFocus()&&document.visibilityState==='visible'&&
      document.body.dataset.localAccountQa==='true'&&document.body.dataset.localLedger==='true'&&
      document.body.dataset.walletStage==='workspace'&&document.body.dataset.walletLocked==='false'&&
      !document.getElementById('lock-wallet').disabled));
  };
  const view=async name=>{
    await requireFocus();
    await page.locator('.nav-item[data-view="'+name+'"]').click();
    await page.locator('[data-panel="'+name+'"]:visible').first().waitFor();
  };
  const keyboard=async(selector,key)=>{
    await requireFocus();
    assert.ok(await page.locator(selector).evaluate(n=>document.activeElement===n&&n.matches(':enabled')));
    await page.keyboard.press(key);
  };
  const locale=page.locator('#wallet-language');
  const chooseLanguage=async value=>{
    await view('settings');
    await page.locator('#open-appearance').click();
    await locale.waitFor({state:'visible'});
    assert.ok(await locale.evaluate((select,v)=>Array.from(select.options).some(o=>o.value===v&&!o.disabled&&!o.hidden),value),
      'The selected build must offer this language in Settings.');
    await locale.selectOption(value);
    await page.waitForFunction(v=>document.documentElement.lang===v&&document.documentElement.dir===(v==='ar'?'rtl':'ltr')&&
      document.getElementById('wallet-language').value===v,value);
    await page.locator('#close-appearance').click();
    await page.waitForFunction(()=>!document.getElementById('appearance-sheet').open&&document.activeElement===document.getElementById('open-appearance'));
    await view('overview');
  };
  const checkWidth=async selector=>{
    const fits=await page.locator(selector).evaluate(n=>{
      const r=n.getBoundingClientRect(),sheet=n.closest('dialog'),box=sheet?.getBoundingClientRect();
      return r.width>0&&r.height>0&&r.left>=-1&&r.right<=document.documentElement.clientWidth+1&&
        n.scrollWidth<=n.clientWidth+1&&(!box||r.left>=box.left-1&&r.right<=box.right+1&&sheet.scrollWidth<=sheet.clientWidth+1);
    });
    assert.ok(fits,'Horizontal clipping at '+selector);
  };
  const assertKeyboardRing=async selector=>{
    const visible=await page.locator(selector).evaluate(n=>{
      const r=n.getBoundingClientRect(),s=getComputedStyle(n);
      const extent=Math.max(0,parseFloat(s.outlineOffset)+parseFloat(s.outlineWidth));
      return n===document.activeElement&&n.matches(':focus-visible')&&s.outlineStyle!=='none'&&parseFloat(s.outlineWidth)>0&&
        r.left>=extent&&r.top>=extent&&r.right+extent<=document.documentElement.clientWidth+1&&r.bottom+extent<=innerHeight+1;
    });
    assert.ok(visible,'Keyboard focus outline missing or clipped at '+selector);
  };
  try{
    await requireFocus();
    const saved=await main.evaluate(w=>({bounds:w.getBounds(),minimum:w.getMinimumSize(),resizable:w.isResizable()}));
    const [width,height]=saved.minimum;
    assert.ok(saved.resizable&&width>0&&width<=760&&height>0&&height<=560);
    const previousLocale=await locale.inputValue();
    await main.evaluate((w,size)=>w.setSize(size[0],size[1],false),saved.minimum);
    try{
      await page.waitForFunction(([w,h])=>innerWidth<=w&&innerHeight<=h&&innerWidth>0&&innerHeight>0,saved.minimum);
      assert.deepEqual(await main.evaluate(w=>w.getSize()),saved.minimum);
      await chooseLanguage('ar');
      step='Yank RTL toolbar and keyboard navigation';
      await requireFocus();
      assert.ok(await page.evaluate(address=>{
        const account=document.getElementById('toolbar-account'),icon=account.nextElementSibling;
        const b=account.getBoundingClientRect(),i=icon.getBoundingClientRect();
        const name=document.getElementById('selected-account-address');
        return getComputedStyle(document.body).direction==='rtl'&&getComputedStyle(name).direction==='ltr'&&
          name.textContent===address&&account.textContent===address.slice(0,8)+'…'+address.slice(-6)&&
          i.left>=b.left&&i.right<=b.left+parseFloat(getComputedStyle(account).paddingLeft)+1&&
          document.documentElement.scrollWidth<=innerWidth+1&&
          ['balance-value','asset-balance'].every(id=>document.getElementById(id).textContent==='—');
      },expectedAddress),'The selected account, icon or unavailable balance changed in RTL.');
      for(const id of ['toolbar-account','lock-wallet','selected-account-address','refresh-balance','open-receive','open-send','open-native-pay'])await checkWidth('#'+id);
      await page.locator('#toolbar-account').focus();
      await keyboard('#toolbar-account','Tab');
      await assertKeyboardRing('#lock-wallet');
      await keyboard('#lock-wallet','Shift+Tab');
      await assertKeyboardRing('#toolbar-account');
      await keyboard('#toolbar-account','Enter');
      await page.locator('.nav-item[data-view="accounts"][aria-current="page"]').waitFor();
      await view('overview');
      step='Yank narrow RTL receiving code';
      await page.locator('#open-receive').focus();
      await keyboard('#open-receive','Enter');
      await page.locator('#receive-sheet[data-receive-state="ready"][data-receive-format="ynx"] #receive-qr').waitFor();
      await requireFocus();
      const qr=page.locator('#receive-qr');
      await qr.scrollIntoViewIfNeeded();
      assert.ok(await page.locator('#receive-address').evaluate((n,address)=>
        n.readOnly&&n.value===address&&getComputedStyle(n).direction==='ltr'&&n.scrollHeight<=n.clientHeight+1,expectedAddress));
      for(const id of ['receive-sheet','receive-qr','receive-address','copy-address','copy-receiving-link','check-receive-balance'])await checkWidth('#'+id);
      const image=await qr.evaluate(canvas=>{
        const r=canvas.getBoundingClientRect(),box=canvas.closest('dialog').getBoundingClientRect();
        if(r.width<200||Math.abs(r.width-r.height)>1||r.top<box.top-1||r.bottom>box.bottom+1)return null;
        const {width,height}=canvas;
        return {width,height,data:Array.from(canvas.getContext('2d').getImageData(0,0,width,height).data)};
      });
      assert.ok(image&&jsqr(Uint8ClampedArray.from(image.data),image.width,image.height)?.data===
        'ynx:'+expectedAddress+'?chainId=ynx_6423-1&asset=YNXT','Unexpected or clipped receiving QR.');
      await page.locator('#check-receive-balance').click({trial:true});
      await page.locator('[data-close="receive-sheet"]').focus();
      await keyboard('[data-close="receive-sheet"]','Escape');
      await page.waitForFunction(()=>!document.getElementById('receive-sheet').open&&document.activeElement===document.getElementById('open-receive'));
      step='Yank narrow RTL amount fit';
      await keyboard('#open-receive','Tab');
      await assertKeyboardRing('#open-send');
      await keyboard('#open-send','Enter');
      await page.locator('#send-sheet[open]').waitFor();
      await requireFocus();
      assert.ok(await page.locator('#transfer-to').evaluate(n=>n.value===''));
      const amount=page.locator('#transfer-amount'),maximum='9223372036854775806';
      assert.ok(await amount.evaluate(n=>n.value===''&&n.inputMode==='numeric'));
      await amount.fill(maximum);
      await checkWidth('#transfer-amount');
      assert.ok(await amount.evaluate((n,value)=>n.value===value&&getComputedStyle(n).direction==='ltr'&&
        !document.getElementById('transfer-result').textContent&&!document.getElementById('transfer-review').open,maximum));
      await amount.fill('');
      await keyboard('#transfer-amount','Escape');
      await page.waitForFunction(()=>!document.getElementById('send-sheet').open&&document.activeElement===document.getElementById('open-send'));
      await chooseLanguage(previousLocale);
      await requireFocus();
      assert.ok(await page.locator('#selected-account-address').evaluate((n,address)=>n.textContent===address,expectedAddress));
    }finally{
      if(!await main.evaluate(w=>w.isDestroyed()))await main.evaluate((w,bounds)=>w.setBounds(bounds,false),saved.bounds);
    }
    assert.deepEqual(await main.evaluate(w=>w.getBounds()),saved.bounds);
    console.log('Installed Yank layout verified',deviceLabVersion,width,height,'Arabic RTL, toolbar keyboard focus, receive QR, 19-digit amount; no submission');
  }finally{await main.dispose();}
}

async function exercise(mode){
  const index=['restore','reopened'].includes(mode)?1:0;
  const home=homes[index];
  step=mode+' startup';
  const upgrading=previous&&mode==='create';
  const priorLab=Boolean(devicePrior&&(mode==='create'||(mode==='cold'&&!checkOnly)));
  const runningBundle=priorLab?devicePrior:bundle;
  const appRoot=priorLab?path.join(devicePrior,'Contents/Resources'):
    upgrading?path.join(previous,'Contents/Resources'):resources;
  const cwd=appRoot?path.join(appRoot,'apps/wallet-desktop'):path.resolve(process.argv[2]||path.join(__dirname,'..'));
  const executablePath=packagedLab?path.join(runningBundle,'Contents/MacOS/YNX Wallet Device Lab'):
    appRoot?path.join(appRoot,'engine/Electron.app/Contents/MacOS/Electron'):process.argv[3]||require('electron');
  const app=await electron.launch({
    cwd:packagedLab?'/':cwd,executablePath,args:packagedLab?[]:['.','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost'],
    env:{HOME:home,TMPDIR:path.join(home,'tmp')+path.sep,PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8',
      ...(packagedLab?{CFFIXED_USER_HOME:home}:{...(lab?{YNX_WALLET_LOCAL_LEDGER:lab.config}:{}),
        YNX_WALLET_PROFILE_PATH:profiles[index],YNX_WALLET_LEGACY_DEVELOPMENT:'0',YNX_WALLET_LOCAL_ACCOUNT_QA:'1'})},
    timeout:packagedLab?90000:40000
  });
  try{
    const page=await app.firstWindow({timeout:packagedLab?60000:18000});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.name));
    page.setDefaultTimeout(15000);
    const waitForWalletFocus=async()=>{
      // Renderer focus can arrive one turn before the OS window event at
      // startup. Require both on this exact window before filling anything.
      const until=performance.now()+30000;
      let osFocused=false,rendererFocused=false;
      const focused=()=>app.evaluate(({BrowserWindow})=>{
        const [main]=BrowserWindow.getAllWindows();
        return Boolean(main&&main.isFocused()&&main===BrowserWindow.getFocusedWindow());
      });
      // Cold app handoff can transiently focus the renderer and immediately
      // lock it again. Wait for steady focus before entering test credentials.
      let since=null;
      while(performance.now()<until){
        osFocused=await focused();
        rendererFocused=await page.evaluate(()=>document.hasFocus());
        if(osFocused&&rendererFocused&&await focused()){
          since??=performance.now();
          if(performance.now()-since>=350)return;
        }else since=null;
        await new Promise(resolve=>setTimeout(resolve,100));
      }
      console.log('No stable Wallet focus',{osFocused,rendererFocused},await app.evaluate(({BrowserWindow,app})=>({
        visible:BrowserWindow.getAllWindows().map(w=>[w.isVisible(),w.isFocused(),w.isMinimized()]),
        hidden:app.isHidden()
      })));
      assert.fail('Wallet window must have OS and renderer focus');
    };
    // Activate once at launch after navigation, while the QA user is idle.
    // Never override a later switch to another application.
    await page.waitForLoadState('domcontentloaded');
    await app.evaluate(({app,BrowserWindow,powerMonitor},lab)=>{
      const [main]=BrowserWindow.getAllWindows();
      const idle=lab&&process.platform==='darwin'&&powerMonitor.getSystemIdleState(10)==='idle';
      if(process.platform==='darwin')app.focus({steal:idle});
      main.show();
      main.focus();
    },packagedLab);
    await page.bringToFront();
    if(intakeRun)await page.evaluate(()=>{
      window.addEventListener('blur',()=>console.info('Wallet UA focus lost'),{capture:false});
    });
    await waitForWalletFocus();
    app.on('window',()=>console.log('additional app window'));
    page.on('pageerror',e=>console.log('renderer failure',e.name,e.stack?.match(/([a-z0-9-]+\.[mj]+s:\d+)/i)?.[1]));
    page.on('console',msg=>{if(msg.type()==='info'&&msg.text()==='Wallet UA focus lost')console.log(step,'lost focus');if(msg.type()==='error')console.log('renderer console error',msg.location()?.lineNumber);});
    const click=async selector=>{step=mode+' '+selector;console.log(step);await page.locator(selector).click()};
    const visible=selector=>page.locator(selector).waitFor({state:'visible'});
    // Capture only public surfaces of our freshly generated, sealed-observation
    // lab. Never screenshot an unlock, seed, approval or backup dialog.
    const publicScene=async(name,required)=>{
      const out=process.env.YNX_QA_PUBLIC_SCREENS;
      if(!out||!packagedLab||priorLab||devicePrior||intakeRun||!lab?.sealed||!bundle)return;
      const p=fs.lstatSync(out);
      assert.ok(fs.realpathSync(out)===out&&p.isDirectory()&&p.uid===process.getuid()&&(p.mode&0o7777)===0o700);
      assert.ok(['welcome','receive','history','locked','connections','first-account','first-receive'].includes(name));
      await visible(required);
      await page.evaluate(()=>document.fonts.ready.then(()=>true));
      const validate=async()=>{
        assert.ok(await page.locator(required).isVisible());
        const dialogs=await page.locator('dialog[open]').evaluateAll(nodes=>nodes.map(n=>n.id));
        assert.deepEqual(dialogs,name==='receive'||name==='first-receive'?['receive-sheet']:[]);
        assert.equal(await page.locator('input[type=password]:visible,#mnemonic-words:visible').count(),0);
        const fields=await page.locator('textarea:visible').evaluateAll(nodes=>nodes.map(n=>({
          id:n.id,readOnly:n.readOnly,publicYNX:n.id==='receive-address'&&n.value===document.getElementById('selected-account-address')?.textContent&&/^ynx1[a-z0-9]+$/.test(n.value)
        })));
        assert.deepEqual(fields,dialogs.length?[{id:'receive-address',readOnly:true,publicYNX:true}]:[]);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Document clipped in '+name);
      };
      await validate();
      const png=await page.screenshot({animations:'disabled'});
      await validate();
      fs.writeFileSync(path.join(out,name+'.png'),png,{flag:'wx',mode:0o600,flush:true});
    };
    const fill=async(selector,value)=>page.locator(selector).fill(value);
    const password=async setup=>{
      await fill('#local-password',passwords[index]);
      if(setup)await fill('#local-confirm',passwords[index]);
      await waitForWalletFocus();
      await click('#submit-password');
      try { await page.locator('#password-sheet').waitFor({state:'hidden'}); }
      catch(e){
        const text=await page.locator('#password-result').textContent();
        const code=[['focus',/lock|焦点|聚焦|锁定/i],['interrupted',/cancel|finish|完成|取消/i],
          ['unavailable',/unavailable|不可用/i],['incorrect',/incorrect|不正确/]]
          .find(([,re])=>re.test(text??''));
        console.log('Unlock notice',code?.[0]??'unknown',text?require('node:crypto').createHash('sha256').update(text).digest('hex'):'no notice');
        throw e;
      }
    };
    const observed=await app.evaluate(({app})=>({
      profile:app.getPath('userData'),appPath:app.getAppPath(),engine:process.execPath,home:process.env.HOME,
      isolated:!process.env.NODE_PATH&&!process.env.NODE_OPTIONS&&!process.env.ELECTRON_RUN_AS_NODE
    }));
    assert.ok(observed.isolated);
    if(packagedLab) {
      const direct=await app.evaluate(({app})=>({packaged:app.isPackaged,name:app.getName(),version:app.getVersion(),
        external:!!(process.defaultApp||process.env.YNX_WALLET_LOCAL_LEDGER||process.env.YNX_WALLET_LOCAL_ACCOUNT_QA||
        process.env.YNX_WALLET_PROFILE_PATH||app.commandLine.hasSwitch('user-data-dir'))}));
      console.log('Packaged runtime fields',JSON.stringify(direct),await app.evaluate(({app})=>({
        processDefault:!!process.defaultApp,userDirSwitch:app.commandLine.hasSwitch('user-data-dir'),
        userDirMatched:app.commandLine.getSwitchValue('user-data-dir')===app.getPath('userData'),
        passedUserDir:process.argv.some(v=>v.startsWith('--user-data-dir')),
        hasQaOverride:!!(process.env.YNX_WALLET_LOCAL_LEDGER||process.env.YNX_WALLET_PROFILE_PATH||process.env.YNX_WALLET_LOCAL_ACCOUNT_QA)})));
      // Bootstrap checks productName before import. The actual main sets the shared
      // menu name in configureWalletRuntimeBranding. Profile and executable must
      // still be those of Device Lab after rendering and on every cold start.
      assert.deepEqual(direct,{packaged:true,name:priorLab?'YNX Wallet':'Yank',version:priorLab?'0.6.11-testnet.'+priorBuildNumber:deviceLabVersion,external:false});
      assert.match(await page.title(),priorLab?/YNX Wallet/:/Yank/);
      console.log(mode,'installed Electron main, standalone metadata and original lab profile verified');
    }
    for(const [actual,expected] of [[observed.profile,profiles[index]],[observed.home,home],[observed.appPath,packagedLab?path.join(appRoot,'app'):cwd],[observed.engine,executablePath]]){
      assert.equal(fs.realpathSync(actual),fs.realpathSync(expected));
    }
    assert.deepEqual(await page.evaluate(()=>Object.keys(window.ynxWallet).filter(k=>/^(?:family|multichain)|^crossChain$/.test(k))),[]);
    assert.equal(await page.locator('#open-multichain,#family-sheet,#desktop-open-crosschain').count(),0);
    assert.deepEqual(await page.locator('.nav-item[data-view]').evaluateAll(ns=>ns.map(n=>n.dataset.view)),['overview','history','accounts','connections','security','settings']);
    if(resources&&!upgrading){
      const {verifyQaScope}=await import('./build-local-account-qa.mjs');
      verifyQaScope(cwd);
    }
    if (lab) assert.equal(await page.evaluate(async()=> (await window.ynxWallet.balance()).ok),false);
    else assert.equal(await page.evaluate(async()=> (await window.ynxWallet.balance()).error.code),'LOCAL_ACCOUNT_QA');
    const newAccount=async button=>{
        if(button==='#create-account'&&packagedLab){
          // Opening the dialog does not prepare a seed. Only resume before
          // the first request, after observing focus lock on an empty vault.
          // Never retry the generation, backup or account mutation.
          assert.ok(await page.evaluate(()=>typeof window.ynxWallet.prepareMnemonicAccount==='function'));
          await waitForWalletFocus();
          await click(button);
          await waitForWalletFocus();
          const status=await page.evaluate(()=>window.ynxWallet.securityStatus());
          if(status.locked){
            assert.equal(status.lockReason,'focus-lost');
            assert.equal(status.authenticating,false);
            const empty=await page.evaluate(()=>window.ynxWallet.accountStatus());
            assert.ok(empty.ok&&empty.value?.initialized===false&&!empty.value.account);
            await visible('#desktop-start-ynx');
            await click('#desktop-start-ynx');await password(false);
            await page.waitForFunction(()=>!document.querySelector('#lock-wallet').disabled);
            await waitForWalletFocus();
            await click(button);
            console.log('Onboarding resumed through the lock screen before the first phrase request');
          }
        }else await click(button);
        await click('#mnemonic-create button');await visible('#mnemonic-next');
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
    if(mode!=='cold'&&mode!=='bound'&&mode!=='reopened'){
      await page.waitForFunction(()=>!document.querySelector('#unlock-wallet').disabled);
      const setupLabel=await page.locator('#unlock-wallet').textContent();
      if(mode==='create')await publicScene('welcome','#desktop-start-ynx');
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
    await visible('#desktop-unlock');
    if(intakeRun){
      // Begin a new user action at the locked main screen. A lost focus
      // still locks the real wallet and terminates the previous operation.
      assert.equal((await page.evaluate(()=>window.ynxWallet.securityStatus())).locked,true);
      await app.evaluate(({app,BrowserWindow})=>{
        const [main]=BrowserWindow.getAllWindows();
        app.focus({steal:false});main.show();main.focus();
      });
      await page.bringToFront();
    }
    await waitForWalletFocus();
    await click('#desktop-unlock');await password(false);
    await page.waitForFunction(()=>!document.querySelector('#lock-wallet').disabled);
    let originalQR,latestQR;
    const closeAfterRead=async()=>{
      const lock=page.locator('#desktop-unlock');
      if(!await lock.isVisible())await click('[data-close="receive-sheet"]');
      if(await lock.isVisible()){
        const status=await page.evaluate(()=>window.ynxWallet.securityStatus());
        assert.ok(status.locked&&status.lockReason==='focus-lost');
        console.log('Focus loss after QR read locked the app. Reopening with test account password.');
        await waitForWalletFocus();
        await click('#desktop-unlock');await password(false);
        await page.waitForFunction(()=>!document.querySelector('#lock-wallet').disabled);
      }
    };
    const payments=async selector=>{
      await click(selector);await visible('#local-payments-sheet');
      await click('#local-payments-refresh');
      await page.waitForFunction(()=>/No original payment records|本机未找到/.test(document.getElementById('local-payments-status').textContent),null,{timeout:6000});
      assert.equal(await page.locator('#local-payments-list > details').count(),0);
      await click('[data-close="local-payments-sheet"]');
    };
    const receive=async(absent=false)=>{
    await click('[data-view="overview"]');
    if(lab?.sealed){
      const label=await page.locator('#balance-status').textContent();
      assert.ok(!label.includes('1000 YNXT'));
    }
    if(lab)await click('#refresh-balance');
    const checkIsolated=async()=>{
      await page.waitForFunction(absent=>{
        const label=document.getElementById('balance-status').textContent;
        return /Local test only|本机测试链 · 只读/.test(label) && (absent ? /Account absent|该高度未收录此账户/.test(label) && !label.includes('YNXT') : label.includes('1000 YNXT · nonce 0')) &&
          ['balance-value','asset-balance'].every(id=>document.getElementById(id).textContent==='—');
      },absent,{timeout:12000});
      console.log(mode,absent?'absent (not zero)':'1000 test YNXT, nonce 0', 'non-spendable observation');
    };
    if(lab){
      if(lab.sealed)absent=true; // new desktop identities were never funded on this pre-existing Android ledger
      await checkIsolated();
      if(mode==='create'&&!originalQR){
        const activityLink='#desktop-activity .desktop-overview-recent>.text-button';
        await visible(activityLink);
        assert.equal(await page.locator(activityLink).evaluate(node=>{
          const r=node.ownerDocument.createRange();r.selectNodeContents(node);
          const text=r.getBoundingClientRect(),bounds=node.getBoundingClientRect();
          return r.getClientRects().length===1 && text.left>=bounds.left-1 && text.right<=bounds.right+1 &&
            bounds.right<=document.documentElement.clientWidth+1;
        }),true,'The activity link must fit on one line within its button');
        await publicScene('first-account','#selected-account-address');
      }
      if(lab.sealed&&process.env.YNX_OBSERVATION_EVIDENCE&&mode==='cold'&&!checkOnly){
        await page.screenshot({path:process.env.YNX_OBSERVATION_EVIDENCE});
      }
      if(mode==='restore'&&!lab.sealed){
        await lab.offline();
        await click('#refresh-balance');
        await page.waitForFunction(()=>/unavailable|不可用|无法|暂时|失败/.test(document.getElementById('balance-status').textContent));
        await lab.reconnect();
        await click('#refresh-balance');
        await checkIsolated();
        console.log('Gateway offline and reconnect: unavailable, then refreshed');
      }
    }else await page.waitForFunction(()=>['balance-value','asset-balance'].every(id=>document.getElementById(id).textContent==='—')&&/unavailable|不可用|无法|暂时|失败/.test(document.getElementById('balance-status').textContent));
    const checkReceiveBalance=lab?.sealed&&!priorLab&&mode==='cold'&&!originalQR&&process.env.YNX_QA_RECEIVE_CHECK==='1';
    if(checkReceiveBalance){
      step='age the actual installed balance without manual refresh';
      await page.waitForFunction(()=>{
        const status=document.getElementById('balance-status').textContent;
        return /已过期|Last check expired/.test(status)&&!/nonce|未收录|Account absent|YNXT/.test(status);
      },null,{timeout:40000});
      assert.ok(await page.locator('#balance-value').textContent()==='—');
      console.log('Read expired in the installed view. No old amount, nonce or absence claim.');
    }
    await click('#open-receive');await visible('#receive-qr');
    const account=await page.locator('#receive-address').inputValue();
    assert.match(account,/^ynx1[a-z0-9]+$/);

    const img=await page.locator('#receive-qr').evaluate(canvas=>({png:canvas.toDataURL('image/png').split(',')[1],width:canvas.width,height:canvas.height,data:Array.from(canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data)}));
    const qr=jsqr(Uint8ClampedArray.from(img.data),img.width,img.height);
    assert.ok(qr?.data==='ynx:'+account+'?chainId=ynx_6423-1&asset=YNXT');
    if(mode==='create'&&!originalQR)await publicScene('first-receive','#receive-qr');
    if(checkReceiveBalance)await publicScene('receive','#receive-qr');
    latestQR=img.png;
    if(!originalQR)originalQR=latestQR;
    if(checkReceiveBalance){
      step='explicit balance refresh from a verified receiving QR';
      await visible('#check-receive-balance');
      await click('#check-receive-balance');
      await page.locator('#receive-sheet').waitFor({state:'hidden'});
      await checkIsolated();
      assert.equal((await page.evaluate(()=>window.ynxWallet.accountStatus())).value.ynxAccount,account);
      console.log('Receive to Home: re-read selected address, no credit or authorization inferred');
    }else await closeAfterRead();
    return account;
    };
    const focusedBackup=pairRun&&bind===-1;
    const first=focusedBackup?(await page.evaluate(()=>window.ynxWallet.accountStatus())).value.ynxAccount:await receive();
    if(mode==='create')address=first;
    if(mode==='cold'&&verifyRemoval){
      step='installed saved site removal';
      await click('.nav-item[data-view="connections"]');
      if(checkOnly){
        // The first cold run already removed this one local permission.
        // A second process must still see the deletion, never re-grant it.
        assert.equal(await savedPermission.hasAccount(retired,selectedAccount),false);
        await click('#local-app-permissions-refresh');
      }else{
        await visible('.local-remove');
        assert.equal(await page.textContent('.local-origin strong'),retired);
        if(mode==='cold')await publicScene('connections','#local-app-permissions');
        await click('.local-remove');await click('.local-cancel');
        assert.equal(await savedPermission.hasAccount(retired,selectedAccount),true);
        await click('.local-remove');await click('.local-confirm');
      }
      await page.waitForFunction(()=>/No saved address permissions|本机未找到/.test(document.getElementById('local-app-permissions-status').textContent),null,{timeout:7000});
      assert.equal(await savedPermission.hasAccount(retired,selectedAccount),false);
      await click('.nav-item[data-view="overview"]');
      assert.equal(await page.locator('.local-remove').count(),0);
      console.log(checkOnly?'No previously removed site returned after restart':'Isolated stored site: cancel preserved, confirm removed, disk and UI agree');
    }
    if(verifyLayout&&mode==='cold'&&!priorLab&&(!intakeRun||checkOnly)){
      assert.ok(packagedLab&&lab?.sealed&&runningBundle===bundle&&first===address&&!layoutChecked);
      await verifyYankLayout(app,page,first);
      layoutChecked=true;
    }
    async function selectedProposal(expected,original){
      step=mode+' dual key preparation';
      // A prior, completed section may have lost focus and locked Wallet.
      // Re-enter through the actual lock screen, never retry an effect.
      const nav='.nav-item[data-view="security"]';
      const status=()=>page.evaluate(()=>window.ynxWallet.securityStatus());
      const resume=async()=>{
        const before=await status();
        assert.ok(before.locked&&before.lockReason==='focus-lost'&&!before.authenticating);
        await waitForWalletFocus();await visible('#desktop-unlock');
        await click('#desktop-unlock');await password(false);
        await page.waitForFunction(()=>!document.querySelector('#lock-wallet').disabled);
        const current=await page.evaluate(()=>window.ynxWallet.accountStatus());
        assert.equal(current.value.ynxAccount,expected);
        console.log('Security navigation resumed at the original account after focus lock');
      };
      if((await status()).locked)await resume();
      try{await click(nav);}catch(e){
        if(e.name!=='TimeoutError'||!(await status()).locked)throw e;
        await resume();await click(nav);
      }
      await click('#desktop-pq-tools > summary');
      if(!original){
        await click('#prepare-local-pq');await click('#confirm-local-pq');
      }else await click('#recover-local-pq');
      await page.waitForFunction(()=>/Encrypted local custody verified/.test(document.getElementById('local-pq-result').textContent),null,{timeout:40000});
      await click('#pq-key-public-proposal-read');
      await page.waitForFunction(()=>!!document.querySelector('#pq-key-public-proposal-data').value);
      const proposal=JSON.parse(await page.inputValue('#pq-key-public-proposal-data'));
      assert.equal(proposal.chainRegistrationVerified,false);
      assert.equal(proposal.signed,false);assert.equal(proposal.privateMaterialIncluded,false);
      assert.equal(proposal.pkA.length,5184);assert.equal(proposal.pkB.length,128);
      const {evmAddressFromYNX}=await import('@ynx-chain/wallet-auth');
      assert.equal(proposal.owner,evmAddressFromYNX(expected).toLowerCase());
      if(original)assert.ok(JSON.stringify(original)===JSON.stringify(proposal));

      console.log(mode,'verified selected account and two public keys, no signing/registration',proposal.publicBindingSHA256);
      if(!upgrading&&compareRegistration){
        step=mode+' registration fingerprint comparison';
        const compare=async(pin,pattern)=>{
          await page.fill('#pq-fingerprint-review',pin);
          await click('#pq-fingerprint-check');
          await page.waitForFunction(re=>new RegExp(re).test(document.getElementById('pq-fingerprint-result').textContent),pattern,{timeout:7000});
        };
        const pin=proposal.publicBindingSHA256;
        assert.equal(await page.textContent('#pq-fingerprint'),pin);
        await compare((pin[0]==='a'?'b':'a')+pin.slice(1),'Mismatch|不一致');
        await compare(pin,'Fingerprints match|摘要一致');
        console.log(mode,'verified registration mismatch and exact public fingerprint, no grant');
      }
      if(intakeRun&&!upgrading&&!(packagedLab&&mode==='create')){
        // Own isolated service process. The second run uses the same account
        // and fresh service/Wallet processes. Recovery in a different vault
        // must not associate the old device with the new installation.
        const close=embeddedInbox?async()=>{}:await localInbox(profiles[index]);
        try{
          await click('#client-enrollment > summary');
          await click('#client-inspect');
          const wait=async re=>page.waitForFunction(re=>new RegExp(re).test(document.getElementById('client-state').textContent),re,{timeout:6000});
          if(embeddedInbox){
            await visible('#client-inbox-start');assert.ok(await page.locator('#client-action').isHidden());
            if(!index){
              await click('#client-inbox-start');await visible('#client-inbox-stop');
              await visible('#client-action');
              const files=fs.readdirSync(path.join(profiles[index],'isolated-received-v1'));
              assert.equal(files.length,checkOnly?1:0);
              console.log('Embedded inbox started explicitly, no new submission',checkOnly?'cold':'first');
            }
          }
          await wait(checkOnly?'Original receipt|已核对本机收件':embeddedInbox&&index?
            'Local inbox unavailable|本机收件服务未启动':'Review the details|请核对以上');
          const facts=await page.locator('#client-details dd').allTextContents();
          assert.equal(facts[0],expected);assert.equal(facts[1],'YNX Testnet · 6423');
          assert.match(facts[2],/^[a-f0-9]{64}$/);assert.equal(facts[3],proposal.publicBindingSHA256);
          if(checkOnly)assert.equal(facts[2],originalApplication);
          else if(!index)originalApplication=facts[2];
          else assert.notEqual(facts[2],originalApplication);
          if(!index){
            assert.match(await page.textContent('#client-action'),checkOnly?/Look up original|查询原申请/:/Send public request|确认发送/);
            await click('#client-action');await wait('Original receipt|已核对本机收件');
            assert.match(await page.textContent('#client-action'),/Look up original|查询原申请/);
            const op=facts[2];
            assert.equal((await page.evaluate(id=>window.ynxWallet.deviceApplication('submit',id),op)).ok,false);
            const original=fs.readFileSync(path.join(profiles[index],'wallet-client-applications-v1','request-'+op+'.json'));
            const received=fs.readFileSync(path.join(profiles[index],'isolated-received-v1','application-'+op+'.json'));
            assert.ok(original.equals(received));assert.equal(JSON.parse(original).body.profile,'isolated-application');
            assert.equal(fs.readdirSync(path.join(profiles[index],'isolated-received-v1')).length,1);
            assert.deepEqual(await page.locator('#client-details dd').allTextContents(),facts);
            if(reviewExport){
              step=checkOnly?'repeat public export':'public export';
              for(const button of ['#client-key-start','#client-key-read'])assert.ok(await page.locator(button).isHidden());
              const file=path.join(home,checkOnly?'reopened.ynxreview':'application.ynxreview');
              assert.ok(!fs.existsSync(file));
              // Only choose a fresh destination in this run's own temporary home.
              await app.evaluate(({dialog},output)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:output});},file);
              await click('#client-review');
              await wait('Public request saved|已保存并重新核对');
              const packet=fs.readFileSync(file);
              const saved=require('node:crypto').createHash('sha256').update(packet).digest('hex');
              assert.deepEqual(await page.locator('#client-details dd').allTextContents(),[...facts,saved]);
              const verifier=path.join(appRoot,'apps/wallet-desktop/scripts/auth-service/client-intake/review.mjs');
              const result=require('node:child_process').spawnSync(process.execPath,['--no-addons','--no-global-search-paths',verifier,
                'isolated',fs.realpathSync(profiles[index]),op,file],{encoding:'utf8',env:{},timeout:10000});
              assert.equal(result.status,0);
              const check=JSON.parse(result.stdout);
              assert.equal(check.profile,'isolated-application');assert.equal(check.state,'matched-original');
              assert.equal(check.operationId,op);assert.equal(check.address,expected);assert.equal(check.binding,facts[3]);
              assert.equal(check.packetSHA256,saved);
              for(const name of ['registered','identityVerified','authorized'])assert.equal(check[name],false);
              if(checkOnly)assert.ok(originalPacket.equals(packet));else originalPacket=packet;
              console.log('Independent receipt matches public export, no enrollment or permission',checkOnly?'cold':'initial');
            }
            if(embeddedInbox&&checkOnly){
              await click('#client-inbox-stop');await visible('#client-inbox-start');
              assert.ok(await page.locator('#client-action').isHidden());
              assert.equal(fs.readdirSync(path.join(profiles[index],'isolated-received-v1')).length,1);
              console.log('Stopped only the embedded inbox, original retained.');
              if(fromThirteen||process.argv.includes('--from-build-twelve')){
                step='cold offline registration comparison';
                const source=path.join(home,'application.ynxreview');
                assert.ok(fs.readFileSync(source).equals(originalPacket));
                const select=async file=>app.evaluate(({dialog},path)=>{
                  dialog.showOpenDialog=async()=>({canceled:false,filePaths:[path]});
                },file);
                for(const button of ['#client-proof-create','#client-proof-read','#client-proof-save'])
                  assert.ok(await page.locator(button).isHidden());
                const file=path.join(home,'changed.ynxreview');
                fs.writeFileSync(file,Buffer.concat([originalPacket,Buffer.of(10)]),{flag:'wx',mode:0o600});
                await select(file);await click('#client-compare');await wait('File unreadable|无法读取');
                assert.ok(await page.locator('#client-action').isHidden());
                await click('#client-inspect');await wait('Original receipt|已核对本机收件');
                await select(source);await click('#client-compare');await wait('File matches|文件与本机原申请和收件记录一致');
                assert.deepEqual(await page.locator('#client-details dd').allTextContents(),
                  [...facts,require('node:crypto').createHash('sha256').update(originalPacket).digest('hex')]);
                assert.ok(await page.locator('#client-action').isHidden());
                assert.equal(fs.readdirSync(path.join(profiles[index],'isolated-received-v1')).length,1);
                console.log(packagedLab?'Offline after standalone cold start: altered file refused, exact saved application matched. One receipt, no grant.':'Offline after upgrade and cold start: altered file refused, exact saved application matched. One receipt, no grant.');
              }
            }
            console.log(checkOnly?'Cold lookup matched original':'Stored application matched receipt',op,'duplicate submit refused, no authority');
          }else console.log('Fresh restored vault has independent device, unchanged keys, no submission.');
          await click('#client-enrollment > summary');
        }finally{await close();}
        if(checkOnly)return proposal;
      }
      if(focusedBackup)return proposal;
      await click('#desktop-pq-tools > summary');
      await click('.nav-item[data-view="overview"]');
      step=mode+' after keys';
      return proposal;
    }
    if(mode!=='restore'&&(!upgrading||pairRun))publicProposal=await selectedProposal(first,publicProposal);
    assert.ok(address&&address===first);
    if(checkOnly){assert.deepEqual(errors,[]);return;}
    if(focusedBackup&&mode==='create'){assert.deepEqual(errors,[]);return;}
    if(pairRun&&['cold','restore','reopened'].includes(mode)){
      // Select a private test pathname in place of manual Finder selection.
      // No IPC, file operation, key operation or permission response is mocked.
      const dest=path.join(homes[0],'original.ynxpq');
      await app.evaluate(({dialog},file)=>{
        dialog.showSaveDialog=async()=>({canceled:false,filePath:file});
        dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});
      },dest);
      if(!focusedBackup||mode==='restore'){
        await click('.nav-item[data-view="security"]');
        await click('#desktop-pq-tools > summary');
      }
      if(mode==='restore'){
        await click('#pair-restore');await fill('#pair-card',recoveryCode);await click('#pair-confirm');
        await page.waitForFunction(()=>/Original keys restored|已保存并读回原双钥/.test(document.getElementById('pair-status').textContent),null,{timeout:30000});
      }else{
        const note=await page.locator('#desktop-pq-tools .qa-note').innerText();
        assert.match(note,/restore both keys|找回原双钥/);
        assert.match(note,/payments are off|尚未开放设备登记和付款/);
        assert.match(await page.locator('#local-pair').innerText(),/phrase alone|助记词只能恢复账户/);
        console.log('Visible backup instructions and payment limits checked');
        await click(mode==='cold'?'#pair-save':'#pair-check');
        await click('#pair-confirm');
        await visible('#pair-card');
        const code=await page.inputValue('#pair-card');
        assert.ok(code.startsWith('YNX1.')&&!fs.readFileSync(dest).includes(code.split('.')[2]));
        if(mode==='cold')recoveryCode=code;else assert.ok(code===recoveryCode);
        await click('#pair-close');
        assert.ok((await page.inputValue('#pair-card')).length===0);
      }
      console.log('Original PQ backup UI',mode,'PASSED; file chooser path supplied by harness, no chain activation');
      if(focusedBackup||mode==='restore'){
        // Exercise a process exit immediately after verified disk readback.
        // The next launch must prove the original public keys and file.
        assert.deepEqual(errors,[]);return;
      }
      await click('#desktop-pq-tools > summary');
      await click('.nav-item[data-view="overview"]');
    }
    assert.ok(address===first);
    if((mode==='cold'||mode==='bound')&&!(pairRun&&bind===-1)){
      await click('.nav-item[data-view="accounts"]');
      if(mode==='bound')await click('#account-list button:not(:disabled)');
      else {
        const extra=await newAccount('#add-account');
        extra.fill('');
      }
      await click('#desktop-unlock');await password(false);
      const second=await receive(true),receiverQR=latestQR;
      assert.notEqual(second,first);
      if(mode==='bound')await selectedProposal(second,receiver);
      else if(bind!==-1){
        receiver=await selectedProposal(second,null);
        step='bind installed A and B';
        const {prepareInstalled}=await import('./account-lab/bind-installed.mjs');
        const result=quorum=prepareInstalled(publicProposal,receiver,process.argv[bind+1],Number(process.argv[bind+2]));
        console.log('Two separate installed pairs, 4 identical genesis files, no signature or chain registration',result);
      }
      assert.ok((await page.locator('#selected-account-address').textContent()).includes(second.slice(0,6)));
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      if(process.env.YNX_QA_OVERVIEW)await page.screenshot({path:process.env.YNX_QA_OVERVIEW});
      await payments('#open-native-pay');
      await click('#open-send');
      assert.equal(await page.locator('#review-pq-local,#ethereum-value-gas-price,#preview-pq-ethereum-value').count(),0);
      await click('#scan-recipient');
      await page.locator('#recipient-qr-file').setInputFiles({name:'public-ynx.png',mimeType:'image/png',buffer:Buffer.from(originalQR,'base64')});
      await page.waitForFunction(first=>document.getElementById('transfer-to').value===first,first,{timeout:7000});
      assert.equal(await page.locator('#transfer-amount').inputValue(),'');
      console.log('Recipient QR image round trip: selected account A, no automatic amount or review');
      await fill('#transfer-to','ynx:'+first+'?chainId=ynx_6423-1&asset=YNXT');
      await fill('#transfer-amount','5');
      await click('#prepare-transfer');
      await page.waitForFunction(first=>{
        const text=document.getElementById('transfer-result').textContent;
        return [first,'6423','5 YNXT','1 YNXT','6 YNXT'].every(x=>text.includes(x))&&/Not signed or sent|未签名，未发送/.test(text);
      },first,{timeout:5500});
      assert.equal(await page.locator('#confirm-transfer').isVisible(),false);
      assert.match(await page.locator('#transfer-result').textContent(),lab?/Sender absent|没有该付款账户/:/Balance not verified|未能核对/);
      await fill('#transfer-amount','6');
      assert.equal(await page.locator('#transfer-result').textContent(),'');
      await fill('#transfer-to',second);
      await click('#prepare-transfer');
      await page.waitForFunction(()=>/another valid|另一个有效/.test(document.getElementById('transfer-result').textContent));
      await click('[data-close="send-sheet"]');
      console.log('Local draft: original URI, amount 5, fee 1, total 6, edit invalidation and self rejection OK');
      for(const view of ['connections','security','settings']){
        await click('.nav-item[data-view="'+view+'"]');await visible('[data-panel="'+view+'"]');
        if(view==='connections'){
          await click('#local-app-permissions-refresh');
          await page.waitForFunction(()=>/No saved address permissions|本机未找到/.test(document.getElementById('local-app-permissions-status').textContent),null,{timeout:6000});
        }
        if(view==='settings'){
          await click('#runtime-readiness > summary');
          const state=await page.evaluate(async()=> (await window.ynxWallet.runtimeReadiness()).value);
          assert.equal(state.firstError,'AUTH_RUNTIME_IMAGE_ADMISSION_NOT_SUPPLIED');
          assert.equal(state.identityLoaded,false);assert.equal(state.imagePresent,process.env.YNX_QA_REQUIRE_NATIVE==='1');
          assert.equal(state.mode,lab?'local-read':'offline');
          if(process.env.YNX_QA_REQUIRE_MANIFEST==='1')assert.equal(state.manifestPresent,true);
          await page.waitForFunction(()=>document.getElementById('runtime-readiness-facts').textContent.includes('AUTH_RUNTIME_IMAGE_ADMISSION_NOT_SUPPLIED'));
          console.log('Settings',state.firstError,'manifest',state.manifestPresent,'Native',state.imagePresent);
        }
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      }
      await click('.nav-item[data-view="accounts"]');
      await click('#account-list button:not(:disabled)');
      await click('#desktop-unlock');await password(false);
      assert.ok((await receive())===first);
      console.log('account switch A -> B -> A: distinct decoded QR, restored original, no offline zero');
      if(lab?.sealed){
        step='Android receipt QR in installed desktop';
        const file=process.argv[sealedIndex+5],expected=process.argv[sealedIndex+6];
        assert.match(expected,/^ynx1[a-z0-9]{38}$/);
        await click('#open-send');await click('#scan-recipient');
        await page.locator('#recipient-qr-file').setInputFiles({name:'android.png',mimeType:'image/png',buffer:fs.readFileSync(file)});
        await page.waitForFunction(expected=>document.querySelector('#transfer-to').value===expected,expected,{timeout:7000});
        assert.equal(await page.locator('#transfer-amount').inputValue(),'');
        assert.equal(await page.locator('#confirm-transfer').isVisible(),false);
        await fill('#transfer-amount','5');await click('#prepare-transfer');
        await page.waitForFunction(expected=>{
          const text=document.querySelector('#transfer-result').textContent;
          return text.includes(expected)&&/Sender absent|没有该付款账户/.test(text)&&/Not signed or sent|未签名，未发送/.test(text);
        },expected,{timeout:8000});
        if(process.env.YNX_SCAN_EVIDENCE)await page.screenshot({path:process.env.YNX_SCAN_EVIDENCE});
        await click('[data-close="send-sheet"]');
        console.log('Read Android YNX QR on original app, exact recipient and empty amount. Sender absent, no authorization.');
      }else if(lab){
        step='selected A actual balance review';
        await click('#open-send');
        await click('#scan-recipient');
        await page.locator('#recipient-qr-file').setInputFiles({name:'receiver.png',mimeType:'image/png',buffer:Buffer.from(receiverQR,'base64')});
        await page.waitForFunction(second=>document.querySelector('#transfer-to').value===second,second,{timeout:7000});
        assert.equal(await page.locator('#transfer-amount').inputValue(),'');
        for(const [amount,expected] of [['1000','Insufficient balance'],['5','Estimated remaining 994 YNXT']]){
          await fill('#transfer-amount',amount);await click('#prepare-transfer');
          await page.waitForFunction(({expected,amount,second})=>{
            const text=document.querySelector('#transfer-result').textContent;
            const local=amount==='1000'?'余额不足以支付金额和手续费':'预计剩余 994 YNXT';
            return (text.includes(expected)||text.includes(local))&&text.includes(second)&&
              text.includes('1000 YNXT · nonce 0')&&text.includes((BigInt(amount)+1n).toString()+' YNXT');
          },{expected,amount,second},{timeout:9000});
          const review=await page.locator('#transfer-result').textContent();
          console.log('Snapshot and fee verified',amount,/No dual-key registration|尚无双钥登记记录/.test(review)?'no registration at this height':'registration unverified');
          assert.equal(await page.locator('#confirm-transfer').isVisible(),false);
        }
        await click('[data-close="send-sheet"]');
        console.log('A to B review used committed balance, nonce and fee, refused insufficient total; not signed or submitted');
      }
    }
    await click('[data-view="history"]');
    await visible('#original-transfer-recovery');
    if(mode==='cold'){
      if(!upgrading){
        const archive=page.locator('#original-transfer-recovery');
        const zh=await page.evaluate(()=>document.documentElement.lang.startsWith('zh'));
        assert.equal(await archive.locator('h2').innerText(),zh?'历史转账':'Historical transfer recovery');
        assert.doesNotMatch(await archive.innerText(),zh?/Refresh saved originals/:/历史转账/);
        assert.equal(await archive.locator('button').count(),1);
        console.log('Single-language archive on a new account, read-only refresh');
      }
      await publicScene('history','#transaction-history');
    }
    if(!upgrading)await payments('#open-payment-records');
    await click('#lock-wallet');await visible('#desktop-unlock');
    if(mode==='cold')await publicScene('locked','#desktop-unlock');
    if(!upgrading){
      for(const method of ['localPaymentRecords','localAppPermissions']){
        assert.equal(await page.evaluate(async method=>(await window.ynxWallet[method]()).ok,method),false);
      }
      console.log('Local record reads refused after lock',mode);
    }
    assert.deepEqual(errors,[]);
    console.log(mode,'OK: locked, unlocked, same YNX address and decoded QR, history, relocked');
  }catch(error){
    const win=app.windows()[0];
    if(win)console.log('public state', await win.evaluate(async()=>{
      const s=await window.ynxWallet.securityStatus();
      const observation=document.getElementById('balance-status')?.textContent??'';
      // No addresses, amounts, clocks, peer data or free-form server messages.
      const check=/本机测试链 · 只读|Local test only/.test(observation)?'observed':
        /上次查询已过期|Last check expired/.test(observation)?'stale':
        /点刷新|Refresh to check/.test(observation)?'unrequested':
        /正在查询|正在检查|Checking YNX/.test(observation)?'reading':
        /无法|不可用|unavailable|timed out/i.test(observation)?'unavailable':
        observation?'other':'empty';
      return {locked:s.locked,authenticating:s.authenticating,revision:s.revision,lockReason:s.lockReason,focus:document.hasFocus(),check,
        notice:!!document.getElementById('password-result')?.textContent,mode:document.getElementById('local-password')?.autocomplete};
    }));
    if(win&&step.includes('#prepare-transfer')){
      const preview=await win.locator('#transfer-result').textContent();
      console.log('Transfer review output',preview.replace(/0x[0-9a-f]+|ynx1[a-z0-9]+/ig,'[test account]'));
    }
    if(win)console.log('visible controls',await win.locator('button:visible').evaluateAll(nodes=>nodes.map(n=>[n.id,n.disabled]).filter(([id])=>id).slice(-14)));
    throw error;
  }finally{await app.close()}
}
(async()=>{
  if(resources){
    const {checkQaLinks,checkQaSdkBytes}=await import('./build-local-account-qa.mjs');
    checkQaLinks(resources);
    const sdk=path.join(resources,'packages/wallet-auth');
    checkQaSdkBytes(sdk);
    if(process.env.YNX_QA_REQUIRE_NATIVE==='1'){
      const {verifyInstalledDevNative}=await import('./install-dev-native-component.mjs');
      console.log('Installed Native inventory',verifyInstalledDevNative(path.join(resources,'apps/wallet-desktop/native')));
    }
    if(process.env.YNX_QA_REQUIRE_MANIFEST==='1'){
      const {verifyInstalledAuthClosure,verifyWalletClientAuthClosure}=await import('./install-wallet-auth-closure.mjs');
      const verify=reviewExport||sealedIndex!==-1?(await import('./auth-service/delta/current-device/closure.mjs')).verifyWalletCurrentAuthClosure:
        intakeRun?verifyWalletClientAuthClosure:verifyInstalledAuthClosure;
      console.log('Installed Auth runtime',verify(sdk));
    }
  }
  if(packagedLab) {
    const {verifyBundle,version}=await import('./auth-service/client-record/app-entry-1219/entry.mjs');
    deviceLabVersion=version;
    if(verifyLayout){
      const current=/^0\.6\.11-testnet\.([1-9]\d{0,5})$/.exec(version);
      assert.ok(current&&Number(current[1])>=22,'Layout check requires the new Yank Device Lab build 22 or later.');
    }
    const {auditBase,clientNodePath}=await import('./auth-service/client-record/compiled-release-1219/graph.mjs');
    const {loopbackProfile}=await import('./build-local-account-qa.mjs');
    assert.equal(verifyBundle(bundle).admitted,false);
    const runtime=auditBase(resources,path.join(resources,clientNodePath));
    assert.equal(runtime.approvalEnabled,false);
    const config=loopbackProfile(process.argv.slice(sealedIndex+1,sealedIndex+5));
    assert.equal(fs.readFileSync(path.join(resources,'device-lab.observation'),'utf8'),config);
    if(devicePrior)await verifyPriorLab(config);
    console.log('Matched standalone observation and original verifier',runtime.runtime.sha256);
    lab=Object.freeze({config,sealed:true,stop:async()=>{}});
  }
  await exercise('create');
  if(verifyRemoval){
    step='isolated saved site setup';
    const {FilePermissionStore}=await import('../src/desktop-permission-store.mjs');
    const {evmAddressFromYNX}=await import('@ynx-chain/wallet-auth');
    selectedAccount=evmAddressFromYNX(address).toLowerCase();
    savedPermission=new FilePermissionStore(path.join(profiles[0],'wallet-permissions-v1.json'));
    assert.deepEqual(await savedPermission.localAccountGrants(selectedAccount,()=>{}),[]);
    await savedPermission.grantAccount(retired,selectedAccount,new Date().toISOString());
  }
  if(sealedIndex!==-1&&!packagedLab){
    assert.ok(bundle&&!lab&&bind===-1&&process.argv[4]!=='--lab'&&!process.argv.includes('--run-bound'));
    const {loopbackProfile}=await import('./build-local-account-qa.mjs');
    const config=loopbackProfile(process.argv.slice(sealedIndex+1,sealedIndex+5));
    const prefix=Buffer.from('YNX_WALLET_LOCAL_LEDGER=');
    const launch=fs.readFileSync(path.join(bundle,'Contents/MacOS/WalletLocal'));
    assert.ok(launch.indexOf(prefix)>=0&&launch.indexOf(prefix)===launch.lastIndexOf(prefix));
    assert.ok(launch.includes(Buffer.from('YNX_WALLET_LOCAL_LEDGER='+config+'\0')));
    console.log('Matched sealed observation and independent ledger/leaf. No operator credentials.');
    lab=Object.freeze({config,sealed:true,stop:async()=>{}});
  }
  if(process.argv[4]==='--lab'){
    step='lab startup';
    const {start}=await import('./account-lab/network.mjs');
    lab=await start(address,process.argv[5],process.argv[6]);
  }
  try{
    await exercise('cold');
    const run=process.argv.indexOf('--run-bound');
    if(run!==-1){
      assert.ok(quorum&&!lab);
      const {startPrepared}=await import('./account-lab/run-prepared.mjs');
      step='four PQ-bound validators';
      lab=await startPrepared(quorum.directory,quorum.hash,process.argv[run+1]);
      await exercise('bound');
    }
    if(intakeRun){
      assert.ok(pairRun&&(previous||packagedLab)&&originalApplication);
      checkOnly=true;
      try{await exercise('cold');if(devicePrior)console.log(`${priorBuildNumber} to ${deviceLabVersion} upgrade:`+' original account, key binding, single identical inbox receipt and removed permission retained');}finally{checkOnly=false;}
    }
    if(verifyLayout)assert.ok(layoutChecked,'The current installed bundle did not run the layout check.');
    await exercise('restore');
    if(pairRun)await exercise('reopened');
  }finally{await lab?.stop();}

})()
  .catch(e=>{console.error('QA failed at',step,e.name,e.stack?.split('\n').filter(l=>l.includes('qa-ynx-account.cjs:')).map(l=>l.split('qa-ynx-account.cjs:')[1]));process.exitCode=1})
  .finally(()=>{recoveryCode=null;words.fill('');passwords.fill('')});
