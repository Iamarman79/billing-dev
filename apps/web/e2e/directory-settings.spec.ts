import { type Page, expect, test } from '@playwright/test';
import { expectNoAxeViolations, expectNoHorizontalScroll, signInAs } from './helpers.js';

/** IMP-10 screens in a real browser with a mocked API (synthetic data, no network). */
const REQ = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';
const T0 = '2026-12-02T10:00:00.000Z';
const CLIENT_ID = '00000000-0000-4000-8000-0000000000c1';

const CLIENT = {
  id: CLIENT_ID,
  name: 'Acme Synthetic Private Limited with a long trading name',
  country: 'IN',
  taxStatus: 'REGISTERED',
  taxId: '27AAPFU0939F1ZV',
  defaultCurrency: 'INR',
  defaultTermsDays: 15,
  archived: false,
  revision: 3,
};
const DETAIL = {
  ...CLIENT,
  legalName: 'Acme Synthetic Private Limited',
  notes: null,
  archiveReason: null,
  createdAt: T0,
  updatedAt: T0,
  contacts: [
    {
      id: '00000000-0000-4000-8000-0000000000d1',
      name: 'Priya Synthetic',
      email: 'priya.with.a.very.long.address@example.test',
      phone: null,
      isPrimary: true,
      archived: false,
    },
  ],
  addresses: [
    {
      id: '00000000-0000-4000-8000-0000000000d2',
      kind: 'BILLING',
      line1: '1 Synthetic Road',
      line2: null,
      city: 'Pune',
      stateCode: '27',
      postcode: '411001',
      country: 'IN',
      isDefault: true,
      archived: false,
    },
  ],
};
const SERVICE = {
  id: '00000000-0000-4000-8000-0000000000a1',
  categoryId: '00000000-0000-4000-8000-0000000000a2',
  categoryName: 'Design',
  name: 'Logo design',
  description: 'Brand mark',
  sacHsn: '998391',
  unit: 'SERVICE',
  defaultPrice: '10000.50',
  currency: 'INR',
  archived: false,
  revision: 1,
};
const REG = {
  id: '00000000-0000-4000-8000-0000000000b1',
  registrationKey: 'MH-MAIN',
  label: 'Maharashtra',
  jurisdiction: 'IN_GST',
  taxId: '27AAPFU0939F1ZV',
  stateCode: '27',
  country: 'IN',
  status: 'APPROVED',
  validFrom: '2026-04-01',
  validTo: null,
  revision: 2,
};
const VERSION = {
  id: '00000000-0000-4000-8000-0000000000f1',
  version: 1,
  status: 'PUBLISHED',
  legalName: 'Synthetic Billing Pvt Ltd',
  displayName: null,
  address: {
    line1: '1 Synthetic Road',
    city: 'Pune',
    stateCode: '27',
    postcode: '411001',
    country: 'IN',
  },
  country: 'IN',
  email: null,
  phone: null,
  website: null,
  updatedAt: T0,
  publishedAt: T0,
};
const CURRENCIES = [
  { code: 'INR', name: 'Indian rupee', minorUnits: 2, enabled: true },
  { code: 'USD', name: 'US dollar', minorUnits: 2, enabled: true },
];

