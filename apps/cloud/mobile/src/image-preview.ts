// Strict, bounded still-PNG envelope check before handing verified bytes to Image.
// Native decoder behavior and device qualification remain separate.
const table=Uint32Array.from({length:256},(_,n)=>{let c=n;for(let i=0;i<8;i++)c=(c&1)?0xedb88320^(c>>>1):c>>>1;return c>>>0});
export function validatePngPreview(bytes:Uint8Array):{width:number;height:number}{
 const fail=():never=>{throw Error('PNG preview unavailable or unsupported')};
 if(!(bytes instanceof Uint8Array)||bytes.length<57||bytes.length>1048576)return fail();
 const signature=[137,80,78,71,13,10,26,10];if(signature.some((b,i)=>bytes[i]!==b))return fail();
 const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);let pos=8,width=0,height=0,colorType=0,bitDepth=0,paletteEntries=0,dataBytes=0,seenHeader=false,seenData=false,endedData=false,seenPalette=false,seenTransparency=false,seenEnd=false;
 while(pos<bytes.length){
  if(bytes.length-pos<12)return fail();const length=view.getUint32(pos),start=pos+8,end=start+length;if(end>bytes.length-4)return fail();
  const type=Array.from(bytes.subarray(pos+4,start),b=>String.fromCharCode(b)).join('');if(!/^[A-Za-z]{4}$/.test(type)||type.charCodeAt(2)>=97)return fail();
  let crc=0xffffffff;for(let i=pos+4;i<end;i++)crc=table[(crc^bytes[i]!)&255]!^(crc>>>8);if(((crc^0xffffffff)>>>0)!==view.getUint32(end))return fail();
  if(!seenHeader){if(type!=='IHDR'||length!==13)return fail();width=view.getUint32(start);height=view.getUint32(start+4);bitDepth=bytes[start+8]!;colorType=bytes[start+9]!;const validColor=colorType===0?[1,2,4,8,16].includes(bitDepth):colorType===3?[1,2,4,8].includes(bitDepth):[2,4,6].includes(colorType)&&[8,16].includes(bitDepth);if(!width||!height||width>2048||height>2048||width*height>1048576||!validColor||bytes[start+10]!==0||bytes[start+11]!==0||![0,1].includes(bytes[start+12]!))return fail();seenHeader=true}
  else if(type==='IHDR'||type==='acTL'||type==='fcTL'||type==='fdAT')return fail();
  else if(type==='PLTE'){if(seenPalette||seenData||seenTransparency||[0,4].includes(colorType)||!length||length>768||length%3!==0||(colorType===3&&length/3>(1<<bitDepth)))return fail();seenPalette=true;paletteEntries=length/3}
  else if(type==='tRNS'){if(seenTransparency||seenData||([0,2].includes(colorType)&&length!==(colorType===0?2:6))||(colorType===3&&(!seenPalette||!length||length>paletteEntries))||[4,6].includes(colorType))return fail();seenTransparency=true}
  else if(type==='IDAT'){if(endedData||(colorType===3&&!seenPalette))return fail();seenData=true;dataBytes+=length}
  else if(type==='IEND'){if(length!==0||!seenData||!dataBytes||end+4!==bytes.length)return fail();seenEnd=true}
  else{if(type.charCodeAt(0)<97)return fail();if(seenData)endedData=true}
  pos=end+4;if(seenEnd)break;
 }
 if(!seenHeader||!seenData||!seenEnd)return fail();return {width,height};
}
