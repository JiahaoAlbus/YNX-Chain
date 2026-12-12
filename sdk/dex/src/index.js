const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const NATIVE_ASSET = /^(YNXT|[a-z][a-z0-9-]{2,31})$/;
const NATIVE_POOL = /^dex_[a-z0-9][a-z0-9_-]{2,59}$/;
const NATIVE_ACCOUNT = /^ynx1[0-9a-z]{20,80}$/;
const INTEGER = /^-?[0-9]{1,78}$/;
const MAX_HOPS = 4;
const BPS = 10_000n;
const MAX_EVM_UINT = (1n << 256n) - 1n;

export class DexSdkError extends Error {
  constructor(code, message) { super(message); this.name = "DexSdkError"; this.code = code; }
}

export function parseToken(value) {
  exactObject(value, ["address", "chainId", "decimals", "name", "symbol", "verified"]);
  if ((!ADDRESS.test(value.address) && !NATIVE_ASSET.test(value.address)) || value.chainId !== 6423 || !Number.isInteger(value.decimals) || value.decimals < 0 || value.decimals > 36) fail("INVALID_TOKEN", "invalid token identity");
  if (!bounded(value.name, 1, 80) || !bounded(value.symbol, 1, 16) || typeof value.verified !== "boolean") fail("INVALID_TOKEN", "invalid token metadata");
  return Object.freeze({ ...value, address: normalizeIdentifier(value.address) });
}

export function parsePool(value) {
  exactObject(value, ["address", "feeBps", "reserve0", "reserve1", "token0", "token1", "updatedAt"]);
  const native = NATIVE_POOL.test(value.address);
  if ((!ADDRESS.test(value.address) && !native) || !Number.isInteger(value.feeBps) || value.feeBps < (native ? 1 : 0) || value.feeBps > 1000) fail("INVALID_POOL", "invalid pool identity or fee");
  const token0 = parseToken(value.token0);
  const token1 = parseToken(value.token1);
  if (native ? (!NATIVE_ASSET.test(value.token0.address) || !NATIVE_ASSET.test(value.token1.address)) : (!ADDRESS.test(value.token0.address) || !ADDRESS.test(value.token1.address))) fail("INVALID_POOL", "pool and asset execution domains differ");
  if (token0.address === token1.address) fail("INVALID_POOL", "pool tokens must be distinct");
  const reserve0 = positiveBigInt(value.reserve0, true);
  const reserve1 = positiveBigInt(value.reserve1, true);
  const updatedAt = new Date(value.updatedAt);
  if (!Number.isFinite(updatedAt.valueOf())) fail("INVALID_POOL", "invalid pool timestamp");
  return Object.freeze({ ...value, address: normalizeIdentifier(value.address), token0, token1, reserve0, reserve1, updatedAt: updatedAt.toISOString() });
}

export function parsePosition(value) {
  exactObject(value, ["account", "addedToken0", "addedToken1", "netLpAmount", "pool", "removedToken0", "removedToken1"]);
  if ((!NATIVE_ACCOUNT.test(value.account) && !ADDRESS.test(value.account)) || (!ADDRESS.test(value.pool) && !NATIVE_POOL.test(value.pool))) fail("INVALID_POSITION", "invalid position identity");
  for (const field of ["netLpAmount", "addedToken0", "addedToken1", "removedToken0", "removedToken1"]) if (!INTEGER.test(value[field])) fail("INVALID_POSITION", "invalid position amount");
  return Object.freeze({ ...value, account: value.account.toLowerCase(), pool: value.pool.toLowerCase() });
}

export function parseSpotPrice(value) {
  exactObject(value, ["pool", "price0Denominator", "price0Numerator", "price1Denominator", "price1Numerator", "token0", "token1", "updatedBlock"]);
  if (!validMarketIdentity(value.pool,value.token0,value.token1) || !Number.isSafeInteger(value.updatedBlock) || value.updatedBlock<1) fail("INVALID_PRICE", "invalid price identity");
  for (const field of ["price0Denominator","price0Numerator","price1Denominator","price1Numerator"]) positiveBigInt(value[field]);
  return Object.freeze({ ...value, pool:value.pool.toLowerCase(),token0:value.token0.toLowerCase(),token1:value.token1.toLowerCase() });
}

