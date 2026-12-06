import {HDNodeWallet,Mnemonic,hexlify,wordlists} from "ethers";
import {walletIdentity} from "@ynx-chain/wallet-auth";

export const MNEMONIC_ACCOUNT_PATH="m/44'/60'/0'/0/0";
export type MnemonicWordCount=12|24;
export type MnemonicAccountMaterial=Readonly<{
  entropyHex:string;phrase:string;secretHex:string;path:typeof MNEMONIC_ACCOUNT_PATH;
  wordCount:number;account:string;accountPublicKey:string;
}>;
const lengths=new Set([16,20,24,28,32]);
function invalid(code="MNEMONIC_INVALID"):never{
  throw Object.assign(new Error(code==="MNEMONIC_PASSPHRASE_UNSUPPORTED"?
    "BIP39 passphrase wallets are not supported by this version. Do not omit their passphrase.":
    "Enter a valid English BIP39 recovery phrase with its checksum."),{code});
}
/** Local recovery material only. Never log or publish the returned value. */
export function mobileMnemonicFromEntropy(entropyHex:string,guard:()=>void=()=>{}):MnemonicAccountMaterial{
  guard();
  if(typeof entropyHex!=="string"||!/^[0-9a-f]+$/.test(entropyHex)||!lengths.has(entropyHex.length/2))return invalid();
  const mnemonic=Mnemonic.fromEntropy(`0x${entropyHex}`,"",wordlists.en);
  const secretHex=HDNodeWallet.fromMnemonic(mnemonic,MNEMONIC_ACCOUNT_PATH).privateKey.slice(2),identity=walletIdentity(secretHex);
  guard();
  return Object.freeze({entropyHex,phrase:mnemonic.phrase,secretHex,path:MNEMONIC_ACCOUNT_PATH,wordCount:mnemonic.phrase.split(" ").length,
    account:identity.account,accountPublicKey:identity.accountPublicKey});
}
export function importMobileMnemonic({phrase,passphrase=""}:{phrase:string;passphrase?:string},guard:()=>void=()=>{}):MnemonicAccountMaterial{
  guard();if(passphrase!=="")return invalid("MNEMONIC_PASSPHRASE_UNSUPPORTED");
  if(typeof phrase!=="string"||phrase.length>512)return invalid();
  // Avoid requiring String.prototype.isWellFormed on older mobile JS engines.
  for(const character of phrase){const point=character.codePointAt(0)!;if(point>=0xd800&&point<=0xdfff)return invalid()}
  const normalized=phrase.normalize("NFKD").trim().split(/\s+/u).join(" ");
  if(!Mnemonic.isValidMnemonic(normalized,wordlists.en))return invalid();
  const mnemonic=Mnemonic.fromPhrase(normalized,"",wordlists.en);
  return mobileMnemonicFromEntropy(mnemonic.entropy.slice(2),guard);
}
/** Randomness is supplied by the locally protected caller; this module never
 * reaches storage, a network, a platform prompt or a fallback random source. */
export async function createMobileMnemonic(wordCount:MnemonicWordCount,randomBytes:(count:number)=>Promise<Uint8Array>,guard:()=>void=()=>{}):Promise<MnemonicAccountMaterial>{
  guard();if(wordCount!==12&&wordCount!==24)return invalid();
  const count=wordCount===12?16:32,bytes=await randomBytes(count);
  try{
    guard();if(!(bytes instanceof Uint8Array)||bytes.length!==count)return invalid();
    return mobileMnemonicFromEntropy(hexlify(bytes).slice(2),guard);
  }finally{if(bytes instanceof Uint8Array)bytes.fill(0)}
}
