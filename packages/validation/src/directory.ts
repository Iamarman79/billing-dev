import { z } from 'zod';
import { currencyCode, decimalString } from './primitives.js';
import { contracts } from './registry.js';
import { countryCode, gstin } from './settings.js';

/** Client and service directory contracts (IMP-09; SR-03; BSD-006 §07, §24). */

const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) => z.string().trim().max(max).optional();

export const TAX_STATUSES = [
  'REGISTERED',
  'UNREGISTERED',
  'COMPOSITION',
  'OVERSEAS',
  'SEZ',
] as const;

export const DirectoryQuery = z
  .strictObject({
    search: z.string().trim().max(100).optional(),
    status: z.enum(['active', 'archived', 'all']).optional(),
    categoryId: z.uuid().optional(),
    limit: z
      .string()
      .regex(/^\d{1,3}$/)
      .optional(),
    cursor: z.string().min(1).max(512).optional(),
  })
  .register(contracts, { id: 'DirectoryQuery' });

const clientFields = {
  name: text(200),
  legalName: optionalText(200),
  country: countryCode,
  taxStatus: z.enum(TAX_STATUSES),
  taxId: z.string().trim().max(64).optional(),
  defaultCurrency: currencyCode,
  defaultTermsDays: z.int().min(0).max(365),
  notes: optionalText(1000),
};

function checkClientTax(
  v: { taxStatus?: string | undefined; taxId?: string | undefined; country?: string | undefined },
  ctx: z.RefinementCtx,
) {
  if (v.taxStatus === 'REGISTERED' && (v.taxId === undefined || v.taxId === '')) {
    ctx.addIssue({
      code: 'custom',
      path: ['taxId'],
      message: 'A registered client needs a tax ID (GSTIN)',
    });
  }
  if (
    v.taxStatus !== undefined &&
    v.taxStatus !== 'REGISTERED' &&
    v.taxId !== undefined &&
    v.taxId !== ''
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['taxId'],
      message: 'Only registered clients have a tax ID here',
    });
  }
  if (v.taxStatus === 'REGISTERED' && v.country === 'IN' && v.taxId !== undefined) {
    const parsed = gstin.safeParse(v.taxId);
    if (!parsed.success)
      ctx.addIssue({
        code: 'custom',
        path: ['taxId'],
        message: parsed.error.issues[0]?.message ?? 'Invalid GSTIN',
      });
  }
}

export const ClientInput = z
  .strictObject(clientFields)
  .superRefine(checkClientTax)
  .register(contracts, { id: 'ClientInput' });

export const ClientUpdate = z
  .strictObject({ ...clientFields, expectedRevision: z.int().min(1) })
  .superRefine(checkClientTax)
  .register(contracts, {
    id: 'ClientUpdate',
    description: 'Full replacement of editable fields with optimistic revision.',
  });

export const ArchiveInput = z
  .strictObject({ reason: z.string().trim().min(3).max(500), expectedRevision: z.int().min(1) })
  .register(contracts, { id: 'ArchiveInput' });

export const RevisionOnly = z
  .strictObject({ expectedRevision: z.int().min(1) })
  .register(contracts, { id: 'RevisionOnly' });

export const ClientContactInput = z
  .strictObject({
    name: text(200),
    email: z
      .email()
      .max(254)
      .transform((v) => v.toLowerCase())
      .optional(),
    phone: optionalText(40),
    isPrimary: z.boolean(),
    expectedRevision: z.int().min(1),
  })
  .register(contracts, { id: 'ClientContactInput' });

export const ClientAddressInput = z
  .strictObject({
    kind: z.enum(['BILLING', 'SHIPPING']),
    line1: text(200),
    line2: optionalText(200),
    city: text(100),
    stateCode: optionalText(32),
    postcode: optionalText(20),
    country: countryCode,
    isDefault: z.boolean(),
    expectedRevision: z.int().min(1),
  })
  .register(contracts, { id: 'ClientAddressInput' });

export const ClientContact = z
  .strictObject({
    id: z.uuid(),
    name: z.string(),
    email: z.string().nullable(),
    phone: z.string().nullable(),
    isPrimary: z.boolean(),
    archived: z.boolean(),
  })
  .register(contracts, { id: 'ClientContact' });

export const ClientAddress = z
  .strictObject({
    id: z.uuid(),
    kind: z.enum(['BILLING', 'SHIPPING']),
    line1: z.string(),
    line2: z.string().nullable(),
    city: z.string(),
    stateCode: z.string().nullable(),
    postcode: z.string().nullable(),
    country: z.string(),
    isDefault: z.boolean(),
    archived: z.boolean(),
  })
  .register(contracts, { id: 'ClientAddress' });

export const ClientSummary = z
  .strictObject({
    id: z.uuid(),
    name: z.string(),
    country: z.string(),
    taxStatus: z.enum(TAX_STATUSES),
    taxId: z.string().nullable(),
    defaultCurrency: z.string(),
    defaultTermsDays: z.int(),
    archived: z.boolean(),
    revision: z.int(),
  })
  .register(contracts, { id: 'ClientSummary' });

export const ClientDetail = z
  .strictObject({
    ...ClientSummary.shape,
    legalName: z.string().nullable(),
    notes: z.string().nullable(),
    archiveReason: z.string().nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    contacts: z.array(ClientContact),
    addresses: z.array(ClientAddress),
  })
  .register(contracts, { id: 'ClientDetail' });

export const ClientCreated = z
  .strictObject({
    client: ClientDetail,
    /** Existing clients with the same normalized name: a warning, not an error. */
    possibleDuplicates: z.array(
      z.strictObject({ id: z.uuid(), name: z.string(), archived: z.boolean() }),
    ),
  })
  .register(contracts, { id: 'ClientCreated' });

export const UNIT_CODE = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z][A-Z_]{1,31}$/, 'Use a short unit code, e.g. HOUR or SERVICE');

const serviceFields = {
  categoryId: z.uuid().optional(),
  name: text(200),
  description: z.string().trim().max(500),
  sacHsn: z
    .string()
    .trim()
    .regex(/^[0-9]{4,8}$/, 'SAC/HSN is 4–8 digits')
    .optional(),
  unit: UNIT_CODE,
  /** Decimal string, at most 6 decimal places (BSD-006 §07). */
  defaultPrice: decimalString({ scale: 6 }),
  currency: currencyCode,
};

export const ServiceInput = z
  .strictObject(serviceFields)
  .register(contracts, { id: 'ServiceInput' });
export const ServiceUpdate = z
  .strictObject({ ...serviceFields, expectedRevision: z.int().min(1) })
  .register(contracts, { id: 'ServiceUpdate' });

export const Service = z
  .strictObject({
    id: z.uuid(),
    categoryId: z.uuid().nullable(),
    categoryName: z.string().nullable(),
    name: z.string(),
    description: z.string(),
    sacHsn: z.string().nullable(),
    unit: z.string(),
    defaultPrice: z.string(),
    currency: z.string(),
    archived: z.boolean(),
    revision: z.int(),
  })
  .register(contracts, { id: 'Service' });

export const ServiceCategoryInput = z
  .strictObject({ name: text(100) })
  .register(contracts, { id: 'ServiceCategoryInput' });
export const ServiceCategoryUpdate = z
  .strictObject({ name: text(100), archived: z.boolean().optional() })
  .register(contracts, { id: 'ServiceCategoryUpdate' });
export const ServiceCategory = z
  .strictObject({ id: z.uuid(), name: z.string(), archived: z.boolean() })
  .register(contracts, { id: 'ServiceCategory' });
