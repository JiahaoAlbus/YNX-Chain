import { defineConfig, devices } from "@playwright/test";

// Isolated source-level browser control; the release suite uses its own preview config.
export default defineConfig({
  testDir: ".",
  testMatch: ["e2e/pending-action.spec.ts", "e2e-internal/action-journal.spec.ts"],
  reporter: "line",
  use: { baseURL: "http://127.0.0.1:5199" },
  projects: [
    { name: "desktop-chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile-chromium", use: { ...devices["Pixel 7"] } },
  ],
  webServer: { command: "npm run dev -- --port 5199 --strictPort", url: "http://127.0.0.1:5199", reuseExistingServer: false, timeout: 30_000, env: { VITE_CHAIN_REST_URL: "/fixture-chain" } },
});
