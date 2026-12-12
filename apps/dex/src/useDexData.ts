import { useCallback, useEffect, useRef, useState } from "react";
import { dexApi } from "./api";
import type { Analytics, Candle, ChainEvent, FeeSummary, Loadable, Pool, SpotPrice, Token, TWAP } from "./types";
export function useDexData(){
 const [data,setData]=useState<Loadable<{pools:Pool[];tokens:Token[];events:ChainEvent[];analytics:Analytics;prices:SpotPrice[];twap:TWAP[];fees:FeeSummary[];candles:Candle[];observedAt:number}>>({state:"loading"});
 const active=useRef<AbortController|null>(null);
 const load=useCallback(()=>{active.current?.abort();const controller=new AbortController();const observedAt=Date.now();active.current=controller;setData({state:"loading"});(async()=>{try{const [pools,tokens,events,analytics,prices,twap,fees]=await Promise.all([dexApi.pools(controller.signal),dexApi.tokens(controller.signal),dexApi.events(controller.signal),dexApi.analytics(controller.signal),dexApi.prices(controller.signal),dexApi.twap(controller.signal),dexApi.fees(controller.signal)]);const candles=pools.items.length?(await dexApi.candles(pools.items[0].address,60,controller.signal)).items:[];if(active.current===controller&&!controller.signal.aborted)setData({state:"ready",data:{pools:pools.items,tokens:tokens.items,events:events.items,analytics,prices:prices.items,twap:twap.items,fees:fees.items,candles,observedAt},stale:false})}catch(error){if(active.current===controller&&!controller.signal.aborted)setData({state:"error",message:error instanceof Error&&error.message?error.message:"DEX service unavailable"})}finally{if(active.current===controller)active.current=null}})()},[]);
 useEffect(()=>{load();const timer=window.setInterval(()=>{if(!active.current)load()},10_000);return()=>{window.clearInterval(timer);active.current?.abort();active.current=null}},[load]);
 useEffect(()=>{const reconnect=()=>load();window.addEventListener("online",reconnect);return()=>window.removeEventListener("online",reconnect)},[load]);
 return {data,retry:load};
}
