// Same-machine relay. No public listener, no registry mutation, no alternate
// path to a different role. Backend status bodies never leave the host.
import {request as httpRequest} from 'node:http';
import {performance} from 'node:perf_hooks';
import {isIP} from 'node:net';

const ports=Object.freeze({final:6439,device:6440});
const capacity=393216,deadline=1800;
export function refuse(res,status=503){
  if(res.destroyed||res.writableEnded)return;
  if(res.headersSent){res.destroy();return;}
  res.writeHead(status,{'content-type':'application/json','cache-control':'no-store',connection:'close'});
  res.end('{"error":"AUTH_IDENTITY_SOURCE_CURRENT_UNAVAILABLE"}');
}

// The caller holds admission through response close AND local socket close,
// not just a logical timeout or the first complete read.
export function relay(owner,req,res,lease,role,check){
  const ip=req.socket.remoteAddress,method=req.method,url=req.url;
  const start=performance.now();
  let backend,socket,upClosed=false,downClosed=false,localClosed=true,done=false;
  const job={abort:()=>stop(503)};
  owner.add(job);
  const timer=setTimeout(()=>{
    if(!done)stop(504);
    // Do not leave a fully buffered reply pinning an admission slot when
    // a downstream client stops reading. No retry or late second response.
    else if(!downClosed)res.destroy();
  },deadline);
  function finish(){
    if(upClosed&&downClosed&&localClosed&&owner.delete(job)){
      clearTimeout(timer);
      lease.release();
    }
  }
  function stop(status){
    if(done)return;
    done=true;
    backend?.destroy();
    socket?.destroy();
    refuse(res,status);
    if(!backend)upClosed=true;
    finish();
  }
  function receive(src){
    src.on('error',()=>stop(502));
    if(done){src.destroy();return;}
    const status=src.statusCode,h=src.headersDistinct;
    const only=(key,value)=>h[key]?.length===1&&h[key][0]===value;
    if(status!==200||!only('content-type','application/json')||!only('cache-control','no-store')||
      h['content-encoding']||h.trailer||h.location||h['set-cookie']||
      (h['content-length']&&!(Number(h['content-length'][0])<=capacity))){
      stop(status===429||status===503?status:502);
      return;
    }
    const parts=[];
    let size=0;
    src.on('data',chunk=>{
      if(done)return;
      if((size+=chunk.length)>capacity)return stop(502);
      parts.push(chunk);
    });
    src.once('close',()=>{if(!src.complete)stop(502);});
    src.once('end',()=>{
      if(done)return;
      if(!src.complete||!size||src.rawTrailers.length)return stop(502);
      if(performance.now()-start>=deadline)return stop(504);
      if(req.url!==url||req.method!==method||res.destroyed||req.aborted)return stop(503);
      const body=Buffer.concat(parts,size);
      try{
        if(check()!==role)return stop(503);
        if(performance.now()-start>=deadline)return stop(504);
        res.writeHead(200,{'content-type':'application/json','cache-control':'no-store','content-length':size,connection:'close'});
        res.end(body);
        done=true;
      }catch{stop(503);}
    });
  }
  res.once('close',()=>{downClosed=true;stop(503);finish();});
  res.once('error',()=>{res.destroy();stop(503);});
  req.once('aborted',()=>stop(503));
  try{
    if(req.aborted||res.destroyed||!isIP(ip)||method!=='GET'||!Object.hasOwn(ports,role)||check()!==role){
      if(res.closed)downClosed=true;
      return stop(503);
    }
    backend=httpRequest({host:'127.0.0.1',port:ports[role],method,path:url,agent:false,
      maxHeaderSize:8192,headers:{accept:'application/json','cache-control':'no-store',connection:'close','x-forwarded-for':ip}},receive);
    backend.once('socket',s=>{
      socket=s;localClosed=false;
      s.once('close',()=>{localClosed=true;finish();});
      if(done)s.destroy();
    });
    backend.once('error',()=>stop(502));
    backend.once('close',()=>{upClosed=true;stop(502);finish();});
    backend.end();
  }catch{stop(503);}
}