export function parseTWAP(value) {
  exactObject(value,["fromBlock","intervalSeconds","pool","price0AverageX112","price1AverageX112","toBlock","token0","token1"]);
  if (!validMarketIdentity(value.pool,value.token0,value.token1) || !Number.isSafeInteger(value.fromBlock) || !Number.isSafeInteger(value.toBlock) || value.fromBlock<1 || value.toBlock<=value.fromBlock || !Number.isSafeInteger(value.intervalSeconds) || value.intervalSeconds<1) fail("INVALID_TWAP","invalid TWAP identity or interval");
  positiveBigInt(value.price0AverageX112,true);positiveBigInt(value.price1AverageX112,true);return Object.freeze({...value,pool:value.pool.toLowerCase(),token0:value.token0.toLowerCase(),token1:value.token1.toLowerCase()});
}

export function parseFeeSummary(value) {
  exactObject(value,["claimedFee0","claimedFee1","pool","swapFee0","swapFee1","token0","token1"]);if(!validMarketIdentity(value.pool,value.token0,value.token1))fail("INVALID_FEES","invalid fee identity");for(const field of ["claimedFee0","claimedFee1","swapFee0","swapFee1"])positiveBigInt(value[field],true);return Object.freeze({...value,pool:normalizeIdentifier(value.pool),token0:normalizeIdentifier(value.token0),token1:normalizeIdentifier(value.token1)});
}

export function amountOut(amountIn, reserveIn, reserveOut, feeBps = 30) {
  amountIn = evmUint(positiveBigInt(amountIn));
  reserveIn = evmUint(positiveBigInt(reserveIn));
  reserveOut = evmUint(positiveBigInt(reserveOut));
  validateFee(feeBps);
  const adjusted = evmUint(amountIn * (BPS - BigInt(feeBps)));
  const numerator = evmUint(adjusted * reserveOut);
  const denominator = evmUint(evmUint(reserveIn * BPS) + adjusted);
  const output = numerator / denominator;
  if (output <= 0n || output >= reserveOut) fail("INSUFFICIENT_LIQUIDITY", "quote has no executable output");
  return output;
}

export function amountIn(amountOutValue, reserveIn, reserveOut, feeBps = 30) {
  const output = evmUint(positiveBigInt(amountOutValue));
  reserveIn = evmUint(positiveBigInt(reserveIn));
  reserveOut = evmUint(positiveBigInt(reserveOut));
  validateFee(feeBps);
  if (output >= reserveOut) fail("INSUFFICIENT_LIQUIDITY", "requested output consumes reserve");
  const numerator = evmUint(evmUint(reserveIn * output) * BPS);
  const denominator = evmUint((reserveOut - output) * (BPS - BigInt(feeBps)));
  return evmUint(numerator / denominator + 1n);
}

export function quoteExactInput({ amountIn: input, tokenIn, tokenOut, pools, maxHops = MAX_HOPS, now = new Date() }) {
  const routes = enumerateRoutes(tokenIn, tokenOut, pools, maxHops);
  if (routes.length === 0) fail("NO_ROUTE", "no supported route");
  const start = positiveBigInt(input);
  const quoted = viableRoutes(routes, (route) => quoteRouteExactInput(start, route, tokenIn, now));
  quoted.sort((a, b) => a.amountOut === b.amountOut ? routeKey(a).localeCompare(routeKey(b)) : a.amountOut > b.amountOut ? -1 : 1);
  return Object.freeze(quoted[0]);
}

export function quoteExactOutput({ amountOut: output, tokenIn, tokenOut, pools, maxHops = MAX_HOPS, now = new Date() }) {
  const routes = enumerateRoutes(tokenIn, tokenOut, pools, maxHops);
  if (routes.length === 0) fail("NO_ROUTE", "no supported route");
  const target = positiveBigInt(output);
  const quoted = viableRoutes(routes, (route) => quoteRouteExactOutput(target, route, tokenOut, now));
  quoted.sort((a, b) => a.amountIn === b.amountIn ? routeKey(a).localeCompare(routeKey(b)) : a.amountIn < b.amountIn ? -1 : 1);
  return Object.freeze(quoted[0]);
}

export function minimumOutput(amount, slippageBps) {
  validateSlippage(slippageBps);
  return positiveBigInt(amount) * (BPS - BigInt(slippageBps)) / BPS;
}

export function maximumInput(amount, slippageBps) {
  validateSlippage(slippageBps);
  const input = positiveBigInt(amount);
  return (input * (BPS + BigInt(slippageBps)) + BPS - 1n) / BPS;
}

export function priceImpactBps(quote) {
  let expected = quote.amountIn;
  for (const step of quote.steps) expected = expected * step.reserveOut / step.reserveIn;
  if (expected === 0n) return 0;
  return Number((expected > quote.amountOut ? (expected - quote.amountOut) * BPS / expected : 0n));
}

