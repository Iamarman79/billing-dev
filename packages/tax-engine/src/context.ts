import { cmp, parseDecimal } from '@billing/billing-engine';
import { isGstStateCode } from '@billing/validation';

/**
 * Tax-context strategy (IMP-13; SRS-005 §06 SR-05.1; TRD-002 TR-05). Pure: the caller
 * loads the facts (approved rows) and this decides whether the combination is valid,
 * returning every problem with the request field path it belongs to. Missing or
 * unapproved rules block submission and issue; nothing is inferred from a foreign
 * address or currency alone. These are engineering guards, not legal advice: finance
 * approves the rules (profiles) and their effective dates (decision D01).
 */

export type InvoiceMode = 'GST' | 'NON_GST' | 'INTERNATIONAL';
export const INVOICE_MODES: readonly InvoiceMode[] = ['GST', 'NON_GST', 'INTERNATIONAL'];
/** Place of supply for exports (GST state codes are used for domestic supplies). */
export const OUTSIDE_INDIA = 'OUTSIDE_INDIA';

export interface RegistrationFacts {
  readonly id: string;
  readonly status: 'DRAFT' | 'APPROVED' | 'RETIRED';
  readonly jurisdiction: 'IN_GST' | 'UNREGISTERED';
  readonly stateCode: string | null;
  readonly validFrom: string;
  readonly validTo: string | null;
}

export interface ProfileFacts {
  readonly id: string;
  readonly profileKey: string;
  readonly version: number;
  readonly status: 'DRAFT' | 'APPROVED' | 'RETIRED';
  readonly jurisdiction: 'IN_GST' | 'NON_GST' | 'FOREIGN';
  readonly treatment: string;
  readonly documentType: string;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
  readonly components: readonly {
    readonly id: string;
    readonly code: string;
    readonly rate: string;
  }[];
}

export interface RateFacts {
  readonly id: string;
  readonly fromCurrency: string;
  readonly toCurrency: string;
  readonly rate: string;
  readonly rateDate: string;
  readonly purpose: 'REPORTING' | 'STATUTORY' | 'SETTLEMENT';
}

export interface ExportAuthorizationFacts {
  readonly id: string;
  readonly registrationId: string;
  readonly kind: 'LUT' | 'BOND';
  readonly status: 'DRAFT' | 'APPROVED' | 'RETIRED';
  readonly validFrom: string;
  readonly validTo: string;
}

/**
 * Company policy for international invoices (Settings → Invoicing). The default is the
 * strict GST-export treatment; an administrator may relax individual checks when the
 * business (on its accountant's advice) issues simple foreign invoices with no Indian
 * tax. Relaxing a check never removes it from GST invoices.
 */
export interface TaxPolicy {
  /** Every international line needs an export/foreign tax rule (else: no tax, out of scope). */
  readonly internationalTaxRuleRequired: boolean;
  /** Record why the supply qualifies as an export. */
  readonly exportEligibilityRequired: boolean;
  /** Zero-tax exports need an approved LUT/bond and a printed declaration. */
  readonly lutRequired: boolean;
  /** Foreign-currency invoices under a GST registration need a statutory (INR) rate. */
  readonly statutoryRateRequired: boolean;
}
export const STRICT_TAX_POLICY: TaxPolicy = {
  internationalTaxRuleRequired: true,
  exportEligibilityRequired: true,
  lutRequired: true,
  statutoryRateRequired: true,
};

export interface TaxContextInput {
  /** Defaults to STRICT_TAX_POLICY. */
  readonly policy?: TaxPolicy;
  /** The tax point: the invoice (issue) date, YYYY-MM-DD. */
  readonly taxDate: string | null;
  readonly mode: InvoiceMode | null;
  readonly currency: string | null;
  readonly baseCurrency: string;
  readonly registration: RegistrationFacts | null;
  readonly placeOfSupply: string | null;
  readonly recipientCountry: string | null;
  readonly reverseCharge: boolean | null;
  readonly exportAuthorization: ExportAuthorizationFacts | null;
  readonly declaration: string | null;
  readonly exportEligibility: Readonly<Record<string, unknown>> | null;
  readonly reportingRate: RateFacts | null;
  readonly statutoryRate: RateFacts | null;
  readonly lines: readonly { readonly profile: ProfileFacts | null }[];
}

