// Explicit RFC 4648 codec: no dependency on engine-specific atob/btoa globals.
const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const reverse=new Int16Array(128).fill(-1);for(let i=0;i<alphabet.length;i++)reverse[alphabet.charCodeAt(i)]=i;
export function encodeBase64(bytes:Uint8Array):string{
 const chunks:string[]=[];let out='';
 for(let i=0;i<bytes.length;i+=3){const a=bytes[i]!,b=bytes[i+1],c=bytes[i+2];out+=alphabet[a>>2]!+alphabet[((a&3)<<4)|((b??0)>>4)]!+(b===undefined?'=':alphabet[((b&15)<<2)|((c??0)>>6)]!)+(c===undefined?'=':alphabet[c&63]!);if(out.length>=16384){chunks.push(out);out=''}}
 if(out)chunks.push(out);return chunks.join('');
}
export function decodeBase64(value:string,maxBytes=8388608):Uint8Array<ArrayBuffer>{
 if(typeof value!=='string'||value.length%4!==0||!Number.isSafeInteger(maxBytes)||maxBytes<0)throw Error('Invalid base64');
 const padding=value.endsWith('==')?2:value.endsWith('=')?1:0,length=value.length/4*3-padding;if(length>maxBytes)throw Error('Base64 exceeds limit');
 const out=new Uint8Array(length);let written=0;
 for(let i=0;i<value.length;i+=4){const last=i+4===value.length,c0=value.charCodeAt(i),c1=value.charCodeAt(i+1),c2=value.charCodeAt(i+2),c3=value.charCodeAt(i+3),a=c0<128?reverse[c0]!: -1,b=c1<128?reverse[c1]!: -1,c=c2<128?reverse[c2]!: -1,d=c3<128?reverse[c3]!: -1;
  if(a<0||b<0||(!last&&(c<0||d<0))||(last&&(padding===0&&(c<0||d<0)||padding===1&&(c<0||c3!==61||(c&3)!==0)||padding===2&&(c2!==61||c3!==61||(b&15)!==0))))throw Error('Invalid base64');
  if(written<length)out[written++]=(a<<2)|(b>>4);if(written<length)out[written++]=((b&15)<<4)|(c>>2);if(written<length)out[written++]=((c&3)<<6)|d;
 }
 return out;
}
