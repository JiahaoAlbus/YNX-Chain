// JSON.parse validates the grammar; this bounded pass also rejects repeated
// decoded object names, including escaped aliases. It never mutates the file.
export function parseOriginalHistoryJSON(text){
 const parsed=JSON.parse(text);let offset=0,nodes=0;
 const fail=()=>{throw Error('CCTP_ORIGINAL_JSON_INVALID')};
 const whitespace=()=>{while(/[ \t\r\n]/.test(text[offset]??'x'))offset++};
 const string=()=>{const start=offset++;while(text[offset]!=='"'){if(text[offset]==='\\')offset++;offset++}offset++;return JSON.parse(text.slice(start,offset))};
 const value=depth=>{
  if(depth>64||++nodes>1_000_000)fail();whitespace();const token=text[offset];
  if(token==='"'){string();return}
  if(token==='{'){
   offset++;whitespace();const keys=new Set();if(text[offset]==='}'){offset++;return}
   while(true){whitespace();const key=string();if(keys.has(key))fail();keys.add(key);whitespace();offset++;value(depth+1);whitespace();if(text[offset++]==='}')return}
  }
  if(token==='['){offset++;whitespace();if(text[offset]===']'){offset++;return}while(true){value(depth+1);whitespace();if(text[offset++]===']')return}}
  const start=offset;while(offset<text.length&&!/[\s,}\]]/.test(text[offset]))offset++;
  if(/[-0-9]/.test(token??'x')&&!Number.isFinite(Number(text.slice(start,offset))))fail();
 };
 value(0);return parsed;
}
