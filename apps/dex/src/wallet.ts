import {
  canonicalJSON,
  createGatewayChallenge,
  createProductDeviceIdentity,
  createProductSessionProof,
  encodeProductSessionProofHeader,
  encodeRequestDeepLink,
	createDexActionDeepLink,
	evmAddressFromYNX,
  httpBodyDigest,
  parseCallbackURL,
  parseCentralWalletSession,
	parseDexActionResponse,
  requestDigest,
  signGatewayChallenge,
  verifyAuthorization,
  type AuthorizationRequest,
  type CentralWalletSession,
	type DexActionRequest,
} from "@ynx-chain/wallet-auth";

export const DEX_WALLET = Object.freeze({
  version: "1" as const,
  chainId: "ynx_6423-1" as const,
  requestingProduct: "dex",
  productClientId: "ynx-dex-web-v1",
  bundleId: "com.ynxweb4.dex.web",
  productDeviceAlgorithm: "p256-sha256" as const,
  callback: "https://dex.ynxweb4.com/wallet-auth/callback",
  scopes: Object.freeze(["account:read", "dex:positions:read", "dex:transaction:request"]),
});

export const WALLET_INSTALL_URL = "https://www.ynxweb4.com/downloads/ynx-wallet-1.0.1-testnet-preview-dc31c9a8-test-signed.apk";
export const WALLET_PRODUCT_URL = "https://www.ynxweb4.com/dapp/wallet";
export const YNX_EVM_CHAIN = Object.freeze({
  chainId:"0x1917",
  chainName:"YNX Testnet",
  nativeCurrency:Object.freeze({name:"YNX Testnet",symbol:"YNXT",decimals:18}),
  rpcUrls:Object.freeze(["https://rpc.ynxweb4.com/"]),
  blockExplorerUrls:Object.freeze(["https://explorer.ynxweb4.com/"]),
});

type Eip1193Provider={request(input:{method:string;params?:readonly unknown[]|Record<string,unknown>}):Promise<unknown>};

export async function connectMetaMask(provider:Eip1193Provider|undefined=(globalThis as typeof globalThis&{ethereum?:Eip1193Provider}).ethereum):Promise<string>{
  if(!provider)throw new Error("MetaMask was not detected. Install YNX Wallet from the official download or install MetaMask, then retry.");
  try{await provider.request({method:"wallet_switchEthereumChain",params:[{chainId:YNX_EVM_CHAIN.chainId}]})}
  catch(error){
    if((error as {code?:number})?.code!==4902)throw error;
    await provider.request({method:"wallet_addEthereumChain",params:[YNX_EVM_CHAIN]});
    await provider.request({method:"wallet_switchEthereumChain",params:[{chainId:YNX_EVM_CHAIN.chainId}]});
  }
  const chain=await provider.request({method:"eth_chainId"});
  if(chain!==YNX_EVM_CHAIN.chainId)throw new Error("MetaMask did not switch to YNX Testnet (chain 6423).");
  const accounts=await provider.request({method:"eth_requestAccounts"});
  if(!Array.isArray(accounts)||typeof accounts[0]!=="string"||!/^0x[0-9a-fA-F]{40}$/.test(accounts[0]))throw new Error("MetaMask did not return a valid EVM account.");
  return accounts[0].toLowerCase();
}
const GATEWAY = (import.meta.env.VITE_WALLET_GATEWAY_URL || "/wallet-gateway").replace(/\/$/, "");
const DB_NAME = "ynx-dex-wallet-v1";
const STORE = "auth";
const CHAIN_REST = (import.meta.env.VITE_CHAIN_REST_URL || "https://rest.ynxweb4.com").replace(/\/$/, "");

export function resolveSameOriginChainREST(configured:string,origin:string):string{
 let url:URL,base:URL;
 try{base=new URL(origin);url=new URL(configured,base)}catch{throw new Error("Chain REST endpoint is invalid.")}
 if((base.protocol!=="https:"&&base.protocol!=="http:")||url.origin!==base.origin||url.username||url.password||url.search||url.hash)throw new Error("A configured same-origin Chain REST route is required by this application's security policy.");
 return url.href.replace(/\/$/,"");
}

