import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CentralWalletSession } from "@ynx-chain/wallet-auth";
import { PositionsPage } from "./App";
import { dexApi } from "./api";
import { catalogs } from "./i18n";
import * as wallet from "./wallet";

const session = (account: string) => ({ account }) as CentralWalletSession;
const row = (account: string, amount: string) => ({ account, pool: "dex_test", shares:amount });
const result = (account:string,amount:string) => ({account,items:[row(account,amount)],source:"unverified native pool observation",historyComplete:false as const});

describe("position view session isolation", () => {
  afterEach(() => vi.restoreAllMocks());
  it("hides the prior actor's already loaded rows as soon as the session changes", async () => {
    vi.spyOn(wallet, "positionsProof").mockResolvedValue("proof");
    vi.spyOn(dexApi, "lpBalances").mockImplementation((_proof, account) => account === "ynx1old" ? Promise.resolve(result(account,"12345")) : new Promise(() => {}));
    const { rerender } = render(<PositionsPage session={session("ynx1old")} t={catalogs.en} connect={() => {}}/>);
    expect(await screen.findByText("12345")).toBeInTheDocument();
    rerender(<PositionsPage session={session("ynx1new")} t={catalogs.en} connect={() => {}}/>);
    expect(screen.queryByText("12345")).not.toBeInTheDocument();
  });
  it("ignores an old actor's late response even when the supplier ignores cancellation", async () => {
    vi.spyOn(wallet, "positionsProof").mockResolvedValue("proof");
    let finishOld!: (value: ReturnType<typeof result>) => void;
    vi.spyOn(dexApi, "lpBalances").mockImplementation((_proof, account) => account === "ynx1old" ? new Promise(resolve => { finishOld = resolve; }) : Promise.resolve(result(account,"67890")));
    const { rerender } = render(<PositionsPage session={session("ynx1old")} t={catalogs.en} connect={() => {}}/>);
    await waitFor(() => expect(finishOld).toBeTypeOf("function"));
    rerender(<PositionsPage session={session("ynx1new")} t={catalogs.en} connect={() => {}}/>);
    expect(await screen.findByText("67890")).toBeInTheDocument();
    await act(async () => { finishOld(result("ynx1old","12345")); });
    expect(screen.queryByText("12345")).not.toBeInTheDocument();
    expect(screen.getByText("67890")).toBeInTheDocument();
  });
});
