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

/**
 * Fixture sets applied by `pnpm db:seed:test`, in order.
 *
 * Empty for M01a: the foundation migration creates the private schema and privileges
 * but no tables. Identity, role/permission and currency fixtures arrive with M01b
 * (IMP-06/IMP-08), as listed in BSD-006 §26 "Seed data (synthetic only)".
 */
export const SYNTHETIC_FIXTURES: readonly FixtureSet[] = [];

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
