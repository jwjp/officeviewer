import { defineConfig } from "@playwright/test";

// The same tests run against web/, which the desktop app uses, and against the built web version.
const ports = { web: 4174, dist: 4175 };
const addressOf = (name) => `http://127.0.0.1:${ports[name]}`;
export default defineConfig({
  testDir: "test",
  fullyParallel: true,
  workers: 4,
  timeout: 45000,
  use: { channel: process.env.PLAYWRIGHT_CHANNEL || undefined },
  projects: [
    { name: "web", testMatch: "viewer.spec.mjs", use: { baseURL: addressOf("web") } },
    { name: "dist", testMatch: "*.spec.mjs", use: { baseURL: addressOf("dist") } },
  ],
  webServer: Object.keys(ports).map((name) => ({
    command: "node test/serve-web.mjs",
    env: { ROOT: name, PORT: String(ports[name]) },
    url: addressOf(name),
    reuseExistingServer: !process.env.CI,
  })),
});
