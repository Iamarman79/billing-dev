import { defineConfig, devices } from '@playwright/test';

/**
 * Browser tests for the complete v1 scope (IMP-35; AT-26; UX-12): the P1 screens (S-06,
 * S-12, S-13, S-14, notifications) that the default P0 build hides. Own Vite server on
 * port 5180 with VITE_RELEASE_SCOPE=v1. Synthetic fixture sessions and mocked API only.
 */
const PORT = 5180;

export default defineConfig({
  testDir: 'e2e-v1',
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
    command: 'pnpm exec vite --bypass-lock',
    env: { WEB_DEV_PORT: String(PORT), VITE_RELEASE_SCOPE: 'v1' },
    url: `http://127.0.0.1:${String(PORT)}/login`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