export function buildSwapExactInputTx({ router, quote, recipient, slippageBps, deadline, chainId = 6423 }) {
  validateTxCommon(router, recipient, deadline, chainId);
  validateEVMQuote(quote, "exact-input");
  const minimum = minimumOutput(quote.amountOut, slippageBps);
  if (minimum === 0n) fail("INVALID_TRANSACTION", "minimum output rounds to zero");
  return Object.freeze({
    chainId,
    to: router.toLowerCase(),
    functionName: "swapExactInput",
    args: [quote.amountIn.toString(), minimum.toString(), quote.path, recipient.toLowerCase(), deadline],
    value: "0",
  });
}

export function buildSwapExactOutputTx({ router, quote, recipient, slippageBps, deadline, chainId = 6423 }) {
  validateTxCommon(router, recipient, deadline, chainId);
  validateEVMQuote(quote, "exact-output");
  const maximum = evmUint(maximumInput(quote.amountIn, slippageBps));
  return Object.freeze({
    chainId,
    to: router.toLowerCase(),
    functionName: "swapExactOutput",
    args: [quote.amountOut.toString(), maximum.toString(), quote.path, recipient.toLowerCase(), deadline],
    value: "0",
  });
}

export function buildAddLiquidityTx({ router, tokenA, tokenB, amountA, amountB, recipient, deadline, chainId = 6423 }) {
  validateTxCommon(router, recipient, deadline, chainId);
  for (const token of [tokenA, tokenB]) if (!ADDRESS.test(token)) fail("INVALID_TOKEN", "invalid token address");
  return Object.freeze({ chainId, to: router.toLowerCase(), functionName: "addLiquidity", args: [tokenA.toLowerCase(), tokenB.toLowerCase(), evmUint(positiveBigInt(amountA)).toString(), evmUint(positiveBigInt(amountB)).toString(), recipient.toLowerCase(), deadline], value: "0" });
}

export function buildRemoveLiquidityTx({ router, tokenA, tokenB, liquidity, amountAMin, amountBMin, recipient, deadline, chainId = 6423 }) {
  validateTxCommon(router, recipient, deadline, chainId);
  for (const token of [tokenA, tokenB]) if (!ADDRESS.test(token)) fail("INVALID_TOKEN", "invalid token address");
  return Object.freeze({ chainId, to: router.toLowerCase(), functionName: "removeLiquidity", args: [tokenA.toLowerCase(), tokenB.toLowerCase(), evmUint(positiveBigInt(liquidity)).toString(), evmUint(positiveBigInt(amountAMin, true)).toString(), evmUint(positiveBigInt(amountBMin, true)).toString(), recipient.toLowerCase(), deadline], value: "0" });
}

export function assertFreshQuote(quote, { now = new Date(), maxAgeMs = 15_000 } = {}) {
  if (!quote || typeof quote.quotedAt !== "string" || !(now instanceof Date) || !Number.isFinite(now.valueOf())) fail("STALE_QUOTE", "quote time is invalid");
  const timestamp = new Date(quote.quotedAt);
  if (!Number.isFinite(timestamp.valueOf()) || timestamp.toISOString() !== quote.quotedAt) fail("STALE_QUOTE", "quote time is invalid");
  const age = now.valueOf() - timestamp.valueOf();
  if (!Number.isSafeInteger(maxAgeMs) || maxAgeMs < 1 || !Number.isFinite(age) || age < 0 || age > maxAgeMs) fail("STALE_QUOTE", "quote is stale or from the future");
  return quote;
}

