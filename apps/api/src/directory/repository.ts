import type {
  ClientAddress,
  ClientAddressInput,
  ClientContact,
  ClientContactInput,
  ClientDetail,
  ClientInput,
  ClientSummary,
  Service,
  ServiceCategory,
  ServiceInput,
} from '@billing/validation';
import type pg from 'pg';
import type { z } from 'zod';
import { ApiError } from '../http/api-error.js';
import { type Db, assertRevision, audit, pgCode, withTransaction } from '../lib/db.js';
import { maskTaxId } from '../lib/field-cipher.js';

/** Client and service directory (IMP-09; SR-03.1–2; BSD-006 §07). Archive, never delete. */

interface ClientRow {
  id: string;
  name: string;
  legal_name: string | null;
  country: string;
  tax_status: z.infer<typeof ClientSummary>['taxStatus'];
  tax_id: string | null;
  default_currency: string;
  default_terms_days: number;
  notes: string | null;
  archived_at: Date | null;
  archive_reason: string | null;
  created_at: Date;
  updated_at: Date;
  revision: number;
}

const toSummary = (r: ClientRow): z.input<typeof ClientSummary> => ({
  id: r.id,
  name: r.name,
  country: r.country,
  taxStatus: r.tax_status,
  taxId: r.tax_id,
  defaultCurrency: r.default_currency,
  defaultTermsDays: r.default_terms_days,
  archived: r.archived_at !== null,
  revision: r.revision,
});

interface ServiceRow {
  id: string;
  category_id: string | null;
  category_name: string | null;
  name: string;
  description: string;
  sac_hsn: string | null;
  unit: string;
  default_price: string; // numeric → string (never a JS number)
  currency: string;
  archived_at: Date | null;
  revision: number;
}

/** Trims trailing zeros beyond 2 places for display stability ("10000.000000" → "10000.00"). */
export function normalizePrice(value: string): string {
  const [int, frac = ''] = value.split('.');
  const trimmed = frac.replace(/0+$/, '');
  return `${int ?? '0'}.${trimmed.padEnd(2, '0')}`;
}

const toService = (r: ServiceRow): z.input<typeof Service> => ({
  id: r.id,
  categoryId: r.category_id,
  categoryName: r.category_name,
  name: r.name,
  description: r.description,
  sacHsn: r.sac_hsn,
  unit: r.unit,
  defaultPrice: normalizePrice(r.default_price),
  currency: r.currency,
  archived: r.archived_at !== null,
  revision: r.revision,
});

const SERVICE_SELECT = `
  SELECT s.id, s.category_id, c.name AS category_name, s.name, s.description, s.sac_hsn, s.unit,
         s.default_price::text AS default_price, s.currency, s.archived_at, s.revision
    FROM billing.services s LEFT JOIN billing.service_categories c ON c.id = s.category_id`;

export type Status = 'active' | 'archived' | 'all';
const statusFilter = (alias: string, status: Status) =>
  status === 'all'
    ? 'TRUE'
    : status === 'active'
      ? `${alias}.archived_at IS NULL`
      : `${alias}.archived_at IS NOT NULL`;

const fieldError = (path: string, code: string, message: string) =>
  new ApiError('VALIDATION_FAILED', { fields: [{ path, code, message }] });

