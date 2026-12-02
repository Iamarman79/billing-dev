import { expect, test } from '@playwright/test';
import { signInAs } from './helpers.js';

test.describe('keyboard navigation at 320px (IMP-04 acceptance; UX-12)', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) > 400, 'mobile layout only');

  test('skip link, drawer navigation with focus trap, and focus restore', async ({ page }) => {
    await signInAs(page, 'Staff', '/dashboard');
    // After signing in, focus is on the new page's title.
    await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeFocused();

    // A fresh page load (as when arriving from a link): browser focus starts at the top.
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();

    // 1. First Tab stop: the visible skip link; Enter moves focus to <main>.
    await page.keyboard.press('Tab');
    const skip = page.getByRole('link', { name: 'Skip to main content' });
    await expect(skip).toBeFocused();
    await expect(skip).toBeInViewport();
    await page.keyboard.press('Enter');
    await expect(page.locator('main#main')).toBeFocused();

    // 2. Reach the menu button with the keyboard and open the drawer.
    await page.keyboard.press('Shift+Tab');
    const menu = page.getByRole('button', { name: 'Open navigation' });
    for (let i = 0; i < 6 && !(await menu.evaluate((el) => el === document.activeElement)); i++) {
      await page.keyboard.press('Shift+Tab');
    }
    await expect(menu).toBeFocused();
    await expect(menu).toBeInViewport();
    await page.keyboard.press('Enter');
    const drawer = page.getByRole('dialog', { name: 'Navigation' });
    await expect(drawer).toBeVisible();

    // 3. Focus stays inside the drawer (trap): 30 Tabs never leave it.
    for (let i = 0; i < 30; i++) {
      await page.keyboard.press('Tab');
      expect(await drawer.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    }

    // 4. Escape closes the drawer and returns focus to the menu button.
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(menu).toBeFocused();

    // 5. Navigate with the keyboard only: open, Tab to "Clients", Enter.
    await page.keyboard.press('Enter');
    await expect(drawer).toBeVisible();
    const clients = drawer.getByRole('link', { name: 'Clients' });
    for (
      let i = 0;
      i < 20 && !(await clients.evaluate((el) => el === document.activeElement));
      i++
    ) {
      await page.keyboard.press('Tab');
    }
    await expect(clients).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(drawer).toBeHidden();
    await expect(page).toHaveURL(/\/clients$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Clients' })).toBeFocused();
  });

  test('every focusable control is at least 24×24 CSS px (WCAG 2.2 target size)', async ({
    page,
  }) => {
    await signInAs(page, 'Administrator', '/dashboard');
    const small = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('a[href], button, input, [tabindex="0"]')]
        .filter((el) => el.offsetParent !== null && !el.classList.contains('sr-only'))
        .map((el) => ({
          name: el.textContent.trim() || (el.getAttribute('aria-label') ?? ''),
          r: el.getBoundingClientRect(),
        }))
        .filter((x) => x.r.width < 24 || x.r.height < 24)
        .map((x) => x.name),
    );
    expect(small).toEqual([]);
  });
});

test.describe('desktop sidebar', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1024, 'desktop layout only');

  test('is visible, groups links, and collapses to an icon rail with accessible names', async ({
    page,
  }) => {
    await signInAs(page, 'Administrator', '/dashboard');
    const sidebar = page.getByRole('complementary', { name: 'Sidebar' });
    await expect(sidebar).toBeVisible();
    await expect(page.getByRole('button', { name: 'Open navigation' })).toBeHidden();
    await page.getByRole('button', { name: 'Collapse sidebar' }).click();
    await expect(sidebar).toHaveCSS('width', '64px');
    await expect(sidebar.getByRole('link', { name: 'Invoices' })).toBeVisible();
    await page.getByRole('button', { name: 'Expand sidebar' }).click();
    await expect(sidebar).toHaveCSS('width', '240px');
  });
});