// Checks self-consistency only. It does not authenticate a pool, router,
// source or user approval and never signs or submits a transaction.
function validateEVMQuote(quote, kind) {
  assertFreshQuote(quote);
  if (quote.kind !== kind || !Array.isArray(quote.path) || !Array.isArray(quote.steps) || quote.steps.length < 1 || quote.steps.length > MAX_HOPS || quote.path.length !== quote.steps.length + 1 || quote.path.some(address => typeof address !== "string" || !ADDRESS.test(address))) fail("INVALID_TRANSACTION", "quote path or kind is invalid for EVM");
  const path = quote.path.map(address => address.toLowerCase());
  if (new Set(path).size !== path.length) fail("INVALID_TRANSACTION", "quote path repeats an asset");
  const seenPools = new Set();
  let prior = positiveBigInt(quote.amountIn);
  for (let i = 0; i < quote.steps.length; i++) {
    const step = quote.steps[i];
    if (!step || typeof step.pool !== "string" || !ADDRESS.test(step.pool) || typeof step.tokenIn !== "string" || typeof step.tokenOut !== "string" || step.tokenIn.toLowerCase() !== path[i] || step.tokenOut.toLowerCase() !== path[i+1] || seenPools.has(step.pool.toLowerCase())) fail("INVALID_TRANSACTION", "quote step identity is invalid");
    seenPools.add(step.pool.toLowerCase());
    const input = positiveBigInt(step.amountIn), output = positiveBigInt(step.amountOut);
    if (input !== prior) fail("INVALID_TRANSACTION", "quote steps are not connected");
    const expected = kind === "exact-input" ? amountOut(input, step.reserveIn, step.reserveOut, step.feeBps) : amountIn(output, step.reserveIn, step.reserveOut, step.feeBps);
    if ((kind === "exact-input" ? output : input) !== expected) fail("INVALID_TRANSACTION", "quote amount differs from its EVM reserves");
    prior = output;
  }
  if (prior !== positiveBigInt(quote.amountOut)) fail("INVALID_TRANSACTION", "quote output differs from final step");
}

function quoteRouteExactInput(input, route, tokenIn, now) {
  let current = tokenIn.toLowerCase();
  let value = input;
  const path = [current];
  const steps = [];
  for (const pool of route) {
    const zeroForOne = pool.token0.address === current;
    const next = zeroForOne ? pool.token1.address : pool.token0.address;
    const reserveIn = zeroForOne ? pool.reserve0 : pool.reserve1;
    const reserveOut = zeroForOne ? pool.reserve1 : pool.reserve0;
    const output = NATIVE_POOL.test(pool.address) ? nativeAmountOut(value, reserveIn, reserveOut, pool.feeBps) : amountOut(value, reserveIn, reserveOut, pool.feeBps);
    steps.push(Object.freeze({ pool: pool.address, tokenIn: current, tokenOut: next, amountIn: value, amountOut: output, reserveIn, reserveOut, feeBps: pool.feeBps }));
    value = output;
    current = next;
    path.push(next);
  }
  return { kind: "exact-input", amountIn: input, amountOut: value, path: Object.freeze(path), steps: Object.freeze(steps), quotedAt: now.toISOString() };
}

function quoteRouteExactOutput(output, route, tokenOut, now) {
  let current = tokenOut.toLowerCase();
  let value = output;
  const reversedPath = [current];
  const reversedSteps = [];
  for (let i = route.length - 1; i >= 0; i--) {
    const pool = route[i];
    const zeroForOne = pool.token1.address === current;
    const previous = zeroForOne ? pool.token0.address : pool.token1.address;
    const reserveIn = zeroForOne ? pool.reserve0 : pool.reserve1;
    const reserveOut = zeroForOne ? pool.reserve1 : pool.reserve0;
    const input = NATIVE_POOL.test(pool.address) ? nativeAmountIn(value, reserveIn, reserveOut, pool.feeBps) : amountIn(value, reserveIn, reserveOut, pool.feeBps);
    reversedSteps.push(Object.freeze({ pool: pool.address, tokenIn: previous, tokenOut: current, amountIn: input, amountOut: value, reserveIn, reserveOut, feeBps: pool.feeBps }));
    value = input;
    current = previous;
    reversedPath.push(previous);
  }
  return { kind: "exact-output", amountIn: value, amountOut: output, path: Object.freeze(reversedPath.reverse()), steps: Object.freeze(reversedSteps.reverse()), quotedAt: now.toISOString() };
}

function enumerateRoutes(tokenIn, tokenOut, rawPools, maxHops) {
  if ((!ADDRESS.test(tokenIn) && !NATIVE_ASSET.test(tokenIn)) || (!ADDRESS.test(tokenOut) && !NATIVE_ASSET.test(tokenOut)) || normalizeIdentifier(tokenIn) === normalizeIdentifier(tokenOut)) fail("INVALID_ROUTE", "invalid route endpoints");
  if (!Number.isInteger(maxHops) || maxHops < 1 || maxHops > MAX_HOPS) fail("INVALID_ROUTE", "max hops must be 1..4");
  const pools = rawPools.map(parsePool).filter((pool) => pool.reserve0 > 0n && pool.reserve1 > 0n);
  const target = normalizeIdentifier(tokenOut);
  const routes = [];
  const walk = (current, route, seenTokens) => {
    if (route.length >= maxHops) return;
    for (const pool of pools) {
      if (route.some((item) => item.address === pool.address)) continue;
      let next;
      if (pool.token0.address === current) next = pool.token1.address;
      else if (pool.token1.address === current) next = pool.token0.address;
      else continue;
      if (seenTokens.has(next)) continue;
      const candidate = [...route, pool];
      if (next === target) routes.push(candidate);
      else walk(next, candidate, new Set([...seenTokens, next]));
    }
  };
  const start = normalizeIdentifier(tokenIn);
  walk(start, [], new Set([start]));
  return routes;
}

