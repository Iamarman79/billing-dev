// Production web bundle guard (IMP-04/05): `pnpm check:bundle` after `pnpm build`.
// Fails if development-only code (fixture sign-in, component catalogue) or likely
// secrets reached the public bundle. Everything in apps/web/dist is public.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const dist = new URL('../apps/web/dist/', import.meta.url).pathname;
const FORBIDDEN = [
  ['fixture sign-in UI', /data-fixture-sessions|sign in as a test user/i],
  ['fixture session storage', /billing\.fixture-role/],
  ['dev component catalogue', /Component catalogue|\/dev\/components/],
  ['server-only variable names', /DATABASE_URL|DIRECT_URL|API_CURSOR_SECRET|SUPABASE_SERVICE_ROLE/],
  ['private key material', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['Supabase secret key', /sb_secret_[A-Za-z0-9_-]{8,}|service_role/],
  ['server-only Supabase variable', /SUPABASE_SECRET_KEY/],
  ['database connection string', /postgres(?:ql)?:\/\/[^"'\s]+:[^"'\s]+@/],
  ['source map reference', /sourceMappingURL=/],
];

function* files(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* files(path);
    else if (/\.(js|css|html)$/.test(entry.name)) yield path;
  }
}

let failures = 0;
let scanned = 0;
for (const file of files(dist)) {
  scanned += 1;
  const text = readFileSync(file, 'utf8');
  for (const [label, pattern] of FORBIDDEN) {
    if (pattern.test(text)) {
      failures += 1;
      process.stdout.write(`FAIL  ${label} in ${file.slice(dist.length)}\n`);
    }
  }
}
if (scanned === 0) {
  process.stdout.write('FAIL  no build output found; run `pnpm build` first\n');
  process.exitCode = 1;
} else if (failures > 0) {
  process.exitCode = 1;
} else {
  process.stdout.write(
    `PASS  ${String(scanned)} public web files contain no dev-only code or secrets\n`,
  );
}