type ProductDevice = Readonly<{productDeviceKey:string;productDeviceSecret:string}>;
type WalletState = Readonly<{session:CentralWalletSession;device:ProductDevice}>;
type PoolSnapshotInput = Readonly<{poolId:string;reserve0:number;reserve1:number;poolBlockHeight:number;poolUpdatedAt:string;asset0:string;asset1:string;feeBps:number}>;
type AuthoritativePool = Readonly<{id:string;asset0:string;asset1:string;reserve0:number;reserve1:number;feeBps:number;totalShares:number;blockHeight:number;updatedAt:string}>;
type ActionContext = Awaited<ReturnType<typeof authoritativeActionContext>>;
let current:WalletState|null = null;

export function buildWalletRequest(device:ProductDevice, now=new Date()):AuthorizationRequest {
  const issuedAt=now.toISOString();
  return Object.freeze({
    ...DEX_WALLET,
    nonce:nonce(),
    productDeviceKey:device.productDeviceKey,
    purpose:"Connect this YNX account to YNX DEX on this device to read positions and request exact transaction reviews. DEX cannot sign or move assets.",
    issuedAt,
    expiresAt:new Date(now.getTime()+300_000).toISOString(),
  });
}

export async function beginWalletAuthorization():Promise<string>{
  const saved=await read<ProductDevice>("device");
  const device=saved??createProductDeviceIdentity();
  const authorizationRequest=buildWalletRequest(device);
  await Promise.all([write("device",device),write("pendingRequest",authorizationRequest)]);
  return encodeRequestDeepLink(authorizationRequest);
}

export async function completeWalletAuthorization(url:string):Promise<CentralWalletSession>{
  const [authorizationRequest,device]=await Promise.all([read<AuthorizationRequest>("pendingRequest"),read<ProductDevice>("device")]);
  if(!authorizationRequest||!device)throw new Error("This Wallet callback is not bound to a pending DEX login on this device.");
  const now=new Date();
  const response=parseCallbackURL(url,DEX_WALLET.callback);
  const walletApproval=verifyAuthorization(response,{...authorizationRequest,requestDigest:requestDigest(authorizationRequest),now});
  const challenge=createGatewayChallenge(walletApproval,{challenge:nonce(),expiresAt:new Date(Math.min(now.getTime()+60_000,Date.parse(walletApproval.expiresAt))).toISOString()},now);
  const gatewayCompletion=signGatewayChallenge(challenge,device.productDeviceSecret);
  const result=await fetch(`${GATEWAY}/v1/wallet/sessions/complete`,{method:"POST",headers:{"Content-Type":"application/json",Accept:"application/json"},credentials:"omit",body:canonicalJSON({authorizationRequest,walletApproval,gatewayCompletion})});
  const envelope=await result.json().catch(()=>null) as {ok?:boolean;result?:unknown;error?:{message?:string}}|null;
  if(!result.ok||!envelope?.ok||!envelope.result)throw new Error(envelope?.error?.message||`Wallet session completion failed closed (${result.status}).`);
  const session=parseCentralWalletSession(envelope.result);
  if(session.productClientId!==DEX_WALLET.productClientId||session.bundleId!==DEX_WALLET.bundleId||session.productDeviceKey!==device.productDeviceKey)throw new Error("Wallet returned a session for another product or device.");
  current=Object.freeze({session,device});
  await Promise.all([write("session",session),remove("pendingRequest")]);
  return session;
}

export async function restoreWalletSession(now=new Date()):Promise<CentralWalletSession|null>{
  if(typeof indexedDB==="undefined")return null;
  const [input,device]=await Promise.all([read<CentralWalletSession>("session"),read<ProductDevice>("device")]);
  if(!input||!device)return null;
  const session=parseCentralWalletSession(input);
  if(session.expiresAt<=now.toISOString()||session.productDeviceKey!==device.productDeviceKey){await clearWalletSession();return null;}
  current=Object.freeze({session,device});
  return session;
}

