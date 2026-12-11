import { z } from 'zod';
import { currencyCode, isoDate } from './primitives.js';
import { contracts } from './registry.js';
import { GSTIN_MESSAGES, gstinProblem, isGstStateCode } from './tax-ids.js';

/** Company, registration, bank, numbering and readiness contracts (IMP-08; SR-02.1). */

const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) => z.string().trim().max(max).optional();
export const countryCode = z.string().regex(/^[A-Z]{2}$/, 'Use a 2-letter country code, e.g. IN');

export const gstin = z
  .string()
  .trim()
  .transform((v) => v.toUpperCase())
  .superRefine((v, ctx) => {
    const problem = gstinProblem(v);
    if (problem !== null)
      ctx.addIssue({
        code: 'custom',
        message: GSTIN_MESSAGES[problem],
        params: { reason: problem },
      });
  });

export const PostalAddress = z
  .strictObject({
    line1: text(200),
    line2: optionalText(200),
    city: text(100),
    stateCode: optionalText(32),
    postcode: optionalText(20),
    country: countryCode,
  })
  .register(contracts, { id: 'PostalAddress' });

export const CompanyVersionInput = z
  .strictObject({
    legalName: text(200),
    displayName: optionalText(200),
    address: PostalAddress,
    country: countryCode,
    email: z.email().max(254).optional(),
    phone: optionalText(40),
    website: optionalText(200),
  })
  .register(contracts, { id: 'CompanyVersionInput', description: 'Saves the editable draft.' });

export const CompanyVersion = z
  .strictObject({
    id: z.uuid(),
    version: z.int(),
    status: z.enum(['DRAFT', 'PUBLISHED']),
    legalName: z.string(),
    displayName: z.string().nullable(),
    address: PostalAddress,
    country: z.string(),
    email: z.string().nullable(),
    phone: z.string().nullable(),
    website: z.string().nullable(),
    updatedAt: z.iso.datetime(),
    publishedAt: z.iso.datetime().nullable(),
  })
  .register(contracts, { id: 'CompanyVersion' });

export const CompanySettings = z
  .strictObject({
    timezone: z.string(),
    baseCurrency: z.string(),
    revision: z.int(),
    current: CompanyVersion.nullable(),
    draft: CompanyVersion.nullable(),
  })
  .register(contracts, { id: 'CompanySettings' });

export const CompanySettingsUpdate = z
  .strictObject({
    timezone: z
      .string()
      .regex(/^[A-Za-z_]+(\/[A-Za-z_+-]+)*$/)
      .max(64),
    baseCurrency: currencyCode,
    expectedRevision: z.int().min(1),
  })
  .register(contracts, { id: 'CompanySettingsUpdate' });

export const Currency = z
  .strictObject({ code: z.string(), name: z.string(), minorUnits: z.int(), enabled: z.boolean() })
  .register(contracts, { id: 'Currency' });
export const CurrencyUpdate = z
  .strictObject({ enabled: z.boolean() })
  .register(contracts, { id: 'CurrencyUpdate' });

export const TaxRegistrationInput = z
  .strictObject({
    registrationKey: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9][A-Z0-9_-]{0,63}$/, 'Letters, digits, - and _ only'),
    label: text(100),
    jurisdiction: z.enum(['IN_GST', 'UNREGISTERED']),
    taxId: gstin.optional(),
    stateCode: z.string().trim().optional(),
    country: countryCode,
    validFrom: isoDate,
    validTo: isoDate.optional(),
  })
  .superRefine((v, ctx) => {
    if (v.jurisdiction === 'IN_GST') {
      if (v.taxId === undefined)
        ctx.addIssue({
          code: 'custom',
          path: ['taxId'],
          message: 'GSTIN is required for a GST registration',
        });
      if (v.stateCode === undefined || !isGstStateCode(v.stateCode)) {
        ctx.addIssue({
          code: 'custom',
          path: ['stateCode'],
          message: 'Enter the 2-digit GST state code',
        });
      } else if (v.taxId !== undefined && !v.taxId.startsWith(v.stateCode)) {
        ctx.addIssue({
          code: 'custom',
          path: ['stateCode'],
          message: 'The state code must match the GSTIN’s first two digits',
        });
      }
    } else if (v.taxId !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['taxId'],
        message: 'An unregistered supplier has no GSTIN',
      });
    }
    if (v.validTo !== undefined && v.validTo < v.validFrom) {
      ctx.addIssue({
        code: 'custom',
        path: ['validTo'],
        message: 'Must be on or after the start date',
      });
    }
  })
  .register(contracts, { id: 'TaxRegistrationInput' });

