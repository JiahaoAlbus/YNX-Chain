// Pin a server-selected Cloud file version and verify actual bytes before use.
// SHA-512 is computed locally; SHA3-512 is checked against selected metadata.
function validBinding(b,maxBytes=64*1024*1024){return !!b&&typeof b.bytes==='string'&&/^(0|[1-9][0-9]*)$/.test(b.bytes)&&BigInt(b.bytes)<=BigInt(maxBytes)&&/^[0-9a-f]{128}$/.test(b.sha512??'')&&/^[0-9a-f]{128}$/.test(b.sha3_512??'');}
export function validatedHistory(object,versions){
 if(!object||typeof object.id!=='string'||!Array.isArray(versions))throw Error('Original file version history required');
 const seen=new Set();return versions.map(v=>{if(v?.objectId!==object.id||!Number.isSafeInteger(v.number)||v.number<1||seen.has(v.number))throw Error('Invalid or ambiguous file version history');seen.add(v.number);return {...object,version:v.number,binding:v.binding?{...v.binding}:undefined,downloadable:validBinding(v.binding),size:v.size,createdAt:v.createdAt};});
}
export async function verifiedDownload({endpoint,token,selection,isCurrent,fetcher=fetch,subtle=crypto.subtle,maxBytes=64*1024*1024}){
 const original=selection?.binding,b=original&&{bytes:original.bytes,sha512:original.sha512,sha3_512:original.sha3_512},id=selection?.id,version=selection?.version;
 if(typeof id!=='string'||!/^[A-Za-z0-9_-]{1,160}$/.test(id)||!Number.isSafeInteger(version)||version<1||!validBinding(b,maxBytes))throw Error('Selected file version has no verifiable binding');
 if(!isCurrent())throw Error('Cloud session changed');
 const response=await fetcher(`${endpoint}/objects/${id}/content?version=${version}`,{headers:{Authorization:`Bearer ${token}`},redirect:'error',cache:'no-store'});
 if(!isCurrent()){await response.body?.cancel();throw Error('Cloud session changed');}
 const h=response.headers;
 if(response.status!==200||h.has('content-range')||h.get('x-object-version')!==String(version)||h.get('x-object-bytes')!==b.bytes||h.get('x-content-sha512')!==b.sha512||h.get('x-content-sha3-512')!==b.sha3_512||h.get('content-length')!==b.bytes||!response.body){await response.body?.cancel();throw Error('Selected version response differs');}
 const reader=response.body.getReader(),chunks=[];let total=0;
 try{for(;;){if(!isCurrent())throw Error('Cloud session changed');const next=await reader.read();if(next.done)break;total+=next.value.byteLength;if(total>maxBytes||total>Number(b.bytes))throw Error('Download exceeds selected length');chunks.push(next.value);}if(!isCurrent()||String(total)!==b.bytes)throw Error('Selected version length differs');}
 catch(error){await reader.cancel(error).catch(()=>{});throw error;}finally{reader.releaseLock();}
 const data=new Uint8Array(total);let offset=0;for(const chunk of chunks){data.set(chunk,offset);offset+=chunk.byteLength;}
 const digest=new Uint8Array(await subtle.digest('SHA-512',data));const actual=Array.from(digest,v=>v.toString(16).padStart(2,'0')).join('');
 if(!isCurrent()||actual!==b.sha512)throw Error('Selected version data or session differs');
 const mediaType=(h.get('content-type')||'').split(';')[0].trim().toLowerCase(),safeTypes=new Set(['text/plain','image/png','image/jpeg','image/gif','image/webp','image/avif','audio/mpeg','audio/ogg','audio/wav','video/mp4','video/webm']);
 return new Blob([data],{type:safeTypes.has(mediaType)?mediaType:'application/octet-stream'});
}
