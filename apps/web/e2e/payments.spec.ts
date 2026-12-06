import { type Page, expect, test } from '@playwright/test';
import { expectNoAxeViolations, expectNoHorizontalScroll, signInAs } from './helpers.js';

/** IMP-22/23/24 payments and dashboard in a real browser, mocked API, synthetic data. */
const REQ = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';
const PAY = '00000000-0000-4000-8000-0000000000a1';
const DUP = '00000000-0000-4000-8000-0000000000a2';
const INV = '00000000-0000-4000-8000-0000000000f1';
const T0 = '2026-12-03T06:00:00.000Z';

const payment = (over: Record<string, unknown> = {}) => ({
  id: PAY,
  client: { id: '00000000-0000-4000-8000-0000000000c1', name: 'Acme Synthetic Private Limited' },
  amount: '5000.00',
  currency: 'INR',
  paymentDate: '2026-12-02',
  method: 'BANK',
  methodDetail: null,
  reference: 'NEFT-SYN-0001',
  allocated: '3000.00',
  available: '2000.00',
  reversed: false,
  reversal: null,
  recordedBy: 'Fin Finance',
  createdAt: T0,
  allocations: [
    {
      id: '00000000-0000-4000-8000-0000000000b1',
      invoiceId: INV,
      invoiceNumber: 'INV/26-27/0001',
      kind: 'APPLY',
      amount: '3000.00',
      effectiveDate: '2026-12-02',
    },
  ],
  possibleDuplicates: [{ id: DUP, paymentDate: '2026-12-02', amount: '5000.00' }],
  ...over,
});

const dashboard = {
  financialYear: '2026-27',
  asOf: '2026-12-03',
  currencies: [
    {
      currency: 'INR',
      billed: '1180000.00',
      collected: '500000.00',
      outstanding: '680000.00',
      overdue: '120000.00',
      overdueCount: 2,
    },
    {
      currency: 'USD',
      billed: '2500.00',
      collected: '0.00',
      outstanding: '2500.00',
      overdue: '0.00',
      overdueCount: 0,
    },
  ],
  work: { drafts: 3, awaitingApproval: 1, readyToIssue: 1, pdfFailed: 0 },
  recent: [
    {
      id: INV,
      number: 'INV/26-27/0001',
      clientName: 'Acme Synthetic Private Limited',
      state: 'ISSUED',
      currency: 'INR',
      total: '11800.00',
      updatedAt: T0,
    },
  ],
};

async function mockApi(page: Page, reversals: string[] = []): Promise<void> {
  let current = payment();
  await page.route('**/api/v1/**', (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^.*\/api\/v1/, '');
    const json = (data: unknown) => route.fulfill({ json: { data, requestId: REQ } });
    if (path === '/dashboard') return json(dashboard);
    if (path === '/payments')
      return route.fulfill({
        json: {
          data: [
            {
              id: PAY,
              clientName: 'Acme Synthetic Private Limited',
              amount: '5000.00',
              currency: 'INR',
              paymentDate: '2026-12-02',
              method: 'BANK',
              reference: 'NEFT-SYN-0001',
              available: '2000.00',
              reversed: false,
            },
          ],
          nextCursor: null,
          requestId: REQ,
        },
      });
    if (path === `/payments/${PAY}/reverse` && req.method() === 'POST') {
      reversals.push(req.postData() ?? '');
      current = payment({
        reversed: true,
        allocated: '0.00',
        available: '0.00',
        reversal: { effectiveDate: '2026-12-03', reason: 'Bounced', actor: 'Fin Finance' },
      });
      return json(current);
    }
    if (path === `/payments/${PAY}`) return json(current);
    return route.fulfill({
      status: 404,
      json: { error: { code: 'NOT_FOUND', message: 'Not found', fields: [] }, requestId: REQ },
    });
  });
}

test.describe('payments and dashboard (IMP-24 smoke)', () => {
  // Synthetic test sessions never call the ledger API: figures they can't load must
  // read "Not available", never a misleading ₹0 (UXD §06). Per-currency figures are
  // covered against real PostgreSQL in the API journey test.
  test('dashboard never shows a made-up zero and is accessible', async ({ page }) => {
    await mockApi(page);
    await signInAs(page, 'Finance', '/dashboard');
    const overview = page.getByRole('list', { name: 'Financial overview' });
    await expect(overview.getByText('Not available')).toHaveCount(4); // billed, collected, outstanding, overdue
    await expect(overview.getByText(/₹\s?0/)).toHaveCount(0);
    await expectNoAxeViolations(page);
  });

  test('payments list and detail: duplicate warning, reversal needs a reason', async ({ page }) => {
    const reversals: string[] = [];
    await mockApi(page, reversals);
    await signInAs(page, 'Finance', '/payments');
    await expect(page.getByRole('region', { name: 'Payments table' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Record payment' })).toBeVisible();
    await expectNoAxeViolations(page);

    await page.getByRole('link', { name: 'Dec 2, 2026' }).click();
    await expect(page.getByText('This may be a duplicate')).toBeVisible();
    await expect(page.getByText('INV/26-27/0001')).toBeVisible();
    await expectNoAxeViolations(page);

    await page.getByRole('button', { name: 'Reverse payment' }).click();
    const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog'));
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Reverse payment' })).toBeDisabled(); // no reason yet
    expect(reversals).toEqual([]);
    await dialog.getByRole('textbox').first().fill('Bounced');
    await dialog.getByRole('button', { name: 'Reverse payment' }).click();
    await expect(page.getByText(/Reversed on/)).toBeVisible();
    expect(reversals).toHaveLength(1);
    expect(JSON.parse(reversals[0] ?? '{}')).toMatchObject({ reason: 'Bounced' });
  });

  // VIEWER has no payment.read (M01b role grants): the menu hides Payments and a direct
  // link is refused, matching the API's 403.
  test('a viewer cannot open payments at all', async ({ page }) => {
    await mockApi(page);
    await signInAs(page, 'Viewer', `/payments/${PAY}`);
    await expect(page.getByRole('heading', { name: 'Access denied', level: 1 })).toBeVisible();
    await expect(page.getByText('NEFT-SYN-0001')).toHaveCount(0);
    await page.goto('/payments/new');
    await expect(page.getByRole('heading', { name: 'Access denied', level: 1 })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Payments', exact: true })).toHaveCount(0);
  });

  test('on a phone, payment screens do not scroll sideways', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await mockApi(page);
    await signInAs(page, 'Finance', `/payments/${PAY}`);
    await expect(page.getByText('NEFT-SYN-0001')).toBeVisible();
    await expectNoHorizontalScroll(page);
    await page.goto('/payments');
    await expect(page.getByRole('region', { name: 'Payments table' })).toBeVisible();
    await expectNoHorizontalScroll(page);
  });
});
