import { SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { inviteState } from '../src/core/invite';
import { migrate, ORIGIN, postJson, seedBusiness, seedInvite, wipe } from './helpers';

beforeEach(async () => {
  await migrate();
  await wipe();
});

describe('invite state', () => {
  const now = 1_000_000;

  it('is open before it is used and before it expires', () => {
    expect(inviteState({ acceptedAt: null, expiresAt: now + 1 }, now)).toBe('open');
  });

  it('is accepted once claimed, even if it has also expired', () => {
    expect(inviteState({ acceptedAt: 1, expiresAt: now - 1 }, now)).toBe('accepted');
  });

  it('is expired at the stated moment', () => {
    expect(inviteState({ acceptedAt: null, expiresAt: now }, now)).toBe('expired');
  });
});

describe('invite endpoints', () => {
  it('previews an open invite without naming the token holder', async () => {
    const { businessId } = await seedBusiness('Alpha', 'owner');
    const { token } = await seedInvite(businessId, { role: 'manager' });

    const response = await SELF.fetch(`https://take-a-number.test/api/invite/${token}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      businessName: 'Alpha',
      role: 'manager',
      services: [],
    });
  });

  it('answers 404 for a token that was never issued', async () => {
    const response = await SELF.fetch(
      'https://take-a-number.test/api/invite/not-a-real-invite-token-at-all',
    );
    expect(response.status).toBe(404);
  });

  it('answers 410 for a used invite', async () => {
    const { businessId } = await seedBusiness('Alpha', 'owner');
    const { token } = await seedInvite(businessId, { acceptedAt: Date.now() });

    const response = await SELF.fetch(`https://take-a-number.test/api/invite/${token}`);
    expect(response.status).toBe(410);
  });

  it('answers 410 for an expired invite when registration begins', async () => {
    const { businessId } = await seedBusiness('Alpha', 'owner');
    const { token } = await seedInvite(businessId, { expiresAt: Date.now() - 1 });

    const response = await postJson('/api/auth/register/begin', { token, name: 'Sam' });
    expect(response.status).toBe(410);
    expect(await response.json()).toEqual({ error: 'This invite has expired. Ask for a new one.' });
  });

  it('issues registration options for an open invite', async () => {
    const { businessId } = await seedBusiness('Alpha', 'owner');
    const { token } = await seedInvite(businessId, { role: 'agent' });

    const response = await postJson('/api/auth/register/begin', { token, name: 'Sam' });
    expect(response.status).toBe(200);

    const body = (await response.json()) as {
      options: { challenge: string; authenticatorSelection: { residentKey: string } };
    };
    expect(typeof body.options.challenge).toBe('string');
    expect(body.options.authenticatorSelection.residentKey).toBe('required');

    const cookie = response.headers.get('Set-Cookie') ?? '';
    expect(cookie).toContain('tan_challenge=');
    expect(cookie).toContain('HttpOnly');
  });

  it('refuses an invite for another business while signed in', async () => {
    const signedIn = await seedBusiness('Alpha', 'owner');
    const other = await seedBusiness('Beta', 'owner');
    const { token } = await seedInvite(other.businessId);

    const response = await postJson(
      '/api/auth/register/begin',
      { token, name: 'Sam' },
      signedIn.cookie,
    );
    expect(response.status).toBe(409);

    const count = await SELF.fetch('https://take-a-number.test/api/staff', {
      headers: { Cookie: signedIn.cookie, Origin: ORIGIN },
    });
    const body = (await count.json()) as { staff: unknown[] };
    expect(body.staff).toHaveLength(2);
  });

  it('requires a name before it starts a ceremony', async () => {
    const { businessId } = await seedBusiness('Alpha', 'owner');
    const { token } = await seedInvite(businessId);

    const response = await postJson('/api/auth/register/begin', { token, name: '  ' });
    expect(response.status).toBe(400);
  });
});

describe('sign-in begin', () => {
  it('offers a usernameless challenge and a signed cookie', async () => {
    const response = await postJson('/api/auth/sign-in/begin', {});
    expect(response.status).toBe(200);

    const body = (await response.json()) as {
      options: { challenge: string; allowCredentials?: unknown };
    };
    expect(typeof body.options.challenge).toBe('string');
    expect(body.options.allowCredentials).toBeUndefined();
    expect(response.headers.get('Set-Cookie') ?? '').toContain('tan_challenge=');
  });
});
