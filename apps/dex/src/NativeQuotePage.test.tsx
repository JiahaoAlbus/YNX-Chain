import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, it, expect, vi } from "vitest";
import App from "./App";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("shows the native chain's rounded quote in the actual swap page", async () => {
  location.hash = "";
  localStorage.clear();
  const json = (value: unknown) => Promise.resolve({ok:true,json:()=>Promise.resolve(value)}) as Promise<Response>;
  vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
    const path = String(input);
    if (path.includes("/v1/tokens")) return json({items:[
      {chainId:6423,address:"YNXT",symbol:"YNXT",name:"YNX",decimals:0,standard:"YNX-NATIVE",reviewStatus:"observed-unverified-chain-native-testnet"},
      {chainId:6423,address:"test-asset",symbol:"T",name:"Test",decimals:0,standard:"YNX-NATIVE",reviewStatus:"observed-unverified-chain-native-testnet"},
    ],source:"test",chainId:6423,mainnet:false});
    if (path.includes("/v1/pools")) return json({items:[{address:"dex_test",token0:"YNXT",token1:"test-asset",reserve0:"10000",reserve1:"20000",feeBps:30,contractVersion:"ynx-native-dex-cpmm-v1",updatedBlock:12,updatedAt:"2026-01-01T00:00:00Z"}],source:"test"});
    if (path.includes("/v1/analytics")) return json({source:"test",indexedEvents:0,pools:1,swaps:0,liquidityEvents:0,latestBlock:12});
    return json({items:[],source:"test"});
  }));
  render(<App />);
  await waitFor(() => expect(screen.getByLabelText("You pay token")).toHaveValue("ynxt"));
  expect(screen.getByText(/Native token and pool data are an unverified observation/i)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("You pay amount"), {target:{value:"2"}});
  await waitFor(() => expect(screen.getByLabelText("You receive amount")).toHaveValue("1"));
  expect(screen.getByText(/too small to set a positive minimum received/i)).toBeInTheDocument();
  expect(screen.getByRole("button",{name:"Review swap"})).toBeDisabled();
  fireEvent.change(screen.getByLabelText("You pay amount"), {target:{value:"1000"}});
  await waitFor(() => expect(screen.getByLabelText("You receive amount")).toHaveValue("1813"));
  expect(screen.getByRole("button",{name:"Review swap"})).toBeEnabled();
  fireEvent.click(screen.getByRole("button",{name:"Review swap"}));
  expect(screen.getByText(/candidate chain rules; Wallet must verify/i)).toBeInTheDocument();
  expect(screen.getByText(/deployed integration is not yet verified/i)).toBeInTheDocument();
});
