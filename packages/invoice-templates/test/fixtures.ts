import type { SnapshotPayload } from '../src/index.js';

/** A synthetic snapshot payload (schemaVersion 1) with `n` lines. */
export function payload(n = 1, overrides: Partial<SnapshotPayload> = {}): SnapshotPayload {
  return {
    schemaVersion: 1,
    document: {
      number: 'INV/26-27/0001',
      type: 'TAX_INVOICE',
      supplyType: 'INTRA_STATE',
      issueDate: '2026-12-03',
      dueDate: '2026-12-18',
      placeOfSupply: '27',
      reverseCharge: false,
      currency: 'INR',
      reference: null,
      notes: null,
      declaration: null,
    },
    supplier: {
      legalName: 'Synthetic Billing Pvt Ltd',
      displayName: null,
      address: { line1: '1 Synthetic Road', city: 'Pune', stateCode: '27', country: 'IN' },
      email: 'accounts@example.test',
      phone: null,
      website: null,
      gstin: '27AAPFU0939F1ZV',
      stateCode: '27',
    },
    recipient: {
      name: 'Acme Synthetic',
      legalName: null,
      country: 'IN',
      taxId: null,
      billingAddress: { line1: '2 Test Lane', city: 'Pune', stateCode: '27', country: 'IN' },
      contact: null,
    },
    lines: Array.from({ length: n }, (_, i) => ({
      position: i + 1,
      description: `Service line ${String(i + 1)}`,
      sacHsn: '998391',
      unit: 'SERVICE',
      quantity: '1',
      unitPrice: '100',
      lineDiscount: '0.00',
      allocatedDiscount: '0.00',
      taxable: '100.00',
      taxTotal: '18.00',
      lineTotal: '118.00',
      taxes: [
        { code: 'CGST', rate: '9', amount: '9.00' },
        { code: 'SGST', rate: '9', amount: '9.00' },
      ],
    })),
    totals: {
      gross: `${String(100 * n)}.00`,
      lineDiscount: '0.00',
      documentDiscount: '0.00',
      taxable: `${String(100 * n)}.00`,
      taxTotal: `${String(18 * n)}.00`,
      rounding: '0.00',
      total: `${String(118 * n)}.00`,
    },
    taxBreakdown: [
      { code: 'CGST', rate: '9', amount: `${String(9 * n)}.00` },
      { code: 'SGST', rate: '9', amount: `${String(9 * n)}.00` },
    ],
    bank: null,
    ...overrides,
  };
}
