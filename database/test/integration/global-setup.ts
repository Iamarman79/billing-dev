import type { TestProject } from 'vitest/node';
import { startPostgresCluster } from '../../src/testing/index.js';

declare module 'vitest' {
  export interface ProvidedContext {
    /** Superuser URL to the `postgres` database of the isolated test server. */
    pgAdminUrl: string;
  }
}

/**
 * Isolated PostgreSQL for integration tests (IMP-02). Uses TEST_DATABASE_ADMIN_URL when
 * set (e.g. a CI service container), otherwise starts a private, throwaway cluster on a
 * random 127.0.0.1 port in a temp directory. Never point this at a shared database.
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const external = process.env.TEST_DATABASE_ADMIN_URL;
  if (external !== undefined && external !== '') {
    project.provide('pgAdminUrl', external);
    return () => Promise.resolve();
  }
  const server = await startPostgresCluster({ ephemeral: true });
  project.provide('pgAdminUrl', server.adminUrl('postgres'));
  return () => server.stop();
}
