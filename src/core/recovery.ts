/**
 * Recovery codes are the way back in when a passkey is lost. Nine of them are
 * issued at setup, shown once, and each works once.
 *
 * The alphabet leaves out 0, 1, I and O, because these codes get written on
 * paper and typed back in later. Thirty-two characters means a random byte maps
 * to a character without modulo bias, 256 being an exact multiple of 32.
 */
export const RECOVERY_CODE_COUNT = 9;
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const CODE_LENGTH = 8;

export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT): string[] {
  const codes: string[] = [];
  const seen = new Set<string>();

  while (codes.length < count) {
    const bytes = new Uint8Array(CODE_LENGTH);
    crypto.getRandomValues(bytes);
    let raw = '';
    for (const byte of bytes) raw += ALPHABET.charAt(byte % ALPHABET.length);
    // A repeat would waste one of the nine, so it is replaced rather than kept.
    if (seen.has(raw)) continue;
    seen.add(raw);
    codes.push(formatRecoveryCode(raw));
  }

  return codes;
}

export function formatRecoveryCode(raw: string): string {
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

/**
 * Accepts what a person actually types: lower case, spaces, no dash. Returns
 * null for anything that cannot be a code, so the caller never has to guess.
 */
export function normalizeRecoveryCode(input: string): string | null {
  const compact = input.replace(/[\s-]/g, '').toUpperCase();
  if (compact.length !== CODE_LENGTH) return null;
  for (const char of compact) {
    if (!ALPHABET.includes(char)) return null;
  }
  return formatRecoveryCode(compact);
}
