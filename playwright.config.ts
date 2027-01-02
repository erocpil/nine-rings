import { defineConfig } from '@playwright/test';
import { diagnosticFiles, productionOnlyFiles, standaloneFiles } from './scripts/e2e-suites.mjs';

export default defineConfig({
  testDir: './e2e',
  testIgnore: [...productionOnlyFiles, ...diagnosticFiles, ...standaloneFiles].map(file => `**/${file}`),
  timeout: 30000,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : 4,
  use: {
    baseURL: 'http://localhost:8000',
    headless: true,
    // Keep navigation, network and DOM evidence for intermittent context loss.
    trace: 'retain-on-failure',
    viewport: { width: 1280, height: 800 },
  },
  webServer: {
    // VITE_E2E expands shared “更多工具” by default; specs may force collapsed via
    // fixture-editor-tools / nr:focus-editor-tools before boot.
    // Use env (not `VAR=1 cmd`) so Windows cmd.exe native-platform jobs can start Vite.
    command: 'npx vite --host 0.0.0.0 --port 8000',
    env: { ...process.env, VITE_E2E: '1' },
    port: 8000,
    // Preserve Vite reload/dependency diagnostics when a page context disappears.
    stdout: 'pipe',
    reuseExistingServer: true,
    timeout: 30000,
  },
});
