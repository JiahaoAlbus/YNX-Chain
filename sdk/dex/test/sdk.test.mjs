import assert from "node:assert/strict";
import test from "node:test";
import {
  DexSdkError, amountIn, amountOut, assertFreshQuote, buildSwapExactInputTx, buildSwapExactOutputTx, buildAddLiquidityTx,
  maximumInput, minimumOutput, parsePool, quoteExactInput, quoteExactOutput,
  parseFeeSummary, parsePosition, parseSpotPrice, parseTWAP, priceImpactBps,
} from "../src/index.js";

const address = (value) => `0x${value.toString(16).padStart(40, "0")}`;
const token = (value, symbol) => ({ address: address(value), chainId: 6423, decimals: 18, name: `Token ${symbol}`, symbol, verified: true });
const A = token(1, "A"); const B = token(2, "B"); const C = token(3, "C");
const pool = (value, token0, token1, reserve0, reserve1) => ({ address: address(value), feeBps: 30, reserve0: String(reserve0), reserve1: String(reserve1), token0, token1, updatedAt: "2026-07-18T06:00:00.000Z" });
const pools = [pool(11, A, B, 1_000_000n, 1_000_000n), pool(12, B, C, 1_000_000n, 2_000_000n), pool(13, A, C, 1_000_000n, 1_500_000n)];
const now = new Date("2026-07-18T06:00:05.000Z");

test("exact-input routing chooses the best deterministic route", () => {
  const quote = quoteExactInput({ amountIn: 10_000n, tokenIn: A.address, tokenOut: C.address, pools, now });
  assert.deepEqual(quote.path, [A.address, B.address, C.address]);
  assert(quote.amountOut > 0n);
  const spot=(10_000n*1_000_000n/1_000_000n)*2_000_000n/1_000_000n;assert.equal(priceImpactBps(quote),Number((spot-quote.amountOut)*10_000n/spot));
  assert.equal(assertFreshQuote(quote, { now: new Date("2026-07-18T06:00:10.000Z") }), quote);
});

test("exact-output routing minimizes required input", () => {
  const quote = quoteExactOutput({ amountOut: 10_000n, tokenIn: A.address, tokenOut: C.address, pools, now });
  assert(quote.amountIn > 0n);
  assert.equal(quote.amountOut, 10_000n);
});

test("authoritative chain-native asset and pool identifiers quote deterministically", () => {
  const ynxt={address:"YNXT",chainId:6423,decimals:0,name:"YNX Testnet",symbol:"YNXT",verified:true};
  const yusdt={address:"ynx-usd-test",chainId:6423,decimals:6,name:"YNX USD Test Asset",symbol:"YUSDT",verified:true};
  const nativePool={address:"dex_ynxt_yusdt",feeBps:30,reserve0:"100000",reserve1:"200000",token0:ynxt,token1:yusdt,updatedAt:now.toISOString()};
  const quote=quoteExactInput({amountIn:1000n,tokenIn:"YNXT",tokenOut:"ynx-usd-test",pools:[nativePool],now});
  assert.deepEqual(quote.path,["ynxt","ynx-usd-test"]);
  assert(quote.amountOut>0n);
  assert.equal(quote.steps[0].pool,"dex_ynxt_yusdt");
});