const DATA: Record<string, unknown> = {
  [`/clients/${CLIENT_ID}`]: DETAIL,
  '/service-categories': [{ id: SERVICE.categoryId, name: 'Design', archived: false }],
  '/currencies': CURRENCIES,
  '/settings/currencies': CURRENCIES,
  '/settings/readiness': {
    ready: false,
    blockers: [
      {
        code: 'no_invoice_sequence',
        message: 'Create an invoice number sequence for Maharashtra, financial year 2026-27.',
        fixAt: '/settings/numbering',
      },
    ],
  },
  '/settings/company': {
    timezone: 'Asia/Kolkata',
    baseCurrency: 'INR',
    revision: 1,
    current: VERSION,
    draft: null,
  },
  '/settings/registrations': [REG],
  '/settings/bank-accounts': [
    {
      id: '00000000-0000-4000-8000-0000000000e1',
      label: 'Main INR account',
      holder: 'Synthetic Billing Pvt Ltd',
      bankName: 'Test Bank',
      maskedAccount: 'XXXX9012',
      ifsc: 'TEST0001234',
      swift: null,
      currency: 'INR',
      active: true,
      revision: 1,
    },
  ],
  '/settings/sequences': [],
  '/settings/branding': {
    version: null,
    accentColor: '#1d4ed8',
    logoDataUrl: null,
    footerText: null,
    showSacHsn: true,
    showTaxSummary: true,
    showBank: true,
    updatedAt: null,
  },
  '/settings/branding/preview': {
    html: '<!doctype html><html lang="en"><head><title>Preview</title></head><body><h1>Tax Invoice</h1></body></html>',
    templateVersion: 2,
  },
};
const LISTS: Record<string, unknown[]> = { '/clients': [CLIENT], '/services': [SERVICE] };

async function mockApi(page: Page): Promise<void> {
  await page.route('**/api/v1/**', (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^.*\/api\/v1/, '');
    const list = LISTS[path];
    if (list !== undefined)
      return route.fulfill({ json: { data: list, nextCursor: null, requestId: REQ } });
    if (path in DATA) return route.fulfill({ json: { data: DATA[path], requestId: REQ } });
    return route.fulfill({
      status: 404,
      json: { error: { code: 'NOT_FOUND', message: 'Not found', fields: [] }, requestId: REQ },
    });
  });
}

for (const [path, title, role, text] of [
  ['/clients', 'Clients', 'Staff', 'Acme Synthetic'],
  [`/clients/${CLIENT_ID}`, CLIENT.name, 'Staff', 'Priya Synthetic'],
  ['/services', 'Services', 'Staff', 'Logo design'],
  ['/settings/company', 'Company settings', 'Administrator', 'XXXX9012'],
  ['/settings/tax', 'Tax and currencies', 'Administrator', '27AAPFU0939F1ZV'],
  ['/settings/numbering', 'Numbering settings', 'Administrator', 'No number sequences yet'],
  ['/settings/template', 'Invoice template', 'Administrator', 'Using the default design.'],
] as const) {
  test(`${title}: accessible, reflows at 320px, shows data`, async ({ page }) => {
    await mockApi(page);
    await signInAs(page, role, path);
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
    await expect(page.getByText(text).first()).toBeVisible();
    await expectNoHorizontalScroll(page);
    await expectNoAxeViolations(page);
  });
}

test('new-client dialog is accessible and keeps focus inside', async ({ page }) => {
  await mockApi(page);
  await signInAs(page, 'Staff', '/clients');
  const open = page.getByRole('button', { name: 'New client' });
  await open.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'New client' });
  await expect(dialog).toBeVisible();
  // A mistyped GSTIN is announced as an error on the field itself.
  await dialog.getByRole('textbox', { name: /GSTIN/ }).fill('27AAPFU0939F1ZW');
  await expect(dialog.getByText(/typo/)).toBeVisible();
  await expectNoAxeViolations(page);
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab');
    expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();
});

test('numbering dialog previews the GST-safe number', async ({ page }) => {
  await mockApi(page);
  await signInAs(page, 'Administrator', '/settings/numbering');
  await page.getByRole('button', { name: 'Add sequence' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add number sequence' });
  await dialog.getByRole('textbox', { name: 'Prefix' }).fill('INVOICE/2026-27/');
  await expect(dialog.getByText(/at most 16 characters/)).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Save sequence' })).toBeDisabled();
  await dialog.getByRole('textbox', { name: 'Prefix' }).fill('INV/26-27/');
  await expect(dialog.getByText('INV/26-27/0001')).toBeVisible();
  await expectNoAxeViolations(page);
});
