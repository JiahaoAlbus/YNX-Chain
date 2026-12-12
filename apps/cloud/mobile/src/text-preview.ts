// A preview is displayed in-app only; bytes have already passed the selected
// version's length and digest checks. Reject binary or malformed UTF-8.
export function decodeTextPreview(bytes:Uint8Array):string{
  if(!(bytes instanceof Uint8Array)||bytes.length>65536)throw Error('Text preview is limited to 64 KiB');
  let escaped='';for(const b of bytes)escaped+='%'+b.toString(16).padStart(2,'0');
  let text:string;try{text=decodeURIComponent(escaped)}catch{throw Error('File is not valid UTF-8 text')}
  if(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(text))throw Error('File contains binary control characters');
  return text;
}
// Literal, case-sensitive matching; UTF-16 offsets match JavaScript slicing.
export function findPreviewText(text:string,query:string):{offsets:number[];truncated:boolean}{
  if(query.length>128)throw Error('Search is limited to 128 characters');
  if(!query)return {offsets:[],truncated:false};
  const offsets:number[]=[];let at=0;
  while(true){const found=text.indexOf(query,at);if(found<0)return {offsets,truncated:false};if(offsets.length===1000)return {offsets,truncated:true};offsets.push(found);at=found+1}
}
// Verified remote content only; render at most 4 KiB in-app without a cache file.
export function formatBinaryPreview(bytes:Uint8Array):string{
  if(!(bytes instanceof Uint8Array)||bytes.length>4096)throw Error('Binary preview is limited to 4 KiB');
  const lines:string[]=[];for(let i=0;i<bytes.length;i+=16){const chunk=bytes.subarray(i,i+16),hex=Array.from(chunk,b=>b.toString(16).padStart(2,'0')).join(' '),ascii=Array.from(chunk,b=>b>=32&&b<=126?String.fromCharCode(b):'.').join('');lines.push(`${i.toString(16).padStart(4,'0')}  ${hex}  |${ascii}|`)}return lines.join('\n');
}
