import { defineConfig, devices } from '@playwright/test';

/**
 * Browser tests for the UI shell (IMP-04; AT-26; UX-12: keyboard, 320px reflow, axe).
 * Runs its own Vite dev server on port 5179 so it never clashes with `pnpm dev`.
 * Synthetic test users only (development fixture sessions); no API or data needed.
 */
const PORT = 5179;

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: process.env.CI !== undefined,
  retries: process.env.CI === undefined ? 0 : 1,
  reporter: process.env.CI === undefined ? 'list' : [['list'], ['html', { open: 'never' }]],
  use: { baseURL: `http://127.0.0.1:${String(PORT)}`, trace: 'retain-on-failure' },
  projects: [
    {
      name: 'mobile-320',
      use: { ...devices['Desktop Chrome'], viewport: { width: 320, height: 640 } },
    },
    {
      name: 'desktop-1440',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
  ],
  webServer: {
    // --bypass-lock: Vite 8 otherwise refuses to start beside a running `pnpm dev` (port differs).
    command: 'pnpm exec vite --bypass-lock',
    env: { WEB_DEV_PORT: String(PORT) },
    url: `http://127.0.0.1:${String(PORT)}/login`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
