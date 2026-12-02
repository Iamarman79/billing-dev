import AxeBuilder from '@axe-core/playwright';
import { type Page, expect } from '@playwright/test';

export type TestRole = 'Administrator' | 'Finance' | 'Staff' | 'Viewer';

/** Signs in as a synthetic development user (no real credentials exist yet). */
export async function signInAs(page: Page, role: TestRole, next = '/dashboard'): Promise<void> {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByRole('button', { name: role, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
}

/** WCAG 2.2 AA automated scan (UXD §14: "axe scan plus manual screen-reader tests"). */
export async function expectNoAxeViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  const summary = results.violations.map((v) => `${v.id}: ${v.help} (${String(v.nodes.length)})`);
  expect(summary).toEqual([]);
}

/** UX-12: no page-wide horizontal scrolling at 320px. */
export async function expectNoHorizontalScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}
