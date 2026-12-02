/// <reference types="vitest/config" />
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import { defaultClientConditions, defaultServerConditions, defineConfig, loadEnv } from 'vite';

// Production security headers (vercel.json) are also served by `vite preview`, so the
// built app is tested locally under the same Content-Security-Policy (IMP-05).
interface VercelConfig {
  headers: { source: string; headers: { key: string; value: string }[] }[];
}
const vercel = JSON.parse(
  readFileSync(new URL('./vercel.json', import.meta.url), 'utf8'),
) as VercelConfig;
const productionHeaders = Object.fromEntries(
  (vercel.headers.find((h) => h.source === '/(.*)')?.headers ?? [])
    .filter((h) => h.key !== 'Strict-Transport-Security')
    .map((h) => [h.key, h.value]),
);

// Local development (IMP-07): expose ONLY the public Supabase values from
// .local/supabase.env to the browser. The secret key is never read into the bundle.
function loadLocalSupabasePublicEnv(): void {
  let text: string;
  try {
    text = readFileSync(new URL('../../.local/supabase.env', import.meta.url), 'utf8');
  } catch {
    return;
  }
  const value = (key: string) =>
    /^([A-Z_]+)=(.*)$/m
      .exec(text.split('\n').find((l) => l.startsWith(`${key}=`)) ?? '')?.[2]
      ?.trim();
  const url = value('SUPABASE_URL');
  const publishable = value('SUPABASE_PUBLISHABLE_KEY');
  if (process.env.VITE_SUPABASE_URL === undefined && url) process.env.VITE_SUPABASE_URL = url;
  if (
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY === undefined &&
    publishable?.startsWith('sb_publishable_')
  ) {
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY = publishable;
  }
}

// Resolve workspace packages from TypeScript source during dev/build/test.
const SOURCE_CONDITION = '@billing/source';

export default defineConfig(({ mode }) => {
  if (mode !== 'test') loadLocalSupabasePublicEnv();
  const env = loadEnv(mode, '../..', ['WEB_', 'VITE_']);
  const apiTarget = env.WEB_API_PROXY_TARGET || 'http://127.0.0.1:3000';
  // Dev/preview only: same-origin proxy to the API so no CORS is needed locally.
  // Trailing slash: proxy /health/live|ready only, not the web's own /health.json.
  const proxy = {
    '/health/': { target: apiTarget, changeOrigin: true },
    '/api/': { target: apiTarget, changeOrigin: true },
  };
  // End-to-end tests run their own server on another port (never clash with `pnpm dev`).
  const devPort = Number(env.WEB_DEV_PORT || 5173);

  return {
    envDir: '../..',
    plugins: [react(), tailwindcss()],
    resolve: { conditions: [SOURCE_CONDITION, ...defaultClientConditions] },
    ssr: { resolve: { conditions: [SOURCE_CONDITION, ...defaultServerConditions] } },
    server: { host: '127.0.0.1', port: devPort, strictPort: true, proxy },
    preview: { host: '127.0.0.1', port: 4173, strictPort: true, proxy, headers: productionHeaders },
    // 'hidden': maps are emitted for error triage but not referenced by the public bundle.
    build: { sourcemap: 'hidden' },
    // Component tests opt into jsdom per file (`// @vitest-environment jsdom`).
    test: { environment: 'node', include: ['test/**/*.test.{ts,tsx}'] },
  };
});
