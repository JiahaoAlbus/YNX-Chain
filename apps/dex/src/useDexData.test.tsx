import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dexApi } from "./api";
import { useDexData } from "./useDexData";

describe("DEX data reload ownership", () => {
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it("refreshes periodically and does not keep a ready quote source after an outage", async () => {
    vi.useFakeTimers();
    const list = { items: [], source: "test" };
    vi.spyOn(dexApi, "pools").mockResolvedValueOnce(list).mockRejectedValue(new Error("market unavailable"));
    vi.spyOn(dexApi, "tokens").mockResolvedValue({ ...list, chainId: 6423, mainnet: false });
    vi.spyOn(dexApi, "events").mockResolvedValue(list);
    vi.spyOn(dexApi, "prices").mockResolvedValue(list);
    vi.spyOn(dexApi, "twap").mockResolvedValue(list);
    vi.spyOn(dexApi, "fees").mockResolvedValue(list);
    vi.spyOn(dexApi, "analytics").mockResolvedValue({ source: "test" } as Awaited<ReturnType<typeof dexApi.analytics>>);
    const { result, unmount } = renderHook(() => useDexData());
    await act(async () => { await Promise.resolve(); });
    expect(result.current.data.state).toBe("ready");
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(result.current.data).toEqual({ state: "error", message: "market unavailable" });
    unmount();
  });

  it("never lets an older response overwrite a later retry, even if fetch ignores abort", async () => {
    let finishOld!: (value: Awaited<ReturnType<typeof dexApi.pools>>) => void;
    let oldSignal: AbortSignal | undefined;
    vi.spyOn(dexApi, "pools").mockImplementationOnce(signal => {
      oldSignal = signal;
      return new Promise(resolve => { finishOld = resolve; });
    }).mockResolvedValue({ items: [], source: "new" });
    const list = { items: [], source: "test" };
    vi.spyOn(dexApi, "tokens").mockResolvedValue({ ...list, chainId: 6423, mainnet: false });
    vi.spyOn(dexApi, "events").mockResolvedValue(list);
    vi.spyOn(dexApi, "prices").mockResolvedValue(list);
    vi.spyOn(dexApi, "twap").mockResolvedValue(list);
    vi.spyOn(dexApi, "fees").mockResolvedValue(list);
    vi.spyOn(dexApi, "analytics")
      .mockResolvedValueOnce({ source: "old" } as Awaited<ReturnType<typeof dexApi.analytics>>)
      .mockResolvedValue({ source: "new" } as Awaited<ReturnType<typeof dexApi.analytics>>);
    const { result, unmount } = renderHook(() => useDexData());
    act(() => result.current.retry());
    expect(oldSignal?.aborted).toBe(true);
    await waitFor(() => expect(result.current.data.state).toBe("ready"));
    await act(async () => { finishOld({ items: [], source: "old" }); });
    expect(result.current.data.state).toBe("ready");
    if (result.current.data.state === "ready") expect(result.current.data.data.analytics.source).toBe("new");
    unmount();
  });

  it("aborts the latest online reload on unmount", () => {
    const signals: AbortSignal[] = [];
    vi.spyOn(dexApi, "pools").mockImplementation(signal => {
      if (signal) signals.push(signal);
      return new Promise(() => {});
    });
    const list = { items: [], source: "test" };
    vi.spyOn(dexApi, "tokens").mockResolvedValue({ ...list, chainId: 6423, mainnet: false });
    vi.spyOn(dexApi, "events").mockResolvedValue(list);
    vi.spyOn(dexApi, "prices").mockResolvedValue(list);
    vi.spyOn(dexApi, "twap").mockResolvedValue(list);
    vi.spyOn(dexApi, "fees").mockResolvedValue(list);
    vi.spyOn(dexApi, "analytics").mockResolvedValue({ source: "test" } as Awaited<ReturnType<typeof dexApi.analytics>>);
    const { unmount } = renderHook(() => useDexData());
    act(() => window.dispatchEvent(new Event("online")));
    expect(signals).toHaveLength(2);
    expect(signals[0].aborted).toBe(true);
    expect(signals[1].aborted).toBe(false);
    unmount();
    expect(signals[1].aborted).toBe(true);
  });
});
