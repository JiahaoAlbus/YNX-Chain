import { afterEach, describe, expect, it, vi } from "vitest";
import { dexApi } from "./api";

const token = { chainId: 6423, address: "0x00000000000000000000000000000000000000ab", symbol: "T", name: "Test", decimals: 18, standard: "ERC-20", reviewStatus: "owner-reviewed-testnet" };
const reply = (body: unknown) => vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => body }));
const envelope = (items: unknown[]) => ({ items, source: "test", chainId: 6423, mainnet: false });

describe("DEX token response boundary", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("accepts structurally valid testnet token metadata", async () => {
    reply(envelope([token, { chainId: 6423, address: "YNXT", symbol: "YNXT", name: "YNX Testnet", decimals: 0, standard: "YNX-NATIVE", reviewStatus: "observed-unverified-chain-native-testnet" }]));
    expect((await dexApi.tokens()).items).toHaveLength(2);
  });
  it.each([
    null, {}, { ...envelope([]), mainnet: true }, { ...envelope([]), chainId: 1 },
    envelope([{ ...token, reviewStatus: "unreviewed" }]),
    envelope([{ ...token, reviewStatus: "observed-unverified-chain-native-testnet" }]),
    envelope([{ ...token, address: "bad" }]), envelope([{ ...token, decimals: 37 }]),
    envelope([{ ...token, symbol: " T" }]), envelope([null]), envelope([token, { ...token, address: token.address.toUpperCase().replace("0X", "0x"), decimals: 6 }]),
  ])("rejects malformed or unreviewed response %#", async value => {
    reply(value);
    await expect(dexApi.tokens()).rejects.toThrow("DEX token metadata is invalid.");
  });
});

describe("DEX pool response boundary", () => {
  afterEach(() => vi.unstubAllGlobals());
  const pool = { address: "0x0000000000000000000000000000000000000011", token0: "0x0000000000000000000000000000000000000001", token1: "0x0000000000000000000000000000000000000002", reserve0: "0", reserve1: "2000", feeBps: 30, contractVersion: "ynx-dex-cpmm-v1", updatedBlock: 12, updatedAt: "2026-07-18T00:00:00Z" };
  it("accepts well-formed pool records without asserting source authenticity", async () => {
    const native = { ...pool, address: "dex_test", token0: "YNXT", token1: "test-asset", contractVersion: "ynx-native-dex-cpmm-v1" };
    reply({ items: [pool, native], source: "test" });
    expect((await dexApi.pools()).items).toHaveLength(2);
  });
  it.each([
    { ...pool, reserve0: "-1" }, { ...pool, reserve0: "NaN" }, { ...pool, feeBps: 1001 },
    { ...pool, updatedBlock: 0 }, { ...pool, updatedAt: "invalid" },
    { ...pool, token0: pool.token1 }, { ...pool, contractVersion: "unknown" },
  ])("rejects malformed pool %#", async item => {
    reply({ items: [item], source: "test" });
    await expect(dexApi.pools()).rejects.toThrow("DEX pool data is invalid.");
  });
  it("rejects duplicate pool identities", async () => {
    reply({ items: [pool, pool], source: "test" });
    await expect(dexApi.pools()).rejects.toThrow("DEX pool data is invalid.");
  });
});

describe("DEX position response account binding", () => {
  afterEach(() => vi.unstubAllGlobals());
  const account = "ynx1original";
  const row = { account, pool: "dex_test", netLpAmount: "3", addedToken0: "10", addedToken1: "20", removedToken0: "1", removedToken1: "2" };
  it("returns only rows for the connected account", async () => {
    reply({ account, items: [row] });
    expect((await dexApi.positions("proof", account)).items).toEqual([row]);
  });
  it.each([
    { account: "ynx1other", items: [] },
    { account, items: [{ ...row, account: "ynx1other" }] },
    { account, items: [{ ...row, netLpAmount: "not-a-number" }] },
    { account, items: null },
  ])("refuses cross-account or malformed results %#", async value => {
    reply(value);
    await expect(dexApi.positions("proof", account)).rejects.toThrow();
  });
});

describe("DEX observed LP balance boundary",()=>{
  afterEach(()=>vi.unstubAllGlobals());
  const account="ynx1original", row={account,pool:"dex_test",shares:"12"};
  const value={account,items:[row],source:"unverified native pool observation",historyComplete:false};
  it("accepts account-bound observed shares without claiming history",async()=>{reply(value);expect((await dexApi.lpBalances("proof",account)).items).toEqual([row])});
  it.each([
    {...value,account:"ynx1other"},{...value,historyComplete:true},{...value,source:"authenticated"},
    {...value,items:[{...row,account:"ynx1other"}]},{...value,items:[{...row,shares:"-1"}]},
    {...value,items:[{...row,shares:"9223372036854775808"}]},{...value,items:[row,row]},
  ])("rejects substituted or malformed observation %#",async bad=>{reply(bad);await expect(dexApi.lpBalances("proof",account)).rejects.toThrow("DEX LP observation is invalid.")});
});
