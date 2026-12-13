// Electron utility child. No credentials, authority, account access or
// public listener. A missing parent retires this private Unix listener.
'use strict';
const port=process.parentPort;
if(!port||process.type!=='utility'||process.argv.length!==3||process.platform!=='darwin'||
   process.getuid()===0||process.env.YNX_WALLET_LOCAL_ACCOUNT_QA!=='1')process.exit(78);
process.umask(0o077);
let server,closing=false,heartbeat;
function stop(code){
 if(closing)return;
 closing=true;
 clearTimeout(heartbeat);
 if(server)server.close(error=>process.exit(error?1:code));
}
function alive(){
 if(closing)return;
 clearTimeout(heartbeat);
 heartbeat=setTimeout(()=>stop(1),20000);
}
port.on('message',({data})=>{
 if(data==='alive')alive();
 else stop(data==='close'?0:1);
});
process.once('SIGTERM',()=>stop(0));
alive();
(async()=>{
 const {openIntake}=await import('./receive.mjs');
 if(closing)return process.exit(1);
 server=await openIntake('isolated',process.argv[2]).listen();
 if(closing)return server.close(()=>process.exit(1));
 server.on('error',()=>stop(1));
 port.postMessage('isolated-inbox-ready');
})().catch(()=>process.exit(1));
