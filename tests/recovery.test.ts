import { SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  formatRecoveryCode,
  generateRecoveryCodes,
  normalizeRecoveryCode,
  RECOVERY_CODE_COUNT,
} from '../src/core/recovery';
import { sessionCookieName } from '../src/worker/lib/session';
import { migrate, ORIGIN, postJson, seedBusiness, seedRecoveryCode, wipe } from './helpers';

beforeEach(async () => {
  await migrate();
  await wipe();
});

describe('recovery codes', () => {
  it('issues nine distinct codes in the readable format', () => {
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(RECOVERY_CODE_COUNT);
    expect(new Set(codes).size).toBe(RECOVERY_CODE_COUNT);
    for (const code of codes) expect(code).toMatch(/^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
  });

  it('leaves out the characters people misread', () => {
    const joined = generateRecoveryCodes(40).join('');
    expect(joined).not.toMatch(/[01IO]/);
  });

  it('accepts what a person types back', () => {
    expect(normalizeRecoveryCode('abcd efgh')).toBe('ABCD-EFGH');
    expect(normalizeRecoveryCode('  abcd-efgh ')).toBe('ABCD-EFGH');
    expect(normalizeRecoveryCode(formatRecoveryCode('ABCDEFGH'))).toBe('ABCD-EFGH');
  });

  it('rejects the wrong length or an unreadable character', () => {
    expect(normalizeRecoveryCode('ABCD-EFG')).toBeNull();
    expect(normalizeRecoveryCode('ABCD-EFGHJ')).toBeNull();
    expect(normalizeRecoveryCode('ABCD-EFG0')).toBeNull();
    expect(normalizeRecoveryCode('ABCD-EFGI')).toBeNull();
  });
});

describe('recovery sign-in', () => {
  it('spends a code once and opens a restricted session', async () => {
    const seeded = await seedBusiness('Alpha', 'owner');
    await seedRecoveryCode(seeded.businessId, seeded.staffId, 'ABCD-EFGH');

    const first = await postJson('/api/auth/recovery', { code: 'abcd efgh' });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ restricted: true });

    const cookie = first.headers.get('Set-Cookie') ?? '';
    expect(cookie).toContain(`${sessionCookieName(ORIGIN)}=`);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');

    const second = await postJson('/api/auth/recovery', { code: 'ABCD-EFGH' });
    expect(second.status).toBe(400);
  });

  it('refuses a code that was never issued', async () => {
    const response = await postJson('/api/auth/recovery', { code: 'ZZZZ-ZZZZ' });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'That recovery code is not valid.' });
  });

  it('lets the restricted session register a passkey and nothing else', async () => {
    const seeded = await seedBusiness('Alpha', 'owner', true);

    const forbidden = await SELF.fetch('https://take-a-number.test/api/staff', {
      headers: { Cookie: seeded.cookie },
    });
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toMatchObject({ code: 'restricted' });

    const begin = await postJson('/api/auth/passkey/begin', {}, seeded.cookie);
    expect(begin.status).toBe(200);
    const body = (await begin.json()) as { options: { challenge: string; rp: { id: string } } };
    expect(typeof body.options.challenge).toBe('string');
    expect(body.options.rp.id).toBe('take-a-number.test');
  });
});
