import { describe, expect, it } from 'vitest';
import { ROLES, SCREENS, canAccess, screensInScope } from '../src/app/screens.js';
import { releaseScope } from '../src/app/release.js';

describe('screen inventory (WFD S-01–S-17)', () => {
  it('covers every screen ID from S-01 to S-17', () => {
    const ids = new Set(SCREENS.map((s) => s.id));
    for (let n = 1; n <= 17; n++)
      expect(ids.has(`S-${String(n).padStart(2, '0')}`), `S-${String(n)}`).toBe(true);
  });

  it('has unique paths, and only S-01/S-02 are public', () => {
    const paths = SCREENS.map((s) => s.path);
    expect(new Set(paths).size).toBe(paths.length);
    expect(
      SCREENS.filter((s) => s.access === 'public')
        .map((s) => s.id)
        .sort(),
    ).toEqual(['S-01', 'S-02', 'S-02']);
  });

  it('never lets a viewer open editing, approval, payment or administration screens', () => {
    const forbidden = ['S-06', 'S-08', 'S-09', 'S-11', 'S-12', 'S-13', 'S-15', 'S-16', 'S-17'];
    for (const s of SCREENS.filter((x) => forbidden.includes(x.id))) {
      expect(canAccess(s, 'VIEWER'), s.path).toBe(false);
    }
  });

  it('lets an administrator open every protected screen and denies no-session access', () => {
    for (const s of SCREENS.filter((x) => x.access !== 'public')) {
      expect(canAccess(s, 'ADMIN'), s.path).toBe(true);
      expect(canAccess(s, undefined), s.path).toBe(false);
    }
  });

  it('keeps staff out of approval, payments and settings (TRD TR-12)', () => {
    for (const s of SCREENS.filter((x) => ['S-09', 'S-11', 'S-15', 'S-17'].includes(x.id))) {
      expect(canAccess(s, 'STAFF'), s.path).toBe(false);
    }
    expect(ROLES).toEqual(['ADMIN', 'FINANCE', 'STAFF', 'VIEWER']);
  });

  it('hides P1 screens in the MVP scope (UXD §10)', () => {
    expect(releaseScope(undefined)).toBe('mvp');
    expect(releaseScope('anything')).toBe('mvp');
    expect(releaseScope('v1')).toBe('v1');
    const mvpIds = new Set(screensInScope('mvp').map((s) => s.path));
    for (const p of [
      '/quotations',
      '/recurring',
      '/credit-notes',
      '/reports',
      '/settings/notifications',
    ]) {
      expect(mvpIds.has(p), p).toBe(false);
    }
    expect(screensInScope('v1')).toHaveLength(SCREENS.length);
  });
});
