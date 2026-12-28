import { defineConfig, devices } from "@playwright/test";
import { STORAGE_STATE } from "./tests/support/constants.js";

/**
 * The reachability benchmark (KOBE-1155): `npx playwright test -c playwright.reach.config.ts -g
 * <condition>` against a deployment, on demand only (not part of the browser suite or CI). Same
 * environment as the suite (KAIJU_BASE_URL, KAIJU_USER, KAIJU_PW, KAIJU_BROWSER_MAP); the
 * conditions and their KAIJU_REACH_* knobs are in reach/bench.reach.ts.
 */
const baseURL = process.env["KAIJU_BASE_URL"];
if (!baseURL) throw new Error("KAIJU_BASE_URL is required (the deployment's https URL)");

const map = process.env["KAIJU_BROWSER_MAP"];
const launchOptions = map
  ? { args: [`--host-resolver-rules=MAP ${new URL(baseURL).hostname} ${map}`] }
  : {};
const browserUse = {
  colorScheme: "light",
  viewport: { width: 1280, height: 800 },
  launchOptions,
} as const;

export default defineConfig({
  testDir: ".",
  workers: 1,
  fullyParallel: false,
  retries: 0,
  // Each condition sets its own timeout from its duration.
  timeout: 90 * 60_000,
  reporter: [["line"]],
  use: { baseURL, ...browserUse, navigationTimeout: 45_000, actionTimeout: 15_000 },
  projects: [
    { name: "setup", testMatch: /tests\/auth\.setup\.ts/ },
    {
      name: "reach",
      testMatch: /reach\/.*\.reach\.ts/,
      dependencies: ["setup"],
      use: { ...devices["Desktop Chrome"], ...browserUse, storageState: STORAGE_STATE },
    },
  ],
});
