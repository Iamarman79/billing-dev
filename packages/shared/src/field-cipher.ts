import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

/**
 * Application-level field encryption for bank account numbers (IMP-08; BSD-006 §06
 * "encrypt at rest via app key/KMS; key rotation plan"). AES-256-GCM with a random
 * 96-bit IV per value. Stored format: `v1:<keyId>:<iv>:<tag>:<ciphertext>` (base64url),
 * where keyId identifies the key so rotation can re-encrypt old values.
 */
export interface FieldCipher {
  readonly keyId: string;
  encrypt(plaintext: string): string;
  decrypt(token: string): string;
}

export class FieldCipherError extends Error {
  override readonly name = 'FieldCipherError';
}

export function parseEncryptionKey(raw: string): Buffer {
  const key = Buffer.from(raw.trim(), 'base64');
  if (key.length !== 32)
    throw new FieldCipherError('DATA_ENCRYPTION_KEY must be 32 bytes, base64-encoded');
  return key;
}

export function createFieldCipher(rawKey: string): FieldCipher {
  const key = parseEncryptionKey(rawKey);
  const keyId = createHash('sha256').update(key).digest('hex').slice(0, 8);
  return {
    keyId,
    encrypt(plaintext) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      return [
        'v1',
        keyId,
        iv.toString('base64url'),
        cipher.getAuthTag().toString('base64url'),
        ct.toString('base64url'),
      ].join(':');
    },
    decrypt(token) {
      const [version, id, iv, tag, ct] = token.split(':');
      if (version !== 'v1' || iv === undefined || tag === undefined || ct === undefined) {
        throw new FieldCipherError('unrecognised ciphertext format');
      }
      if (id !== keyId) throw new FieldCipherError('ciphertext was encrypted with a different key');
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
      decipher.setAuthTag(Buffer.from(tag, 'base64url'));
      return Buffer.concat([
        decipher.update(Buffer.from(ct, 'base64url')),
        decipher.final(),
      ]).toString('utf8');
    },
  };
}

/** Last four digits only, e.g. XXXX9012 (BSD-006: never show the full account). */
export function maskAccountNumber(accountNumber: string): string {
  return `XXXX${accountNumber.slice(-4)}`;
}

/** GSTIN/tax IDs in audit summaries and logs: first two and last four characters. */
export function maskTaxId(taxId: string | null): string | null {
  return taxId === null ? null : `${taxId.slice(0, 2)}••••${taxId.slice(-4)}`;
}