export interface TaxIssue {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

export type SupplyType = 'INTRA_STATE' | 'INTER_STATE' | 'EXPORT' | 'NOT_APPLICABLE';
export type LegalDocumentType = 'TAX_INVOICE' | 'BILL_OF_SUPPLY' | 'INVOICE' | 'EXPORT_INVOICE';

export interface TaxContextResult {
  /** Blocking problems; empty means the tax context is valid. */
  readonly issues: readonly TaxIssue[];
  readonly supplyType: SupplyType | null;
  readonly documentType: LegalDocumentType | null;
}

const GST_CODES = new Set(['CGST', 'SGST', 'UTGST', 'IGST', 'CESS']);
const NO_TAX = new Set([
  'EXEMPT',
  'NIL_RATED',
  'NON_GST',
  'OUT_OF_SCOPE',
  'EXPORT_LUT',
  'REVERSE_CHARGE',
]);
const positive = (rate: string) => /[1-9]/.test(rate);
const within = (date: string, from: string, to: string | null) =>
  from <= date && (to === null || date <= to);

export function resolveTaxContext(input: TaxContextInput): TaxContextResult {
  const issues: TaxIssue[] = [];
  const issue = (path: string, code: string, message: string) =>
    issues.push({ path, code, message });
  const { mode, taxDate, registration: reg } = input;
  const policy = input.policy ?? STRICT_TAX_POLICY;

  if (mode === null) issue('mode', 'required', 'Choose GST, non-GST or international');
  if (taxDate === null)
    issue('issueDate', 'required', 'Enter the invoice date (it decides which tax rules apply)');

  // Supplier registration (approved and valid on the tax date).
  if (reg === null) {
    issue('registrationId', 'required', 'Choose the registration this invoice is issued under');
  } else {
    if (reg.status !== 'APPROVED')
      issue('registrationId', 'not_approved', 'This registration is not approved');
    else if (taxDate !== null && !within(taxDate, reg.validFrom, reg.validTo))
      issue(
        'registrationId',
        'not_effective',
        'This registration is not valid on the invoice date',
      );
    if (reg.jurisdiction === 'UNREGISTERED' && mode !== null && mode !== 'NON_GST')
      issue(
        'mode',
        'unregistered_supplier',
        'An unregistered supplier cannot charge GST: use non-GST mode',
      );
  }

  // Each line needs an approved rule, effective on the tax date, for invoices.
  const profiles: (ProfileFacts | null)[] = input.lines.map((l, i) => {
    const p = l.profile;
    const path = `lines.${String(i)}.taxProfileId`;
    if (p === null) {
      if (mode !== 'INTERNATIONAL' || policy.internationalTaxRuleRequired)
        issue(path, 'required', 'Choose an approved tax treatment for this line');
      return null;
    }
    if (p.status !== 'APPROVED') {
      issue(path, 'not_approved', `${p.profileKey} is not an approved tax rule`);
      return null;
    }
    if (taxDate !== null && !within(taxDate, p.effectiveFrom, p.effectiveTo)) {
      issue(
        path,
        'not_effective',
        `${p.profileKey} version ${String(p.version)} is not in effect on the invoice date`,
      );
      return null;
    }
    if (p.documentType !== 'INVOICE') {
      issue(path, 'wrong_document_type', `${p.profileKey} is not a rule for invoices`);
      return null;
    }
    return p;
  });

  let supplyType: SupplyType | null = null;
  let documentType: LegalDocumentType | null = null;
  const pos = input.placeOfSupply;
  const lineIssue = (i: number, code: string, message: string) =>
    issue(`lines.${String(i)}.taxProfileId`, code, message);

  if (mode === 'GST') {
    if (reg !== null && reg.jurisdiction !== 'IN_GST')
      issue('registrationId', 'not_gst', 'GST invoices need a GST registration');
    if (pos === null)
      issue('placeOfSupply', 'required', 'Enter the place of supply (GST state code)');
    else if (!isGstStateCode(pos))
      issue('placeOfSupply', 'invalid', 'Use the 2-digit GST state code, e.g. 27');
    supplyType =
      pos !== null && reg !== null && reg.stateCode !== null && isGstStateCode(pos)
        ? pos === reg.stateCode
          ? 'INTRA_STATE'
          : 'INTER_STATE'
        : null;
    profiles.forEach((p, i) => {
      if (p === null) return;
      if (p.jurisdiction !== 'IN_GST') {
        lineIssue(i, 'wrong_jurisdiction', `${p.profileKey} is not a GST rule`);
        return;
      }
      if (p.treatment.startsWith('EXPORT')) {
        lineIssue(i, 'export_in_domestic', 'Export treatments need international mode');
        return;
      }
      if (p.treatment === 'TAXABLE' && supplyType !== null) {
        const problem = splitProblem(p, supplyType);
        if (problem !== null) lineIssue(i, 'wrong_split', problem);
      }
    });
    documentType = profiles.some((p) => p !== null && !NO_TAX.has(p.treatment))
      ? 'TAX_INVOICE'
      : 'BILL_OF_SUPPLY';
  }

  if (mode === 'NON_GST') {
    supplyType = 'NOT_APPLICABLE';
    profiles.forEach((p, i) => {
      if (p === null) return;
      const ok =
        p.jurisdiction === 'NON_GST' ||
        (p.jurisdiction === 'IN_GST' && (p.treatment === 'EXEMPT' || p.treatment === 'NIL_RATED'));
      if (!ok)
        lineIssue(
          i,
          'taxable_in_non_gst',
          `${p.profileKey} charges GST; non-GST invoices need an exempt, nil-rated or non-GST classification`,
        );
      else if (p.components.some((c) => positive(c.rate)))
        lineIssue(i, 'tax_in_non_gst', 'A non-GST invoice cannot charge tax');
    });
    // Registered suppliers issue a bill of supply for exempt/non-GST supplies.
    documentType = reg?.jurisdiction === 'IN_GST' ? 'BILL_OF_SUPPLY' : 'INVOICE';
  }

  if (mode === 'INTERNATIONAL') {
    supplyType = 'EXPORT';
    documentType = 'EXPORT_INVOICE';
    if (pos !== OUTSIDE_INDIA)
      issue('placeOfSupply', 'not_export', 'For exports the place of supply must be outside India');
    if (input.recipientCountry === null)
      issue('clientId', 'required', 'Choose the client (recipient country is needed)');
    else if (input.recipientCountry === 'IN')
      issue(
        'clientId',
        'domestic_recipient',
        'The client is in India: an export needs a recipient outside India',
      );
    if (
      policy.exportEligibilityRequired &&
      (input.exportEligibility === null || Object.keys(input.exportEligibility).length === 0)
    )
      issue(
        'exportEligibility',
        'required',
        'Record why this supply qualifies as an export (a foreign address or currency alone is not enough)',
      );

    const lut = profiles.some((p) => p?.treatment === 'EXPORT_LUT');
    const withTax = profiles.some((p) => p?.treatment === 'EXPORT_WITH_TAX');
    profiles.forEach((p, i) => {
      if (p === null) return;
      if (p.treatment === 'EXPORT_LUT') {
        if (p.components.some((c) => positive(c.rate)))
          lineIssue(i, 'tax_under_lut', 'An export under LUT charges no tax');
      } else if (p.treatment === 'EXPORT_WITH_TAX') {
        if (
          !p.components.every((c) => c.code === 'IGST' || c.code === 'CESS') ||
          !p.components.some((c) => c.code === 'IGST')
        )
          lineIssue(i, 'wrong_split', 'An export with payment of tax uses IGST only');
      } else if (p.jurisdiction !== 'FOREIGN') {
        lineIssue(
          i,
          'domestic_in_export',
          `${p.profileKey} is a domestic rule; choose an export or approved foreign rule`,
        );
      }
    });
    if (lut && withTax)
      issue(
        'lines',
        'mixed_export_treatment',
        'Do not mix LUT (no tax) and IGST-paid export lines on one invoice',
      );
    if (lut && policy.lutRequired) {
      const auth = input.exportAuthorization;
      if (reg !== null && reg.jurisdiction !== 'IN_GST')
        issue('registrationId', 'not_gst', 'Exports under LUT need a GST registration');
      if (auth === null)
        issue('exportAuthorizationId', 'required', 'Choose the approved LUT or bond');
      else if (auth.status !== 'APPROVED')
        issue('exportAuthorizationId', 'not_approved', 'This LUT/bond is not approved');
      else if (reg !== null && auth.registrationId !== reg.id)
        issue(
          'exportAuthorizationId',
          'wrong_registration',
          'This LUT/bond belongs to another registration',
        );
      else if (taxDate !== null && !within(taxDate, auth.validFrom, auth.validTo))
        issue(
          'exportAuthorizationId',
          'not_effective',
          'This LUT/bond is not valid on the invoice date',
        );
      if (input.declaration === null || input.declaration.trim() === '')
        issue('declaration', 'required', 'Add the export declaration printed on the invoice');
    }
  }

  // Reverse charge must match the lines.
  const rcLines = profiles.some((p) => p?.treatment === 'REVERSE_CHARGE');
  if (rcLines && input.reverseCharge !== true)
    issue(
      'reverseCharge',
      'required',
      'This invoice has reverse-charge lines: mark it as reverse charge',
    );
  if (!rcLines && input.reverseCharge === true)
    issue('reverseCharge', 'inconsistent', 'No line uses a reverse-charge treatment');

  // Foreign currency needs approved FX evidence (statutory INR value for GST).
  const cur = input.currency;
  if (cur !== null) {
    const checkRate = (
      path: string,
      rate: RateFacts | null,
      purpose: RateFacts['purpose'],
      required: boolean,
    ) => {
      if (rate === null) {
        if (required)
          issue(
            path,
            'required',
            `Choose the approved ${purpose.toLowerCase()} exchange rate (${input.baseCurrency} per ${cur})`,
          );
        return;
      }
      if (cur === input.baseCurrency) {
        issue(path, 'not_applicable', `No exchange rate is needed for ${cur} invoices`);
        return;
      }
      if (rate.purpose !== purpose)
        issue(path, 'wrong_purpose', `Use a ${purpose.toLowerCase()} rate`);
      if (rate.fromCurrency !== cur || rate.toCurrency !== input.baseCurrency)
        issue(path, 'wrong_direction', `The rate must be ${input.baseCurrency} per 1 ${cur}`);
      if (taxDate !== null && rate.rateDate > taxDate)
        issue(path, 'future_rate', 'The rate is dated after the invoice date');
    };
    const foreign = cur !== input.baseCurrency;
    checkRate('reportingRateId', input.reportingRate, 'REPORTING', foreign);
    checkRate(
      'statutoryRateId',
      input.statutoryRate,
      'STATUTORY',
      foreign &&
        reg?.jurisdiction === 'IN_GST' &&
        (policy.statutoryRateRequired || mode !== 'INTERNATIONAL'),
    );
  }

  return { issues, supplyType, documentType };
}

/** Intra-state: CGST + SGST/UTGST at equal rates; inter-state: IGST; CESS optional. */
function splitProblem(
  p: ProfileFacts,
  supply: 'INTRA_STATE' | 'INTER_STATE' | SupplyType,
): string | null {
  const codes = p.components.filter((c) => c.code !== 'CESS');
  const by = new Map(codes.map((c) => [c.code, c.rate]));
  if (codes.some((c) => !GST_CODES.has(c.code))) return `${p.profileKey} has non-GST components`;
  if (supply === 'INTRA_STATE') {
    const central = by.get('CGST');
    const state = by.get('SGST') ?? by.get('UTGST');
    const ok =
      codes.length === 2 &&
      central !== undefined &&
      state !== undefined &&
      by.has('SGST') !== by.has('UTGST') &&
      cmp(parseDecimal(central), parseDecimal(state)) === 0; // exact, never floats
    return ok
      ? null
      : 'This is an intra-state supply: use a CGST + SGST (or UTGST) rule with equal halves';
  }
  if (supply === 'INTER_STATE')
    return codes.length === 1 && by.has('IGST')
      ? null
      : 'This is an inter-state supply: use an IGST rule';
  return null;
}
