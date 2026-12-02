/**
 * Indian GSTIN validation (SRS-005 field rules: "GSTIN syntax/checksum"; BSD-006 §06).
 * Syntax and checksum only: whether a registration is genuine and applicable is a
 * finance decision (never inferred from syntax alone).
 */
const GSTIN_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const CHARSET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** GST state/UT codes: 01–38 and 97 (other territory). */
export function isGstStateCode(code: string): boolean {
  if (!/^[0-9]{2}$/.test(code)) return false;
  const n = Number(code);
  return (n >= 1 && n <= 38) || n === 97;
}

/** The GSTIN check character for the first 14 characters (mod-36 scheme). */
export function gstinCheckCharacter(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const value = CHARSET.indexOf(first14.charAt(i));
    const product = value * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return CHARSET.charAt((36 - (sum % 36)) % 36);
}

export type GstinProblem = 'format' | 'state_code' | 'checksum';

/** Returns null when valid, otherwise the first problem found. */
export function gstinProblem(value: string): GstinProblem | null {
  if (!GSTIN_PATTERN.test(value)) return 'format';
  if (!isGstStateCode(value.slice(0, 2))) return 'state_code';
  if (gstinCheckCharacter(value.slice(0, 14)) !== value.charAt(14)) return 'checksum';
  return null;
}

export const GSTIN_MESSAGES: Record<GstinProblem, string> = {
  format: 'Enter a 15-character GSTIN, e.g. 27AAPFU0939F1ZV',
  state_code: 'The first two digits must be a valid GST state code',
  checksum: 'This GSTIN has a typo (its check character does not match)',
};