export async function positionsProof(now=new Date()):Promise<string>{
  if(!current&&!(await restoreWalletSession(now)))throw new Error("Connect YNX Wallet to read account positions.");
  const state=current!;
  for(const scope of ["account:read","dex:positions:read"])if(!state.session.scopes.includes(scope))throw new Error("Wallet session does not grant DEX position access.");
  if(state.session.expiresAt<=now.toISOString()){await clearWalletSession();throw new Error("Wallet session expired. Connect again.");}
  const body=canonicalJSON({requiredScopes:["account:read","dex:positions:read"]});
  const proof=createProductSessionProof(state.session,{method:"POST",path:"/v1/wallet/sessions/introspect",bodyDigest:httpBodyDigest(body),nonce:nonce(),issuedAt:now.toISOString(),expiresAt:new Date(Math.min(now.getTime()+30_000,Date.parse(state.session.expiresAt))).toISOString()},state.device.productDeviceSecret);
  return encodeProductSessionProofHeader(proof);
}

async function authoritativeActionContext(input:PoolSnapshotInput,now:Date){
  const chainREST=resolveSameOriginChainREST(CHAIN_REST,location.origin);
  if(!current&&!(await restoreWalletSession(now)))throw new Error("Connect YNX Wallet before requesting a transaction review.");
  const state=current!;
  if(!state.session.scopes.includes("dex:transaction:request"))throw new Error("Wallet session does not grant DEX transaction requests.");
  const accountWire=evmAddressFromYNX(state.session.account);
  const [accountResponse,poolResponse]=await Promise.all([
    fetch(`${chainREST}/accounts/${accountWire}`,{headers:{Accept:"application/json"},credentials:"omit"}),
    fetch(`${chainREST}/dex/pools/${encodeURIComponent(input.poolId)}`,{headers:{Accept:"application/json"},credentials:"omit"}),
  ]);
  if(!accountResponse.ok||!poolResponse.ok)throw new Error("Authoritative account or pool state is unavailable.");
  const account=await accountResponse.json() as unknown;
  const pool=readPoolResponse(await poolResponse.json() as unknown);
  if(pool.id!==input.poolId||pool.asset0!==input.asset0||pool.asset1!==input.asset1||pool.reserve0!==input.reserve0||pool.reserve1!==input.reserve1||pool.feeBps!==input.feeBps||pool.blockHeight!==input.poolBlockHeight||pool.updatedAt!==input.poolUpdatedAt)throw new Error("Pool changed after quote. Refresh before Wallet review.");
  if(!Number.isSafeInteger(pool.totalShares)||pool.totalShares<0)throw new Error("Authoritative pool share supply is invalid.");
  return {state,pool,nonce:readBoundAccountNonce(account,accountWire)};
}

export function readBoundAccountNonce(value:unknown,expectedAddress:string):number{
 if(!value||typeof value!=="object"||Array.isArray(value))throw new Error("Account response is invalid.");
 const outer=value as Record<string,unknown>;
 if(outer.failure===true)throw new Error("Account response reports failure.");
 const nested=outer.account;
 if(nested!==undefined&&(outer.address!==undefined||outer.nonce!==undefined))throw new Error("Account response is ambiguous.");
 const record=nested===undefined?outer:nested;
 if(!record||typeof record!=="object"||Array.isArray(record))throw new Error("Account record is invalid.");
 const account=record as Record<string,unknown>;
 if(typeof account.address!=="string")throw new Error("Account identity is missing.");
 let address:string;
 try{address=account.address.startsWith("ynx1")?evmAddressFromYNX(account.address):account.address.toLowerCase()}catch{throw new Error("Account identity is invalid.")}
 if(!/^0x[0-9a-f]{40}$/.test(address)||address!==expectedAddress.toLowerCase())throw new Error("Account response does not match the selected Wallet account.");
 return nextAccountNonce(account.nonce);
}

export function readPoolResponse(value:unknown):AuthoritativePool{
 if(!value||typeof value!=="object"||Array.isArray(value))throw new Error("Pool response is invalid.");
 const outer=value as Record<string,unknown>;
 if(outer.failure===true)throw new Error("Pool response reports failure.");
 if(outer.pool!==undefined&&outer.id!==undefined)throw new Error("Pool response is ambiguous.");
 const pool=outer.pool===undefined?outer:outer.pool;
 if(!pool||typeof pool!=="object"||Array.isArray(pool))throw new Error("Pool record is invalid.");
 return pool as AuthoritativePool;
}

