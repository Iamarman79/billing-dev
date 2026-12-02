import { inject } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../src/testing/index.js';

/** Admin URL factory for the isolated server provided by global-setup.ts. */
export function adminUrl(database = 'postgres'): string {
  const url = new URL(inject('pgAdminUrl'));
  url.pathname = `/${database}`;
  return url.toString();
}

export function newTestDatabase(options: { migrate?: boolean } = {}): Promise<TestDatabase> {
  return createTestDatabase(adminUrl, options);
}

/** Runs `sql` and returns the SQLSTATE it failed with, or 'OK' if it succeeded. */
export async function sqlState(
  client: { query(sql: string): Promise<unknown> },
  sql: string,
): Promise<string> {
  try {
    await client.query(sql);
    return 'OK';
  } catch (error) {
    return typeof error === 'object' && error !== null && 'code' in error
      ? String(error.code)
      : 'UNKNOWN';
  }
}

/** SQLSTATE 42501: insufficient_privilege. */
export const DENIED = '42501';
