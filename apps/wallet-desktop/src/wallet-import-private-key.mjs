// Validate the existing private-key import contract without deriving or copying a key.
const ORDER='fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141';
export function validatePrivateKeyImport({value,password=''}={}) {
 const invalid=()=>{throw Object.assign(new Error('The backup is invalid, uses unsupported encryption parameters, or its password is incorrect.'),{code:'INVALID_IMPORT'});};
 if(typeof value!=='string'||value.length<1||value.length>100_000||typeof password!=='string'||password.length>1024)invalid();
 let start=0,end=value.length;while(start<end&&/\s/u.test(value[start]))start++;while(end>start&&/\s/u.test(value[end-1]))end--;
 if(value[start]==='0'&&value[start+1]==='x')start+=2;
 if(end-start!==64)invalid();
 let nonzero=false,comparison=0;
 for(let i=0;i<64;i++){let c=value.charCodeAt(start+i),n=c>=48&&c<=57?c-48:c>=65&&c<=70?c-55:c>=97&&c<=102?c-87:-1;if(n<0)invalid();if(n)nonzero=true;const expected=parseInt(ORDER[i],16);if(comparison===0&&n!==expected)comparison=n<expected?-1:1;}
 if(!nonzero||comparison>=0)invalid();
}
