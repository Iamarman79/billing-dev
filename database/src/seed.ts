import { createHash } from 'node:crypto';
import type { ClientBase } from 'pg';
import { assertDisposableDatabase } from './guards.js';

/**
 * Synthetic fixture framework (IMP-02; IMP-007 §05 "Seed synthetic test users/roles,
 * currencies and explicitly illustrative approved test profiles with deterministic IDs").
 *
 * Rules every fixture set must follow:
 * - Synthetic data only: no real names, emails, tax numbers, bank details or credentials.
 * - Deterministic IDs via `fixtureId(namespace, key)`, so reseeding updates the same rows.
 * - Idempotent upserts keyed by those IDs; never TRUNCATE or delete rows it does not own.
 * - Never seed issued invoices, live approvals or production credentials.
 */
export interface FixtureSet {
  readonly name: string;
  apply(tx: ClientBase): Promise<void>;
}

/** Fixture namespace UUID (random constant; changing it changes every fixture ID). */
const FIXTURE_NAMESPACE = '6f1d3c2a-8b4e-4f7a-9c1d-2e3f4a5b6c7d';

/** RFC 4122 version-5 (SHA-1, name-based) UUID: stable across runs and machines. */
export function fixtureId(namespace: string, key: string): string {
  const ns = Buffer.from(FIXTURE_NAMESPACE.replaceAll('-', ''), 'hex');
  const hash = createHash('sha1').update(ns).update(`${namespace}:${key}`, 'utf8').digest();
  hash[6] = ((hash[6] ?? 0) & 0x0f) | 0x50;
  hash[8] = ((hash[8] ?? 0) & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const FIXTURE_USER = fixtureId('user', 'fixture-approver');

/** One draft-then-approved profile; approved rows are immutable, so existing ones are skipped. */
async function approvedProfile(
  tx: ClientBase,
  key: string,
  spec: { treatment: string; reason: string; components: readonly [string, string][] },
): Promise<void> {
  const id = fixtureId('tax-profile', `${key}:1`);
  const exists = await tx.query('SELECT 1 FROM billing.tax_profiles WHERE id = $1', [id]);
  if (exists.rowCount !== 0) return;
  await tx.query(
    `INSERT INTO billing.tax_profiles (id, profile_key, version, jurisdiction, treatment, document_type,
                                       effective_from, reason, rounding_policy)
     VALUES ($1, $2, 1, 'IN_GST', $3, 'INVOICE', '2026-04-01', $4, 'HALF_UP_COMPONENT')`,
    [id, key, spec.treatment, spec.reason],
  );
  let ordinal = 1;
  for (const [code, rate] of spec.components) {
    await tx.query(
      `INSERT INTO billing.tax_profile_components (id, profile_id, code, rate, ordinal) VALUES ($1, $2, $3, $4, $5)`,
      [fixtureId('tax-component', `${key}:${code}`), id, code, rate, ordinal++],
    );
  }
  await tx.query(
    `UPDATE billing.tax_profiles SET status = 'APPROVED', approved_by = $2, approved_at = now() WHERE id = $1`,
    [id, FIXTURE_USER],
  );
}

/**
 * Explicitly illustrative TEST tax profiles and a TEST exchange rate (BSD-006 §26:
 * "test-only 18% split 9+9 and IGST 18, approved zero-tax test profile"; "rate USD→INR
 * 85 test"). Keys start with TEST- so they can never be mistaken for approved rules.
 * Approved by a synthetic fixture user that has no role and cannot sign in.
 */
export const billingTestFixtures: FixtureSet = {
  name: 'billing-test-profiles',
  async apply(tx) {
    await tx.query(
      `INSERT INTO billing.users (id, auth_subject, email, display_name)
       VALUES ($1, $2, 'fixture-approver@example.test', 'Synthetic fixture approver')
       ON CONFLICT (id) DO NOTHING`,
      [FIXTURE_USER, fixtureId('auth-subject', 'fixture-approver')],
    );
    await approvedProfile(tx, 'TEST-GST-18-INTRA', {
      treatment: 'TAXABLE',
      reason: 'TEST ONLY: illustrative intra-state 18% (CGST 9 + SGST 9). Not an approved rule.',
      components: [
        ['CGST', '9'],
        ['SGST', '9'],
      ],
    });
    await approvedProfile(tx, 'TEST-GST-18-INTER', {
      treatment: 'TAXABLE',
      reason: 'TEST ONLY: illustrative inter-state IGST 18%. Not an approved rule.',
      components: [['IGST', '18']],
    });
    await approvedProfile(tx, 'TEST-EXPORT-LUT-ZERO', {
      treatment: 'EXPORT_LUT',
      reason: 'TEST ONLY: illustrative zero-tax export under LUT. Not an approved rule.',
      components: [],
    });
    await tx.query(
      `INSERT INTO billing.exchange_rates (id, from_currency, to_currency, rate, rate_date, source, purpose, approved_by)
       VALUES ($1, 'USD', 'INR', 85, '2026-04-01', 'TEST ONLY synthetic rate', 'REPORTING', $2)
       ON CONFLICT (id) DO NOTHING`,
      [fixtureId('exchange-rate', 'USD-INR-test'), FIXTURE_USER],
    );
  },
};

/**
 * Fixture sets applied by `pnpm db:seed:test`, in order (disposable databases only).
 * Identity and directory fixtures are created by tests themselves; issued invoices and
 * live approvals are never seeded.
 */
export const SYNTHETIC_FIXTURES: readonly FixtureSet[] = [billingTestFixtures];

/** Arbitrary constant key for the advisory lock that serialises concurrent seeds. */
const SEED_LOCK_KEY = 4_243_001;

export interface SeedResult {
  readonly environment: string;
  readonly applied: readonly string[];
}

/**
 * Applies fixture sets in a single transaction, as the migration identity, after the
 * disposable-database guard passes. Any failure rolls back every set.
 */
export async function seedSyntheticData(
  client: ClientBase,
  sets: readonly FixtureSet[] = SYNTHETIC_FIXTURES,
  env: NodeJS.ProcessEnv = process.env,
): Promise<SeedResult> {
  const environment = await assertDisposableDatabase(client, env);
  await client.query('BEGIN');
  try {
    await client.query('SELECT pg_advisory_xact_lock($1)', [SEED_LOCK_KEY]);
    for (const set of sets) await set.apply(client);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
  return { environment, applied: sets.map((s) => s.name) };
}
