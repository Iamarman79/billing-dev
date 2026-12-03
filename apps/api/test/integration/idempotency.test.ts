import { randomUUID } from 'node:crypto';
import { createRuntimePool } from '@billing/database';
import { type TestDatabase, createTestDatabase } from '@billing/database/testing';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { withTransaction } from '../../src/lib/db.js';
import { canonicalJson, requestHash, runIdempotent } from '../../src/lib/idempotency.js';

/** Idempotent commands against real PostgreSQL (IMP-11; BSD-006 §16; AT-23). */

function adminUrl(database = 'postgres'): string {
  const url = new URL(inject('pgAdminUrl'));
  url.pathname = `/${database}`;
  return url.toString();
}

describe('idempotent commands', () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let actorId = '';
  let other = '';

  beforeAll(async () => {
    db = await createTestDatabase(adminUrl);
    pool = createRuntimePool({
      url: db.urls.api,
      applicationName: 'imp11-test',
      production: false,
      variableName: 'DATABASE_URL',
    });
    for (const name of ['one', 'two']) {
      const r = await pool.query<{ id: string }>(
        `INSERT INTO billing.users (auth_subject, email, display_name) VALUES ($1, $2, 'Synthetic') RETURNING id`,
        [randomUUID(), `${name}@example.test`],
      );
      if (name === 'one') actorId = r.rows[0]?.id ?? '';
      else other = r.rows[0]?.id ?? '';
    }
  });
  afterAll(async () => {
    await pool.end();
    await db.drop();
  });

  /** A command with a visible side effect: one audit row per real execution. */
  const command = (actor: string, key: string, body: unknown, fail = false) =>
    withTransaction(pool, (c) =>
      runIdempotent(
        c,
        {
          actorId: actor,
          operation: 'test.command',
          key,
          hash: requestHash({ route: 'POST /test', body }),
        },
        async () => {
          await c.query(
            `INSERT INTO billing.audit_logs (actor_id, actor_kind, action, entity_type, request_id, outcome, summary)
             VALUES ($1, 'USER', 'test.command', 'test', $2, 'SUCCESS', '{}')`,
            [actor, randomUUID()],
          );
          if (fail) throw new Error('command failed');
          return { status: 201, body: { id: key }, resourceId: randomUUID() };
        },
      ),
    );
  const executions = async () =>
    Number(
      (
        await pool.query<{ n: string }>(
          `SELECT count(*) AS n FROM billing.audit_logs WHERE action = 'test.command'`,
        )
      ).rows[0]?.n,
    );

  it('runs once and replays the stored result', async () => {
    const key = randomUUID();
    const first = await command(actorId, key, { amount: '100.00' });
    const replay = await command(actorId, key, { amount: '100.00' });
    expect(first.replayed).toBe(false);
    expect(replay).toEqual({ ...first, replayed: true });
    expect(await executions()).toBe(1);
  });

  it('refuses the same key with a different request', async () => {
    const key = randomUUID();
    await command(actorId, key, { amount: '100.00' });
    await expect(command(actorId, key, { amount: '999.00' })).rejects.toMatchObject({
      code: 'IDEMPOTENCY_MISMATCH',
      status: 409,
    });
  });

  it('scopes keys per actor', async () => {
    const key = randomUUID();
    const a = await command(actorId, key, { x: 1 });
    const b = await command(other, key, { x: 1 });
    expect(a.replayed).toBe(false);
    expect(b.replayed).toBe(false);
  });

  it('leaves no record when the command fails, so it can be retried', async () => {
    const key = randomUUID();
    const before = await executions();
    await expect(command(actorId, key, { y: 1 }, true)).rejects.toThrow('command failed');
    expect(await executions()).toBe(before); // rolled back with the command
    expect((await command(actorId, key, { y: 1 })).replayed).toBe(false);
  });

  it('executes exactly once under concurrent duplicates', async () => {
    const key = randomUUID();
    const before = await executions();
    const results = await Promise.all(
      Array.from({ length: 6 }, () => command(actorId, key, { z: 1 })),
    );
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    expect(new Set(results.map((r) => r.resourceId)).size).toBe(1);
    expect(await executions()).toBe(before + 1);
  });

  it('hashes requests canonically', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { y: 1, x: 2 }], c: undefined } })).toBe(
      '{"a":{"d":[2,{"x":2,"y":1}]},"b":1}',
    );
    expect(requestHash({ route: 'r', body: { a: 1, b: 2 } })).toBe(
      requestHash({ route: 'r', body: { b: 2, a: 1 } }),
    );
    expect(requestHash({ route: 'r', body: {}, revision: 1 })).not.toBe(
      requestHash({ route: 'r', body: {}, revision: 2 }),
    );
  });
});
