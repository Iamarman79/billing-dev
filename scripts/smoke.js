// Smoke test for a running system (IMP-01): `pnpm smoke`.
// Start the services first (`pnpm dev` or `pnpm start`) in another terminal.
// Prints a plain PASS/FAIL line per check and exits 1 if anything fails.
// Read-only: it only sends GET/POST requests to local health endpoints.

const API = process.env.SMOKE_API_URL ?? 'http://127.0.0.1:3000';
const WORKER = process.env.SMOKE_WORKER_URL ?? 'http://127.0.0.1:3100';
const WEB_CANDIDATES = process.env.SMOKE_WEB_URL
  ? [process.env.SMOKE_WEB_URL]
  : ['http://127.0.0.1:5173', 'http://127.0.0.1:4173'];

const out = (line) => process.stdout.write(`${line}\n`);

async function request(url, method = 'GET') {
  try {
    const res = await fetch(url, { method, signal: AbortSignal.timeout(3000) });
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: res.status, headers: res.headers, text, json };
  } catch {
    return { status: 0, headers: new Headers(), text: '', json: undefined };
  }
}

async function findWeb() {
  for (const base of WEB_CANDIDATES) {
    if ((await request(`${base}/health.json`)).status === 200) return base;
  }
  return undefined;
}

/** PASS if the database check is ok, WARN if not configured, FAIL otherwise. */
function databaseResult(response) {
  const check = response.json?.checks?.find((c) => c.name === 'database');
  if (check?.status === 'ok') return true;
  if (check?.status === 'degraded') return 'warn';
  return false;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function main() {
  const web = await findWeb();
  const checks = [
    [
      'API is alive',
      async () => {
        const r = await request(`${API}/health/live`);
        return r.status === 200 && r.json?.status === 'ok';
      },
    ],
    ['API is ready to work', async () => (await request(`${API}/health/ready`)).status === 200],
    [
      'API gives every request a tracking ID',
      async () =>
        UUID.test((await request(`${API}/health/live`)).headers.get('x-request-id') ?? ''),
    ],
    [
      'API answers unknown pages with a safe "not found" message',
      async () => {
        const r = await request(`${API}/this-page-does-not-exist`);
        return r.status === 404 && r.json?.error?.code === 'NOT_FOUND';
      },
    ],
    ['Worker is alive', async () => (await request(`${WORKER}/health/live`)).status === 200],
    [
      'Worker is ready (its heartbeat is fresh)',
      async () => {
        const r = await request(`${WORKER}/health/ready`);
        return r.status === 200 && r.json?.checks?.[0]?.name === 'runner';
      },
    ],
    [
      'Worker refuses actions it does not support',
      async () => (await request(`${WORKER}/health/live`, 'POST')).status === 405,
    ],
    [
      'API is connected to the database',
      async () => databaseResult(await request(`${API}/health/ready`)),
    ],
    [
      'Worker is connected to the database',
      async () => databaseResult(await request(`${WORKER}/health/ready`)),
    ],
    ['Website is up', async () => web !== undefined],
    [
      'Website can reach the API',
      async () =>
        web !== undefined && (await request(`${web}/health/live`)).json?.service === 'api',
    ],
  ];

  out('');
  out('Invoice & Billing - smoke test');
  out(`  API ${API} | Worker ${WORKER} | Website ${web ?? 'not found on 5173 or 4173'}`);
  out('');
  let failed = 0;
  let warned = 0;
  for (const [name, check] of checks) {
    const result = await check().catch(() => false);
    if (result === 'warn') {
      warned += 1;
      out(`  WARN  ${name} (no database configured: run "pnpm db:up", then restart)`);
    } else {
      if (!result) failed += 1;
      out(`  ${result ? 'PASS' : 'FAIL'}  ${name}`);
    }
  }
  out('');
  if (failed === 0) {
    out(
      warned === 0
        ? `All ${checks.length} checks passed.`
        : `${checks.length - warned} checks passed, ${warned} warning(s).`,
    );
    if (web) out(`Open ${web} in your browser to see the status page.`);
  } else {
    out(`${failed} of ${checks.length} checks failed.`);
    out('Is the system running? Start it with "pnpm dev" (or "pnpm start") in another terminal.');
    process.exitCode = 1;
  }
}

await main();
