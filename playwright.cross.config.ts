import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./e2e", testMatch: "**/cross.spec.ts", timeout: 30000, retries: process.env.CI ? 1 : 0, workers: 1,
  use: { baseURL: "http://127.0.0.1:1421", headless: true, trace: "retain-on-failure", viewport: { width: 1280, height: 800 } },
  webServer: { command: process.env.NR_CROSS_PREVIEW === "true" ? "npm run preview:cross" : "npx vite --config vite.cross.config.ts", url: "http://127.0.0.1:1421/cross.html", reuseExistingServer: false, stdout: "pipe" },
});
