import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/editor-host-production.spec.ts",
  timeout: 45000,
  use: {
    baseURL: "http://127.0.0.1:8128",
    viewport: { width: 1280, height: 900 },
  },
  webServer: {
    command: "npx vite preview --config vite.editor-host.config.ts --host 127.0.0.1 --port 8128 --strictPort",
    url: "http://127.0.0.1:8128/e2e/fixtures/editor-host/index.html",
    reuseExistingServer: false,
  },
});
