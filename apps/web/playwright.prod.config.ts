import { defineConfig, devices } from '@playwright/test';

/**
 * Browser checks of the PRODUCTION build (IMP-05): served by `vite preview` with the
 * same security headers as vercel.json. Run after `pnpm build`.
 */
const PORT = 4199;

export default defineConfig({
  testDir: 'e2e-prod',
  forbidOnly: process.env.CI !== undefined,
  reporter: 'list',
  use: { baseURL: `http://127.0.0.1:${String(PORT)}` },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    // --bypass-lock: allowed to run beside a developer's own `pnpm start` preview.
    command: `pnpm exec vite preview --port ${String(PORT)} --strictPort --bypass-lock`,
    url: `http://127.0.0.1:${String(PORT)}/health.json`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
