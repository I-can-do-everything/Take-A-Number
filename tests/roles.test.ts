import { SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { migrate, type Seeded, seedBusiness, wipe } from './helpers';

const ORIGIN = { Origin: 'https://take-a-number.test' };
const roles = ['owner', 'manager', 'agent'] as const;

let businessA: Record<(typeof roles)[number], Seeded>;
let businessB: Seeded;

beforeEach(async () => {
  await migrate();
  await wipe();
  businessA = {
    owner: await seedBusiness('Alpha', 'owner'),
    manager: await seedBusiness('Beta Shop', 'manager'),
    agent: await seedBusiness('Gamma', 'agent'),
  };
  businessB = await seedBusiness('Delta', 'owner');
});

function get(path: string, cookie?: string) {
  return SELF.fetch(`https://take-a-number.test${path}`, {
    headers: cookie ? { Cookie: cookie } : {},
  });
}

function post(path: string, cookie: string | undefined, body: unknown) {
  return SELF.fetch(`https://take-a-number.test${path}`, {
    method: 'POST',
    headers: {
      ...ORIGIN,
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify(body),
  });
}

describe('role matrix', () => {
  it('refuses every protected route without a session', async () => {
    expect((await get('/api/me')).status).toBe(401);
    expect((await get('/api/staff')).status).toBe(401);
    expect((await get('/api/analytics/summary')).status).toBe(401);
    expect((await get('/api/admin/locations')).status).toBe(401);
    expect((await post('/api/staff/invite', undefined, { role: 'agent' })).status).toBe(401);
  });

  it('lets every role read their own identity', async () => {
    for (const role of roles) {
      const response = await get('/api/me', businessA[role].cookie);
      expect(response.status, `${role} reading /api/me`).toBe(200);
      const body = (await response.json()) as { role: string; businessId: string };
      expect(body.role).toBe(role);
      expect(body.businessId).toBe(businessA[role].businessId);
    }
  });

  it('allows the staff list for owners and managers only', async () => {
    expect((await get('/api/staff', businessA.owner.cookie)).status).toBe(200);
    expect((await get('/api/staff', businessA.manager.cookie)).status).toBe(200);
    expect((await get('/api/staff', businessA.agent.cookie)).status).toBe(403);
  });

  it('allows analytics for owners and managers only', async () => {
    expect((await get('/api/analytics/summary', businessA.owner.cookie)).status).toBe(200);
    expect((await get('/api/analytics/summary', businessA.manager.cookie)).status).toBe(200);
    expect((await get('/api/analytics/summary', businessA.agent.cookie)).status).toBe(403);
  });

  it('allows admin configuration for owners and managers only', async () => {
    expect((await get('/api/admin/locations', businessA.owner.cookie)).status).toBe(200);
    expect((await get('/api/admin/locations', businessA.manager.cookie)).status).toBe(200);
    expect((await get('/api/admin/locations', businessA.agent.cookie)).status).toBe(403);
  });

  it('allows invites for owners only', async () => {
    expect(
      (await post('/api/staff/invite', businessA.owner.cookie, { role: 'agent' })).status,
    ).toBe(201);
    expect(
      (await post('/api/staff/invite', businessA.manager.cookie, { role: 'agent' })).status,
    ).toBe(403);
    expect(
      (await post('/api/staff/invite', businessA.agent.cookie, { role: 'agent' })).status,
    ).toBe(403);
  });

  it('rejects an invalid invite role', async () => {
    const response = await post('/api/staff/invite', businessA.owner.cookie, { role: 'owner' });
    expect(response.status).toBe(400);
  });

  it('never returns another business staff', async () => {
    const response = await get('/api/staff', businessB.cookie);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { staff: { name: string }[] };
    expect(body.staff.length).toBe(2);
    for (const member of body.staff) {
      expect(member.name.startsWith('Delta')).toBe(true);
    }
  });

  it('keeps analytics scoped to the session business', async () => {
    await SELF.fetch('https://take-a-number.test/api/analytics/summary', {
      headers: { Cookie: businessA.owner.cookie },
    });

    const response = await get('/api/analytics/summary', businessB.cookie);
    const body = (await response.json()) as { finished: number };
    expect(body.finished).toBe(0);
  });

  it('refuses a session whose token was never issued', async () => {
    const response = await get('/api/staff', '__Host-tan_session=forged-token-value');
    expect(response.status).toBe(401);
  });
});
