import {decodeBase64} from "./base64.ts";
export type NativeBoundedRead = {get:(id:string,address:string,token:string)=>Promise<unknown>;cancel:(id:string)=>void};
export class NativeJSONError extends Error { readonly status:number; constructor(status:number){super("Invalid native JSON response");this.status=status} }
let serial=0;
// IDs coordinate cancellation of read-only requests; they are not custody claims.
export async function nativeBoundedRead(native:NativeBoundedRead|null,address:string,token:string,content:boolean,signal?:AbortSignal|null,jsonLimit=1048576,allowConflict=false,allowDenied=false){
  if(![32768,1048576].includes(jsonLimit))throw Error("Invalid native JSON limit");
  if(!native||typeof native.get!=="function"||typeof native.cancel!=="function")throw Error("Native bounded read unavailable");
  if(signal?.aborted)throw Error("Read cancelled");
  const id=`read_${Date.now().toString(36)}_${(++serial).toString(36)}_${Math.random().toString(36).slice(2)}`;
  let rejectAbort:(error:Error)=>void=()=>{};const aborted=new Promise<never>((_,reject)=>{rejectAbort=reject});
  const cancel=()=>{try{native.cancel(id)}catch{}rejectAbort(Error("Read cancelled"))};signal?.addEventListener("abort",cancel,{once:true});
  try{
    const work=Promise.resolve().then(()=>{if(signal?.aborted)throw Error("Read cancelled");return native.get(id,address,token)});
    const result:any=await (signal?Promise.race([work,aborted]):work);
    if(signal?.aborted)throw Error("Read cancelled");
    if(!result||!Number.isInteger(result.status)||typeof result.body!=="string"||result.encoding!==(content?"base64":"utf8")||!result.headers||typeof result.headers!=="object"||Array.isArray(result.headers))throw Error("Invalid native read response");
    if(content){
      const encoded:string=result.body,padding=encoded.endsWith("==")?2:encoded.endsWith("=")?1:0,alphabet="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/",last=padding?alphabet.indexOf(encoded[encoded.length-padding-1]??""):0;
      if(result.status!==200||encoded.length>11184812||encoded.length%4!==0||(padding>0&&encoded.length<4)||/[^A-Za-z0-9+/]/.test(encoded.slice(0,encoded.length-padding))||(padding===2&&(last<0||(last&15)!==0))||(padding===1&&(last<0||(last&3)!==0)))throw Error("Invalid native content response");
      const bytes=decodeBase64(result.body,8388608);return {status:result.status,headers:result.headers,bytes};
    }
    if(!([200,503].includes(result.status)||(allowConflict&&result.status===409)||(allowDenied&&[401,403].includes(result.status)))||result.body.length>jsonLimit||new TextEncoder().encode(result.body).byteLength>jsonLimit)throw Error("Invalid native JSON response");
    let value:any;try{value=JSON.parse(result.body)}catch{throw new NativeJSONError(result.status)}return {status:result.status,headers:result.headers,value};
  }finally{signal?.removeEventListener("abort",cancel)}
}