export function nextAccountNonce(value:unknown):number{
 if(typeof value!=="number"||!Number.isSafeInteger(value)||value<0||value>=Number.MAX_SAFE_INTEGER)throw new Error("Authoritative account nonce is invalid or cannot be incremented safely.");
 return value+1;
}

async function beginPoolAction(input:PoolSnapshotInput,action:DexActionRequest["action"],payload:Record<string,string|number>,expectedAmount:number,now:Date,knownContext?:ActionContext){
  const {state,nonce}=knownContext??await authoritativeActionContext(input,now);
  if(current!==state||state.session.expiresAt<=new Date().toISOString())throw new Error("Wallet session changed or expired during review. Reconnect and retry.");
  const issuedAt=now.toISOString(),deadlineUnix=Math.floor(now.getTime()/1000)+300;
  const request:DexActionRequest={version:"1",chainId:6423,productClientId:"ynx-dex-web-v1",bundleId:"com.ynxweb4.dex.web",callback:"https://dex.ynxweb4.com/wallet-action/callback",sessionBinding:state.session.sessionBinding,account:state.session.account,nonce,action,payload:{...payload,poolId:input.poolId,deadlineUnix},quote:{poolId:input.poolId,poolBlockHeight:input.poolBlockHeight,poolUpdatedAt:input.poolUpdatedAt,asset0:input.asset0,asset1:input.asset1,reserve0:input.reserve0,reserve1:input.reserve1,feeBps:input.feeBps,expectedAmount},issuedAt,expiresAt:new Date(now.getTime()+300_000).toISOString()};
  const link=createDexActionDeepLink(request,now);
  await createPendingDexAction(request);
  if(!isOriginalRequestCurrent(state,current,state.session.expiresAt,now.getTime(),Date.now()))throw new Error("Wallet session or market observation changed while the request was being stored. The original request remains pending; do not create a replacement.");
  return link;
}

export function isOriginalRequestCurrent(original:unknown,selected:unknown,expiresAt:string,startedAt:number,now:number):boolean{
 const expiry=Date.parse(expiresAt),elapsed=now-startedAt;
 return original!==null&&original!==undefined&&original===selected&&Number.isFinite(expiry)&&Number.isFinite(elapsed)&&expiry>now&&elapsed>=0&&elapsed<=15_000;
}

export async function beginExactInputSwap(input:PoolSnapshotInput&{assetIn:string;amountIn:number;minAmountOut:number;expectedAmount:number},now=new Date()):Promise<string>{
  const context=await authoritativeActionContext(input,now);
  verifyNativeSwapPreview(context.pool,{kind:"exact-input",asset:input.assetIn,amount:input.amountIn,limit:input.minAmountOut,expected:input.expectedAmount});
  return beginPoolAction(input,"dex_swap_exact_input",{assetIn:input.assetIn,amountIn:input.amountIn,minAmountOut:input.minAmountOut},input.expectedAmount,now,context);
}

export async function beginExactOutputSwap(input:PoolSnapshotInput&{assetOut:string;amountOut:number;maxAmountIn:number;expectedAmount:number},now=new Date()):Promise<string>{
  const context=await authoritativeActionContext(input,now);
  verifyNativeSwapPreview(context.pool,{kind:"exact-output",asset:input.assetOut,amount:input.amountOut,limit:input.maxAmountIn,expected:input.expectedAmount});
  return beginPoolAction(input,"dex_swap_exact_output",{assetOut:input.assetOut,amountOut:input.amountOut,maxAmountIn:input.maxAmountIn},input.expectedAmount,now,context);
}

