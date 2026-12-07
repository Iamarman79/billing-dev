import { describe, expect, it } from 'vitest';
import {
  OUTSIDE_INDIA,
  STRICT_TAX_POLICY,
  type ProfileFacts,
  type RateFacts,
  type TaxContextInput,
  resolveTaxContext,
} from '../src/index.js';

/**
 * IMP-13 acceptance: "Missing approved rules block issue; invalid combination returns field
 * paths; FX snapshot inputs validated" (SR-05; AT-05/06/08). Rules here are TEST profiles,
 * not approved tax advice.
 */
const REG = {
  id: 'reg-mh',
  status: 'APPROVED',
  jurisdiction: 'IN_GST',
  stateCode: '27',
  validFrom: '2026-04-01',
  validTo: null,
} as const;

const profile = (key: string, over: Partial<ProfileFacts> = {}): ProfileFacts => ({
  id: key,
  profileKey: key,
  version: 1,
  status: 'APPROVED',
  jurisdiction: 'IN_GST',
  treatment: 'TAXABLE',
  documentType: 'INVOICE',
  effectiveFrom: '2026-04-01',
  effectiveTo: null,
  components: [],
  ...over,
});
const INTRA = profile('TEST-GST-18-INTRA', {
  components: [
    { id: 'c', code: 'CGST', rate: '9' },
    { id: 's', code: 'SGST', rate: '9' },
  ],
});
const INTER = profile('TEST-GST-18-INTER', { components: [{ id: 'i', code: 'IGST', rate: '18' }] });
const EXEMPT = profile('TEST-EXEMPT', { treatment: 'EXEMPT' });
const LUT = profile('TEST-EXPORT-LUT-ZERO', { treatment: 'EXPORT_LUT' });
const IGST_EXPORT = profile('TEST-EXPORT-IGST', {
  treatment: 'EXPORT_WITH_TAX',
  components: [{ id: 'i', code: 'IGST', rate: '18' }],
});
const rate = (purpose: RateFacts['purpose'], over: Partial<RateFacts> = {}): RateFacts => ({
  id: `${purpose}-rate`,
  fromCurrency: 'USD',
  toCurrency: 'INR',
  rate: '85',
  rateDate: '2026-12-01',
  purpose,
  ...over,
});

const domestic = (over: Partial<TaxContextInput> = {}): TaxContextInput => ({
  taxDate: '2026-12-03',
  mode: 'GST',
  currency: 'INR',
  baseCurrency: 'INR',
  registration: REG,
  placeOfSupply: '27',
  recipientCountry: 'IN',
  reverseCharge: false,
  exportAuthorization: null,
  declaration: null,
  exportEligibility: null,
  reportingRate: null,
  statutoryRate: null,
  lines: [{ profile: INTRA }],
  ...over,
});

const exportLut = (over: Partial<TaxContextInput> = {}): TaxContextInput =>
  domestic({
    mode: 'INTERNATIONAL',
    currency: 'USD',
    placeOfSupply: OUTSIDE_INDIA,
    recipientCountry: 'US',
    exportEligibility: {
      serviceClassification: 'Design services',
      recipientOutsideIndia: true,
      paymentInForeignExchange: true,
    },
    exportAuthorization: {
      id: 'lut-1',
      registrationId: 'reg-mh',
      kind: 'LUT',
      status: 'APPROVED',
      validFrom: '2026-04-01',
      validTo: '2027-03-31',
    },
    declaration: 'Supply meant for export under LUT without payment of IGST.',
    reportingRate: rate('REPORTING'),
    statutoryRate: rate('STATUTORY'),
    lines: [{ profile: LUT }],
    ...over,
  });

const paths = (input: TaxContextInput) =>
  resolveTaxContext(input).issues.map((i) => `${i.path}:${i.code}`);

