const {server,store}=await import('./src/server.js');
    const registration={id:'owned-nav-a',url:'https://owned-nav.example/',label:'Owned navigation A',sourceType:'authorized-public',
      owner:'Local sample author',jurisdiction:'Synthetic local test only',authorizationEvidence:'newly authored local test samples only',
      authorizationReviewedAt:'2026-11-29T00:00:00.000Z',robotsPolicy:'respect',permittedScope:['owned synthetic documents'],
      termsUrl:'https://owned-nav.example/terms',permittedUse:'index-snippet-link',storageRight:true,snippetRight:true,aiRetrievalRight:false,
      retentionDays:1,languages:['en'],freshnessSloSeconds:60,maxRequestsPerMinute:30,backoffSeconds:30,
      allowedDataClasses:['public-docs'],defaultDataClass:'public-docs',removalUrl:'https://owned-nav.example/remove',correctionUrl:'https://owned-nav.example/correct'};
    await store.registerSource(registration);
    await store.registerSource({...registration,id:'owned-nav-b',url:'https://owned-control.example/',label:'Owned control B'});
    for(let index=0;index<25;index++) {
      const control=index>=25-4;
      await store.indexDocument(control?'owned-nav-b':'owned-nav-a',{url:(control?'https://owned-control.example/':'https://owned-nav.example/')+index,
        title:(control?'Cobaltcontrol':'Amberflow')+' owned record '+index,
        text:'Amberflow is newly authored harmless synthetic text for committed query navigation.'});
    }


const {appendFileSync}=await import('node:fs');
const record=value=>appendFileSync(process.env.YNX_REQUEST_LOG,JSON.stringify({...value,monotonicNS:process.hrtime.bigint().toString()})+'\n');
const original=server.listeners('request');
if(original.length!==1) throw new Error('unexpected original Search request listener');
server.removeListener('request',original[0]);
let searchCount=0;
const stalled=new Set();
server.on('request',(req,res)=>{
  const path=new URL(req.url,'http://127.0.0.1');
  record({event:'request',method:req.method,path:req.url});
  if(req.method==='GET' && path.pathname==='/api/search') {
    const ordinal=++searchCount;
    if(ordinal===1) {
      stalled.add(res);
      record({event:'stalled',ordinal,headersSent:res.headersSent,writableEnded:res.writableEnded});
      res.on('close',()=>{stalled.delete(res);record({event:'stalledResponseClosed',ordinal,headersSent:res.headersSent,writableEnded:res.writableEnded});});
      // Intentionally send no status line, headers or response body. This is a
      // real accepted loopback HTTP request, not a JS/client interception.
      return;
    }
    res.on('finish',()=>record({event:'originalResponseFinished',ordinal,statusCode:res.statusCode}));
  }
  original[0].call(server,req,res);
});
server.listen(0,'127.0.0.1',()=>console.log('http://127.0.0.1:'+server.address().port+'/'));
process.on('SIGTERM',()=>{
  record({event:'shutdown',stalledRemaining:stalled.size});
  for(const res of stalled) res.destroy();
  server.closeAllConnections();server.close(async()=>{await store.queue;process.exit(0);});
});
