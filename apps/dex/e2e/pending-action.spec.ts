import { expect, test } from "@playwright/test";

test("pending action markers survive reload and never imply settlement", async ({ page }) => {
  await page.route("**/v1/**", route => route.fulfill({ status: 503, contentType: "application/json", body: '{"error":"fixture unavailable"}' }));
  await page.goto("/");
  await page.evaluate(async () => {
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open("ynx-dex-wallet-v1", 1);
      open.onupgradeneeded = () => open.result.createObjectStore("auth");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction("auth", "readwrite");
        tx.objectStore("auth").put({ id: "public-test-fixture" }, "pendingDexAction");
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onabort = () => reject(tx.error);
      };
    });
  });
  await page.reload();
  await expect(page.getByText(/local DEX operation has an UNKNOWN outcome/i)).toBeVisible();
  await expect(page.getByText(/Local unverified transaction hash/i)).toHaveCount(0);
  await page.evaluate(async () => {
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open("ynx-dex-wallet-v1", 1);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction("auth", "readwrite");
        tx.objectStore("auth").put("prepared", "pendingDexActionPhase");
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onabort = () => reject(tx.error);
      };
    });
    window.dispatchEvent(new Event("focus"));
  });
  await expect(page.getByText(/browser storage alone cannot prove/i)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/browser storage alone cannot prove/i)).toBeVisible();
});
