// Independent QA only: fresh Chrome profile, one guarded SOCKS route, normal TLS, no challenge interaction.
import {spawn} from 'node:child_process';
import {mkdir,open,writeFile,readFile} from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

export function classifyPage(page) {
  if (page.challengeForm || page.challengeElement || /unfortunately, bots|select all squares|complete the following challenge|请完成.*挑战|选择所有|确认.*真人|验证码|人机验证/i.test(page.text)) return 'captcha';
  if (page.resultLinks > 0) return 'results_visible';
  if (page.errorPage) return 'network_error';
  return 'no_results_observed';
}
export function approvedURL(value) {
  try { const u=new URL(value); return u.protocol==='https:' && (u.hostname==='duckduckgo.com'||u.hostname.endsWith('.duckduckgo.com')); }
  catch {return false;}
}
export function browserArguments(root,port) {
  if (!path.isAbsolute(root) || !Number.isInteger(port) || port<1 || port>65535) throw Error('Invalid isolated QA configuration');
  return ['--headless','--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-component-update',
    '--disable-default-apps','--disable-extensions','--disable-sync','--disable-quic','--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    '--proxy-server=socks5://127.0.0.1:'+port,'--proxy-bypass-list=<-loopback>','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--user-data-dir='+path.join(root,'empty-profile'),'--disk-cache-dir='+path.join(root,'cache'),'--crash-dumps-dir='+path.join(root,'crashes'),
    '--remote-debugging-pipe','about:blank'];
}
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const safeURL=value=>{try{const u=new URL(value);return {origin:u.origin,path:u.pathname,querySHA256:createHash('sha256').update(u.search).digest('hex')};}catch{return {invalid:true};}};

