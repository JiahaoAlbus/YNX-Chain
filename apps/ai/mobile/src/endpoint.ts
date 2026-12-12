// These are development loopback routes, not a public or installed release origin.
export function selectAIEndpoint(configured:string|undefined,platform:string){
 const development=platform==='ios'?'http://127.0.0.1:8096':'http://10.0.2.2:8096';
 return (configured||development).replace(/\/$/,'');
}
