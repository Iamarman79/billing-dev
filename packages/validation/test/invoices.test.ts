import { describe, expect, it } from 'vitest';
import { InvoiceDraftInput, InvoiceDraftUpdate, MAX_INVOICE_LINES } from '../src/index.js';

/** IMP-14 draft contracts (SRS-005 §05). */
describe('invoice draft contracts', () => {
  it('accept an empty (incomplete) draft', () => {
    expect(InvoiceDraftInput.parse({})).toEqual({ lines: [] });
  });

  it('cap lines at 200 and keep amounts as plain decimal strings', () => {
    const line = { quantity: '1', unitPrice: '10.50' };
    expect(
      InvoiceDraftInput.safeParse({ lines: Array(MAX_INVOICE_LINES).fill(line) }).success,
    ).toBe(true);
    expect(
      InvoiceDraftInput.safeParse({ lines: Array(MAX_INVOICE_LINES + 1).fill(line) }).success,
    ).toBe(false);
    for (const bad of [10.5, '1e3', '-1', '1,000', '1.1234567'])
      expect(
        InvoiceDraftInput.safeParse({ lines: [{ unitPrice: bad }] }).success,
        String(bad),
      ).toBe(false);
  });

  it('keep the due date on or after the invoice date, and need a revision to save', () => {
    const r = InvoiceDraftInput.safeParse({ issueDate: '2026-12-10', dueDate: '2026-12-01' });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path).toEqual(['dueDate']);
    expect(InvoiceDraftUpdate.safeParse({}).success).toBe(false);
    expect(InvoiceDraftInput.safeParse({ placeOfSupply: 'Maharashtra' }).success).toBe(false);
    expect(InvoiceDraftInput.safeParse({ unknown: 1 }).success).toBe(false);
  });
});
