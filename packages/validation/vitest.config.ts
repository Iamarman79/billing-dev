import { defineConfig } from 'vitest/config';

export default defineConfig({
  ssr: { resolve: { conditions: ['@billing/source'] } },
  test: { environment: 'node', include: ['test/**/*.test.ts'] },
});