describe('domestic GST split', () => {
  it('intra-state (27 → 27) with CGST + SGST is valid: a tax invoice', () => {
    expect(resolveTaxContext(domestic())).toEqual({
      issues: [],
      supplyType: 'INTRA_STATE',
      documentType: 'TAX_INVOICE',
    });
  });

  it('inter-state (27 → 29) needs IGST', () => {
    expect(
      resolveTaxContext(domestic({ placeOfSupply: '29', lines: [{ profile: INTER }] })).supplyType,
    ).toBe('INTER_STATE');
    expect(paths(domestic({ placeOfSupply: '29' }))).toEqual(['lines.0.taxProfileId:wrong_split']);
    expect(paths(domestic({ lines: [{ profile: INTER }] }))).toEqual([
      'lines.0.taxProfileId:wrong_split',
    ]);
  });

  it('rejects unequal halves and stray codes', () => {
    const lopsided = profile('LOPSIDED', {
      components: [
        { id: 'c', code: 'CGST', rate: '9' },
        { id: 's', code: 'SGST', rate: '9.000001' },
      ],
    });
    const both = profile('BOTH', {
      components: [
        { id: 'c', code: 'CGST', rate: '9' },
        { id: 's', code: 'SGST', rate: '9' },
        { id: 'u', code: 'UTGST', rate: '9' },
      ],
    });
    expect(paths(domestic({ lines: [{ profile: lopsided }, { profile: both }] }))).toEqual([
      'lines.0.taxProfileId:wrong_split',
      'lines.1.taxProfileId:wrong_split',
    ]);
  });

  it('needs a valid place of supply', () => {
    expect(paths(domestic({ placeOfSupply: null }))).toEqual(['placeOfSupply:required']);
    expect(paths(domestic({ placeOfSupply: '99' }))).toEqual(['placeOfSupply:invalid']);
  });

  it('exempt-only GST invoices are bills of supply; export rules are refused', () => {
    expect(resolveTaxContext(domestic({ lines: [{ profile: EXEMPT }] })).documentType).toBe(
      'BILL_OF_SUPPLY',
    );
    expect(paths(domestic({ lines: [{ profile: LUT }] }))).toEqual([
      'lines.0.taxProfileId:export_in_domestic',
    ]);
  });
});

describe('missing or unapproved rules block issue', () => {
  it('requires an approved, effective invoice rule on every line', () => {
    expect(
      paths(
        domestic({
          lines: [
            { profile: null },
            { profile: profile('DRAFT', { status: 'DRAFT' }) },
            { profile: { ...INTRA, effectiveFrom: '2027-01-01' } },
            { profile: { ...INTRA, effectiveTo: '2026-11-30' } },
            { profile: { ...INTRA, documentType: 'CREDIT_NOTE' } },
          ],
        }),
      ),
    ).toEqual([
      'lines.0.taxProfileId:required',
      'lines.1.taxProfileId:not_approved',
      'lines.2.taxProfileId:not_effective',
      'lines.3.taxProfileId:not_effective',
      'lines.4.taxProfileId:wrong_document_type',
    ]);
  });

  it('requires an approved registration valid on the invoice date, and the date itself', () => {
    expect(paths(domestic({ registration: null }))).toContain('registrationId:required');
    expect(paths(domestic({ registration: { ...REG, status: 'DRAFT' } }))).toContain(
      'registrationId:not_approved',
    );
    expect(paths(domestic({ registration: { ...REG, validTo: '2026-11-30' } }))).toEqual([
      'registrationId:not_effective',
    ]);
    expect(paths(domestic({ taxDate: null, mode: null }))).toEqual([
      'mode:required',
      'issueDate:required',
    ]);
  });
});

describe('non-GST classification', () => {
  it('needs exempt, nil-rated or non-GST rules and never charges tax by toggling GST off', () => {
    const nonGst = profile('NON-GST', { jurisdiction: 'NON_GST', treatment: 'NON_GST' });
    expect(
      resolveTaxContext(
        domestic({ mode: 'NON_GST', lines: [{ profile: nonGst }, { profile: EXEMPT }] }),
      ),
    ).toEqual({
      issues: [],
      supplyType: 'NOT_APPLICABLE',
      documentType: 'BILL_OF_SUPPLY',
    });
    expect(paths(domestic({ mode: 'NON_GST' }))).toEqual([
      'lines.0.taxProfileId:taxable_in_non_gst',
    ]);
  });

  it('an unregistered supplier must use non-GST mode and issues a plain invoice', () => {
    const unregistered = { ...REG, jurisdiction: 'UNREGISTERED' as const, stateCode: null };
    expect(paths(domestic({ registration: unregistered }))).toContain('mode:unregistered_supplier');
    const nonGst = profile('NON-GST', { jurisdiction: 'NON_GST', treatment: 'NON_GST' });
    expect(
      resolveTaxContext(
        domestic({ mode: 'NON_GST', registration: unregistered, lines: [{ profile: nonGst }] }),
      ).documentType,
    ).toBe('INVOICE');
  });
});