export function createDirectoryRepository(pool: pg.Pool) {
  async function assertEnabledCurrency(c: Db, code: string, path: string): Promise<void> {
    const r = await c.query(`SELECT 1 FROM billing.currencies WHERE code = $1 AND enabled`, [code]);
    if (r.rowCount === 0) throw fieldError(path, 'currency_disabled', 'Choose an enabled currency');
  }

  async function clientRow(c: Db, id: string, lock = false): Promise<ClientRow> {
    const r = await c.query<ClientRow>(
      `SELECT * FROM billing.clients WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [id],
    );
    const row = r.rows[0];
    if (row === undefined) throw new ApiError('NOT_FOUND');
    return row;
  }

  async function detail(c: Db, id: string): Promise<z.input<typeof ClientDetail>> {
    const row = await clientRow(c, id);
    const contacts = await c.query<{
      id: string;
      name: string;
      email: string | null;
      phone: string | null;
      is_primary: boolean;
      archived_at: Date | null;
    }>(
      `SELECT id, name, email, phone, is_primary, archived_at FROM billing.client_contacts
        WHERE client_id = $1 ORDER BY archived_at NULLS FIRST, is_primary DESC, lower(name), id`,
      [id],
    );
    const addresses = await c.query<{
      id: string;
      kind: 'BILLING' | 'SHIPPING';
      line1: string;
      line2: string | null;
      city: string;
      state_code: string | null;
      postcode: string | null;
      country: string;
      is_default: boolean;
      archived_at: Date | null;
    }>(
      `SELECT id, kind, line1, line2, city, state_code, postcode, country, is_default, archived_at
         FROM billing.client_addresses WHERE client_id = $1 ORDER BY archived_at NULLS FIRST, kind, is_default DESC, id`,
      [id],
    );
    return {
      ...toSummary(row),
      legalName: row.legal_name,
      notes: row.notes,
      archiveReason: row.archive_reason,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
      contacts: contacts.rows.map((x): z.input<typeof ClientContact> => ({
        id: x.id,
        name: x.name,
        email: x.email,
        phone: x.phone,
        isPrimary: x.is_primary,
        archived: x.archived_at !== null,
      })),
      addresses: addresses.rows.map((x): z.input<typeof ClientAddress> => ({
        id: x.id,
        kind: x.kind,
        line1: x.line1,
        line2: x.line2,
        city: x.city,
        stateCode: x.state_code,
        postcode: x.postcode,
        country: x.country,
        isDefault: x.is_default,
        archived: x.archived_at !== null,
      })),
    };
  }

  /** Locks the client, checks its revision and that it is active, then bumps the revision. */
  async function touchClient(c: Db, id: string, expectedRevision: number): Promise<ClientRow> {
    const row = await clientRow(c, id, true);
    assertRevision(row.revision, expectedRevision);
    if (row.archived_at !== null)
      throw fieldError('params.clientId', 'archived', 'Unarchive the client before editing it');
    await c.query(
      `UPDATE billing.clients SET revision = revision + 1, updated_at = now() WHERE id = $1`,
      [id],
    );
    return row;
  }

  return {
    detail: (id: string) => detail(pool, id),

    async listClients(q: {
      search?: string | undefined;
      status: Status;
      limit: number;
      after?: [string, string] | undefined;
    }) {
      const search =
        q.search === undefined || q.search === ''
          ? null
          : `%${q.search.toLowerCase().replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      const r = await pool.query<ClientRow & { sort_key: string }>(
        `SELECT *, lower(name) AS sort_key FROM billing.clients c
          WHERE ${statusFilter('c', q.status)}
            AND ($1::text IS NULL OR lower(c.name) LIKE $1 OR lower(coalesce(c.legal_name, '')) LIKE $1 OR lower(coalesce(c.tax_id, '')) LIKE $1)
            AND ($2::text IS NULL OR (lower(c.name), c.id) > ($2::text, $3::uuid))
          ORDER BY lower(c.name), c.id LIMIT $4`,
        [search, q.after?.[0] ?? null, q.after?.[1] ?? null, q.limit + 1],
      );
      const rows = r.rows.slice(0, q.limit);
      const last = rows.at(-1);
      return {
        rows: rows.map(toSummary),
        next:
          r.rows.length > q.limit && last !== undefined
            ? ([last.sort_key, last.id] as [string, string])
            : null,
      };
    },

    /** SR-03.1: archived clients cannot be newly selected (used by the draft API, IMP-14). */
    async selectableClient(id: string): Promise<z.input<typeof ClientSummary>> {
      const row = await clientRow(pool, id);
      if (row.archived_at !== null)
        throw fieldError(
          'body.clientId',
          'archived',
          'This client is archived and cannot be selected',
        );
      return toSummary(row);
    },

    async createClient(input: z.output<typeof ClientInput>, actorId: string, requestId: string) {
      return withTransaction(pool, async (c) => {
        await assertEnabledCurrency(c, input.defaultCurrency, 'body.defaultCurrency');
        const dupes = await c.query<{ id: string; name: string; archived_at: Date | null }>(
          `SELECT id, name, archived_at FROM billing.clients WHERE lower(btrim(name)) = lower(btrim($1)) ORDER BY created_at LIMIT 5`,
          [input.name],
        );
        const r = await c.query<{ id: string }>(
          `INSERT INTO billing.clients (name, legal_name, country, tax_status, tax_id, default_currency, default_terms_days, notes, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
          [
            input.name,
            input.legalName ?? null,
            input.country,
            input.taxStatus,
            input.taxId?.toUpperCase() ?? null,
            input.defaultCurrency,
            input.defaultTermsDays,
            input.notes ?? null,
            actorId,
          ],
        );
        const id = r.rows[0]?.id as string;
        await audit(c, {
          actorId,
          action: 'client.created',
          entityType: 'client',
          entityId: id,
          requestId,
          summary: { name: input.name, taxId: maskTaxId(input.taxId ?? null) },
        });
        return {
          client: await detail(c, id),
          possibleDuplicates: dupes.rows.map((d) => ({
            id: d.id,
            name: d.name,
            archived: d.archived_at !== null,
          })),
        };
      });
    },

    async updateClient(
      id: string,
      input: z.output<typeof ClientInput> & { expectedRevision: number },
      actorId: string,
      requestId: string,
    ) {
      return withTransaction(pool, async (c) => {
        const before = await touchClient(c, id, input.expectedRevision);
        await assertEnabledCurrency(c, input.defaultCurrency, 'body.defaultCurrency');
        await c.query(
          `UPDATE billing.clients SET name = $2, legal_name = $3, country = $4, tax_status = $5, tax_id = $6,
                  default_currency = $7, default_terms_days = $8, notes = $9 WHERE id = $1`,
          [
            id,
            input.name,
            input.legalName ?? null,
            input.country,
            input.taxStatus,
            input.taxId?.toUpperCase() ?? null,
            input.defaultCurrency,
            input.defaultTermsDays,
            input.notes ?? null,
          ],
        );
        const changed = (
          ['name', 'country', 'tax_status', 'default_currency', 'default_terms_days'] as const
        ).filter((k) => {
          const next = {
            name: input.name,
            country: input.country,
            tax_status: input.taxStatus,
            default_currency: input.defaultCurrency,
            default_terms_days: input.defaultTermsDays,
          }[k];
          return before[k] !== next;
        });
        await audit(c, {
          actorId,
          action: 'client.updated',
          entityType: 'client',
          entityId: id,
          requestId,
          summary: {
            changed,
            taxIdChanged: (before.tax_id ?? null) !== (input.taxId?.toUpperCase() ?? null),
          },
        });
        return detail(c, id);
      });
    },

    async setClientArchived(
      id: string,
      archived: boolean,
      reason: string | undefined,
      expectedRevision: number,
      actorId: string,
      requestId: string,
    ) {
      return withTransaction(pool, async (c) => {
        const row = await clientRow(c, id, true);
        assertRevision(row.revision, expectedRevision);
        if ((row.archived_at !== null) === archived) return detail(c, id);
        await c.query(
          `UPDATE billing.clients SET archived_at = ${archived ? 'now()' : 'NULL'}, archive_reason = $2,
                  revision = revision + 1, updated_at = now() WHERE id = $1`,
          [id, archived ? (reason ?? null) : null],
        );
        await audit(c, {
          actorId,
          action: archived ? 'client.archived' : 'client.unarchived',
          entityType: 'client',
          entityId: id,
          requestId,
          summary: archived ? { reason } : {},
        });
        return detail(c, id);
      });
    },

    async saveContact(
      clientId: string,
      contactId: string | null,
      input: z.output<typeof ClientContactInput>,
      actorId: string,
      requestId: string,
    ) {
      return withTransaction(pool, async (c) => {
        await touchClient(c, clientId, input.expectedRevision);
        if (input.isPrimary) {
          await c.query(
            `UPDATE billing.client_contacts SET is_primary = false, updated_at = now() WHERE client_id = $1 AND is_primary AND ($2::uuid IS NULL OR id <> $2)`,
            [clientId, contactId],
          );
        }
        let id = contactId;
        if (contactId === null) {
          const r = await c.query<{ id: string }>(
            `INSERT INTO billing.client_contacts (client_id, name, email, phone, is_primary) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
            [clientId, input.name, input.email ?? null, input.phone ?? null, input.isPrimary],
          );
          id = r.rows[0]?.id ?? null;
        } else {
          const r = await c.query(
            `UPDATE billing.client_contacts SET name = $3, email = $4, phone = $5, is_primary = $6, updated_at = now()
              WHERE id = $1 AND client_id = $2 AND archived_at IS NULL`,
            [
              contactId,
              clientId,
              input.name,
              input.email ?? null,
              input.phone ?? null,
              input.isPrimary,
            ],
          );
          if (r.rowCount === 0) throw new ApiError('NOT_FOUND');
        }
        await audit(c, {
          actorId,
          action: contactId === null ? 'client.contact_added' : 'client.contact_updated',
          entityType: 'client_contact',
          entityId: id,
          requestId,
          summary: { clientId },
        });
        return detail(c, clientId);
      });
    },

    async saveAddress(
      clientId: string,
      addressId: string | null,
      input: z.output<typeof ClientAddressInput>,
      actorId: string,
      requestId: string,
    ) {
      return withTransaction(pool, async (c) => {
        await touchClient(c, clientId, input.expectedRevision);
        if (input.isDefault) {
          await c.query(
            `UPDATE billing.client_addresses SET is_default = false, updated_at = now()
              WHERE client_id = $1 AND kind = $2 AND is_default AND ($3::uuid IS NULL OR id <> $3)`,
            [clientId, input.kind, addressId],
          );
        }
        const values = [
          input.kind,
          input.line1,
          input.line2 ?? null,
          input.city,
          input.stateCode ?? null,
          input.postcode ?? null,
          input.country,
          input.isDefault,
        ];
        let id = addressId;
        if (addressId === null) {
          const r = await c.query<{ id: string }>(
            `INSERT INTO billing.client_addresses (client_id, kind, line1, line2, city, state_code, postcode, country, is_default)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
            [clientId, ...values],
          );
          id = r.rows[0]?.id ?? null;
        } else {
          const r = await c.query(
            `UPDATE billing.client_addresses SET kind = $3, line1 = $4, line2 = $5, city = $6, state_code = $7, postcode = $8,
                    country = $9, is_default = $10, updated_at = now()
              WHERE id = $1 AND client_id = $2 AND archived_at IS NULL`,
            [addressId, clientId, ...values],
          );
          if (r.rowCount === 0) throw new ApiError('NOT_FOUND');
        }
        await audit(c, {
          actorId,
          action: addressId === null ? 'client.address_added' : 'client.address_updated',
          entityType: 'client_address',
          entityId: id,
          requestId,
          summary: { clientId, kind: input.kind },
        });
        return detail(c, clientId);
      });
    },

    async archiveChild(
      kind: 'contact' | 'address',
      clientId: string,
      childId: string,
      expectedRevision: number,
      actorId: string,
      requestId: string,
    ) {
      return withTransaction(pool, async (c) => {
        await touchClient(c, clientId, expectedRevision);
        const table = kind === 'contact' ? 'billing.client_contacts' : 'billing.client_addresses';
        const flag = kind === 'contact' ? 'is_primary' : 'is_default';
        const r = await c.query(
          `UPDATE ${table} SET archived_at = now(), ${flag} = false, updated_at = now() WHERE id = $1 AND client_id = $2 AND archived_at IS NULL`,
          [childId, clientId],
        );
        if (r.rowCount === 0) throw new ApiError('NOT_FOUND');
        await audit(c, {
          actorId,
          action: `client.${kind}_archived`,
          entityType: `client_${kind}`,
          entityId: childId,
          requestId,
          summary: { clientId },
        });
        return detail(c, clientId);
      });
    },

    async listServices(q: {
      search?: string | undefined;
      status: Status;
      categoryId?: string | undefined;
      limit: number;
      after?: [string, string] | undefined;
    }) {
      const search =
        q.search === undefined || q.search === ''
          ? null
          : `%${q.search.toLowerCase().replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      const r = await pool.query<ServiceRow & { sort_key: string }>(
        `${SERVICE_SELECT.replace('SELECT s.id', 'SELECT lower(s.name) AS sort_key, s.id')}
          WHERE ${statusFilter('s', q.status)}
            AND ($1::text IS NULL OR lower(s.name) LIKE $1 OR lower(s.description) LIKE $1 OR coalesce(s.sac_hsn, '') LIKE $1)
            AND ($2::uuid IS NULL OR s.category_id = $2)
            AND ($3::text IS NULL OR (lower(s.name), s.id) > ($3::text, $4::uuid))
          ORDER BY lower(s.name), s.id LIMIT $5`,
        [search, q.categoryId ?? null, q.after?.[0] ?? null, q.after?.[1] ?? null, q.limit + 1],
      );
      const rows = r.rows.slice(0, q.limit);
      const last = rows.at(-1);
      return {
        rows: rows.map(toService),
        next:
          r.rows.length > q.limit && last !== undefined
            ? ([last.sort_key, last.id] as [string, string])
            : null,
      };
    },

    async service(id: string) {
      const r = await pool.query<ServiceRow>(`${SERVICE_SELECT} WHERE s.id = $1`, [id]);
      if (r.rows[0] === undefined) throw new ApiError('NOT_FOUND');
      return toService(r.rows[0]);
    },

    async saveService(
      id: string | null,
      input: z.output<typeof ServiceInput> & { expectedRevision?: number },
      actorId: string,
      requestId: string,
    ) {
      return withTransaction(pool, async (c) => {
        await assertEnabledCurrency(c, input.currency, 'body.currency');
        if (input.categoryId !== undefined) {
          const cat = await c.query(
            `SELECT 1 FROM billing.service_categories WHERE id = $1 AND archived_at IS NULL`,
            [input.categoryId],
          );
          if (cat.rowCount === 0)
            throw fieldError('body.categoryId', 'unavailable', 'Choose an active category');
        }
        const values = [
          input.categoryId ?? null,
          input.name,
          input.description,
          input.sacHsn ?? null,
          input.unit,
          input.defaultPrice,
          input.currency,
        ];
        let serviceId = id;
        if (id === null) {
          const r = await c.query<{ id: string }>(
            `INSERT INTO billing.services (category_id, name, description, sac_hsn, unit, default_price, currency, created_by)
             VALUES ($1, $2, $3, $4, $5, $6::numeric, $7, $8) RETURNING id`,
            [...values, actorId],
          );
          serviceId = r.rows[0]?.id ?? null;
        } else {
          const cur = await c.query<{ revision: number; archived_at: Date | null }>(
            `SELECT revision, archived_at FROM billing.services WHERE id = $1 FOR UPDATE`,
            [id],
          );
          const row = cur.rows[0];
          if (row === undefined) throw new ApiError('NOT_FOUND');
          assertRevision(row.revision, input.expectedRevision ?? -1);
          if (row.archived_at !== null)
            throw fieldError('params.id', 'archived', 'Unarchive the service before editing it');
          // Historic invoice lines keep their own copied price: changing it here is safe (BSD-006 §07).
          await c.query(
            `UPDATE billing.services SET category_id = $2, name = $3, description = $4, sac_hsn = $5, unit = $6,
                    default_price = $7::numeric, currency = $8, revision = revision + 1, updated_at = now() WHERE id = $1`,
            [id, ...values],
          );
        }
        await audit(c, {
          actorId,
          action: id === null ? 'service.created' : 'service.updated',
          entityType: 'service',
          entityId: serviceId,
          requestId,
          summary: { name: input.name, price: input.defaultPrice, currency: input.currency },
        });
        const out = await c.query<ServiceRow>(`${SERVICE_SELECT} WHERE s.id = $1`, [serviceId]);
        return toService(out.rows[0] as ServiceRow);
      });
    },

    async setServiceArchived(
      id: string,
      archived: boolean,
      expectedRevision: number,
      actorId: string,
      requestId: string,
    ) {
      return withTransaction(pool, async (c) => {
        const cur = await c.query<{ revision: number }>(
          `SELECT revision FROM billing.services WHERE id = $1 FOR UPDATE`,
          [id],
        );
        if (cur.rows[0] === undefined) throw new ApiError('NOT_FOUND');
        assertRevision(cur.rows[0].revision, expectedRevision);
        await c.query(
          `UPDATE billing.services SET archived_at = ${archived ? 'COALESCE(archived_at, now())' : 'NULL'}, revision = revision + 1, updated_at = now() WHERE id = $1`,
          [id],
        );
        await audit(c, {
          actorId,
          action: archived ? 'service.archived' : 'service.unarchived',
          entityType: 'service',
          entityId: id,
          requestId,
        });
        const out = await c.query<ServiceRow>(`${SERVICE_SELECT} WHERE s.id = $1`, [id]);
        return toService(out.rows[0] as ServiceRow);
      });
    },

    async categories(includeArchived: boolean): Promise<z.input<typeof ServiceCategory>[]> {
      const r = await pool.query<{ id: string; name: string; archived_at: Date | null }>(
        `SELECT id, name, archived_at FROM billing.service_categories ${includeArchived ? '' : 'WHERE archived_at IS NULL'} ORDER BY lower(name)`,
      );
      return r.rows.map((x) => ({ id: x.id, name: x.name, archived: x.archived_at !== null }));
    },

    async saveCategory(
      id: string | null,
      name: string,
      archived: boolean | undefined,
      actorId: string,
      requestId: string,
    ) {
      return withTransaction(pool, async (c) => {
        let catId = id;
        try {
          if (id === null) {
            const r = await c.query<{ id: string }>(
              `INSERT INTO billing.service_categories (name) VALUES ($1) RETURNING id`,
              [name],
            );
            catId = r.rows[0]?.id ?? null;
          } else {
            const r = await c.query(
              `UPDATE billing.service_categories SET name = $2, archived_at = CASE WHEN $3::boolean IS NULL THEN archived_at WHEN $3 THEN COALESCE(archived_at, now()) ELSE NULL END WHERE id = $1`,
              [id, name, archived ?? null],
            );
            if (r.rowCount === 0) throw new ApiError('NOT_FOUND');
          }
        } catch (error) {
          if (pgCode(error) === '23505')
            throw fieldError('body.name', 'duplicate', 'A category with this name already exists');
          throw error;
        }
        await audit(c, {
          actorId,
          action: id === null ? 'service.category_created' : 'service.category_updated',
          entityType: 'service_category',
          entityId: catId,
          requestId,
          summary: { name, archived: archived ?? null },
        });
        const r = await c.query<{ id: string; name: string; archived_at: Date | null }>(
          `SELECT id, name, archived_at FROM billing.service_categories WHERE id = $1`,
          [catId],
        );
        const row = r.rows[0];
        if (row === undefined) throw new ApiError('NOT_FOUND');
        return { id: row.id, name: row.name, archived: row.archived_at !== null };
      });
    },
  };
}

export type DirectoryRepository = ReturnType<typeof createDirectoryRepository>;