// Recompute from the same fetched native pool before creating a pending
// request. This is a consistency check, not Wallet authorization or source
// authentication. Values remain inside the Wallet's safe integer contract.
export function verifyNativeSwapPreview(pool:Pick<AuthoritativePool,"id"|"asset0"|"asset1"|"reserve0"|"reserve1"|"feeBps">, preview:{kind:"exact-input"|"exact-output";asset:string;amount:number;limit:number;expected:number}):void{
  const integers=[pool.reserve0,pool.reserve1,pool.feeBps,preview.amount,preview.limit,preview.expected];
  if((preview.kind!=="exact-input"&&preview.kind!=="exact-output")||!/^dex_[a-z0-9][a-z0-9_-]{2,59}$/.test(pool.id)||pool.asset0===pool.asset1||integers.some(value=>!Number.isSafeInteger(value))||pool.reserve0<=0||pool.reserve1<=0||pool.feeBps<1||pool.feeBps>1000||preview.amount<=0||preview.limit<=0||preview.expected<=0)throw new Error("Native swap preview is invalid or has a zero safety limit.");
  const is0=preview.asset===pool.asset0,is1=preview.asset===pool.asset1;
  if(!is0&&!is1)throw new Error("Swap asset is not in the original pool.");
  const r0=BigInt(pool.reserve0),r1=BigInt(pool.reserve1),amount=BigInt(preview.amount),factor=10_000n-BigInt(pool.feeBps);
  const reserveIn=preview.kind==="exact-input"?(is0?r0:r1):(is0?r1:r0),reserveOut=preview.kind==="exact-input"?(is0?r1:r0):(is0?r0:r1);
  let expected:bigint,limit:bigint;
  if(preview.kind==="exact-input"){
    const effective=amount*factor/10_000n;
    if(effective<=0n)throw new Error("Swap amount is too small after fees.");
    expected=reserveOut*effective/(reserveIn+effective);
    limit=expected*9_950n/10_000n;
  }else{
    if(amount>=reserveOut)throw new Error("Requested output exceeds pool liquidity.");
    const denominator=reserveOut-amount,effective=(reserveIn*amount+denominator-1n)/denominator;
    expected=(effective*10_000n+factor-1n)/factor;
    limit=(expected*10_050n+9_999n)/10_000n;
  }
  const input=preview.kind==="exact-input"?amount:expected;
  if(expected<=0n||limit<=0n||expected>BigInt(Number.MAX_SAFE_INTEGER)||limit>BigInt(Number.MAX_SAFE_INTEGER)||reserveIn+input>(1n<<63n)-1n||BigInt(preview.expected)!==expected||BigInt(preview.limit)!==limit)throw new Error("Swap preview or safety limit differs from the original pool; refresh before review.");
}

export async function beginLiquidityAdd(input:PoolSnapshotInput&{amount0:number;amount1:number},now=new Date()):Promise<string>{
  const context=await authoritativeActionContext(input,now),{pool}=context;
  const expected=liquidityShares(BigInt(input.amount0),BigInt(input.amount1),pool);
  const minShares=minimumBps(expected,50);
  return beginPoolAction(input,"dex_liquidity_add",{amount0:input.amount0,amount1:input.amount1,minShares:toSafeNumber(minShares,"minimum LP shares")},toSafeNumber(expected,"expected LP shares"),now,context);
}

export async function beginLiquidityRemove(input:PoolSnapshotInput&{shares:number},now=new Date()):Promise<string>{
  const context=await authoritativeActionContext(input,now),{pool}=context;
  const [amount0,amount1]=liquidityAmounts(BigInt(input.shares),pool);
  const minAmount0=minimumBps(amount0,50),minAmount1=minimumBps(amount1,50);
  return beginPoolAction(input,"dex_liquidity_remove",{shares:input.shares,minAmount0:toSafeNumber(minAmount0,"minimum token 0"),minAmount1:toSafeNumber(minAmount1,"minimum token 1")},toSafeNumber(amount0+amount1,"expected withdrawal total"),now,context);
}

function liquidityShares(amount0:bigint,amount1:bigint,pool:AuthoritativePool){
  if(amount0<=0n||amount1<=0n)throw new Error("Both liquidity amounts must be positive.");
  const reserve0=BigInt(pool.reserve0),reserve1=BigInt(pool.reserve1),totalShares=BigInt(pool.totalShares);
  if(reserve0<=0n||reserve1<=0n||totalShares<=0n)throw new Error("Initial pool funding requires the governed pool bootstrap flow.");
  if(amount0*reserve1!==amount1*reserve0)throw new Error("Liquidity must match the current reserve ratio exactly.");
  const shares=amount0*totalShares/reserve0;
  if(shares<=0n)throw new Error("Liquidity amount is too small to mint a share.");
  return shares;
}