describe('exports and LUT', () => {
  it('a complete LUT export is valid', () => {
    expect(resolveTaxContext(exportLut())).toEqual({
      issues: [],
      supplyType: 'EXPORT',
      documentType: 'EXPORT_INVOICE',
    });
  });

  it('a foreign address or currency alone is not an export', () => {
    expect(paths(exportLut({ exportEligibility: null }))).toEqual(['exportEligibility:required']);
    expect(paths(exportLut({ recipientCountry: 'IN' }))).toEqual(['clientId:domestic_recipient']);
    expect(paths(exportLut({ placeOfSupply: '27' }))).toEqual(['placeOfSupply:not_export']);
    expect(paths(exportLut({ lines: [{ profile: INTRA }] }))).toContain(
      'lines.0.taxProfileId:domestic_in_export',
    );
  });

  it('LUT needs an approved authorization for this registration, valid on the date, and a declaration', () => {
    const auth = exportLut().exportAuthorization;
    if (auth === null) throw new Error('fixture');
    expect(paths(exportLut({ exportAuthorization: null }))).toEqual([
      'exportAuthorizationId:required',
    ]);
    expect(paths(exportLut({ exportAuthorization: { ...auth, status: 'DRAFT' } }))).toEqual([
      'exportAuthorizationId:not_approved',
    ]);
    expect(paths(exportLut({ exportAuthorization: { ...auth, registrationId: 'other' } }))).toEqual(
      ['exportAuthorizationId:wrong_registration'],
    );
    expect(paths(exportLut({ exportAuthorization: { ...auth, validTo: '2026-11-30' } }))).toEqual([
      'exportAuthorizationId:not_effective',
    ]);
    expect(paths(exportLut({ declaration: '  ' }))).toEqual(['declaration:required']);
  });

  it('IGST-paid exports use IGST only and are never mixed with LUT lines', () => {
    expect(
      paths(
        exportLut({
          lines: [{ profile: IGST_EXPORT }],
          exportAuthorization: null,
          declaration: null,
        }),
      ),
    ).toEqual([]);
    expect(paths(exportLut({ lines: [{ profile: LUT }, { profile: IGST_EXPORT }] }))).toEqual([
      'lines:mixed_export_treatment',
    ]);
  });
});

describe('FX inputs (statutory vs reporting)', () => {
  it('foreign-currency invoices need both rates, the right way round, not dated after the invoice', () => {
    expect(paths(exportLut({ reportingRate: null, statutoryRate: null }))).toEqual([
      'reportingRateId:required',
      'statutoryRateId:required',
    ]);
    expect(
      paths(
        exportLut({ reportingRate: rate('REPORTING', { fromCurrency: 'INR', toCurrency: 'USD' }) }),
      ),
    ).toEqual(['reportingRateId:wrong_direction']);
    expect(paths(exportLut({ statutoryRate: rate('REPORTING') }))).toEqual([
      'statutoryRateId:wrong_purpose',
    ]);
    expect(
      paths(exportLut({ reportingRate: rate('REPORTING', { rateDate: '2026-12-04' }) })),
    ).toEqual(['reportingRateId:future_rate']);
  });

  it('base-currency invoices take no rate', () => {
    expect(paths(domestic({ reportingRate: rate('REPORTING') }))).toEqual([
      'reportingRateId:not_applicable',
    ]);
  });
});

describe('reverse charge', () => {
  it('the flag must match the lines', () => {
    const rc = profile('RCM', { treatment: 'REVERSE_CHARGE' });
    expect(paths(domestic({ lines: [{ profile: rc }] }))).toEqual(['reverseCharge:required']);
    expect(paths(domestic({ lines: [{ profile: rc }], reverseCharge: true }))).toEqual([]);
    expect(paths(domestic({ reverseCharge: true }))).toEqual(['reverseCharge:inconsistent']);
  });
});

describe('international policy (Settings → Invoicing)', () => {
  const simple = {
    internationalTaxRuleRequired: false,
    exportEligibilityRequired: false,
    lutRequired: false,
    statutoryRateRequired: false,
  };
  const bare = exportLut({
    lines: [{ profile: null }],
    exportEligibility: null,
    exportAuthorization: null,
    declaration: null,
    statutoryRate: null,
  });

  it('strict by default: a bare foreign invoice is blocked with every reason', () => {
    expect(paths(bare)).toEqual(
      expect.arrayContaining([
        'lines.0.taxProfileId:required',
        'exportEligibility:required',
        'statutoryRateId:required',
      ]),
    );
    expect(paths({ ...bare, policy: STRICT_TAX_POLICY })).toEqual(paths(bare));
  });

  it('simple policy: a foreign invoice with no Indian tax needs only the essentials', () => {
    expect(paths({ ...bare, policy: simple })).toEqual([]);
    // Zero-tax export rule without LUT is allowed when LUT is not required.
    expect(paths({ ...bare, policy: simple, lines: [{ profile: LUT }] })).toEqual([]);
    // Still a real export: recipient abroad, place of supply outside India, reporting rate.
    expect(paths({ ...bare, policy: simple, recipientCountry: 'IN' })).toContain(
      'clientId:domestic_recipient',
    );
    expect(paths({ ...bare, policy: simple, reportingRate: null })).toContain(
      'reportingRateId:required',
    );
  });

  it('relaxing international checks never relaxes GST invoices', () => {
    expect(paths(domestic({ policy: simple, lines: [{ profile: null }] }))).toContain(
      'lines.0.taxProfileId:required',
    );
  });

  it('each switch is independent', () => {
    const onlyLut = { ...STRICT_TAX_POLICY, lutRequired: false };
    const r = paths({
      ...exportLut(),
      exportAuthorization: null,
      declaration: null,
      policy: onlyLut,
    });
    expect(r).toEqual([]);
  });
});
