// Prisma CLI configuration (IMP-02). Migrations always use the migration identity's
// direct connection (DIRECT_URL), never a runtime identity (BSD-006 §02).
import { defineConfig } from 'prisma/config';

const url = process.env.DIRECT_URL;

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  ...(url === undefined ? {} : { datasource: { url } }),
});