test("native and EVM routes use their own exact integer rounding", () => {
  const ynxt={address:"YNXT",chainId:6423,decimals:0,name:"YNX",symbol:"YNXT",verified:true};
  const asset={address:"test-asset",chainId:6423,decimals:0,name:"Test",symbol:"T",verified:true};
  const native={address:"dex_test",feeBps:30,reserve0:"10000",reserve1:"20000",token0:ynxt,token1:asset,updatedAt:now.toISOString()};
  assert.equal(quoteExactInput({amountIn:2n,tokenIn:"YNXT",tokenOut:"test-asset",pools:[native],now}).amountOut,1n);
  assert.equal(quoteExactOutput({amountOut:1n,tokenIn:"YNXT",tokenOut:"test-asset",pools:[native],now}).amountIn,2n);
  assert.equal(amountOut(2n,10000n,20000n,30),3n);
  assert.equal(amountIn(1n,10000n,20000n,30),1n);
  assert.throws(()=>quoteExactInput({amountIn:1n,tokenIn:"YNXT",tokenOut:"test-asset",pools:[native],now}), error=>error.code==="INSUFFICIENT_LIQUIDITY");
  assert.throws(()=>parsePool({...native,token1:B}), error=>error.code==="INVALID_POOL");
  assert.throws(()=>parsePool({...pools[0],token1:asset}), error=>error.code==="INVALID_POOL");
  assert.equal(parsePool({...pools[0],feeBps:0}).feeBps,0);
  assert.throws(()=>parsePool({...native,feeBps:0}), error=>error.code==="INVALID_POOL");
  const boundary={...native,reserve0:"9223372036854775806"};
  assert.throws(()=>quoteExactInput({amountIn:2n,tokenIn:"YNXT",tokenOut:"test-asset",pools:[boundary],now}), error=>error.code==="INSUFFICIENT_LIQUIDITY");
});

test("an unexecutable route does not hide a valid alternative", () => {
  const thin=pool(14,A,B,10_000_000n,1n), usable=pool(15,A,B,100n,1000n);
  const quote=quoteExactInput({amountIn:2n,tokenIn:A.address,tokenOut:B.address,pools:[thin,usable],now});
  assert.equal(quote.steps[0].pool,usable.address);
});

test("slippage and transaction builder preserve fail-closed bounds", () => {
  assert.equal(minimumOutput(10_000n, 50), 9_950n);
  assert.equal(maximumInput(10_000n, 50), 10_050n);
  const quote = quoteExactInput({ amountIn: 1_000n, tokenIn: A.address, tokenOut: B.address, pools, now: new Date() });
  const tx = buildSwapExactInputTx({ router: address(99), quote, recipient: address(100), slippageBps: 50, deadline: Math.floor(Date.now() / 1000) + 300 });
  assert.equal(tx.chainId, 6423);
  assert.equal(tx.functionName, "swapExactInput");
  assert.equal(tx.args[1], minimumOutput(quote.amountOut, 50).toString());
});

test("EVM transaction construction rejects stale, mixed-domain and altered quote data", () => {
  const options={router:address(99),recipient:address(100),slippageBps:50,deadline:Math.floor(Date.now()/1000)+300};
  const quote=quoteExactInput({amountIn:1000n,tokenIn:A.address,tokenOut:B.address,pools,now:new Date()});
  const outputQuote=quoteExactOutput({amountOut:1000n,tokenIn:A.address,tokenOut:B.address,pools,now:new Date()});
  assert.equal(buildSwapExactOutputTx({...options,quote:outputQuote}).functionName,"swapExactOutput");
  for(const bad of [
    {...quote,quotedAt:"not-a-time"}, {...quote,quotedAt:"2020-01-01T00:00:00.000Z"},
    {...quote,kind:"exact-output"}, {...quote,path:[A.address,A.address]},
    {...quote,amountOut:quote.amountOut+1n},
    {...quote,steps:[{...quote.steps[0],amountOut:quote.steps[0].amountOut+1n}]},
    {...quote,steps:[{...quote.steps[0],pool:"dex_test"}]},
  ]) assert.throws(()=>buildSwapExactInputTx({...options,quote:bad}));
  assert.throws(()=>assertFreshQuote({...quote,quotedAt:"invalid"}),error=>error.code==="STALE_QUOTE");
  assert.throws(()=>assertFreshQuote(quote,{now:new Date("invalid")}),error=>error.code==="STALE_QUOTE");
  const tinyPool=pool(16,A,B,10000n,10000n);
  const tiny=quoteExactInput({amountIn:2n,tokenIn:A.address,tokenOut:B.address,pools:[tinyPool],now:new Date()});
  assert.equal(tiny.amountOut,1n);
  assert.throws(()=>buildSwapExactInputTx({...options,quote:tiny}),error=>error.code==="INVALID_TRANSACTION");
});

