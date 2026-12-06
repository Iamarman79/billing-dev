import { type Page, expect, test } from '@playwright/test';
import { expectNoAxeViolations, expectNoHorizontalScroll, signInAs } from './helpers.js';

/** IMP-15/20 invoice screens in a real browser with a mocked API (synthetic data). */
const REQ = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';
const ID = '00000000-0000-4000-8000-0000000000f1';
const T0 = '2026-12-03T06:00:00.000Z';
const totals = {
  gross: '10000.00',
  lineDiscount: '0.00',
  documentDiscount: '0.00',
  taxable: '10000.00',
  taxTotal: '1800.00',
  rounding: '0.00',
  total: '11800.00',
  taxBreakdown: [
    { code: 'CGST', rate: '9', amount: '900.00' },
    { code: 'SGST', rate: '9', amount: '900.00' },
  ],
};
const line = (i: number) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
  position: i,
  serviceId: null,
  description: `Brand design work with a fairly long description, part ${String(i)}`,
  sacHsn: '998391',
  unit: 'SERVICE',
  quantity: '1',
  unitPrice: '10000',
  discount: null,
  taxProfileId: '00000000-0000-4000-8000-0000000000e1',
  gross: '10000.00',
  lineDiscount: '0.00',
  allocatedDiscount: '0.00',
  taxable: '10000.00',
  taxTotal: '1800.00',
  lineTotal: '11800.00',
  taxes: [
    { code: 'CGST', rate: '9', taxableBase: '10000.00', amount: '900.00' },
    { code: 'SGST', rate: '9', taxableBase: '10000.00', amount: '900.00' },
  ],
});
const invoice = (over: Record<string, unknown> = {}) => ({
  id: ID,
  state: 'DRAFT',
  revision: 2,
  client: {
    id: '00000000-0000-4000-8000-0000000000c1',
    name: 'Acme Synthetic Private Limited',
    archived: false,
  },
  registrationId: '00000000-0000-4000-8000-0000000000b1',
  companyVersionId: '00000000-0000-4000-8000-0000000000d1',
  mode: 'GST',
  currency: 'INR',
  issueDate: '2026-12-03',
  dueDate: '2026-12-18',
  placeOfSupply: '27',
  reverseCharge: null,
  reference: null,
  notes: null,
  documentDiscount: null,
  bankAccountId: null,
  exportAuthorizationId: null,
  reportingRateId: null,
  statutoryRateId: null,
  exportEligibility: null,
  declaration: null,
  createdBy: '00000000-0000-4000-8000-0000000000aa',
  createdAt: T0,
  updatedAt: T0,
  number: null,
  paid: null,
  balance: null,
  collection: 'NOT_APPLICABLE',
  overdue: false,
  issuedAt: null,
  cancelledAt: null,
  submittedBy: null,
  history: [],
  pdf: null,
  registration: null,
  lines: [line(1), line(2), line(3)],
  totals: { ...totals, total: '35400.00' },
  calculation: { version: 'billing-engine/1', roundingPolicy: 'HALF_UP_COMPONENT' },
  documentType: 'TAX_INVOICE',
  supplyType: 'INTRA_STATE',
  issues: [],
  ...over,
});
const OPTIONS = {
  registrations: [
    {
      id: '00000000-0000-4000-8000-0000000000b1',
      label: 'Maharashtra',
      stateCode: '27',
      gstin: '27AAPFU0939F1ZV',
    },
  ],
  taxRules: [
    {
      id: '00000000-0000-4000-8000-0000000000e1',
      key: 'TEST-GST-18-INTRA',
      version: 1,
      jurisdiction: 'IN_GST',
      treatment: 'TAXABLE',
      summary: 'CGST 9% + SGST 9%',
      effectiveFrom: '2026-04-01',
      effectiveTo: null,
    },
  ],
  bankAccounts: [],
  exportAuthorizations: [],
  exchangeRates: [],
};

async function mockApi(page: Page, current: Record<string, unknown>): Promise<void> {
  await page.route('**/api/v1/**', (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^.*\/api\/v1/, '');
    const json = (data: unknown) => route.fulfill({ json: { data, requestId: REQ } });
    if (path === '/invoices')
      return route.fulfill({
        json: {
          data: [
            {
              id: ID,
              state: 'ISSUED',
              revision: 3,
              number: 'INV/26-27/0001',
              clientName: 'Acme Synthetic Private Limited',
              currency: 'INR',
              issueDate: '2026-12-03',
              dueDate: '2026-12-18',
              total: '35400.00',
              balance: '0.00',
              collection: 'PAID',
              overdue: false,
              updatedAt: T0,
            },
          ],
          nextCursor: null,
          requestId: REQ,
        },
      });
    if (path === '/invoices/options') return json(OPTIONS);
    if (path === '/currencies')
      return json([{ code: 'INR', name: 'Indian rupee', minorUnits: 2, enabled: true }]);
    if (path === `/invoices/${ID}`) return json(current);
    return route.fulfill({
      status: 404,
      json: { error: { code: 'NOT_FOUND', message: 'Not found', fields: [] }, requestId: REQ },
    });
  });
}

const history = [
  {
    at: T0,
    fromState: 'DRAFT',
    toState: 'PENDING_APPROVAL',
    revision: 2,
    actor: 'Sam Staff',
    reason: null,
  },
  {
    at: T0,
    fromState: 'PENDING_APPROVAL',
    toState: 'APPROVED',
    revision: 2,
    actor: 'Fin Finance',
    reason: null,
  },
  {
    at: T0,
    fromState: 'APPROVED',
    toState: 'ISSUED',
    revision: 2,
    actor: 'Fin Finance',
    reason: null,
  },
];