function routeKey(quote) { return quote.steps.map((step) => step.pool).join(":"); }
function evmUint(value) { if (value < 0n || value > MAX_EVM_UINT) fail("INVALID_AMOUNT", "EVM integer arithmetic overflows uint256"); return value; }
const MAX_NATIVE_INT = (1n << 63n) - 1n;
function nativeAmountOut(input, reserveIn, reserveOut, feeBps) {
  if (input > MAX_NATIVE_INT || reserveIn > MAX_NATIVE_INT || reserveOut > MAX_NATIVE_INT) fail("INSUFFICIENT_LIQUIDITY", "native amount exceeds chain integer bounds");
  const effective = input * (BPS - BigInt(feeBps)) / BPS;
  if (effective === 0n || reserveIn + input > MAX_NATIVE_INT) fail("INSUFFICIENT_LIQUIDITY", "native input is not executable");
  const output = reserveOut * effective / (reserveIn + effective);
  if (output === 0n || output >= reserveOut) fail("INSUFFICIENT_LIQUIDITY", "quote has no executable output");
  return output;
}
function nativeAmountIn(output, reserveIn, reserveOut, feeBps) {
  if (output > MAX_NATIVE_INT || reserveIn > MAX_NATIVE_INT || reserveOut > MAX_NATIVE_INT || output >= reserveOut) fail("INSUFFICIENT_LIQUIDITY", "native output is not executable");
  const denominator = reserveOut - output;
  const effective = (reserveIn * output + denominator - 1n) / denominator;
  const feeFactor = BPS - BigInt(feeBps);
  const input = (effective * BPS + feeFactor - 1n) / feeFactor;
  if (effective > MAX_NATIVE_INT || input > MAX_NATIVE_INT || reserveIn + input > MAX_NATIVE_INT) fail("INSUFFICIENT_LIQUIDITY", "native amount exceeds chain integer bounds");
  return input;
}
function viableRoutes(routes, quote) {
  const values = [];
  for (const route of routes) {
    try { values.push(quote(route)); }
    catch (error) { if (!(error instanceof DexSdkError) || error.code !== "INSUFFICIENT_LIQUIDITY") throw error; }
  }
  if (values.length === 0) fail("INSUFFICIENT_LIQUIDITY", "no route can execute this amount");
  return values;
}
function normalizeIdentifier(value) { return value.toLowerCase(); }
function validMarketIdentity(pool, token0, token1) { return (ADDRESS.test(pool) || NATIVE_POOL.test(pool)) && (ADDRESS.test(token0) || NATIVE_ASSET.test(token0)) && (ADDRESS.test(token1) || NATIVE_ASSET.test(token1)); }
function validateFee(value) { if (!Number.isInteger(value) || value < 0 || value > 1000) fail("INVALID_FEE", "fee must be 0..1000 bps"); }
function validateSlippage(value) { if (!Number.isInteger(value) || value < 1 || value > 5_000) fail("INVALID_SLIPPAGE", "slippage must be 1..5000 bps"); }
function validateTxCommon(router, recipient, deadline, chainId) {
  if (!ADDRESS.test(router) || !ADDRESS.test(recipient) || chainId !== 6423) fail("INVALID_TRANSACTION", "invalid router, recipient, or chain");
  if (!Number.isInteger(deadline) || deadline <= Math.floor(Date.now() / 1000) || deadline > Math.floor(Date.now() / 1000) + 3600) fail("INVALID_DEADLINE", "deadline must be within one hour");
}
function positiveBigInt(value, allowZero = false) {
  let result;
  try { result = typeof value === "bigint" ? value : BigInt(value); } catch { fail("INVALID_AMOUNT", "amount is not an integer"); }
  if (result < 0n || (!allowZero && result === 0n)) fail("INVALID_AMOUNT", "amount must be positive");
  return result;
}
function exactObject(value, keys) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).sort().join("|") !== [...keys].sort().join("|")) fail("INVALID_SCHEMA", "unknown or missing fields");
}
function bounded(value, min, max) { return typeof value === "string" && value.length >= min && value.length <= max; }
function fail(code, message) { throw new DexSdkError(code, message); }

export { MAX_HOPS };
