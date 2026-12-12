import test from "node:test";
import assert from "node:assert/strict";
import {API} from "./api.ts";

test("quota and account session use bounded native reads and preserve UNKNOWN",async()=>{
  let mode="known";const requests:string[]=[];const bridge={get:async(_id:string,url:string,token:string)=>{requests.push(url);assert.equal(token,"PUBLIC_TOKEN");const session=url.endsWith('/session'),status=mode==='unknown'&&!session?503:mode==='denied'&&!session?403:200,value=session?{schemaVersion:1,account:'PUBLIC_ACCOUNT',product:'cloud',scopes:[],expiresAt:'2099-01-01T00:00:00Z'}:mode==='known'?{usedBytes:5,limitBytes:100}:mode==='unknown'?{outcome:'UNKNOWN'}:{error:'denied'};return {status,encoding:'utf8',headers:{},body:JSON.stringify(value)}},cancel:()=>{}};const api=new API('https://cloud.invalid/api/v1','PUBLIC_TOKEN',bridge),original=globalThis.fetch;globalThis.fetch=async()=>{throw Error('unbounded fetch used')};try{assert.equal((await api.quotaSession()).account,'PUBLIC_ACCOUNT');assert.deepEqual(await api.quota(),{kind:'KNOWN',usedBytes:5,limitBytes:100});mode='unknown';assert.deepEqual(await api.quota(),{kind:'UNKNOWN'});mode='denied';assert.deepEqual(await api.quota(),{kind:'DENIED'});assert.equal(requests.length,4)}finally{globalThis.fetch=original}
});

test("unavailable, oversized, cancelled and ambiguous quota responses never become zero",async()=>{
  const base='https://cloud.invalid/api/v1',token='PUBLIC_TOKEN';let mode='oversize';const bridge={get:async()=>({status:mode==='unknown'?503:200,encoding:'utf8',headers:{},body:mode==='oversize'?' '.repeat(32769):mode==='unknown'?'{"outcome":"UNKNOWN"}':'{"usedBytes":0}'}),cancel:()=>{}};const api=new API(base,token,bridge);assert.deepEqual(await api.quota(),{kind:'UNAVAILABLE'});mode='unknown';await assert.rejects(api.quotaSession(),e=>!!e&&typeof e==='object'&&'quotaUnknown' in e);mode='invalid';assert.deepEqual(await api.quota(),{kind:'UNAVAILABLE'});const controller=new AbortController();controller.abort();assert.deepEqual(await api.quota(controller.signal),{kind:'UNAVAILABLE'});await assert.rejects(new API(base,token,null).quotaSession());
});
