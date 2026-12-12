import { describe, expect, it, vi } from "vitest";
import { buildWalletRequest, classifyPendingDexAction, connectMetaMask, DEX_WALLET, isOriginalRequestCurrent, nextAccountNonce, readBoundAccountNonce, readPoolResponse, resolveSameOriginChainREST, verifyNativeSwapPreview, WALLET_INSTALL_URL, YNX_EVM_CHAIN } from "./wallet";

describe("native swap preview binding",()=>{
 const pool={id:"dex_test",asset0:"YNXT",asset1:"test-asset",reserve0:10000,reserve1:20000,feeBps:30};
 const input={kind:"exact-input" as const,asset:"YNXT",amount:1000,expected:1813,limit:1803};
 const output={kind:"exact-output" as const,asset:"test-asset",amount:100,expected:52,limit:53};
 it("matches chain rounding and the exact displayed slippage limit",()=>{expect(()=>verifyNativeSwapPreview(pool,input)).not.toThrow();expect(()=>verifyNativeSwapPreview(pool,output)).not.toThrow()});
 it("rejects changed amount, wrong asset, unsafe numbers and zero minima",()=>{
  for(const bad of [{...input,expected:1814},{...input,limit:1802},{...input,asset:"other-asset"},{...input,amount:Number.MAX_SAFE_INTEGER+1},{...input,limit:0},{...output,limit:52}])expect(()=>verifyNativeSwapPreview(pool,bad)).toThrow();
  expect(()=>verifyNativeSwapPreview(pool,{...input,amount:2,expected:1,limit:0})).toThrow();
  expect(()=>verifyNativeSwapPreview({...pool,feeBps:0},input)).toThrow();
 });
});

describe("canonical DEX Wallet binding",()=>{
  it("accepts known account wrappers only when the returned identity matches",()=>{
    const address="0x"+"1".repeat(40);
    expect(readBoundAccountNonce({account:{address,nonce:3},resources:{}},address)).toBe(4);
    expect(readBoundAccountNonce({address,nonce:3},address)).toBe(4);
    for(const response of [{nonce:3},{account:{address:"0x"+"2".repeat(40),nonce:3}},{account:{address,nonce:3},nonce:9},{account:{address,nonce:Number.MAX_SAFE_INTEGER}},{failure:true,account:{address,nonce:3}}])expect(()=>readBoundAccountNonce(response,address)).toThrow();
  });
  it("rejects conflicting pool wrappers and accepts the two observed shapes",()=>{
    const pool={id:"dex_test"};
    expect(readPoolResponse(pool)).toBe(pool);
    expect(readPoolResponse({pool})).toBe(pool);
    for(const response of [null,{pool,id:"other"},{failure:true,pool},{pool:null}])expect(()=>readPoolResponse(response)).toThrow();
  });
  it("increments only safely representable account nonces",()=>{
    expect(nextAccountNonce(0)).toBe(1);
    expect(nextAccountNonce(Number.MAX_SAFE_INTEGER-1)).toBe(Number.MAX_SAFE_INTEGER);
    for(const value of [Number.MAX_SAFE_INTEGER,-1,1.5,NaN,"1",undefined])expect(()=>nextAccountNonce(value)).toThrow();
  });
  it("requires a same-origin Chain REST route without credentials or query",()=>{
    expect(resolveSameOriginChainREST("/chain-rest/","https://dex.example")).toBe("https://dex.example/chain-rest");
    for(const value of ["https://rest.example", "//evil.example/path", "/chain-rest?redirect=https://evil.example", "https://user:pass@dex.example/chain-rest", "javascript:alert(1)"])expect(()=>resolveSameOriginChainREST(value,"https://dex.example")).toThrow();
  });
  it("refuses an old session or old observation after storage completes",()=>{
    const original={id:"fixture"},start=Date.parse("2026-08-10T00:00:00Z"),expiry="2026-08-10T00:00:30Z";
    expect(isOriginalRequestCurrent(original,original,expiry,start,start+14_000)).toBe(true);
    expect(isOriginalRequestCurrent(original,{id:"fixture"},expiry,start,start+14_000)).toBe(false);
    expect(isOriginalRequestCurrent(original,original,expiry,start,start+16_000)).toBe(false);
    expect(isOriginalRequestCurrent(original,original,expiry,start,start-1)).toBe(false);
    expect(isOriginalRequestCurrent(original,original,"invalid",start,start)).toBe(false);
  });
  it("treats legacy, entered and partial local markers as UNKNOWN",()=>{
    expect(classifyPendingDexAction(undefined,undefined)).toBe("none-local");
    expect(classifyPendingDexAction({id:"fixture"},"prepared")).toBe("prepared");
    for(const [original,phase] of [[{id:"fixture"},undefined],[{id:"fixture"},"entered"],[{id:"fixture"},{state:"entered",transactionHash:"0x"+"1".repeat(64)}],[undefined,"prepared"],[undefined,"entered"],[null,"prepared"]])expect(classifyPendingDexAction(original,phase)).toBe("unknown");
  });
  it("binds the reviewed product, callback, least-privilege scopes and five-minute lifetime",()=>{
    vi.spyOn(globalThis.crypto,"getRandomValues").mockImplementation(array=>{new Uint8Array(array.buffer).fill(7);return array});
    const request=buildWalletRequest({productDeviceKey:"A".repeat(44),productDeviceSecret:"B".repeat(43)},new Date("2026-08-10T00:00:00.000Z"));
    expect(request).toMatchObject({chainId:"ynx_6423-1",requestingProduct:"dex",productClientId:"ynx-dex-web-v1",bundleId:"com.ynxweb4.dex.web",callback:"https://dex.ynxweb4.com/wallet-auth/callback"});
    expect(request.scopes).toEqual(["account:read","dex:positions:read","dex:transaction:request"]);
    expect(request.expiresAt).toBe("2026-08-10T00:05:00.000Z");
    expect(request.purpose).toMatch(/cannot sign or move assets/i);
    expect(DEX_WALLET.scopes).not.toContain("dex:withdraw");
    expect(WALLET_INSTALL_URL).toBe("https://www.ynxweb4.com/downloads/ynx-wallet-1.0.1-testnet-preview-dc31c9a8-test-signed.apk");
  });

  it("adds YNX Testnet through MetaMask, rechecks the chain and requests an account",async()=>{
    const calls:{method:string;params?:readonly unknown[]|Record<string,unknown>}[]=[];
    const provider={request:vi.fn(async(input:{method:string;params?:readonly unknown[]|Record<string,unknown>})=>{calls.push(input);if(input.method==="wallet_switchEthereumChain"&&calls.filter(item=>item.method==="wallet_switchEthereumChain").length===1)throw Object.assign(new Error("missing"),{code:4902});if(input.method==="eth_chainId")return"0x1917";if(input.method==="eth_requestAccounts")return["0x"+"A".repeat(40)];return null})};
    await expect(connectMetaMask(provider)).resolves.toBe("0x"+"a".repeat(40));
    expect(YNX_EVM_CHAIN).toMatchObject({chainId:"0x1917",nativeCurrency:{symbol:"YNXT",decimals:18}});
    expect(calls.map(item=>item.method)).toEqual(["wallet_switchEthereumChain","wallet_addEthereumChain","wallet_switchEthereumChain","eth_chainId","eth_requestAccounts"]);
  });

  it("fails closed when MetaMask stays on another chain",async()=>{
    const provider={request:vi.fn(async(input:{method:string})=>input.method==="eth_chainId"?"0x1":null)};
    await expect(connectMetaMask(provider)).rejects.toThrow(/did not switch/);
  });
});
