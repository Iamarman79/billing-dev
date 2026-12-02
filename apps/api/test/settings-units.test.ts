import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  FieldCipherError,
  createFieldCipher,
  maskAccountNumber,
  maskTaxId,
} from '../src/lib/field-cipher.js';
import { financialYearOf, localDate } from '../src/settings/repository.js';

const key = () => randomBytes(32).toString('base64');

describe('field cipher (IMP-08; bank account numbers)', () => {
  it('round-trips, never contains the plaintext and uses a fresh IV each time', () => {
    const cipher = createFieldCipher(key());
    const a = cipher.encrypt('123456789012');
    const b = cipher.encrypt('123456789012');
    expect(a).toMatch(/^v1:[0-9a-f]{8}:/);
    expect(a).not.toContain('123456789012');
    expect(a).not.toBe(b);
    expect(cipher.decrypt(a)).toBe('123456789012');
  });

  it('detects tampering and the wrong key', () => {
    const cipher = createFieldCipher(key());
    const token = cipher.encrypt('123456789012');
    const parts = token.split(':');
    const ct = parts[4] ?? '';
    parts[4] = `${ct.slice(0, -2)}${ct.endsWith('AA') ? 'BB' : 'AA'}`;
    expect(() => cipher.decrypt(parts.join(':'))).toThrow();
    expect(() => createFieldCipher(key()).decrypt(token)).toThrow(FieldCipherError);
    expect(() => cipher.decrypt('123456789012')).toThrow(FieldCipherError);
  });

  it('rejects keys that are not 32 bytes', () => {
    expect(() => createFieldCipher(randomBytes(16).toString('base64'))).toThrow(FieldCipherError);
  });

  it('masks account numbers and tax IDs', () => {
    expect(maskAccountNumber('123456789012')).toBe('XXXX9012');
    expect(maskTaxId('27AAPFU0939F1ZV')).toBe('27••••F1ZV');
    expect(maskTaxId(null)).toBeNull();
  });
});

describe('business dates (company timezone, Indian financial year)', () => {
  it('uses the company timezone, not UTC', () => {
    // 2027-03-31T19:00Z is 00:30 on 1 April 2027 in India: a new financial year.
    const instant = new Date('2027-03-31T19:00:00Z');
    expect(localDate(instant, 'UTC')).toBe('2027-03-31');
    expect(localDate(instant, 'Asia/Kolkata')).toBe('2027-04-01');
    expect(financialYearOf(localDate(instant, 'Asia/Kolkata'))).toBe('2027-28');
    expect(financialYearOf(localDate(instant, 'UTC'))).toBe('2026-27');
  });

  it('runs April to March', () => {
    expect(financialYearOf('2026-04-01')).toBe('2026-27');
    expect(financialYearOf('2027-03-31')).toBe('2026-27');
    expect(financialYearOf('2099-12-31')).toBe('2099-00');
  });
});