async function run(root,port) {
  await mkdir(root,{recursive:false}); await mkdir(path.join(root,'tmp'));
  const log=await open(path.join(root,'chrome-stderr.log'),'wx');
  const args=browserArguments(root,port), chrome='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const harnessSHA256=createHash('sha256').update(await readFile(fileURLToPath(import.meta.url))).digest('hex');
  const chromeExecutableSHA256=createHash('sha256').update(await readFile(chrome)).digest('hex');
  const child=spawn(chrome,args,{stdio:['ignore','ignore',log.fd,'pipe','pipe'],env:{PATH:'/usr/bin:/bin',TMPDIR:path.join(root,'tmp')}});
  let seq=0,buffer=Buffer.alloc(0),stopped=false;const pending=new Map(), events=[],configuring=new Map(),targetSessions=new Map(),seenResponses=new Set();
  function call(method,params={},sessionId) {
    if(stopped)return Promise.reject(Error('Chrome exited'));
    const id=++seq;
    return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method));},20000);
      pending.set(id,{resolve,reject,timer});child.stdio[3].write(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})})+'\0');});
  }
  async function configure(session) {
    if(configuring.has(session))return configuring.get(session);
    const result=(async()=>{
      await call('Network.enable',{},session);
      await call('Network.setCacheDisabled',{cacheDisabled:true},session);
      await call('Fetch.enable',{patterns:[{urlPattern:'*',requestStage:'Request'}]},session);
      await call('Runtime.enable',{},session);
      await call('Page.enable',{},session).catch(()=>{});
      await call('Runtime.runIfWaitingForDebugger',{},session);
    })(); configuring.set(session,result);return result;
  }
  async function event(message) {
    const {method,params:p,sessionId:s}=message;
    if(method==='Target.attachedToTarget'){targetSessions.set(p.targetInfo.targetId,p.sessionId);if(['page','iframe','worker','service_worker','shared_worker'].includes(p.targetInfo.type))await configure(p.sessionId);else await call('Runtime.runIfWaitingForDebugger',{},p.sessionId).catch(()=>{});return;}
    if(method==='Fetch.requestPaused') {
      const allowed=approvedURL(p.request.url);
      if(!allowed)events.push({event:'blocked',...safeURL(p.request.url)});
      await call(allowed?'Fetch.continueRequest':'Fetch.failRequest',{requestId:p.requestId,...(allowed?{}:{errorReason:'BlockedByClient'})},s);return;
    }
    if(method==='Network.responseReceived' && p.response.url.startsWith('https://')) {
      const key=p.requestId+' '+p.response.url;
      if(!seenResponses.has(key)){seenResponses.add(key);events.push({event:'response',requestId:p.requestId,type:p.type,status:p.response.status,mime:p.response.mimeType,...safeURL(p.response.url),security:p.response.securityState,protocol:p.response.securityDetails?.protocol});}
    }
    if(method==='Network.loadingFailed')events.push({event:'failed',type:p.type,error:p.errorText,blockedReason:p.blockedReason});
    if(method==='Runtime.exceptionThrown')events.push({event:'js_exception',text:p.exceptionDetails.text});
  }
  child.stdio[4].on('data',data=>{buffer=Buffer.concat([buffer,data]);let end;while((end=buffer.indexOf(0))>=0){const raw=buffer.subarray(0,end);buffer=buffer.subarray(end+1);if(!raw.length)continue;
    const message=JSON.parse(raw.toString());if(message.id){const entry=pending.get(message.id);if(entry){clearTimeout(entry.timer);pending.delete(message.id);message.error?entry.reject(Error(message.error.message)):entry.resolve(message.result);}}
    else event(message).catch(error=>events.push({event:'observer_error',error:error.message}));}});
  child.on('exit',()=>{stopped=true;for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error('Chrome exited'));}pending.clear();});
  await writeFile(path.join(root,'operation.json'),JSON.stringify({pid:child.pid,args,state:'running',harnessSHA256,chromeExecutableSHA256},null,2)+'\n');
  const receipt={class:'independent headless QA; not YNX Native/whole-window isolation acceptance',chrome,chromeExecutableSHA256,harnessSHA256,args,pid:child.pid,proxy:'127.0.0.1:'+port,captchaInteraction:false};
  try {
    receipt.version=await call('Browser.getVersion');
    await call('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:true,flatten:true});
    const context=await call('Target.createBrowserContext',{disposeOnDetach:true});
    const target=await call('Target.createTarget',{url:'about:blank',browserContextId:context.browserContextId});
    for(let i=0;i<100&&!targetSessions.has(target.targetId);i++)await sleep(50);
    if(!targetSessions.has(target.targetId))throw Error('Target auto-attachment not observed; refuse duplicate session');
    const session=targetSessions.get(target.targetId);await configure(session);
    const url='https://duckduckgo.com/?q=YNX%20browser%20privacy';receipt.navigation=await call('Page.navigate',{url},session);
    let page=receipt.navigation.errorText?{text:'',errorPage:true}:undefined;const start=Date.now();
    while(!receipt.navigation.errorText&&Date.now()-start<150000) {
      await sleep(1000);
      const value=await call('Runtime.evaluate',{expression:`JSON.stringify({title:document.title,text:document.body?.innerText?.slice(0,30000)||'',challengeForm:!!document.querySelector('#challenge-form,form[action*="anomaly.js"]'),challengeElement:[...document.querySelectorAll('[class*="captcha"],[id*="captcha"],[class*="anomaly"],[data-testid*="challenge"]')].some(e=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0),resultLinks:document.querySelectorAll('[data-testid="result-title-a"],a.result__a').length,errorPage:location.protocol==='chrome-error:',scriptCount:document.scripts.length,resourceCount:performance.getEntriesByType('resource').length})`,returnByValue:true},session);
      page=JSON.parse(value.result.value);const status=classifyPage(page);
      if(status==='captcha'||status==='results_visible'||status==='network_error')break;
    }
    receipt.page={...page,textSHA256:createHash('sha256').update(page?.text||'').digest('hex'),text:undefined};receipt.verdict=classifyPage(page||{text:''});
    if(!receipt.navigation.errorText){try{const png=await call('Page.captureScreenshot',{format:'png'},session);await writeFile(path.join(root,'page.png'),Buffer.from(png.data,'base64'));}catch(error){receipt.screenshotError=error.message;}}
    receipt.resourceResponses=events.filter(e=>e.event==='response').length;receipt.resourceFailures=events.filter(e=>e.event==='failed').length;
  }catch(error){receipt.error=error.message;receipt.verdict='diagnostic_error';}
  finally {
    await writeFile(path.join(root,'network-events.json'),JSON.stringify(events,null,2)+'\n');
    if(!stopped)await call('Browser.close').catch(()=>{});
    for(let i=0;i<40&&!stopped;i++)await sleep(50);
    if(!stopped)child.kill('SIGTERM');
    receipt.processClosed=stopped;await writeFile(path.join(root,'result.json'),JSON.stringify(receipt,null,2)+'\n');await log.close();console.log(JSON.stringify(receipt));
  }
}
if(process.argv[1]===fileURLToPath(import.meta.url)) {
  const [root,port]=process.argv.slice(2);await run(root,Number(port||1088));
}
