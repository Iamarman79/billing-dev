import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type FixtureSet,
  UnsafeDatabaseError,
  fixtureId,
  readEnvironmentMarker,
  seedSyntheticData,
} from '../../src/index.js';
import type { TestDatabase } from '../../src/testing/index.js';
import { newTestDatabase } from './helpers.js';

const TEST_ENV = { NODE_ENV: 'test' } as NodeJS.ProcessEnv;

/** A test-only fixture set over a probe table (M01a has no business tables yet). */
const probeFixtures: FixtureSet = {
  name: 'probe',
  async apply(tx) {
    for (const key of ['alpha', 'beta']) {
      await tx.query(
        `INSERT INTO billing.fixture_probe (id, label) VALUES ($1, $2)
         ON CONFLICT (id) DO UPDATE SET label = EXCLUDED.label`,
        [fixtureId('probe', key), `Synthetic ${key}`],
      );
    }
  },
};

const failingFixtures: FixtureSet = {
  name: 'failing',
  async apply(tx) {
    await tx.query(`UPDATE billing.fixture_probe SET label = 'changed'`);
    throw new Error('fixture failure');
  },
};

describe('synthetic reseed (IMP-02 "safe reseed")', () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await newTestDatabase();
    const migrator = await db.connect('migrator');
    try {
      await migrator.query(
        'CREATE TABLE billing.fixture_probe (id uuid PRIMARY KEY, label text NOT NULL)',
      );
      // A row the fixtures do not own: reseeding must never touch it.
      await migrator.query(
        `INSERT INTO billing.fixture_probe VALUES ('00000000-0000-4000-8000-000000000001', 'not a fixture')`,
      );
    } finally {
      await migrator.end();
    }
  });
  afterAll(() => db.drop());

  async function rows(): Promise<{ id: string; label: string }[]> {
    const c = await db.connect('admin');
    try {
      return (
        await c.query<{ id: string; label: string }>(
          'SELECT id, label FROM billing.fixture_probe ORDER BY id',
        )
      ).rows;
    } finally {
      await c.end();
    }
  }

  it('runs on a database marked "test"', async () => {
    const c = await db.connect('migrator');
    try {
      expect(await readEnvironmentMarker(c)).toBe('test');
      expect(await seedSyntheticData(c, undefined, TEST_ENV)).toEqual({
        environment: 'test',
        applied: ['billing-test-profiles'],
      });
      // Reseeding is a no-op, and every seeded rule is clearly marked as a test.
      await seedSyntheticData(c, undefined, TEST_ENV);
      const profiles = await c.query<{ profile_key: string; status: string; components: string }>(
        `SELECT p.profile_key, p.status, coalesce(string_agg(t.code || ' ' || t.rate::text, ', ' ORDER BY t.ordinal), '') AS components
           FROM billing.tax_profiles p LEFT JOIN billing.tax_profile_components t ON t.profile_id = p.id
          GROUP BY p.id ORDER BY p.profile_key`,
      );
      expect(profiles.rows).toEqual([
        { profile_key: 'TEST-EXPORT-LUT-ZERO', status: 'APPROVED', components: '' },
        { profile_key: 'TEST-GST-18-INTER', status: 'APPROVED', components: 'IGST 18.000000' },
        {
          profile_key: 'TEST-GST-18-INTRA',
          status: 'APPROVED',
          components: 'CGST 9.000000, SGST 9.000000',
        },
      ]);
      const roles = await c.query(
        `SELECT 1 FROM billing.user_roles ur JOIN billing.users u ON u.id = ur.user_id WHERE u.email = 'fixture-approver@example.test'`,
      );
      expect(roles.rowCount).toBe(0); // the fixture approver has no access
    } finally {
      await c.end();
    }
  });

  it('is deterministic and idempotent: reseeding yields identical rows', async () => {
    const c = await db.connect('migrator');
    try {
      await seedSyntheticData(c, [probeFixtures], TEST_ENV);
      const first = await rows();
      await seedSyntheticData(c, [probeFixtures], TEST_ENV);
      await seedSyntheticData(c, [probeFixtures], TEST_ENV);
      expect(await rows()).toEqual(first);
      expect(first).toHaveLength(3);
      expect(first.map((r) => r.id)).toContain(fixtureId('probe', 'alpha'));
      expect(first).toContainEqual({
        id: '00000000-0000-4000-8000-000000000001',
        label: 'not a fixture',
      });
    } finally {
      await c.end();
    }
  });

  it('rolls back every change when any fixture set fails', async () => {
    const before = await rows();
    const c = await db.connect('migrator');
    try {
      await expect(
        seedSyntheticData(c, [probeFixtures, failingFixtures], TEST_ENV),
      ).rejects.toThrow('fixture failure');
    } finally {
      await c.end();
    }
    expect(await rows()).toEqual(before);
  });

  it('refuses when NODE_ENV=production', async () => {
    const c = await db.connect('migrator');
    try {
      await expect(
        seedSyntheticData(c, [probeFixtures], { NODE_ENV: 'production' }),
      ).rejects.toBeInstanceOf(UnsafeDatabaseError);
    } finally {
      await c.end();
    }
  });
});

describe('reseed refuses databases not marked local/test', () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await newTestDatabase();
  });
  afterAll(() => db.drop());

  async function markAs(value: string | undefined): Promise<void> {
    const admin = await db.connect('admin');
    try {
      const name = admin.escapeIdentifier(db.name);
      await admin.query(
        value === undefined
          ? `ALTER DATABASE ${name} RESET billing.environment`
          : `ALTER DATABASE ${name} SET billing.environment = ${admin.escapeLiteral(value)}`,
      );
    } finally {
      await admin.end();
    }
  }

  it.each([
    ['unset', undefined],
    ['production', 'production'],
    ['staging', 'staging'],
  ])('refuses when the marker is %s', async (_label, value) => {
    await markAs(value);
    const c = await db.connect('migrator');
    try {
      await expect(seedSyntheticData(c, [], TEST_ENV)).rejects.toBeInstanceOf(UnsafeDatabaseError);
    } finally {
      await c.end();
    }
  });

  it('cannot be fooled by setting the marker in the session', async () => {
    await markAs('production');
    const c = await db.connect('migrator');
    try {
      await c.query(`SET billing.environment = 'test'`);
      await expect(seedSyntheticData(c, [], TEST_ENV)).rejects.toBeInstanceOf(UnsafeDatabaseError);
    } finally {
      await c.end();
    }
  });
});