function liquidityAmounts(shares:bigint,pool:AuthoritativePool):readonly[bigint,bigint]{
  const reserve0=BigInt(pool.reserve0),reserve1=BigInt(pool.reserve1),totalShares=BigInt(pool.totalShares);
  if(shares<=0n||totalShares<=0n||shares>totalShares)throw new Error("LP share amount is invalid for this pool.");
  const amount0=shares*reserve0/totalShares,amount1=shares*reserve1/totalShares;
  if(amount0<=0n||amount1<=0n)throw new Error("LP share amount is too small to withdraw both assets.");
  return [amount0,amount1];
}
function minimumBps(value:bigint,slippageBps:number){return value*BigInt(10_000-slippageBps)/10_000n}
function toSafeNumber(value:bigint,label:string){if(value<=0n||value>BigInt(Number.MAX_SAFE_INTEGER))throw new Error(`${label} exceeds the Wallet integer safety bound.`);return Number(value)}

export async function completeDexAction(url:string,now=new Date()):Promise<never>{
  const request=await read<DexActionRequest>("pendingDexAction");
  if(!request)throw new Error("This Wallet callback is not bound to a pending DEX action.");
  const encoded=new URL(url).searchParams.get("response");
  if(!encoded)throw new Error("Wallet action response is missing.");
  let raw:unknown;
  try{raw=JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(encoded.replaceAll("-","+").replaceAll("_","/").padEnd(Math.ceil(encoded.length/4)*4,"=")),character=>character.charCodeAt(0))))}catch{throw new Error("Wallet action response encoding is invalid.")}
  const verified=parseDexActionResponse(raw,request,now);
  const chainREST=resolveSameOriginChainREST(CHAIN_REST,location.origin);
  await enterDexBroadcast(request,verified.transactionHash);
  const suffix:Record<DexActionRequest["action"],string>={dex_swap_exact_input:"swaps/exact-input",dex_swap_exact_output:"swaps/exact-output",dex_liquidity_add:"liquidity/add",dex_liquidity_remove:"liquidity/remove"};
  const route=`/dex/pools/${encodeURIComponent(String(request.payload.poolId))}/${suffix[request.action]}`;
  try{
    const response=await fetch(`${chainREST}${route}`,{method:"POST",headers:{"Content-Type":"application/json",Accept:"application/json"},credentials:"omit",body:JSON.stringify(verified.signedTransaction)});
    if(!response.ok)throw new Error(`HTTP ${response.status}`);
    const result=await response.json() as {failure?:boolean;event?:{txHash?:string;type?:string}};
    if(result.failure||result.event?.txHash!==verified.transactionHash||result.event?.type!==request.action)throw new Error("response mismatch");
  }catch{
    throw new Error("DEX broadcast outcome is UNKNOWN. Do not resend; authenticated reconciliation is required.");
  }
  // A matching public HTTP response is not an original-only authenticated
  // settlement receipt. Keep the entered operation for later reconciliation.
  throw new Error("DEX broadcast response observed; original outcome remains UNKNOWN until authenticated reconciliation.");
}

export function dexActionCallbackPending(url=location.href){const parsed=new URL(url);return parsed.pathname==="/wallet-action/callback"&&parsed.searchParams.has("response")}

export async function clearWalletSession(){current=null;await remove("session")}
export function callbackPending(url=location.href){const parsed=new URL(url);return parsed.pathname===new URL(DEX_WALLET.callback).pathname&&parsed.searchParams.has("response")}
export function shortAccount(account:string){return `${account.slice(0,10)}…${account.slice(-6)}`}
function nonce(){let binary="";for(const byte of crypto.getRandomValues(new Uint8Array(24)))binary+=String.fromCharCode(byte);return btoa(binary).replaceAll("+","-").replaceAll("/","_").replace(/=+$/g,"")}

