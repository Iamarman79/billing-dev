import { startPostgresCluster } from '@billing/database/testing';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    pgAdminUrl: string;
  }
}

/** Same isolation as the database package: TEST_DATABASE_ADMIN_URL or a private cluster. */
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