test("EVM arithmetic rejects uint256 inputs and intermediates the contract cannot represent",()=>{
 const max=(1n<<256n)-1n;
 assert.throws(()=>amountOut(max+1n,100n,100n),error=>error.code==="INVALID_AMOUNT");
 assert.throws(()=>amountOut(max,100n,100n),error=>error.code==="INVALID_AMOUNT");
 assert.throws(()=>amountOut(2n,100n,max),error=>error.code==="INVALID_AMOUNT");
 assert.throws(()=>amountIn(2n,max,100n),error=>error.code==="INVALID_AMOUNT");
 assert.throws(()=>buildAddLiquidityTx({router:address(99),tokenA:A.address,tokenB:B.address,amountA:max+1n,amountB:1n,recipient:address(100),deadline:Math.floor(Date.now()/1000)+300}),error=>error.code==="INVALID_AMOUNT");
});

test("constant-product rounding never drains reserves across deterministic property vectors", () => {
  for (let i = 1n; i <= 500n; i++) {
    const reserveIn = 10_000n + i * 97n;
    const reserveOut = 20_000n + i * 193n;
    const input = i * 13n;
    const output = amountOut(input, reserveIn, reserveOut);
    assert(output > 0n && output < reserveOut);
    const required = amountIn(output, reserveIn, reserveOut);
    assert(required <= input);
    assert((reserveIn + input) * (reserveOut - output) >= reserveIn * reserveOut);
  }
});

test("schema, stale, unsupported and liquidity errors are explicit", () => {
  assert.throws(() => parsePool({ ...pools[0], unknown: true }), (error) => error instanceof DexSdkError && error.code === "INVALID_SCHEMA");
  assert.throws(() => quoteExactInput({ amountIn: 1n, tokenIn: A.address, tokenOut: address(999), pools, now }), (error) => error.code === "NO_ROUTE");
  const quote = quoteExactInput({ amountIn: 1_000n, tokenIn: A.address, tokenOut: B.address, pools, now });
  assert.throws(() => assertFreshQuote(quote, { now: new Date("2026-07-18T06:01:00.000Z") }), (error) => error.code === "STALE_QUOTE");
  assert.throws(() => amountOut(1n, 0n, 1n), (error) => error.code === "INVALID_AMOUNT");
});

test("position, raw price, TWAP and fee API schemas reject substitutions",()=>{
 const position=parsePosition({account:"ynx1abcdefghijklmnopqrstuv",pool:address(11),netLpAmount:"10",addedToken0:"20",addedToken1:"30",removedToken0:"1",removedToken1:"2"});assert.equal(position.pool,address(11));
 const spot=parseSpotPrice({pool:address(11),token0:A.address,token1:B.address,price0Numerator:"2",price0Denominator:"1",price1Numerator:"1",price1Denominator:"2",updatedBlock:10});assert.equal(spot.updatedBlock,10);
 const twap=parseTWAP({pool:address(11),token0:A.address,token1:B.address,price0AverageX112:"100",price1AverageX112:"50",intervalSeconds:60,fromBlock:10,toBlock:12});assert.equal(twap.intervalSeconds,60);
 const fees=parseFeeSummary({pool:address(11),token0:A.address,token1:B.address,swapFee0:"3",swapFee1:"0",claimedFee0:"1",claimedFee1:"0"});assert.equal(fees.swapFee0,"3");
 assert.throws(()=>parsePosition({...position,scope:"admin"}),error=>error.code==="INVALID_SCHEMA");assert.throws(()=>parseTWAP({...twap,toBlock:10}),error=>error.code==="INVALID_TWAP");
});
