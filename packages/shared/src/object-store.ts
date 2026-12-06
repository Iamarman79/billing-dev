import { createHash } from 'node:crypto';
import { mkdir, open, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

/**
 * Private object storage for generated documents (IMP-19; BSD-006 §15; SR-07.2).
 * Write-once: an existing object is never overwritten (a regenerated PDF is a new
 * generation with a new key). Keys are server-chosen paths, never user input.
 * Local development uses a folder; staging/production use a private bucket (provider
 * setup is blocked with IMP-05), behind the same interface.
 */
export interface StoredObject {
  readonly key: string;
  readonly sha256: string;
  readonly size: number;
}

export interface ObjectStore {
  /** Stores bytes under `key` unless it exists; returns what is stored under the key. */
  putOnce(key: string, bytes: Uint8Array): Promise<StoredObject & { created: boolean }>;
  get(key: string): Promise<Uint8Array>;
  head(key: string): Promise<StoredObject | null>;
}

export class ObjectKeyError extends Error {
  override readonly name = 'ObjectKeyError';
}

const KEY = /^[A-Za-z0-9][A-Za-z0-9/_.-]{0,511}$/;
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

export function createLocalObjectStore(root: string): ObjectStore {
  const resolve = (key: string) => {
    if (!KEY.test(key) || key.includes('..') || key.includes('//'))
      throw new ObjectKeyError(`invalid object key: ${key}`);
    const full = path.resolve(root, key);
    if (!full.startsWith(path.resolve(root) + path.sep))
      throw new ObjectKeyError('object key escapes the store');
    return full;
  };
  const head = async (key: string): Promise<StoredObject | null> => {
    try {
      const bytes = await readFile(resolve(key));
      return { key, sha256: sha256(bytes), size: bytes.byteLength };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  };
  return {
    async putOnce(key, bytes) {
      const full = resolve(key);
      await mkdir(path.dirname(full), { recursive: true, mode: 0o700 });
      try {
        // 'wx' fails if the file exists: never overwrite a stored object.
        const handle = await open(full, 'wx', 0o600);
        try {
          await handle.writeFile(bytes);
          await handle.sync();
        } finally {
          await handle.close();
        }
        return { key, sha256: sha256(bytes), size: bytes.byteLength, created: true };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        const existing = await head(key);
        if (existing === null) throw error;
        return { ...existing, created: false };
      }
    },
    async get(key) {
      return readFile(resolve(key));
    },
    head,
  };
}

/** Exists and is a directory (for readiness/config checks). */
export async function isDirectory(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}