for (const [path, title, role, data, text] of [
  ['/invoices', 'Invoices', 'Viewer', invoice(), 'INV/26-27/0001'],
  [`/invoices/${ID}/edit`, 'Edit invoice', 'Staff', invoice(), 'All changes saved'],
  [
    `/invoices/${ID}/review`,
    'Review invoice',
    'Finance',
    invoice({
      state: 'PENDING_APPROVAL',
      submittedBy: { id: '00000000-0000-4000-8000-0000000000aa', name: 'Sam Staff' },
    }),
    'Submitted by Sam Staff',
  ],
  [
    `/invoices/${ID}`,
    'INV/26-27/0001',
    'Finance',
    invoice({
      state: 'ISSUED',
      number: 'INV/26-27/0001',
      history,
      pdf: { documentId: '00000000-0000-4000-8000-0000000000d9', generation: 1, status: 'READY' },
    }),
    'PDF ready',
  ],
] as const) {
  test(`${title}: accessible, reflows at 320px`, async ({ page }) => {
    await mockApi(page, data);
    await signInAs(page, role, path);
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
    await expect(page.getByText(text).first()).toBeVisible();
    await expectNoHorizontalScroll(page);
    await expectNoAxeViolations(page);
  });
}

test('issue confirmation dialog is accessible and keeps focus', async ({ page }) => {
  await mockApi(page, invoice({ state: 'APPROVED' }));
  await signInAs(page, 'Finance', `/invoices/${ID}`);
  const issue = page.getByRole('button', { name: 'Issue invoice' });
  await issue.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Issue this invoice?' });
  await expect(dialog).toBeVisible();
  await expectNoAxeViolations(page);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(issue).toBeFocused();
});

const PAYMENT = {
  id: '00000000-0000-4000-8000-0000000000a9',
  client: { id: '00000000-0000-4000-8000-0000000000c1', name: 'Acme Synthetic Private Limited' },
  amount: '5000.00',
  currency: 'INR',
  paymentDate: '2026-12-01',
  method: 'UPI',
  methodDetail: null,
  reference: 'UTR123456789012',
  allocated: '3000.00',
  available: '2000.00',
  reversed: false,
  reversal: null,
  recordedBy: 'Fin Finance',
  createdAt: T0,
  allocations: [
    {
      id: '00000000-0000-4000-8000-0000000000b9',
      invoiceId: ID,
      invoiceNumber: 'INV/26-27/0001',
      kind: 'APPLY',
      amount: '3000.00',
      effectiveDate: '2026-12-01',
    },
  ],
  possibleDuplicates: [],
};
const DASHBOARD = {
  financialYear: '2026-27',
  asOf: '2026-12-03',
  currencies: [
    {
      currency: 'INR',
      billed: '1235400.00',
      collected: '880000.00',
      outstanding: '355400.00',
      overdue: '120000.00',
      overdueCount: 3,
    },
  ],
  work: { drafts: 2, awaitingApproval: 1, readyToIssue: 1, pdfFailed: 0 },
  recent: [
    {
      id: ID,
      number: 'INV/26-27/0001',
      clientName: 'Acme Synthetic Private Limited',
      state: 'ISSUED',
      currency: 'INR',
      total: '35400.00',
      updatedAt: T0,
    },
  ],
};
for (const [path, title] of [
  ['/payments', 'Payments'],
  ['/payments/00000000-0000-4000-8000-0000000000a9', 'from Acme'],
  ['/payments/new', 'Record payment'],
] as const) {
  test(`${title}: accessible, reflows at 320px`, async ({ page }) => {
    await page.route('**/api/v1/**', (route) => {
      const p = new URL(route.request().url()).pathname.replace(/^.*\/api\/v1/, '');
      if (p === '/payments')
        return route.fulfill({
          json: {
            data: [
              {
                id: PAYMENT.id,
                clientName: PAYMENT.client.name,
                amount: '5000.00',
                currency: 'INR',
                paymentDate: '2026-12-01',
                method: 'UPI',
                reference: 'UTR123456789012',
                available: '2000.00',
                reversed: false,
              },
            ],
            nextCursor: null,
            requestId: REQ,
          },
        });
      if (p.startsWith('/payments/'))
        return route.fulfill({ json: { data: PAYMENT, requestId: REQ } });
      if (p === '/currencies')
        return route.fulfill({
          json: {
            data: [{ code: 'INR', name: 'Indian rupee', minorUnits: 2, enabled: true }],
            requestId: REQ,
          },
        });
      if (p === '/clients')
        return route.fulfill({ json: { data: [], nextCursor: null, requestId: REQ } });
      return route.fulfill({
        status: 404,
        json: { error: { code: 'NOT_FOUND', message: 'Not found', fields: [] }, requestId: REQ },
      });
    });
    await signInAs(page, 'Finance', path);
    await expect(page.getByRole('heading', { level: 1 })).toContainText(title);
    await expectNoHorizontalScroll(page);
    await expectNoAxeViolations(page);
  });
}
test('Dashboard figures: accessible, reflows at 320px', async ({ page }) => {
  await page.route('**/api/v1/**', (route) =>
    route.fulfill({ json: { data: DASHBOARD, requestId: REQ } }),
  );
  await signInAs(page, 'Finance', '/dashboard');
  await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
  await expectNoHorizontalScroll(page);
  await expectNoAxeViolations(page);
});
