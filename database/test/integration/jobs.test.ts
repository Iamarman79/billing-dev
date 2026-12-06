import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  claimJob,
  completeJob,
  enqueueJob,
  extendLease,
  failJob,
  reclaimExpiredLeases,
  retryDelaySeconds,
  sanitizeErrorSummary,
} from '../../src/index.js';
import type { TestDatabase } from '../../src/testing/index.js';
import { DENIED, newTestDatabase, sqlState } from './helpers.js';

/** Early M04a durable jobs (IMP-11 "staged job claim"; BSD-006 §16; AT-23). */
describe('durable jobs', () => {
  let db: TestDatabase;
  let api: pg.Client;
  let worker: pg.Client;

  beforeAll(async () => {
    db = await newTestDatabase();
    api = await db.connect('api');
    worker = await db.connect('worker');
  });
  afterAll(async () => {
    await api.end();
    await worker.end();
    await db.drop();
  });

  const status = async (id: string) =>
    (
      await worker.query<{
        status: string;
        attempt: number;
        run_after: Date;
        last_error_summary: string | null;
      }>('SELECT status, attempt, run_after, last_error_summary FROM billing.jobs WHERE id = $1', [
        id,
      ])
    ).rows[0];

  it('enqueues idempotently by key; the API cannot run or edit jobs', async () => {
    const first = await enqueueJob(api, {
      key: 'pdf:inv-1',
      type: 'invoice.pdf',
      payload: { invoiceId: 'x' },
    });
    const again = await enqueueJob(api, {
      key: 'pdf:inv-1',
      type: 'invoice.pdf',
      payload: { invoiceId: 'x' },
    });
    expect(first.created).toBe(true);
    expect(again).toEqual({ id: first.id, created: false });
    // The API may only requeue reviewed jobs (IMP-18): never run them or edit payloads.
    expect(await sqlState(api, `UPDATE billing.jobs SET status = 'RUNNING'`)).toBe('23514');
    expect(await sqlState(api, `UPDATE billing.jobs SET payload = '{}'`)).toBe(DENIED);
    expect(await sqlState(api, `UPDATE billing.jobs SET lease_token = gen_random_uuid()`)).toBe(
      DENIED,
    );
    expect(await sqlState(api, 'DELETE FROM billing.jobs')).toBe(DENIED);
    // Payloads carry resource IDs only: objects, and small.
    expect(
      await sqlState(
        api,
        `INSERT INTO billing.jobs (job_key, type, payload) VALUES ('k2', 'x', '[1]')`,
      ),
    ).toBe('23514');
    const big = JSON.stringify({ blob: 'x'.repeat(10_000) });
    expect(
      await sqlState(
        api,
        `INSERT INTO billing.jobs (job_key, type, payload) VALUES ('k3', 'x', '${big}')`,
      ),
    ).toBe('23514');
    // Clean up for the claim tests: finish it as the worker.
    const job = await claimJob(worker, { workerId: 'w0', leaseSeconds: 60 });
    expect(job?.id).toBe(first.id);
    expect(await completeJob(worker, { id: first.id, leaseToken: job?.leaseToken ?? '' })).toBe(
      true,
    );
  });

  it('never gives the same job to two concurrent workers', async () => {
    for (let i = 0; i < 40; i++) {
      await enqueueJob(api, { key: `race:${String(i)}`, type: 'race', payload: { n: i } });
    }
    const clients = await Promise.all(Array.from({ length: 5 }, () => db.connect('worker')));
    try {
      const claimed = await Promise.all(
        clients.map(async (c, w) => {
          const mine: string[] = [];
          for (;;) {
            const job = await claimJob(c, {
              workerId: `w${String(w)}`,
              leaseSeconds: 60,
              types: ['race'],
            });
            if (job === null) return mine;
            mine.push(job.id);
            expect(await completeJob(c, job)).toBe(true);
          }
        }),
      );
      const all = claimed.flat();
      expect(all).toHaveLength(40);
      expect(new Set(all).size).toBe(40);
      expect(claimed.filter((m) => m.length > 0).length).toBeGreaterThan(1); // really concurrent
    } finally {
      await Promise.all(clients.map((c) => c.end()));
    }
  });

  it('does not claim jobs before run_after, and filters by type', async () => {
    await enqueueJob(api, {
      key: 'later',
      type: 'later',
      payload: {},
      runAfter: new Date(Date.now() + 3_600_000),
    });
    expect(
      await claimJob(worker, { workerId: 'w', leaseSeconds: 60, types: ['later'] }),
    ).toBeNull();
    expect(
      await claimJob(worker, { workerId: 'w', leaseSeconds: 60, types: ['nothing'] }),
    ).toBeNull();
  });

  it('fences a worker whose lease expired and was reclaimed', async () => {
    const { id } = await enqueueJob(api, { key: 'fence', type: 'fence', payload: {} });
    const a = await claimJob(worker, { workerId: 'worker-a', leaseSeconds: 60, types: ['fence'] });
    expect(a?.attempt).toBe(1);
    // Worker A stalls past its lease.
    await worker.query(
      `UPDATE billing.jobs SET lease_until = now() - interval '1 second' WHERE id = $1`,
      [id],
    );
    expect(await reclaimExpiredLeases(worker)).toBe(1);
    expect((await status(id))?.status).toBe('QUEUED');
    const b = await claimJob(worker, { workerId: 'worker-b', leaseSeconds: 60, types: ['fence'] });
    expect(b?.attempt).toBe(2);
    expect(b?.leaseToken).not.toBe(a?.leaseToken);
    // A wakes up: every write with its old token is refused.
    expect(await completeJob(worker, a ?? { id, leaseToken: '' })).toBe(false);
    expect(await extendLease(worker, a ?? { id, leaseToken: '' }, 60)).toBe(false);
    expect(
      await failJob(worker, a ?? { id, leaseToken: '' }, {
        code: 'X',
        summary: 'x',
        retryable: true,
      }),
    ).toBeNull();
    expect(await extendLease(worker, b ?? { id, leaseToken: '' }, 60)).toBe(true);
    expect(await completeJob(worker, b ?? { id, leaseToken: '' })).toBe(true);
    // Finished jobs are history.
    expect(
      await sqlState(worker, `UPDATE billing.jobs SET status = 'QUEUED' WHERE id = '${id}'`),
    ).toBe(DENIED);
  });

  it('retries with backoff, then fails; unknown outcomes go to review', async () => {
    const { id } = await enqueueJob(api, {
      key: 'flaky',
      type: 'flaky',
      payload: {},
      maxAttempts: 2,
    });
    let job = await claimJob(worker, { workerId: 'w', leaseSeconds: 60, types: ['flaky'] });
    expect(
      await failJob(
        worker,
        job ?? { id, leaseToken: '' },
        { code: 'SMTP_4XX', summary: 'try later', retryable: true },
        () => 0.5,
      ),
    ).toBe('QUEUED');
    const queued = await status(id);
    expect(queued?.run_after.getTime()).toBeGreaterThan(Date.now() + 20_000); // ~30 s backoff
    await worker.query(`UPDATE billing.jobs SET run_after = now() WHERE id = $1`, [id]);
    job = await claimJob(worker, { workerId: 'w', leaseSeconds: 60, types: ['flaky'] });
    expect(
      await failJob(worker, job ?? { id, leaseToken: '' }, {
        code: 'SMTP_4XX',
        summary: 'again',
        retryable: true,
      }),
    ).toBe('FAILED');
    expect((await status(id))?.attempt).toBe(2);

    const unknown = await enqueueJob(api, { key: 'irp', type: 'irp.register', payload: {} });
    const j = await claimJob(worker, { workerId: 'w', leaseSeconds: 60, types: ['irp.register'] });
    expect(
      await failJob(worker, j ?? { id: unknown.id, leaseToken: '' }, {
        code: 'TIMEOUT',
        summary: 'no response from the provider',
        retryable: true,
        outcomeUnknown: true,
      }),
    ).toBe('REVIEW');
  });

  it('sends expired jobs of non-repeatable types to review', async () => {
    const { id } = await enqueueJob(api, { key: 'irp-2', type: 'irp.register', payload: {} });
    await claimJob(worker, { workerId: 'w', leaseSeconds: 60, types: ['irp.register'] });
    await worker.query(
      `UPDATE billing.jobs SET lease_until = now() - interval '1 second' WHERE id = $1`,
      [id],
    );
    await reclaimExpiredLeases(worker, { reviewTypes: ['irp.register'] });
    expect((await status(id))?.status).toBe('REVIEW');
  });

  it('keeps error text bounded and single-line; support can read but not change jobs', async () => {
    expect(sanitizeErrorSummary(`line1\nline2\t${'x'.repeat(600)}`)).toHaveLength(500);
    expect(sanitizeErrorSummary('a\n\nb')).toBe('a b');
    expect(retryDelaySeconds(1, () => 0.5)).toBe(30);
    expect(retryDelaySeconds(20, () => 1)).toBe(4320); // capped at 1 h, +20 %
    const support = await db.connect('support');
    try {
      expect(await sqlState(support, 'SELECT id FROM billing.jobs')).toBe('OK');
      await support.query('SET default_transaction_read_only = off');
      expect(await sqlState(support, `UPDATE billing.jobs SET status = 'QUEUED'`)).toBe(DENIED);
    } finally {
      await support.end();
    }
  });
});
