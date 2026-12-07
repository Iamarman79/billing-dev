import { type Page, expect, test } from '@playwright/test';
import { ROLE_LABELS, ROLES, canAccess, screensInScope } from '../src/app/screens.js';
import {
  type TestRole,
  expectNoAxeViolations,
  expectNoHorizontalScroll,
  signInAs,
} from '../e2e/helpers.js';

/**
 * IMP-35 integrated regression for the v1 scope (AT-16/19/20/26; UX-12): every screen
 * family is reachable by exactly the roles allowed to use it, and every P1 screen passes
 * axe (WCAG 2.2 AA) and 320px reflow. Mocked API, synthetic data.
 */
const REQ = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';
const ID = '00000000-0000-4000-8000-000000000001';
const route = (path: string) => path.replace(/:[A-Za-z]+/g, ID);
const SCREENS = screensInScope('v1').filter((s) => s.access !== 'public');
const P1 = SCREENS.filter((s) => s.phase === 'P1');

const aging = {
  type: 'aging',
  title: 'Receivables aging',
  asOf: '2026-12-07',
  from: null,
  to: null,
  clientId: null,
  currency: null,
  columns: [
    { key: 'number', label: 'Invoice', type: 'text' },
    { key: 'client', label: 'Client', type: 'text' },
    { key: 'currency', label: 'Currency', type: 'text' },
    { key: 'balance', label: 'Outstanding', type: 'money' },
  ],
  rows: [
    {
      number: 'INV/26-27/0001',
      client: 'Acme Synthetic Private Limited',
      currency: 'INR',
      balance: '6800.00',
    },
  ],
  links: { kind: 'invoice', ids: [ID] },
  rowCount: 1,
  truncated: false,
  totals: [{ number: null, client: null, currency: 'INR', balance: '6800.00' }],
  notes: ['Synthetic definition note.'],
  generatedAt: '2026-12-07T06:00:00.000Z',
};

/** Lists are empty, reports return a fixed aging; anything else is "not found". */
async function mockApi(page: Page): Promise<void> {
  await page.route('**/api/v1/**', (r) => {
    const path = new URL(r.request().url()).pathname.replace(/^.*\/api\/v1/, '');
    if (path.startsWith('/reports/')) return r.fulfill({ json: { data: aging, requestId: REQ } });
    if (/^\/[a-z-]+$/.test(path))
      return r.fulfill({ json: { data: [], nextCursor: null, requestId: REQ } });
    return r.fulfill({
      status: 404,
      json: {
        error: { code: 'NOT_FOUND', message: 'Resource not found.', fields: [] },
        requestId: REQ,
      },
    });
  });
}

test.describe('P1 screens: accessible and reflow at 320px', () => {
  for (const s of P1) {
    test(`${s.id} ${s.path}`, async ({ page }) => {
      await mockApi(page);
      await signInAs(page, 'Administrator', route(s.path));
      await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
      await expect(page.getByRole('heading', { level: 1, name: 'Access denied' })).toHaveCount(0);
      await expectNoHorizontalScroll(page);
      await expectNoAxeViolations(page);
    });
  }
});

test('S-14: keyboard-only report, drill-down link and export, accessible at every width', async ({
  page,
}) => {
  await mockApi(page);
  await signInAs(page, 'Finance', '/reports');
  await page.getByLabel('Report', { exact: true }).focus();
  await page.keyboard.press('Tab');
  await expect(page.getByLabel(/As of/)).toBeFocused();
  await page.getByRole('button', { name: 'Show report' }).focus();
  await page.keyboard.press('Enter');
  const table = page.getByRole('table');
  await expect(table).toBeVisible();
  await expect(table.getByRole('link', { name: 'INV/26-27/0001' })).toHaveAttribute(
    'href',
    `/invoices/${ID}`,
  );
  await expect(page.getByRole('button', { name: 'Download Excel' })).toBeVisible();
  await expectNoHorizontalScroll(page);
  await expectNoAxeViolations(page);
});

test.describe('every screen family reachable by exactly the permitted roles', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1000, 'role matrix runs once (desktop)');
  for (const role of ROLES) {
    test(ROLE_LABELS[role], async ({ page }) => {
      test.setTimeout(150_000); // 15 full page loads
      await mockApi(page);
      await signInAs(page, ROLE_LABELS[role] as TestRole);
      const families = new Map<string, (typeof SCREENS)[number]>();
      for (const s of SCREENS) if (!families.has(s.id)) families.set(s.id, s);
      // S-03–S-17; S-01 sign-in and S-02 invite/recover are public.
      expect(families.size).toBe(15);
      for (const s of families.values()) {
        await page.goto(route(s.path));
        const denied = page.getByRole('heading', { level: 1, name: 'Access denied' });
        if (canAccess(s, role)) await expect(denied, `${s.id} for ${role}`).toHaveCount(0);
        else await expect(denied, `${s.id} for ${role}`).toBeVisible();
      }
    });
  }
});