export const TaxRegistration = z
  .strictObject({
    id: z.uuid(),
    registrationKey: z.string(),
    label: z.string(),
    jurisdiction: z.enum(['IN_GST', 'UNREGISTERED']),
    taxId: z.string().nullable(),
    stateCode: z.string().nullable(),
    country: z.string(),
    status: z.enum(['DRAFT', 'APPROVED', 'RETIRED']),
    validFrom: z.string(),
    validTo: z.string().nullable(),
    revision: z.int(),
  })
  .register(contracts, { id: 'TaxRegistration' });

export const RegistrationAction = z
  .strictObject({ expectedRevision: z.int().min(1), validTo: isoDate.optional() })
  .register(contracts, { id: 'RegistrationAction' });

export const BankAccountInput = z
  .strictObject({
    label: text(100),
    holder: text(200),
    bankName: text(200),
    /** Digits only, 6–20; stored encrypted and never returned (BSD-006 §06). */
    accountNumber: z
      .string()
      .trim()
      .regex(/^[0-9]{6,20}$/, 'Enter 6–20 digits'),
    ifsc: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'Enter a valid IFSC, e.g. HDFC0001234')
      .optional(),
    swift: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/, 'Enter a valid SWIFT/BIC')
      .optional(),
    currency: currencyCode,
  })
  .refine((v) => v.ifsc !== undefined || v.swift !== undefined, {
    path: ['ifsc'],
    error: 'Enter an IFSC or a SWIFT code',
  })
  .register(contracts, { id: 'BankAccountInput' });

export const BankAccount = z
  .strictObject({
    id: z.uuid(),
    label: z.string(),
    holder: z.string(),
    bankName: z.string(),
    maskedAccount: z.string(),
    ifsc: z.string().nullable(),
    swift: z.string().nullable(),
    currency: z.string(),
    active: z.boolean(),
    revision: z.int(),
  })
  .register(contracts, {
    id: 'BankAccount',
    description: 'Account number is never returned, only masked.',
  });

export const BankAccountUpdate = z
  .strictObject({ active: z.boolean(), expectedRevision: z.int().min(1) })
  .register(contracts, { id: 'BankAccountUpdate' });

export const DOCUMENT_TYPES = ['INVOICE', 'CREDIT_NOTE', 'RECEIPT', 'QUOTATION'] as const;

/** Indian financial year label, e.g. 2026-27. */
export const financialYear = z
  .string()
  .regex(/^[0-9]{4}-[0-9]{2}$/, 'Use the form 2026-27')
  .refine(
    (v) => (Number(v.slice(0, 4)) + 1) % 100 === Number(v.slice(5)),
    'The years must be consecutive, e.g. 2026-27',
  );

/** GST invoice numbers: at most 16 characters of letters, digits, '-' and '/'. */
export const GST_NUMBER_MAX_LENGTH = 16;

export function formatDocumentNumber(prefix: string, value: number, padding: number): string {
  return `${prefix}${String(value).padStart(padding, '0')}`;
}

export function documentNumberProblem(
  prefix: string,
  value: number,
  padding: number,
): string | null {
  const number = formatDocumentNumber(prefix, value, padding);
  if (!/^[A-Za-z0-9/-]+$/.test(number)) return 'Only letters, digits, - and / are allowed';
  if (number.length > GST_NUMBER_MAX_LENGTH)
    return `Numbers must be at most ${String(GST_NUMBER_MAX_LENGTH)} characters (e.g. ${number} is ${String(number.length)})`;
  return null;
}

const prefix = z
  .string()
  .trim()
  .max(20)
  .regex(/^[A-Za-z0-9/-]*$/, 'Only letters, digits, - and /');
const padding = z.int().min(1).max(10);