function database():Promise<IDBDatabase>{if(typeof indexedDB==="undefined")return Promise.reject(new Error("Secure browser storage is unavailable. Use a supported browser or install YNX Wallet."));return new Promise((resolve,reject)=>{const request=indexedDB.open(DB_NAME,1);request.onupgradeneeded=()=>request.result.createObjectStore(STORE);request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error)})}
async function transaction<T>(mode:IDBTransactionMode,action:(store:IDBObjectStore)=>IDBRequest<T>):Promise<T>{const db=await database();try{return await new Promise<T>((resolve,reject)=>{const tx=db.transaction(STORE,mode),request=action(tx.objectStore(STORE));let result:T;request.onsuccess=()=>{result=request.result};tx.oncomplete=()=>resolve(result);tx.onerror=()=>reject(tx.error||request.error);tx.onabort=()=>reject(tx.error||request.error||new Error("Browser storage transaction aborted."))})}finally{db.close()}}
function read<T>(key:string){return transaction<T|undefined>("readonly",store=>store.get(key))}
function write(key:string,value:unknown){return transaction<IDBValidKey>("readwrite",store=>store.put(value,key))}
function remove(key:string){return transaction<undefined>("readwrite",store=>store.delete(key))}

export type PendingDexActionObservation="none-local"|"prepared"|"unknown";
export type PendingDexActionDetails=Readonly<{status:PendingDexActionObservation;localTransactionHash?:string}>;
export function classifyPendingDexAction(original:unknown,phase:unknown):PendingDexActionObservation{
 if(original===undefined&&phase===undefined)return "none-local";
 if(original!==null&&typeof original==="object"&&!Array.isArray(original)&&phase==="prepared")return "prepared";
 return "unknown";
}
export async function observePendingDexAction():Promise<PendingDexActionDetails>{
 const db=await database();try{return await new Promise((resolve,reject)=>{const tx=db.transaction(STORE,"readonly"),store=tx.objectStore(STORE),original=store.get("pendingDexAction"),phase=store.get("pendingDexActionPhase");tx.oncomplete=()=>{const value=phase.result,status=classifyPendingDexAction(original.result,value);const hash=original.result&&typeof original.result==="object"&&!Array.isArray(original.result)&&value&&typeof value==="object"&&value.state==="entered"&&typeof value.transactionHash==="string"&&/^0x[0-9a-f]{64}$/.test(value.transactionHash)?value.transactionHash:undefined;resolve(hash?{status,localTransactionHash:hash}:{status})};tx.onerror=()=>reject(new Error("DEX action status is unavailable."));tx.onabort=()=>reject(new Error("DEX action status is unavailable."))})}finally{db.close()}
}

export async function createPendingDexAction(request:DexActionRequest):Promise<void>{
 const db=await database();try{await new Promise<void>((resolve,reject)=>{const tx=db.transaction(STORE,"readwrite"),store=tx.objectStore(STORE);store.add(request,"pendingDexAction");store.add("prepared","pendingDexActionPhase");tx.oncomplete=()=>resolve();tx.onerror=()=>reject(new Error("An earlier DEX action is pending or browser storage failed."));tx.onabort=()=>reject(new Error("An earlier DEX action is pending or browser storage failed."))})}finally{db.close()}
 if(typeof window!=="undefined")window.dispatchEvent(new Event("ynx-dex-pending-change"));
}

async function mutateOriginalDexAction(request:DexActionRequest,transactionHash:string):Promise<void>{
 if(!/^0x[0-9a-f]{64}$/.test(transactionHash))throw new Error("Original DEX transaction hash is invalid.");
 const db=await database();try{await new Promise<void>((resolve,reject)=>{const tx=db.transaction(STORE,"readwrite"),store=tx.objectStore(STORE);const original=store.get("pendingDexAction"),phase=store.get("pendingDexActionPhase");let originalReady=false,phaseReady=false;const apply=()=>{if(!originalReady||!phaseReady)return;let matches=false;try{matches=canonicalJSON(original.result)===canonicalJSON(request)}catch{}if(!matches||phase.result!=="prepared"){tx.abort();return}store.put({state:"entered",transactionHash},"pendingDexActionPhase")};original.onsuccess=()=>{originalReady=true;apply()};phase.onsuccess=()=>{phaseReady=true;apply()};tx.oncomplete=()=>resolve();tx.onerror=()=>reject(new Error("Original DEX action is unavailable or its outcome is UNKNOWN."));tx.onabort=()=>reject(new Error("Original DEX action is unavailable or its outcome is UNKNOWN."))})}finally{db.close()}
 if(typeof window!=="undefined")window.dispatchEvent(new Event("ynx-dex-pending-change"));
}
export function enterDexBroadcast(request:DexActionRequest,transactionHash:string){return mutateOriginalDexAction(request,transactionHash)}
