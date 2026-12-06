import { describe, expect, it } from 'vitest';
import { signToken, ticketTokenSchema, verifyToken } from '../src/worker/lib/tokens';

const secret = 'a-secret-for-this-test-only';
const payload = {
  t: 'ticket-1',
  l: 'location-1',
  s: 'service-1',
  n: 'B-006',
  iat: 1_700_000_000_000,
  exp: 1_700_086_400_000,
};

describe('signed tokens', () => {
  it('round-trips a valid token', async () => {
    const token = await signToken(secret, payload);
    expect(await verifyToken(secret, token, ticketTokenSchema)).toEqual(payload);
  });

  it('rejects a token signed with another key', async () => {
    const token = await signToken('the-wrong-key', payload);
    expect(await verifyToken(secret, token, ticketTokenSchema)).toBeNull();
  });

  it('rejects a payload edited after signing', async () => {
    const token = await signToken(secret, payload);
    const [body, signature] = token.split('.');
    const edited = JSON.parse(atob((body ?? '').replace(/-/g, '+').replace(/_/g, '/')));
    edited.n = 'B-001';
    const forgedBody = btoa(JSON.stringify(edited))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    expect(await verifyToken(secret, `${forgedBody}.${signature}`, ticketTokenSchema)).toBeNull();
  });

  it('rejects a well-signed payload that is missing fields', async () => {
    const token = await signToken(secret, { t: 'ticket-1' });
    expect(await verifyToken(secret, token, ticketTokenSchema)).toBeNull();
  });

  it('rejects a token with no signature', async () => {
    expect(await verifyToken(secret, 'only-a-body', ticketTokenSchema)).toBeNull();
  });
});
