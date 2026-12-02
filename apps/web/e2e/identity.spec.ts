import { type Page, expect, test } from '@playwright/test';
import { expectNoAxeViolations, expectNoHorizontalScroll, signInAs } from './helpers.js';

/** IMP-07 screens in a real browser with a mocked API (no live data, no network). */
const REQ = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';
const T0 = '2026-12-02T10:00:00.000Z';

async function mockApi(page: Page): Promise<void> {
  await page.route('**/api/v1/team', (route) =>
    route.fulfill({
      json: {
        data: {
          members: [
            {
              id: '00000000-0000-4000-8000-000000000001',
              email: 'ada.admin@test.invalid',
              displayName: 'Ada Admin',
              role: 'ADMIN',
              status: 'ACTIVE',
              authzVersion: 1,
              createdAt: T0,
              lastSeenAt: T0,
            },
            {
              id: '00000000-0000-4000-8000-000000000002',
              email: 'sam.staff.with.a.long.email.address@test.invalid',
              displayName: 'Sam Staff',
              role: 'STAFF',
              status: 'ACTIVE',
              authzVersion: 1,
              createdAt: T0,
              lastSeenAt: null,
            },
          ],
          invitations: [
            {
              id: '00000000-0000-4000-8000-0000000000a1',
              email: 'new.finance@test.invalid',
              displayName: null,
              role: 'FINANCE',
              status: 'PENDING',
              sent: true,
              expiresAt: T0,
              createdAt: T0,
            },
          ],
        },
        requestId: REQ,
      },
    }),
  );
  await page.route('**/api/v1/audit-logs**', (route) =>
    route.fulfill({
      json: {
        data: [
          {
            id: '00000000-0000-4000-8000-0000000000e1',
            eventAt: T0,
            actor: {
              id: '00000000-0000-4000-8000-000000000001',
              displayName: 'Ada Admin',
              email: 'ada.admin@test.invalid',
            },
            actorKind: 'USER',
            action: 'team.role_changed',
            entityType: 'user',
            entityId: null,
            outcome: 'SUCCESS',
            requestId: REQ,
            summary: { from: 'STAFF', to: 'FINANCE' },
          },
          {
            id: '00000000-0000-4000-8000-0000000000e2',
            eventAt: T0,
            actor: null,
            actorKind: 'SYSTEM',
            action: 'team.admin_bootstrapped',
            entityType: 'invitation',
            entityId: null,
            outcome: 'SUCCESS',
            requestId: REQ,
            summary: {},
          },
        ],
        nextCursor: null,
        requestId: REQ,
      },
    }),
  );
}

for (const [path, title] of [
  ['/team', 'Team'],
  ['/audit', 'Activity'],
] as const) {
  test(`${title}: accessible, reflows at 320px, shows data`, async ({ page }) => {
    await mockApi(page);
    await signInAs(page, 'Administrator', path);
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
    await expect(
      // Table text, not the filter dropdown's option of the same name.
      page.locator('td', { hasText: title === 'Team' ? 'Sam Staff' : 'Role changed' }).first(),
    ).toBeVisible();
    await expectNoHorizontalScroll(page);
    await expectNoAxeViolations(page);
  });
}

test('invite dialog is keyboard operable and returns focus when closed', async ({ page }) => {
  await mockApi(page);
  await signInAs(page, 'Administrator', '/team');
  const invite = page.getByRole('button', { name: 'Invite person' });
  await invite.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Invite a person' });
  await expect(dialog).toBeVisible();
  await expectNoAxeViolations(page);
  for (let i = 0; i < 15; i++) {
    await page.keyboard.press('Tab');
    expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(invite).toBeFocused();
});

test('sign-in, recovery and two-step pages are accessible', async ({ page }) => {
  for (const path of ['/login', '/recover', '/invite']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expectNoHorizontalScroll(page);
    await expectNoAxeViolations(page);
  }
});