export const SequenceInput = z
  .strictObject({
    registrationId: z.uuid(),
    documentType: z.enum(DOCUMENT_TYPES),
    financialYear,
    prefix,
    padding,
    nextValue: z.int().min(1).max(9_999_999_999).optional(),
  })
  .superRefine((v, ctx) => {
    const problem = documentNumberProblem(
      v.prefix,
      Math.max(v.nextValue ?? 1, 10 ** (v.padding - 1)),
      v.padding,
    );
    if (problem !== null) ctx.addIssue({ code: 'custom', path: ['prefix'], message: problem });
  })
  .register(contracts, { id: 'SequenceInput' });

export const SequenceUpdate = z
  .strictObject({
    prefix: prefix.optional(),
    padding: padding.optional(),
    nextValue: z.int().min(1).optional(),
    expectedRevision: z.int().min(1),
  })
  .register(contracts, {
    id: 'SequenceUpdate',
    description: 'next_value may only increase (no number reuse).',
  });

export const Sequence = z
  .strictObject({
    id: z.uuid(),
    registrationId: z.uuid(),
    registrationLabel: z.string(),
    documentType: z.enum(DOCUMENT_TYPES),
    financialYear: z.string(),
    prefix: z.string(),
    padding: z.int(),
    nextValue: z.int(),
    nextNumber: z.string(),
    revision: z.int(),
  })
  .register(contracts, { id: 'Sequence' });

export const Readiness = z
  .strictObject({
    ready: z.boolean(),
    blockers: z.array(z.strictObject({ code: z.string(), message: z.string(), fixAt: z.string() })),
  })
  .register(contracts, {
    id: 'Readiness',
    description: 'Missing legal configuration blocks issuing (IMP-08).',
  });

/** Invoice branding (customizable template), versioned; PNG/JPEG logo ≤ 256 KB. */
export const LOGO_MAX_BYTES = 256 * 1024;
export const BrandingInput = z
  .strictObject({
    accentColor: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^#[0-9a-f]{6}$/, 'Use a colour like #1d4ed8'),
    /** data:image/svg+xml;base64,… (a static SVG); null removes the logo. */
    logoDataUrl: z
      .string()
      .max(360_000, 'The logo must be 256 KB or smaller')
      .regex(/^data:image\/svg\+xml;base64,[A-Za-z0-9+/]+={0,2}$/, 'Upload a static SVG logo')
      .nullable(),
    footerText: z.string().trim().max(500).optional(),
    showSacHsn: z.boolean(),
    showTaxSummary: z.boolean(),
    showBank: z.boolean(),
  })
  .register(contracts, { id: 'BrandingInput' });
export const Branding = z
  .strictObject({
    version: z.int().nullable(),
    accentColor: z.string(),
    logoDataUrl: z.string().nullable(),
    footerText: z.string().nullable(),
    showSacHsn: z.boolean(),
    showTaxSummary: z.boolean(),
    showBank: z.boolean(),
    updatedAt: z.iso.datetime().nullable(),
  })
  .register(contracts, {
    id: 'Branding',
    description: 'Current branding; version null = defaults.',
  });
export const TemplatePreview = z
  .strictObject({ html: z.string(), templateVersion: z.int() })
  .register(contracts, {
    id: 'TemplatePreview',
    description: 'Self-contained HTML of a sample invoice.',
  });

/** International invoicing checks (Settings → Invoicing); strict by default. */
export const InvoicingPolicy = z
  .strictObject({
    internationalTaxRuleRequired: z.boolean(),
    exportEligibilityRequired: z.boolean(),
    lutRequired: z.boolean(),
    statutoryRateRequired: z.boolean(),
  })
  .register(contracts, { id: 'InvoicingPolicy' });

/**
 * Settings → Tax rules (owner decision 2026-12-07): administrators add simple rules for
 * invoices outside GST. EXEMPT_NON_GST for non-GST invoices, EXEMPT_INTERNATIONAL (out
 * of scope) and FOREIGN_VAT (one VAT/sales-tax rate) for international invoices. GST
 * rules stay as seeded. A rule is approved on creation and can only be retired after.
 */
export const TAX_RULE_KINDS = ['EXEMPT_NON_GST', 'EXEMPT_INTERNATIONAL', 'FOREIGN_VAT'] as const;

