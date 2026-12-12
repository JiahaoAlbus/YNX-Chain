import type { Analytics, Candle, ChainEvent, FeeSummary, LPBalance, Pool, Position, SpotPrice, Token, TWAP } from "./types";
const BASE = (import.meta.env.VITE_DEX_API_URL || "").replace(/\/$/, "");

async function request<T>(path:string, signal?:AbortSignal, headers:Record<string,string>={}):Promise<T> {
  const response = await fetch(`${BASE}${path}`, { signal, headers:{Accept:"application/json", ...headers}, credentials:"omit" });
  if (!response.ok) throw new Error(response.status === 403 ? "Wallet session rejected or central service unavailable." : `DEX service returned ${response.status}.`);
  return response.json() as Promise<T>;
}
// Reject responses that do not carry the backend's required Testnet metadata.
// This validates shape only; it does not authenticate the server or its claims.
async function reviewedTokens(signal?:AbortSignal):Promise<{items:Token[];source:string;chainId:6423;mainnet:false}> {
  const value = await request<unknown>("/v1/tokens", signal);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("DEX token metadata is invalid.");
  const response = value as Record<string, unknown>;
  if (response.chainId !== 6423 || response.mainnet !== false || typeof response.source !== "string" || !response.source || !Array.isArray(response.items)) throw new Error("DEX token metadata is invalid.");
  const addresses = new Set<string>();
  for (const item of response.items) {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("DEX token metadata is invalid.");
    const token = item as Record<string, unknown>;
    if (token.chainId !== 6423 || typeof token.address !== "string" || typeof token.symbol !== "string" || !token.symbol || token.symbol.length > 16 || token.symbol.trim() !== token.symbol || typeof token.name !== "string" || !token.name || token.name.length > 64 || token.name.trim() !== token.name || !Number.isInteger(token.decimals) || (token.decimals as number) < 0 || (token.decimals as number) > 36) throw new Error("DEX token metadata is invalid.");
    const evm = /^0x[0-9a-fA-F]{40}$/.test(token.address) && token.standard === "ERC-20" && token.reviewStatus === "owner-reviewed-testnet";
    const native = /^(YNXT|[a-z][a-z0-9-]{2,31})$/.test(token.address) && token.standard === "YNX-NATIVE" && token.reviewStatus === "observed-unverified-chain-native-testnet";
    if (!evm && !native) throw new Error("DEX token metadata is invalid.");
    const key = token.address.toLowerCase();
    if (addresses.has(key)) throw new Error("DEX token metadata is invalid.");
    addresses.add(key);
  }
  return value as {items:Token[];source:string;chainId:6423;mainnet:false};
}
async function pools(signal?:AbortSignal):Promise<{items:Pool[];source:string}> {
  const value = await request<unknown>("/v1/pools", signal);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("DEX pool data is invalid.");
  const response = value as Record<string, unknown>;
  if (!Array.isArray(response.items) || typeof response.source !== "string" || !response.source) throw new Error("DEX pool data is invalid.");
  const seen = new Set<string>();
  const address = /^0x[0-9a-fA-F]{40}$/;
  const asset = /^(YNXT|[a-z][a-z0-9-]{2,31})$/;
  for (const item of response.items) {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("DEX pool data is invalid.");
    const pool = item as Record<string, unknown>;
    if (typeof pool.address !== "string" || typeof pool.token0 !== "string" || typeof pool.token1 !== "string" || typeof pool.reserve0 !== "string" || typeof pool.reserve1 !== "string" || !/^[0-9]{1,78}$/.test(pool.reserve0) || !/^[0-9]{1,78}$/.test(pool.reserve1) || !Number.isInteger(pool.feeBps) || (pool.feeBps as number) < 0 || (pool.feeBps as number) > 1000 || !Number.isSafeInteger(pool.updatedBlock) || (pool.updatedBlock as number) < 1 || typeof pool.updatedAt !== "string" || !Number.isFinite(Date.parse(pool.updatedAt))) throw new Error("DEX pool data is invalid.");
    const evm = pool.contractVersion === "ynx-dex-cpmm-v1" && address.test(pool.address) && address.test(pool.token0) && address.test(pool.token1) && pool.token0.toLowerCase() < pool.token1.toLowerCase();
    const native = pool.contractVersion === "ynx-native-dex-cpmm-v1" && /^dex_[a-z0-9][a-z0-9_-]{2,59}$/.test(pool.address) && asset.test(pool.token0) && asset.test(pool.token1) && pool.token0 < pool.token1;
    if (!evm && !native) throw new Error("DEX pool data is invalid.");
    const key = pool.address.toLowerCase();
    if (seen.has(key)) throw new Error("DEX pool data is invalid.");
    seen.add(key);
  }
  return value as {items:Pool[];source:string};
}
async function positions(proof:string, account:string, signal?:AbortSignal):Promise<{items:Position[];account:string}> {
  const value = await request<unknown>("/v1/account/positions", signal, {"X-YNX-Product-Session-Proof":proof});
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("DEX position response does not match the connected account.");
  const response = value as Record<string, unknown>;
  if (!account || response.account !== account || !Array.isArray(response.items)) throw new Error("DEX position response does not match the connected account.");
  for (const item of response.items) {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("DEX position response is invalid.");
    const position = item as Record<string, unknown>;
    if (position.account !== account || typeof position.pool !== "string" || !position.pool || !["netLpAmount", "addedToken0", "addedToken1", "removedToken0", "removedToken1"].every(key => typeof position[key] === "string" && /^-?[0-9]{1,78}$/.test(position[key] as string))) throw new Error("DEX position response is invalid.");
  }
  return value as {items:Position[];account:string};
}
async function lpBalances(proof:string, account:string, signal?:AbortSignal):Promise<{items:LPBalance[];account:string;source:string;historyComplete:false}> {
  const value=await request<unknown>("/v1/account/lp-balances",signal,{"X-YNX-Product-Session-Proof":proof});
  if(!value||typeof value!=="object"||Array.isArray(value))throw new Error("DEX LP observation is invalid.");
  const response=value as Record<string,unknown>;
  if(!account||response.account!==account||response.source!=="unverified native pool observation"||response.historyComplete!==false||!Array.isArray(response.items))throw new Error("DEX LP observation is invalid.");
  const seen=new Set<string>();
  for(const item of response.items){
    if(!item||typeof item!=="object"||Array.isArray(item))throw new Error("DEX LP observation is invalid.");
    const row=item as Record<string,unknown>;
    if(row.account!==account||typeof row.pool!=="string"||!/^dex_[a-z0-9][a-z0-9_-]{2,59}$/.test(row.pool)||typeof row.shares!=="string"||!/^[1-9][0-9]{0,18}$/.test(row.shares)||BigInt(row.shares)>9223372036854775807n||seen.has(row.pool))throw new Error("DEX LP observation is invalid.");
    seen.add(row.pool);
  }
  return value as {items:LPBalance[];account:string;source:string;historyComplete:false};
}
export const dexApi = {
  pools,
  tokens:reviewedTokens,
  events:(signal?:AbortSignal)=>request<{items:ChainEvent[];source:string}>("/v1/transactions?limit=50",signal),
  analytics:(signal?:AbortSignal)=>request<Analytics>("/v1/analytics",signal),
  prices:(signal?:AbortSignal)=>request<{items:SpotPrice[];source:string}>("/v1/prices",signal),
  twap:(signal?:AbortSignal)=>request<{items:TWAP[];source:string}>("/v1/twap",signal),
  fees:(signal?:AbortSignal)=>request<{items:FeeSummary[];source:string}>("/v1/fees",signal),
	candles:(pool:string,interval=60,signal?:AbortSignal)=>request<{items:Candle[];source:string}>(`/v1/candles?pool=${encodeURIComponent(pool)}&interval=${interval}&limit=200`,signal),
  positions,
  lpBalances,
};
