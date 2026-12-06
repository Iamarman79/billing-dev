import { expect, test } from '@playwright/test';
import { expectNoAxeViolations, signInAs } from './helpers.js';

/** Dark mode keeps WCAG AA contrast and remembers the choice. */
test('dark mode: accessible, switchable and remembered', async ({ page }) => {
  await page.route('**/api/v1/**', (route) =>
    route.fulfill({
      status: 404,
      json: {
        error: { code: 'NOT_FOUND', message: 'Not found', fields: [] },
        requestId: '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e',
      },
    }),
  );
  await signInAs(page, 'Administrator', '/dashboard');
  // Header switch from 640px; on phones it lives in the navigation menu.
  if (await page.getByRole('radio', { name: 'Dark theme' }).isVisible()) {
    await page.getByRole('radio', { name: 'Dark theme' }).click();
  } else {
    await page
      .getByRole('button', { name: /navigation|menu/i })
      .first()
      .click();
    await page.getByRole('dialog').getByRole('radio', { name: 'Dark theme' }).click();
    await page.keyboard.press('Escape');
  }
  await expect(page.locator('html')).toHaveClass(/dark/);
  await expectNoAxeViolations(page);
  await page.reload();
  await expect(page.locator('html')).toHaveClass(/dark/); // remembered after a reload
  await page.goto('/invoices');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expectNoAxeViolations(page);
  if (await page.getByRole('radio', { name: 'Light theme' }).isVisible()) {
    await page.getByRole('radio', { name: 'Light theme' }).click();
    await expect(page.locator('html')).not.toHaveClass(/dark/);
  }
});
