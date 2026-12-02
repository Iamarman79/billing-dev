import { describe, expect, it } from 'vitest';
import {
  BankAccountInput,
  ClientInput,
  SequenceInput,
  ServiceInput,
  TaxRegistrationInput,
  documentNumberProblem,
  financialYear,
  formatDocumentNumber,
  gstinCheckCharacter,
  gstinProblem,
} from '../src/index.js';

describe('GSTIN', () => {
  it('accepts a valid GSTIN (format, state code, check character)', () => {
    expect(gstinProblem('27AAPFU0939F1ZV')).toBeNull();
    expect(gstinCheckCharacter('27AAPFU0939F1Z')).toBe('V');
  });

  it('pinpoints the problem', () => {
    expect(gstinProblem('27AAPFU0939F1Z')).toBe('format');
    expect(gstinProblem('27aapfu0939f1zv')).toBe('format');
    expect(gstinProblem('99AAPFU0939F1ZV')).toBe('state_code');
    expect(gstinProblem('27AAPFU0939F1ZW')).toBe('checksum'); // one-character typo
    expect(gstinProblem('27AAPFU0938F1ZV')).toBe('checksum');
  });
});

describe('tax registrations', () => {
  const base = {
    registrationKey: 'mh-main',
    label: 'Maharashtra',
    jurisdiction: 'IN_GST',
    country: 'IN',
    validFrom: '2026-04-01',
  } as const;
  it('require a matching state code for GST', () => {
    expect(
      TaxRegistrationInput.safeParse({ ...base, taxId: '27aapfu0939f1zv', stateCode: '27' }).data
        ?.taxId,
    ).toBe('27AAPFU0939F1ZV');
    expect(
      TaxRegistrationInput.safeParse({ ...base, taxId: '27AAPFU0939F1ZV', stateCode: '29' })
        .success,
    ).toBe(false);
    expect(TaxRegistrationInput.safeParse({ ...base }).success).toBe(false);
    expect(
      TaxRegistrationInput.safeParse({
        ...base,
        jurisdiction: 'UNREGISTERED',
        taxId: '27AAPFU0939F1ZV',
      }).success,
    ).toBe(false);
    expect(
      TaxRegistrationInput.safeParse({
        ...base,
        taxId: '27AAPFU0939F1ZV',
        stateCode: '27',
        validTo: '2026-01-01',
      }).success,
    ).toBe(false);
  });
});

describe('numbering', () => {
  it('formats and checks GST number limits (≤16, letters/digits/-/)', () => {
    expect(formatDocumentNumber('INV/26-27/', 7, 4)).toBe('INV/26-27/0007');
    expect(documentNumberProblem('INV/26-27/', 7, 4)).toBeNull();
    expect(documentNumberProblem('INVOICE/2026-27/', 7, 4)).toMatch(/at most 16/);
    expect(documentNumberProblem('INV 26', 7, 4)).toMatch(/Only letters/);
  });

  it('validates financial years and sequence inputs', () => {
    expect(financialYear.safeParse('2026-27').success).toBe(true);
    expect(financialYear.safeParse('2026-28').success).toBe(false);
    expect(financialYear.safeParse('2099-00').success).toBe(true);
    const seq = {
      registrationId: '00000000-0000-4000-8000-000000000001',
      documentType: 'INVOICE',
      financialYear: '2026-27',
      padding: 4,
    };
    expect(SequenceInput.safeParse({ ...seq, prefix: 'INV/26-27/' }).success).toBe(true);
    expect(SequenceInput.safeParse({ ...seq, prefix: 'INVOICE/26-27/' }).success).toBe(false);
  });
});

describe('bank accounts', () => {
  const ok = {
    label: 'Main',
    holder: 'Synthetic Pvt Ltd',
    bankName: 'Test Bank',
    accountNumber: '123456789012',
    ifsc: 'hdfc0001234',
    currency: 'INR',
  };
  it('need digits and an IFSC or SWIFT', () => {
    expect(BankAccountInput.safeParse(ok).data?.ifsc).toBe('HDFC0001234');
    expect(BankAccountInput.safeParse({ ...ok, accountNumber: '12-34' }).success).toBe(false);
    const { ifsc: _ifsc, ...noCode } = ok;
    expect(BankAccountInput.safeParse(noCode).success).toBe(false);
    expect(BankAccountInput.safeParse({ ...noCode, swift: 'HDFCINBB' }).success).toBe(true);
  });
});

describe('clients and services', () => {
  const client = {
    name: 'Acme',
    country: 'IN',
    taxStatus: 'UNREGISTERED',
    defaultCurrency: 'INR',
    defaultTermsDays: 15,
  } as const;
  it('tie the tax ID to the tax status and check Indian GSTINs', () => {
    expect(ClientInput.safeParse(client).success).toBe(true);
    expect(ClientInput.safeParse({ ...client, taxStatus: 'REGISTERED' }).success).toBe(false);
    expect(
      ClientInput.safeParse({ ...client, taxStatus: 'REGISTERED', taxId: '27AAPFU0939F1ZW' })
        .success,
    ).toBe(false);
    expect(
      ClientInput.safeParse({ ...client, taxStatus: 'REGISTERED', taxId: '27AAPFU0939F1ZV' })
        .success,
    ).toBe(true);
    expect(ClientInput.safeParse({ ...client, taxId: 'X' }).success).toBe(false);
    expect(ClientInput.safeParse({ ...client, defaultTermsDays: 400 }).success).toBe(false);
  });

  it('keep prices as decimal strings with at most six places', () => {
    const svc = {
      name: 'Design',
      description: '',
      unit: 'hour',
      defaultPrice: '10000.00',
      currency: 'INR',
    };
    expect(ServiceInput.safeParse(svc).data?.unit).toBe('HOUR');
    expect(ServiceInput.safeParse({ ...svc, defaultPrice: 10000 }).success).toBe(false);
    expect(ServiceInput.safeParse({ ...svc, defaultPrice: '1.1234567' }).success).toBe(false);
    expect(ServiceInput.safeParse({ ...svc, sacHsn: '99A' }).success).toBe(false);
  });
});
