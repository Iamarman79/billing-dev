import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** PostgreSQL major version the project targets (Supabase default; see ADR-0002). */
export const TARGET_POSTGRES_MAJOR = 17;

export interface PostgresServer {
  /** Superuser URL for the given database (default `postgres`). Test/local use only. */
  adminUrl(database?: string): string;
  readonly port: number;
  readonly version: string;
  stop(): Promise<void>;
}

/**
 * Locates PostgreSQL server binaries: $PG_BIN, then Homebrew's keg-only
 * postgresql@17, then `pg_config --bindir`.
 */
export async function resolvePostgresBin(env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const candidates = [
    env.PG_BIN,
    `/opt/homebrew/opt/postgresql@${TARGET_POSTGRES_MAJOR}/bin`,
    `/usr/local/opt/postgresql@${TARGET_POSTGRES_MAJOR}/bin`,
    `/usr/lib/postgresql/${TARGET_POSTGRES_MAJOR}/bin`,
  ];
  for (const dir of candidates) {
    if (dir !== undefined && dir !== '' && existsSync(join(dir, 'initdb'))) return dir;
  }
  try {
    const { stdout } = await run('pg_config', ['--bindir']);
    const dir = stdout.trim();
    if (existsSync(join(dir, 'initdb'))) return dir;
  } catch {
    // fall through to the error below
  }
  throw new Error(
    `PostgreSQL ${TARGET_POSTGRES_MAJOR} server binaries not found. Install them ` +
      `(macOS: brew install postgresql@${TARGET_POSTGRES_MAJOR}) or set PG_BIN to the bin directory.`,
  );
}

export async function postgresVersion(bin: string): Promise<{ text: string; major: number }> {
  const { stdout } = await run(join(bin, 'postgres'), ['--version']);
  const match = /(\d+)\.(\d+)/.exec(stdout);
  return { text: stdout.trim(), major: Number(match?.[1] ?? 0) };
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => {
        if (address !== null && typeof address === 'object') resolve(address.port);
        else reject(new Error('could not allocate a port'));
      });
    });
  });
}

export interface ClusterOptions {
  /** Data directory parent; a fresh temp directory when omitted (removed on stop). */
  readonly dir?: string;
  readonly port?: number;
  /** Superuser password; random when omitted. */
  readonly superuserPassword?: string;
  /** Faster but unsafe durability settings, for throwaway test clusters only. */
  readonly ephemeral?: boolean;
  readonly bin?: string;
}

/**
 * Initialises (if needed) and starts a private PostgreSQL cluster bound to 127.0.0.1
 * with password authentication. Used for isolated integration tests and the local
 * development database; never for shared or deployed environments.
 */
export async function startPostgresCluster(options: ClusterOptions = {}): Promise<PostgresServer> {
  const bin = options.bin ?? (await resolvePostgresBin());
  const version = await postgresVersion(bin);
  if (version.major !== TARGET_POSTGRES_MAJOR && process.env.PG_ALLOW_ANY_MAJOR !== '1') {
    throw new Error(
      `Found ${version.text}; this project targets PostgreSQL ${TARGET_POSTGRES_MAJOR}. ` +
        `Set PG_BIN to a ${TARGET_POSTGRES_MAJOR}.x bin directory.`,
    );
  }

  const ownsDir = options.dir === undefined;
  const root = options.dir ?? (await mkdtemp(join(tmpdir(), 'billing-pg-')));
  const data = join(root, 'data');
  const password = options.superuserPassword ?? randomBytes(24).toString('hex');
  const port = options.port ?? (await freePort());

  if (!existsSync(join(data, 'PG_VERSION'))) {
    await mkdir(root, { recursive: true, mode: 0o700 });
    const pwfile = join(root, '.pwfile');
    await writeFile(pwfile, `${password}\n`, { mode: 0o600 });
    try {
      await run(join(bin, 'initdb'), [
        '-D',
        data,
        '-U',
        'postgres',
        `--pwfile=${pwfile}`,
        '--auth=scram-sha-256',
        '--encoding=UTF8',
        '--locale=C',
        '--no-instructions',
      ]);
    } finally {
      await rm(pwfile, { force: true });
    }
    await chmod(data, 0o700);
  }

  const settings = [
    `-p ${String(port)}`,
    '-c listen_addresses=127.0.0.1',
    // TCP only. No Unix socket: its path is limited to ~103 bytes on macOS, which deep
    // project directories exceed, and nothing here connects through it.
    "-c unix_socket_directories=''",
    ...(options.ephemeral === true
      ? ['-c fsync=off', '-c synchronous_commit=off', '-c full_page_writes=off']
      : []),
  ].join(' ');
  await run(join(bin, 'pg_ctl'), [
    '-D',
    data,
    '-o',
    settings,
    '-l',
    join(root, 'server.log'),
    '-w',
    'start',
  ]);

  return {
    port,
    version: version.text,
    adminUrl: (database = 'postgres') =>
      `postgresql://postgres:${encodeURIComponent(password)}@127.0.0.1:${String(port)}/${database}`,
    async stop() {
      await run(join(bin, 'pg_ctl'), ['-D', data, '-m', 'fast', '-w', 'stop']).catch(
        () => undefined,
      );
      if (ownsDir) await rm(root, { recursive: true, force: true });
    },
  };
}
