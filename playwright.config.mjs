import { defineConfig } from "@playwright/test";

const port = 4174;
export default defineConfig({
  testDir: "test",
  testMatch: "*.spec.mjs",
  fullyParallel: true,
  workers: 4,
  timeout: 45000,
  use: { baseURL: `http://127.0.0.1:${port}`, channel: process.env.PLAYWRIGHT_CHANNEL || undefined },
  webServer: { command: "node test/serve-web.mjs", url: `http://127.0.0.1:${port}`, reuseExistingServer: !process.env.CI },
});