export const TaxRuleInput = z
  .strictObject({
    kind: z.enum(TAX_RULE_KINDS),
    /** Becomes the rule key shown on invoices, e.g. "UK VAT 20" → UK-VAT-20. */
    name: z
      .string()
      .trim()
      .min(2)
      .max(60)
      .regex(/^[A-Za-z0-9][A-Za-z0-9 _.-]*$/, 'Use letters, numbers, spaces, dots and dashes'),
    /** Percent, required for FOREIGN_VAT only. */
    rate: z
      .string()
      .regex(/^\d{1,3}(\.\d{1,4})?$/, 'Enter a percentage, e.g. 20 or 7.5')
      .optional(),
    effectiveFrom: isoDate,
    /** Why this rule applies (kept with the rule). */
    reason: text(500),
  })
  .superRefine((v, ctx) => {
    if (v.kind === 'FOREIGN_VAT') {
      if (v.rate === undefined)
        ctx.addIssue({ code: 'custom', path: ['rate'], message: 'Enter the VAT rate' });
      else if (Number(v.rate) <= 0 || Number(v.rate) > 100)
        ctx.addIssue({ code: 'custom', path: ['rate'], message: 'Between 0 and 100' });
    } else if (v.rate !== undefined)
      ctx.addIssue({ code: 'custom', path: ['rate'], message: 'Exempt rules charge no tax' });
  })
  .register(contracts, { id: 'TaxRuleInput' });

export const TaxRule = z
  .strictObject({
    id: z.uuid(),
    key: z.string(),
    version: z.int(),
    jurisdiction: z.enum(['IN_GST', 'NON_GST', 'FOREIGN']),
    treatment: z.string(),
    /** e.g. "CGST 9% + SGST 9%", "FOREIGN_VAT 20%" or "No tax". */
    summary: z.string(),
    status: z.enum(['DRAFT', 'APPROVED', 'RETIRED']),
    effectiveFrom: isoDate,
    effectiveTo: isoDate.nullable(),
    reason: z.string(),
    /** Only rules added here can be retired here; seeded GST rules are read-only. */
    editable: z.boolean(),
  })
  .register(contracts, { id: 'TaxRule' });

/** Uploaded invoice templates (Settings → Invoice template), owner decision 2026-12-08. */
export const CUSTOM_TEMPLATE_FORMATS = ['HTML', 'SVG'] as const;
export const CustomTemplateSourceInput = z
  .strictObject({
    format: z.enum(CUSTOM_TEMPLATE_FORMATS),
    source: z
      .string()
      .min(1, 'The template is empty')
      .max(524_288, 'The template must be 512 KB or smaller'),
  })
  .register(contracts, {
    id: 'CustomTemplateSourceInput',
    description: 'An HTML or static SVG invoice template with {{placeholders}}.',
  });
export const CustomTemplateInput = CustomTemplateSourceInput.extend({
  name: z.string().trim().min(2, 'Give the template a name').max(80),
}).register(contracts, {
  id: 'CustomTemplateInput',
  description: 'Upload a new template version.',
});
export const CustomTemplate = z
  .strictObject({
    id: z.uuid(),
    version: z.int().min(1),
    name: z.string(),
    format: z.enum(CUSTOM_TEMPLATE_FORMATS),
    lineSlots: z.int().nullable(),
    active: z.boolean(),
    uploadedAt: z.iso.datetime(),
  })
  .register(contracts, { id: 'CustomTemplate', description: 'One uploaded template version.' });
export const CustomTemplates = z
  .strictObject({
    /** null: the built-in template is used. */
    activeId: z.uuid().nullable(),
    templates: z.array(CustomTemplate),
  })
  .register(contracts, {
    id: 'CustomTemplates',
    description: 'Uploaded templates and which one is used.',
  });
export const CustomTemplateSource = CustomTemplate.extend({ source: z.string() }).register(
  contracts,
  {
    id: 'CustomTemplateSource',
    description: 'An uploaded template with its text.',
  },
);
export const ActivateTemplateInput = z
  .strictObject({ templateId: z.uuid().nullable() })
  .register(contracts, {
    id: 'ActivateTemplateInput',
    description: 'Use this uploaded template for new invoices (null: the built-in template).',
  });
