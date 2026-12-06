import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { HealthCheckResult } from '@billing/shared';
import type pg from 'pg';
import { DATABASE_PACKAGE_DIR } from './migrate.js';

/**
 * Detects a database that is behind the code (migrations not applied).
 *
 * - `pendingMigrations` (migration identity): compares the migration folders shipped
 *   with this code to the finished rows in `billing._prisma_migrations`.
 * - `missingRelations` (any runtime identity): runtime roles may not read the migration
 *   history, so instead every table in the grants manifest must exist.
 */
export function shippedMigrations(): string[] {
  return readdirSync(join(DATABASE_PACKAGE_DIR, 'prisma', 'migrations'), { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
}

export async function pendingMigrations(migrator: Pick<pg.ClientBase, 'query'>): Promise<string[]> {
  const r = await migrator.query<{ migration_name: string }>(
    `SELECT migration_name FROM billing._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`,
  );
  const done = new Set(r.rows.map((x) => x.migration_name));
  return shippedMigrations().filter((m) => !done.has(m));
}

/** Tables the code expects (from the reviewed grants manifest). */
export function expectedRelations(): string[] {
  const manifest = JSON.parse(
    readFileSync(join(DATABASE_PACKAGE_DIR, 'grants.manifest.json'), 'utf8'),
  ) as {
    relations: Record<string, unknown>;
  };
  return Object.keys(manifest.relations).sort();
}

export async function missingRelations(db: Pick<pg.Pool, 'query'>): Promise<string[]> {
  const names = expectedRelations();
  const r = await db.query<{ name: string }>(
    `SELECT n AS name FROM unnest($1::text[]) AS n WHERE to_regclass('billing.' || n) IS NULL`,
    [names],
  );
  return r.rows.map((x) => x.name);
}

/** Readiness: degraded until every expected table exists ("run pnpm db:up"). */
export function createSchemaCheck(
  db: Pick<pg.Pool, 'query'>,
  onMissing?: (missing: string[]) => void,
): () => Promise<HealthCheckResult> {
  return async () => {
    try {
      const missing = await missingRelations(db);
      if (missing.length === 0) return { name: 'schema', status: 'ok' };
      onMissing?.(missing);
      return { name: 'schema', status: 'unavailable' };
    } catch {
      return { name: 'schema', status: 'unavailable' };
    }
  };
}
